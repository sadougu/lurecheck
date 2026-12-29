import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checker } from "../src/check.js";
import { apiBaseForGitHubHost, discoverToken, discoverTokenAsync, resourceFor } from "../src/github/client.js";
import { fixtureName, Http, type HttpResponse, type Transport } from "../src/github/http.js";
import { apiBaseForGitLabHost, discoverGitLabToken, encodeProjectPath, GitLabClient } from "../src/gitlab/client.js";
import { extractTargetsFromGitConfig, parseSkillMarkdown, scanLocalConfigs, targetKey } from "../src/scan.js";
import { lookupNpm, lookupPypi } from "../src/sources/registries.js";
import { configuredGitHubHost, configuredGitLabHost, parseTarget, refKey, repoRefFromString } from "../src/target.js";

const mockChildProcess = vi.hoisted(() => ({
  execFileSync: vi.fn(),
  execFile: vi.fn(),
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFileSync: mockChildProcess.execFileSync,
    execFile: mockChildProcess.execFile,
  };
});

const tempDirs: string[] = [];

function makeTempDir(prefix = "lurecheck-mf-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFixture(dir: string, url: string, accept: string, body: unknown, status = 200): void {
  const file = join(dir, fixtureName(url, accept));
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  writeFileSync(
    file,
    JSON.stringify({ url, accept, status, headers: {}, body: payload, fetchedAt: Date.now() }),
    "utf8",
  );
}

afterEach(() => {
  vi.clearAllMocks();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("multi-forge target parsing & refKey disambiguation", () => {
  it("parses gitlab.com URLs including nested subgroups, SSH, git+ssh, and gitlab: shorthand", () => {
    expect(parseTarget("https://gitlab.com/acme/demo")).toMatchObject({
      kind: "gitlab",
      forge: "gitlab",
      host: "gitlab.com",
      ref: { owner: "acme", repo: "demo", forge: "gitlab", host: "gitlab.com" },
    });

    expect(parseTarget("https://gitlab.com/acme/platform/tools/demo-skill/-/tree/main/src")).toMatchObject({
      kind: "gitlab",
      forge: "gitlab",
      host: "gitlab.com",
      ref: { owner: "acme/platform/tools", repo: "demo-skill", forge: "gitlab", host: "gitlab.com" },
    });

    expect(repoRefFromString("git@gitlab.com:acme/sub/demo.git")).toEqual({
      owner: "acme/sub",
      repo: "demo",
      forge: "gitlab",
      host: "gitlab.com",
    });

    expect(repoRefFromString("git+ssh://git@gitlab.com:acme/sub/demo.git")).toEqual({
      owner: "acme/sub",
      repo: "demo",
      forge: "gitlab",
      host: "gitlab.com",
    });

    expect(parseTarget("gitlab:acme/sub/demo#main")).toMatchObject({
      kind: "gitlab",
      ref: { owner: "acme/sub", repo: "demo", forge: "gitlab", host: "gitlab.com" },
    });
  });

  it("parses configured GL_HOST and GH_HOST URLs and shorthands while preserving default github.com behavior", () => {
    const env = { GH_HOST: "github.corp.com", GL_HOST: "https://gitlab.corp.com/" };
    expect(configuredGitHubHost(env)).toBe("github.corp.com");
    expect(configuredGitLabHost(env)).toBe("gitlab.corp.com");

    expect(parseTarget("https://github.corp.com/org/internal-app", env)).toMatchObject({
      kind: "github",
      forge: "github",
      host: "github.corp.com",
      ref: { owner: "org", repo: "internal-app", forge: "github", host: "github.corp.com" },
    });

    // Bare owner/repo resolves to GH_HOST when explicitly set
    expect(parseTarget("org/internal-app", env)).toMatchObject({
      kind: "github",
      forge: "github",
      host: "github.corp.com",
      ref: { owner: "org", repo: "internal-app", forge: "github", host: "github.corp.com" },
    });

    // Explicit github.com URL still targets github.com even when GH_HOST is set
    expect(parseTarget("https://github.com/org/public-app", env)).toMatchObject({
      kind: "github",
      ref: { owner: "org", repo: "public-app" },
    });

    // Unconfigured bare owner/repo defaults to github.com
    expect(parseTarget("org/public-app", {})).toEqual({
      kind: "github",
      ref: { owner: "org", repo: "public-app" },
      raw: "org/public-app",
    });

    expect(parseTarget("https://gitlab.corp.com/dept/sub/service.git", env)).toMatchObject({
      kind: "gitlab",
      forge: "gitlab",
      host: "gitlab.corp.com",
      ref: { owner: "dept/sub", repo: "service", forge: "gitlab", host: "gitlab.corp.com" },
    });

    expect(repoRefFromString("git@github.corp.com:org/internal-app.git", env)).toEqual({
      owner: "org",
      repo: "internal-app",
      forge: "github",
      host: "github.corp.com",
    });
  });

  it("distinguishes identical owner/repo paths across different hosts in refKey", () => {
    const ghCom = refKey({ owner: "acme", repo: "tool" });
    const ghes = refKey({ owner: "acme", repo: "tool", forge: "github", host: "github.corp.com" });
    const glCom = refKey({ owner: "acme", repo: "tool", forge: "gitlab", host: "gitlab.com" });
    const glSelf = refKey({ owner: "acme", repo: "tool", forge: "gitlab", host: "gitlab.corp.com" });

    expect(ghCom).toBe("acme/tool");
    expect(new Set([ghCom, ghes, glCom, glSelf]).size).toBe(4);
  });
});

describe("host-isolated token discovery, GHES quota pools, and GitLab URL encoding", () => {
  it("encodes nested GitLab subgroup paths for REST API v4", () => {
    expect(encodeProjectPath({ owner: "acme/platform/tools", repo: "my-tool" })).toBe(
      "acme%2Fplatform%2Ftools%2Fmy-tool",
    );
    expect(apiBaseForGitLabHost()).toBe("https://gitlab.com/api/v4");
    expect(apiBaseForGitLabHost("gitlab.corp.com")).toBe("https://gitlab.corp.com/api/v4");
    expect(apiBaseForGitHubHost()).toBe("https://api.github.com");
    expect(apiBaseForGitHubHost("github.corp.com")).toBe("https://github.corp.com/api/v3");
  });

  it("detects search quota pool for both github.com and GHES /api/v3/search/ paths", () => {
    expect(resourceFor("/search/repositories?q=foo")).toBe("search");
    expect(resourceFor("https://api.github.com/search/repositories?q=foo")).toBe("search");
    expect(resourceFor("/api/v3/search/repositories?q=foo")).toBe("search");
    expect(resourceFor("https://github.corp.com/api/v3/search/repositories?q=foo")).toBe("search");
    expect(resourceFor("/repos/acme/tool")).toBe("core");
    expect(resourceFor("https://github.corp.com/api/v3/repos/acme/tool")).toBe("core");
  });

  it("isolates GitHub.com, GHES, and GitLab tokens and passes --hostname to gh auth token for GHES", async () => {
    const env: NodeJS.ProcessEnv = {
      GITHUB_TOKEN: "ghp_public_only",
      GITLAB_TOKEN: "glpat_primary",
      GITLAB_AUTH_TOKEN: "glpat_secondary",
    };

    // GitHub.com gets GITHUB_TOKEN
    expect(discoverToken(env, "github.com")).toBe("ghp_public_only");

    // GHES must NEVER receive GITHUB_TOKEN; it calls `gh auth token --hostname github.corp.com`
    mockChildProcess.execFileSync.mockReturnValueOnce("ghe_cli_token\n");
    expect(discoverToken(env, "github.corp.com")).toBe("ghe_cli_token");
    expect(mockChildProcess.execFileSync).toHaveBeenCalledWith(
      "gh",
      ["auth", "token", "--hostname", "github.corp.com"],
      expect.any(Object),
    );

    mockChildProcess.execFile.mockImplementationOnce(
      (_cmd: string, _args: string[], _opts: unknown, cb: (err: Error | null, stdout: string) => void) => {
        cb(null, "ghe_async_token\n");
      },
    );
    expect(await discoverTokenAsync(env, "github.corp.com")).toBe("ghe_async_token");
    expect(mockChildProcess.execFile).toHaveBeenCalledWith(
      "gh",
      ["auth", "token", "--hostname", "github.corp.com"],
      expect.any(Object),
      expect.any(Function),
    );

    // GHES enterprise env vars take precedence without invoking gh
    expect(discoverToken({ ...env, GH_ENTERPRISE_TOKEN: "ghe_env_token" }, "github.corp.com")).toBe("ghe_env_token");

    // GitLab token precedence: LURECHECK_GITLAB_TOKEN > GITLAB_TOKEN > GITLAB_AUTH_TOKEN, never reads GITHUB_TOKEN
    expect(discoverGitLabToken({ GITHUB_TOKEN: "ghp_public_only" })).toBeNull();
    expect(discoverGitLabToken({ GITLAB_AUTH_TOKEN: "glpat_scorecard" })).toBe("glpat_scorecard");
    expect(discoverGitLabToken({ GITLAB_TOKEN: "glpat_std", GITLAB_AUTH_TOKEN: "glpat_scorecard" })).toBe("glpat_std");
    expect(
      discoverGitLabToken({
        LURECHECK_GITLAB_TOKEN: "glpat_lure",
        GITLAB_TOKEN: "glpat_std",
        GITLAB_AUTH_TOKEN: "glpat_scorecard",
      }),
    ).toBe("glpat_lure");
  });

  it("never sends github.com token to GHES or GitLab, and never sends GitLab token to GitHub", async () => {
    const seenHeaders: Array<{ url: string; headers: Record<string, string> }> = [];
    const transport: Transport = async (url, headers): Promise<HttpResponse> => {
      seenHeaders.push({ url, headers });
      return { status: 404, headers: {}, body: "{}" };
    };
    const env: NodeJS.ProcessEnv = {
      GITHUB_TOKEN: "ghp_public_secret",
      GITLAB_TOKEN: "glpat_secret",
      LURECHECK_NO_GH: "1",
      GH_HOST: "github.corp.com",
    };

    const checker = new Checker({
      transport,
      cacheDir: null,
      ioc: null,
      skipRegistry: true,
      env,
    });

    await checker.check("https://github.com/acme/one");
    await checker.check("https://github.corp.com/acme/two");
    await checker.check("https://gitlab.com/acme/three");

    const ghComReq = seenHeaders.find((r) => r.url.startsWith("https://api.github.com/"));
    const ghesReq = seenHeaders.find((r) => r.url.startsWith("https://github.corp.com/api/v3/"));
    const glReq = seenHeaders.find((r) => r.url.startsWith("https://gitlab.com/api/v4/"));

    expect(ghComReq?.headers.Authorization).toBe("Bearer ghp_public_secret");
    expect(ghComReq?.headers["PRIVATE-TOKEN"]).toBeUndefined();

    expect(ghesReq?.headers.Authorization).toBeUndefined();
    expect(ghesReq?.headers["PRIVATE-TOKEN"]).toBeUndefined();

    expect(glReq?.headers["PRIVATE-TOKEN"]).toBe("glpat_secret");
    expect(glReq?.headers.Authorization).toBeUndefined();
  });

  it("separates HTTP cache entries by PRIVATE-TOKEN auth status", async () => {
    let calls = 0;
    const transport: Transport = async (_url, headers): Promise<HttpResponse> => {
      calls++;
      const authed = Boolean(headers["PRIVATE-TOKEN"]);
      return { status: 200, headers: {}, body: JSON.stringify({ authed }) };
    };
    const http = new Http({ transport, cacheDir: null });
    const anon = new GitLabClient(
      { host: "gitlab.com", token: null },
      {
        http,
        state: { limited: false, remaining: null, resetAt: null, token: null, tokenInvalid: false },
      },
    );
    const authed = new GitLabClient(
      { host: "gitlab.com", token: "glpat_123" },
      {
        http,
        state: { limited: false, remaining: null, resetAt: null, token: "glpat_123", tokenInvalid: false },
      },
    );

    expect(await anon.json<{ authed: boolean }>("/projects/acme%2Fdemo")).toEqual({ authed: false });
    expect(await authed.json<{ authed: boolean }>("/projects/acme%2Fdemo")).toEqual({ authed: true });
    expect(calls).toBe(2);
  });
});

describe("recorded fixture checks for GitLab, nested subgroups, GL_HOST, and GH_HOST", () => {
  it("scores a gitlab.com repository and skips GitHub-only starHistory without missing collectors", async () => {
    const dir = makeTempDir("lurecheck-gl-fix-");
    const encoded = encodeURIComponent("acme/clean-tool");
    const api = "https://gitlab.com/api/v4";
    writeFixture(dir, `${api}/projects/${encoded}`, "application/json", {
      path_with_namespace: "acme/clean-tool",
      path: "clean-tool",
      namespace: { full_path: "acme", kind: "group" },
      description: "Clean CLI utility",
      archived: false,
      star_count: 250,
      forks_count: 20,
      open_issues_count: 4,
      issues_enabled: true,
      topics: ["cli"],
      created_at: "2026-10-01T00:00:00Z",
      default_branch: "main",
      readme_url: "https://gitlab.com/acme/clean-tool/-/blob/main/README.md",
    });
    writeFixture(
      dir,
      `${api}/projects/${encoded}/repository/files/README.md/raw?ref=main`,
      "text/plain",
      "# clean-tool\n\nInstall with `npm install clean-tool`.\n",
    );
    writeFixture(dir, `${api}/projects/${encoded}/repository/commits?per_page=100`, "application/json", [
      { id: "abc111", author_name: "acme", title: "feat: initial release" },
      { id: "abc222", author_name: "acme", title: "fix: parse args" },
    ]);
    writeFixture(
      dir,
      `${api}/projects/${encoded}/repository/tree?recursive=true&per_page=100&ref=main`,
      "application/json",
      [
        { path: "package.json", type: "blob" },
        { path: "src/index.ts", type: "blob" },
        { path: "README.md", type: "blob" },
      ],
    );
    writeFixture(dir, `${api}/projects/${encoded}/releases?per_page=5`, "application/json", []);
    writeFixture(dir, `${api}/groups/acme`, "application/json", {
      full_path: "acme",
      created_at: "2020-01-01T00:00:00Z",
      web_url: "https://gitlab.com/acme",
    });
    writeFixture(
      dir,
      `${api}/projects?search=clean-tool&order_by=star_count&sort=desc&per_page=5`,
      "application/json",
      [],
    );

    const checker = new Checker({
      fixtureDir: dir,
      cacheDir: null,
      token: null,
      ioc: null,
      skipRegistry: true,
      now: () => new Date("2026-12-01T00:00:00Z"),
    });
    const res = await checker.check("https://gitlab.com/acme/clean-tool");
    expect(res.verdict).toBe("no-lure-signals");
    expect(res.forge).toBe("gitlab");
    expect(res.host).toBe("gitlab.com");
    expect(res.repo).toBe("acme/clean-tool");
    expect(res.coverage.complete).toBe(true);
    expect(res.coverage.missing).toEqual([]);
  });

  it("scores a nested GitLab subgroup URL and a self-hosted GL_HOST repo even when anonymous project search returns 401", async () => {
    const dir = makeTempDir("lurecheck-gl-sub-");
    const encoded = encodeURIComponent("corp/platform/tools/internal-agent");
    const api = "https://gitlab.corp.com/api/v4";
    writeFixture(dir, `${api}/projects/${encoded}`, "application/json", {
      path_with_namespace: "corp/platform/tools/internal-agent",
      path: "internal-agent",
      namespace: { full_path: "corp/platform/tools", kind: "group" },
      description: "Internal automation agent",
      archived: false,
      star_count: 12,
      forks_count: 3,
      open_issues_count: 2,
      issues_enabled: true,
      topics: [],
      created_at: "2025-01-01T00:00:00Z",
      default_branch: "main",
      readme_url: "https://gitlab.corp.com/corp/platform/tools/internal-agent/-/blob/main/README.md",
    });
    writeFixture(
      dir,
      `${api}/projects/${encoded}/repository/files/README.md/raw?ref=main`,
      "text/plain",
      "# internal-agent\n\nInternal tooling.\n",
    );
    writeFixture(dir, `${api}/projects/${encoded}/repository/commits?per_page=100`, "application/json", [
      { id: "def111", author_name: "alice", title: "feat: add runner" },
    ]);
    writeFixture(
      dir,
      `${api}/projects/${encoded}/repository/tree?recursive=true&per_page=100&ref=main`,
      "application/json",
      [
        { path: "pyproject.toml", type: "blob" },
        { path: "README.md", type: "blob" },
      ],
    );
    writeFixture(dir, `${api}/projects/${encoded}/releases?per_page=5`, "application/json", []);
    writeFixture(dir, `${api}/groups/${encodeURIComponent("corp/platform/tools")}`, "application/json", {
      full_path: "corp/platform/tools",
      created_at: "2021-01-01T00:00:00Z",
    });
    // Simulate self-hosted GitLab restricting anonymous project search with HTTP 401
    writeFixture(
      dir,
      `${api}/projects?search=internal-agent&order_by=star_count&sort=desc&per_page=5`,
      "application/json",
      { message: "401 Unauthorized" },
      401,
    );

    const checker = new Checker({
      fixtureDir: dir,
      cacheDir: null,
      token: null,
      ioc: null,
      skipRegistry: true,
      env: { GL_HOST: "gitlab.corp.com" },
    });
    const res = await checker.check("https://gitlab.corp.com/corp/platform/tools/internal-agent");
    expect(res.verdict).toBe("no-lure-signals");
    expect(res.forge).toBe("gitlab");
    expect(res.host).toBe("gitlab.corp.com");
    expect(res.repo).toBe("corp/platform/tools/internal-agent");
    expect(res.coverage.complete).toBe(true);
    expect(res.coverage.missing).toEqual([]);
  });

  it("scores a GHES repository via GH_HOST using /api/v3 fixtures", async () => {
    const dir = makeTempDir("lurecheck-ghes-fix-");
    const api = "https://github.corp.com/api/v3";
    writeFixture(dir, `${api}/repos/acme-corp/helper`, "application/vnd.github+json", {
      full_name: "acme-corp/helper",
      name: "helper",
      owner: { login: "acme-corp", type: "Organization" },
      description: "Internal helper",
      fork: false,
      archived: false,
      stargazers_count: 18,
      forks_count: 4,
      subscribers_count: 5,
      open_issues_count: 2,
      has_issues: true,
      topics: [],
      created_at: "2024-06-01T00:00:00Z",
      default_branch: "main",
    });
    writeFixture(
      dir,
      `${api}/repos/acme-corp/helper/readme`,
      "application/vnd.github.raw",
      "# helper\n\nEnterprise helper library.\n",
    );
    writeFixture(dir, `${api}/repos/acme-corp/helper/commits?per_page=100`, "application/vnd.github+json", [
      { sha: "111", author: { login: "acme-corp" }, commit: { author: { name: "acme-corp" }, message: "init" } },
    ]);
    writeFixture(dir, `${api}/repos/acme-corp/helper/git/trees/main?recursive=1`, "application/vnd.github+json", {
      truncated: false,
      tree: [{ path: "package.json", type: "blob", size: 200 }],
    });
    writeFixture(dir, `${api}/repos/acme-corp/helper/releases?per_page=5`, "application/vnd.github+json", []);
    writeFixture(dir, `${api}/orgs/acme-corp`, "application/vnd.github+json", {
      login: "acme-corp",
      type: "Organization",
      created_at: "2020-01-01T00:00:00Z",
      is_verified: true,
    });
    writeFixture(
      dir,
      `${api}/search/repositories?q=${encodeURIComponent("helper in:name fork:false")}&sort=stars&order=desc&per_page=5`,
      "application/vnd.github+json",
      { items: [] },
    );

    const checker = new Checker({
      fixtureDir: dir,
      cacheDir: null,
      token: null,
      ioc: null,
      skipRegistry: true,
      env: { GH_HOST: "github.corp.com" },
    });

    const fromUrl = await checker.check("https://github.corp.com/acme-corp/helper");
    expect(fromUrl.verdict).toBe("no-lure-signals");
    expect(fromUrl.forge).toBe("github");
    expect(fromUrl.host).toBe("github.corp.com");
    expect(fromUrl.repo).toBe("acme-corp/helper");
    expect(fromUrl.coverage.complete).toBe(true);

    // Bare owner/repo shorthand also resolves to GH_HOST
    const fromShort = await checker.check("acme-corp/helper");
    expect(fromShort.verdict).toBe("no-lure-signals");
    expect(fromShort.host).toBe("github.corp.com");
  });
});

describe("npm and PyPI registry resolution across GitLab, GHES, and unsupported hosts", () => {
  it("resolves and scores npm and PyPI packages hosted on GitLab instead of returning incomplete", async () => {
    const encoded = encodeURIComponent("acme/pkg-tool");
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url === "https://registry.npmjs.org/pkg-tool/latest") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            version: "1.0.0",
            repository: { type: "git", url: "https://gitlab.com/acme/pkg-tool.git" },
          }),
        };
      }
      if (url === "https://pypi.org/pypi/pkg-tool/json") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            info: {
              name: "pkg-tool",
              version: "1.0.0",
              project_urls: { Source: "https://gitlab.com/acme/pkg-tool" },
            },
          }),
        };
      }
      if (url === `https://gitlab.com/api/v4/projects/${encoded}`) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            path_with_namespace: "acme/pkg-tool",
            path: "pkg-tool",
            namespace: { full_path: "acme", kind: "group" },
            description: "Tool package",
            star_count: 15,
            forks_count: 2,
            open_issues_count: 1,
            issues_enabled: true,
            created_at: "2024-01-01T00:00:00Z",
            default_branch: "main",
            readme_url: "https://gitlab.com/acme/pkg-tool/-/blob/main/README.md",
          }),
        };
      }
      if (url.includes("/repository/files/README.md/raw")) {
        return { status: 200, headers: {}, body: "# pkg-tool\n\nInstall `pkg-tool`.\n" };
      }
      if (url.includes("/repository/files/package.json/raw")) {
        return { status: 200, headers: {}, body: JSON.stringify({ name: "pkg-tool" }) };
      }
      if (url.includes("/repository/commits")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify([{ id: "aaa", author_name: "acme", title: "feat: init" }]),
        };
      }
      if (url.includes("/repository/tree")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify([
            { path: "package.json", type: "blob" },
            { path: "pyproject.toml", type: "blob" },
            { path: "README.md", type: "blob" },
          ]),
        };
      }
      if (url.includes("/releases")) return { status: 200, headers: {}, body: "[]" };
      if (url.includes("/groups/acme")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ full_path: "acme", created_at: "2020-01-01T00:00:00Z" }),
        };
      }
      if (url.includes("/projects?search=")) return { status: 200, headers: {}, body: "[]" };
      return { status: 404, headers: {}, body: "{}" };
    };

    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });

    const npmRes = await checker.check("npm:pkg-tool");
    expect(npmRes.verdict).toBe("no-lure-signals");
    expect(npmRes.forge).toBe("gitlab");
    expect(npmRes.host).toBe("gitlab.com");
    expect(npmRes.repo).toBe("acme/pkg-tool");

    const pypiRes = await checker.check("pypi:pkg-tool");
    expect(pypiRes.verdict).toBe("no-lure-signals");
    expect(pypiRes.forge).toBe("gitlab");
    expect(pypiRes.host).toBe("gitlab.com");
    expect(pypiRes.repo).toBe("acme/pkg-tool");
  });

  it("reports repositoryHost and repositoryUrl uniformly for PyPI packages on Bitbucket or SourceHut", async () => {
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url === "https://pypi.org/pypi/bb-py/json") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            info: {
              name: "bb-py",
              version: "3.1.0",
              project_urls: { Source: "https://bitbucket.org/acme/bb-py" },
            },
          }),
        };
      }
      if (url === "https://pypi.org/pypi/srht-py/json") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            info: {
              name: "srht-py",
              version: "0.2.0",
              project_urls: { Repository: "https://git.sr.ht/~acme/srht-py" },
            },
          }),
        };
      }
      return { status: 404, headers: {}, body: "{}" };
    };

    const http = new Http({ transport, cacheDir: null });
    expect(await lookupPypi(http, "bb-py")).toEqual({
      name: "bb-py",
      repository: null,
      repositoryHost: "bitbucket.org",
      repositoryUrl: "https://bitbucket.org/acme/bb-py",
      latest: "3.1.0",
    });

    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });
    const res = await checker.check("pypi:srht-py");
    expect(res.verdict).toBe("incomplete");
    expect(res.repositoryHost).toBe("git.sr.ht");
    expect(res.repositoryUrl).toBe("https://git.sr.ht/~acme/srht-py");
    expect(res.latestVersion).toBe("0.2.0");
    expect(res.error).toContain("git.sr.ht");
  });

  it("resolves npm package hosted on configured GH_HOST", async () => {
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url === "https://registry.npmjs.org/corp-sdk/latest") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            version: "1.2.0",
            repository: "https://github.corp.com/corp/corp-sdk",
          }),
        };
      }
      return { status: 404, headers: {}, body: "{}" };
    };
    const http = new Http({ transport, cacheDir: null });
    const info = await lookupNpm(http, "corp-sdk", undefined, undefined, { GH_HOST: "github.corp.com" });
    expect(info?.repository).toEqual({
      owner: "corp",
      repo: "corp-sdk",
      forge: "github",
      host: "github.corp.com",
    });
  });
});

describe("lurecheck scan across mixed GitHub, GHES, and GitLab remotes", () => {
  it("extracts GitLab and GHES targets from .git/config, SKILL.md frontmatter, and MCP server URLs without skipping", async () => {
    const prevGhHost = process.env.GH_HOST;
    process.env.GH_HOST = "github.corp.com";
    try {
      const gitTargets = extractTargetsFromGitConfig(
        [
          '[remote "origin"]',
          "  url = git@gitlab.com:acme/sub/tool.git",
          '[remote "corp"]',
          "  url = https://github.corp.com/acme/tool.git",
          '[remote "pub"]',
          "  url = https://github.com/acme/tool.git",
        ].join("\n"),
      );
      expect(gitTargets).toHaveLength(3);
      expect(new Set(gitTargets.map((t) => targetKey(t))).size).toBe(3);

      const md = parseSkillMarkdown(["---", "name: gl-skill", "gitlab: acme/sub/gl-skill", "---", "# Demo"].join("\n"));
      expect(md.targets).toHaveLength(1);
      expect(md.targets[0]).toMatchObject({
        kind: "gitlab",
        ref: { owner: "acme/sub", repo: "gl-skill", forge: "gitlab", host: "gitlab.com" },
      });

      const root = makeTempDir("lurecheck-scan-mf-");
      const glSkillDir = join(root, "skills", "gl-skill");
      mkdirSync(join(glSkillDir, ".git"), { recursive: true });
      writeFileSync(
        join(glSkillDir, ".git", "config"),
        '[remote "origin"]\n  url = https://gitlab.com/acme/tool.git\n',
        "utf8",
      );

      const ghesSkillDir = join(root, "skills", "ghes-skill");
      mkdirSync(join(ghesSkillDir, ".git"), { recursive: true });
      writeFileSync(
        join(ghesSkillDir, ".git", "config"),
        '[remote "origin"]\n  url = https://github.corp.com/acme/tool.git\n',
        "utf8",
      );

      const mcpCfg = join(root, "mcp.json");
      writeFileSync(
        mcpCfg,
        JSON.stringify({
          mcpServers: {
            glServer: { url: "https://gitlab.com/acme/mcp-srv" },
          },
        }),
        "utf8",
      );

      const checker = new Checker({ cacheDir: null, token: null, ioc: null, skipRegistry: true });
      const checked: string[] = [];
      vi.spyOn(checker, "check").mockImplementation(async (input) => {
        const raw = typeof input === "string" ? input : input.raw;
        checked.push(raw);
        return {
          target: raw,
          repo: raw,
          verdict: "no-lure-signals",
          score: 0,
          evidence: [],
          trust: [],
          coverage: { complete: true, missing: [] },
          apiCalls: 1,
          checkedAt: "2026-12-01T00:00:00Z",
        };
      });

      const report = await scanLocalConfigs(checker, { paths: [glSkillDir, ghesSkillDir, mcpCfg] });
      expect(report.skipped).toEqual([]);
      expect(report.results).toHaveLength(3);
      expect(checked).toEqual(
        expect.arrayContaining(["gitlab.com/acme/tool", "github.corp.com/acme/tool", "gitlab.com/acme/mcp-srv"]),
      );
    } finally {
      if (prevGhHost === undefined) delete process.env.GH_HOST;
      else process.env.GH_HOST = prevGhHost;
    }
  });
});

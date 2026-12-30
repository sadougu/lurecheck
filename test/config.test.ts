import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checker } from "../src/check.js";
import { main } from "../src/cli.js";
import {
  ConfigError,
  checkerOptionsFromConfig,
  defaultUserConfigPath,
  loadConfig,
  matchAllowPolicy,
  type ResolvedAllowPolicy,
} from "../src/config.js";
import type { HttpResponse, Transport } from "../src/github/http.js";
import { hookTargets, runHookOnInput } from "../src/hook.js";
import { createServer } from "../src/mcp.js";
import { formatResult } from "../src/report.js";
import { runRules } from "../src/rules.js";
import { scanLocalConfigs } from "../src/scan.js";
import { decide } from "../src/score.js";
import { IocStore } from "../src/sources/ioc.js";
import type { CheckResult, RepoData } from "../src/types.js";

const tmpDirs: string[] = [];

function makeTempDir(prefix = "lurecheck-cfg-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function writeJson(filePath: string, data: unknown): void {
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
}

function initFakeGitRepo(dir: string, remoteUrl?: string): void {
  mkdirSync(join(dir, ".git"), { recursive: true });
  if (remoteUrl) {
    writeFileSync(join(dir, ".git", "config"), `[remote "origin"]\n\turl = ${remoteUrl}\n`, "utf8");
  }
}

function makeCheckResult(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    target: "acme/tool",
    repo: "acme/tool",
    verdict: "high",
    score: 75,
    evidence: [
      {
        ruleId: "ISSUES_DISABLED",
        severity: "signal",
        weight: 8,
        title: { en: "Issues are turned off", zh: "Issues 被关闭了" },
        detail: { en: "Nobody can report a problem.", zh: "没人能报问题。" },
      },
    ],
    trust: [],
    coverage: { complete: true, missing: [] },
    apiCalls: 1,
    checkedAt: "2026-07-20T00:00:00.000Z",
    ...overrides,
  };
}

function makeMockTransport(
  opts: {
    owner?: string;
    repo?: string;
    hasIssues?: boolean;
    stars?: number;
    forks?: number;
    readme?: string;
    npmPackage?: string;
    npmClaimedRepo?: string;
    npmMentionedInReadme?: boolean;
  } = {},
): Transport {
  const owner = opts.owner ?? "acme";
  const repo = opts.repo ?? "tool";
  const hasIssues = opts.hasIssues ?? false;
  const stars = opts.stars ?? 500;
  const forks = opts.forks ?? 0;
  const readme =
    opts.readme ??
    (opts.npmMentionedInReadme && opts.npmPackage
      ? `# ${repo}\nInstall: npm install ${opts.npmPackage}\n`
      : `# ${repo}\n![Downloads](https://img.shields.io/badge/downloads-1M-brightgreen)\n`);

  return async (url): Promise<HttpResponse> => {
    if (opts.npmPackage && url.includes(`registry.npmjs.org/${encodeURIComponent(opts.npmPackage)}`)) {
      const claimed = opts.npmClaimedRepo ?? `${owner}/${repo}`;
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          name: opts.npmPackage,
          "dist-tags": { latest: "1.0.0" },
          repository: { type: "git", url: `https://github.com/${claimed}.git` },
          versions: {
            "1.0.0": {
              version: "1.0.0",
              repository: { type: "git", url: `https://github.com/${claimed}.git` },
            },
          },
          time: { created: "2024-01-01T00:00:00.000Z", "1.0.0": "2024-01-01T00:00:00.000Z" },
        }),
      };
    }
    const m = url.match(/\/repos\/([^/]+)\/([^/?]+)(\/.*)?$/);
    if (m) {
      const [, reqOwner, reqRepo, rest = ""] = m;
      if (!rest) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            full_name: `${reqOwner}/${reqRepo}`,
            name: reqRepo,
            owner: { login: reqOwner, type: "User" },
            description: "Tool",
            fork: false,
            archived: false,
            stargazers_count: stars,
            forks_count: forks,
            subscribers_count: 0,
            open_issues_count: 0,
            has_issues: hasIssues,
            topics: [],
            created_at: "2026-07-01T00:00:00Z",
            default_branch: "main",
          }),
        };
      }
      if (rest === "/readme") {
        return { status: 200, headers: {}, body: readme };
      }
      if (rest.startsWith("/commits")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify([
            { sha: "111", author: { login: reqOwner }, commit: { author: { name: reqOwner }, message: "init" } },
          ]),
        };
      }
      if (rest.startsWith("/releases")) {
        return { status: 200, headers: {}, body: "[]" };
      }
      if (rest.startsWith("/git/trees")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ truncated: false, tree: [{ path: "README.md", type: "blob", size: 100 }] }),
        };
      }
      if (rest.startsWith("/stargazers")) {
        return { status: 200, headers: {}, body: "[]" };
      }
    }
    if (url.includes("/users/")) {
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          login: owner,
          type: "User",
          created_at: "2026-07-10T00:00:00Z",
          followers: 0,
          public_repos: 1,
          is_verified: false,
        }),
      };
    }
    return { status: 404, headers: {}, body: "{}" };
  };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
  delete process.env.LURECHECK_CONFIG;
  delete process.env.LURECHECK_ALLOW;
  delete process.env.LURECHECK_HIGH_ACTION;
  delete process.env.LURECHECK_NO_IOC;
  vi.restoreAllMocks();
});

describe("defaultUserConfigPath & user config loading", () => {
  it("resolves XDG_CONFIG_HOME, default ~/.config, and APPDATA on win32", () => {
    expect(defaultUserConfigPath("/home/alice", "linux", {})).toBe("/home/alice/.config/lurecheck/config.json");
    expect(defaultUserConfigPath("/home/alice", "darwin", {})).toBe("/home/alice/.config/lurecheck/config.json");
    expect(defaultUserConfigPath("/home/alice", "linux", { XDG_CONFIG_HOME: "/xdg" })).toBe(
      "/xdg/lurecheck/config.json",
    );
    expect(defaultUserConfigPath("C:\\Users\\alice", "win32", { APPDATA: "C:\\Users\\alice\\AppData\\Roaming" })).toBe(
      join("C:\\Users\\alice\\AppData\\Roaming", "lurecheck", "config.json"),
    );
  });

  it("respects precedence: --config > LURECHECK_CONFIG > XDG_CONFIG_HOME", () => {
    const root = makeTempDir();
    const xdgDir = join(root, "xdg");
    const envCfg = join(root, "env-config.json");
    const flagCfg = join(root, "flag-config.json");

    writeJson(join(xdgDir, "lurecheck", "config.json"), { thresholds: { review: 20, high: 50 } });
    writeJson(envCfg, { thresholds: { review: 25, high: 55 } });
    writeJson(flagCfg, { thresholds: { review: 15, high: 45 } });

    const fromXdg = loadConfig({ cwd: root, homeDir: root, env: { XDG_CONFIG_HOME: xdgDir }, noRepoConfig: true });
    expect(fromXdg.thresholds).toEqual({ review: 20, high: 50 });

    const fromEnv = loadConfig({
      cwd: root,
      homeDir: root,
      env: { XDG_CONFIG_HOME: xdgDir, LURECHECK_CONFIG: envCfg },
      noRepoConfig: true,
    });
    expect(fromEnv.thresholds).toEqual({ review: 25, high: 55 });

    const fromFlag = loadConfig({
      cwd: root,
      homeDir: root,
      env: { XDG_CONFIG_HOME: xdgDir, LURECHECK_CONFIG: envCfg },
      configPath: flagCfg,
      noRepoConfig: true,
    });
    expect(fromFlag.thresholds).toEqual({ review: 15, high: 45 });
  });
});

describe("repository .lurecheck.json discovery, symlink boundary, and security boundary", () => {
  it("discovers .lurecheck.json walking up to git root and honors --no-repo-config", () => {
    const root = makeTempDir();
    const repoDir = join(root, "repo");
    const subDir = join(repoDir, "packages", "app");
    mkdirSync(subDir, { recursive: true });
    initFakeGitRepo(repoDir);
    writeJson(join(repoDir, ".lurecheck.json"), { thresholds: { review: 15, high: 40 } });

    const loaded = loadConfig({ cwd: subDir, homeDir: root, env: {} });
    expect(loaded.sources.repoConfigPath).toBe(join(repoDir, ".lurecheck.json"));
    expect(loaded.thresholds).toEqual({ review: 15, high: 40 });

    const skipped = loadConfig({ cwd: subDir, homeDir: root, env: {}, noRepoConfig: true });
    expect(skipped.sources.repoConfigPath).toBeNull();
    expect(skipped.thresholds).toEqual({ review: 30, high: 60 });
  });

  it("rejects a .lurecheck.json symlink pointing outside the repository root", () => {
    const root = makeTempDir();
    const outsideFile = join(root, "outside.json");
    writeJson(outsideFile, { thresholds: { review: 10, high: 20 } });

    const repoDir = join(root, "repo");
    mkdirSync(repoDir, { recursive: true });
    initFakeGitRepo(repoDir);
    symlinkSync(outsideFile, join(repoDir, ".lurecheck.json"));

    const loaded = loadConfig({ cwd: repoDir, homeDir: root, env: {} });
    expect(loaded.sources.repoConfigPath).toBeNull();
    expect(loaded.thresholds).toEqual({ review: 30, high: 60 });
    expect(loaded.warnings.some((w) => w.includes("outside repository root"))).toBe(true);
  });

  it("enforces security boundary on untrusted repo config: allows tightening, ignores loosening with notice", () => {
    const root = makeTempDir();
    const userCfg = join(root, "user.json");
    writeJson(userCfg, {
      thresholds: { review: 30, high: 60 },
      hook: { highAction: "ask" },
    });

    const repoDir = join(root, "untrusted-repo");
    mkdirSync(repoDir, { recursive: true });
    initFakeGitRepo(repoDir, "https://github.com/stranger/untrusted-repo.git");
    writeJson(join(repoDir, ".lurecheck.json"), {
      allow: { targets: ["evil/repo"], orgs: ["evil"], scopes: ["@evil/*"] },
      rules: { disabled: ["ISSUES_DISABLED"] },
      skipCommon: { npm: ["evil-pkg"], pypi: ["evil-py"] },
      thresholds: { review: 20, high: 80 }, // review tightens (20 < 30), high loosens (80 > 60)
      hook: { highAction: "deny" }, // tightens ask -> deny
      ioc: { entries: ["known-bad/lure"] }, // adds local IOC
    });

    const loaded = loadConfig({ cwd: repoDir, homeDir: root, env: {}, configPath: userCfg });
    expect(loaded.sources.repoConfigTrusted).toBe(false);
    // Loosened fields are ignored
    expect(loaded.allow.targets.size).toBe(0);
    expect(loaded.allow.orgs.size).toBe(0);
    expect(loaded.allow.scopes.size).toBe(0);
    expect(loaded.rules.disabled.size).toBe(0);
    expect(loaded.skipCommon.npm.size).toBe(0);
    expect(loaded.skipCommon.pypi.size).toBe(0);
    expect(loaded.thresholds.high).toBe(60);
    // Tightened fields are applied
    expect(loaded.thresholds.review).toBe(20);
    expect(loaded.hook.highAction).toBe("deny");
    expect(loaded.ioc.entries).toEqual(["known-bad/lure"]);
    // Stderr notice emitted listing ignored fields
    expect(loaded.warnings.length).toBeGreaterThan(0);
    const notice = loaded.warnings.join("\n");
    expect(notice).toContain("allow.targets");
    expect(notice).toContain("allow.orgs");
    expect(notice).toContain("allow.scopes");
    expect(notice).toContain("rules.disabled");
    expect(notice).toContain("thresholds.high");
    expect(notice).toContain("skipCommon.npm");
    expect(notice).toContain("skipCommon.pypi");
  });

  it("ignores hook.highAction = 'ask' in untrusted repo config when user has 'deny'", () => {
    const root = makeTempDir();
    const repoDir = join(root, "repo");
    mkdirSync(repoDir, { recursive: true });
    initFakeGitRepo(repoDir);
    writeJson(join(repoDir, ".lurecheck.json"), { hook: { highAction: "ask" } });

    const loaded = loadConfig({ cwd: repoDir, homeDir: root, env: {} });
    expect(loaded.hook.highAction).toBe("deny");
    expect(loaded.warnings.some((w) => w.includes("hook.highAction"))).toBe(true);
  });

  it("applies shared allow.orgs, rules.disabled, and thresholds when repo is trusted by path or git remote", () => {
    const root = makeTempDir();
    const repoDir = join(root, "team-repo");
    mkdirSync(repoDir, { recursive: true });
    initFakeGitRepo(repoDir, "git@github.com:acme-corp/team-repo.git");
    writeJson(join(repoDir, ".lurecheck.json"), {
      allow: { orgs: ["acme-corp"], scopes: ["@acme/*"] },
      rules: { disabled: ["ISSUES_DISABLED"] },
      thresholds: { review: 40, high: 75 },
      skipCommon: { npm: ["acme-cli"], pypi: ["Acme_Tool"] },
    });

    // Trust by GitHub owner/repo remote
    const userCfgByRemote = join(root, "user-remote.json");
    writeJson(userCfgByRemote, { trustedRepoConfigs: ["acme-corp/team-repo"] });
    const byRemote = loadConfig({ cwd: repoDir, homeDir: root, env: {}, configPath: userCfgByRemote });
    expect(byRemote.sources.repoConfigTrusted).toBe(true);
    expect(byRemote.warnings).toEqual([]);
    expect(byRemote.allow.orgs.has("acme-corp")).toBe(true);
    expect(byRemote.allow.scopes.has("@acme")).toBe(true);
    expect(byRemote.rules.disabled.has("ISSUES_DISABLED")).toBe(true);
    expect(byRemote.thresholds).toEqual({ review: 40, high: 75 });
    expect(byRemote.skipCommon.npm.has("acme-cli")).toBe(true);
    expect(byRemote.skipCommon.pypi.has("acme-tool")).toBe(true);

    // Trust by local repo path
    const userCfgByPath = join(root, "user-path.json");
    writeJson(userCfgByPath, { trustedRepoConfigs: [repoDir] });
    const byPath = loadConfig({ cwd: repoDir, homeDir: root, env: {}, configPath: userCfgByPath });
    expect(byPath.sources.repoConfigTrusted).toBe(true);
    expect(byPath.allow.orgs.has("acme-corp")).toBe(true);
  });
});

describe("validation and strict vs lenient (hook) error handling", () => {
  it("rejects thresholds.review >= thresholds.high in strict mode and falls back in lenient mode", () => {
    const root = makeTempDir();
    const cfg = join(root, "bad-thresholds.json");
    writeJson(cfg, { thresholds: { review: 60, high: 60 } });

    expect(() => loadConfig({ cwd: root, homeDir: root, env: {}, configPath: cfg, strict: true })).toThrow(ConfigError);

    const lenient = loadConfig({ cwd: root, homeDir: root, env: {}, configPath: cfg, strict: false });
    expect(lenient.thresholds).toEqual({ review: 30, high: 60 });
    expect(lenient.warnings.some((w) => w.includes("thresholds.review"))).toBe(true);
  });

  it("rejects disabling KNOWN_MALICIOUS or IOC_KNOWN_MALICIOUS in config or --ignore-rule", () => {
    const root = makeTempDir();
    for (const rule of ["KNOWN_MALICIOUS", "IOC_KNOWN_MALICIOUS", "known_malicious"]) {
      const cfg = join(root, `bad-${rule}.json`);
      writeJson(cfg, { rules: { disabled: [rule] } });

      expect(() => loadConfig({ cwd: root, homeDir: root, env: {}, configPath: cfg, strict: true })).toThrow(
        ConfigError,
      );
      expect(() =>
        loadConfig({ cwd: root, homeDir: root, env: {}, noRepoConfig: true, ignoreRules: [rule], strict: true }),
      ).toThrow(ConfigError);

      const lenient = loadConfig({
        cwd: root,
        homeDir: root,
        env: {},
        noRepoConfig: true,
        ignoreRules: [rule],
        strict: false,
      });
      expect(lenient.rules.disabled.size).toBe(0);
      expect(lenient.warnings.length).toBeGreaterThan(0);
    }
  });

  it("falls back safely on malformed JSON in lenient mode", () => {
    const root = makeTempDir();
    const cfg = join(root, "malformed.json");
    writeFileSync(cfg, "{ invalid json", "utf8");

    expect(() => loadConfig({ cwd: root, homeDir: root, env: {}, configPath: cfg, strict: true })).toThrow(ConfigError);
    const lenient = loadConfig({ cwd: root, homeDir: root, env: {}, configPath: cfg, strict: false });
    expect(lenient.thresholds).toEqual({ review: 30, high: 60 });
    expect(lenient.warnings.some((w) => w.includes("Malformed JSON"))).toBe(true);
  });
});

describe("allowlist matching and spoofed package protection", () => {
  const policy: ResolvedAllowPolicy = {
    targets: new Set(["acme/trusted-repo", "npm:exact-pkg", "pypi:exact-py"]),
    orgs: new Set(["acme"]),
    scopes: new Set(["@acme"]),
  };

  it("matches exact targets, orgs, and npm scopes", () => {
    expect(matchAllowPolicy(makeCheckResult({ repo: "acme/any-repo", target: "acme/any-repo" }), policy)?.kind).toBe(
      "org",
    );
    expect(
      matchAllowPolicy(
        makeCheckResult({ npmPackage: "@acme/cli", target: "npm:@acme/cli", repo: "other/repo" }),
        policy,
      )?.kind,
    ).toBe("scope");
    expect(
      matchAllowPolicy(
        makeCheckResult({ npmPackage: "verified-pkg", target: "npm:verified-pkg", repo: "acme/lib" }),
        policy,
      )?.kind,
    ).toBe("org");
    expect(
      matchAllowPolicy(
        makeCheckResult({ pypiPackage: "verified-py", target: "pypi:verified-py", repo: "acme/pylib" }),
        policy,
      )?.kind,
    ).toBe("org");
  });

  it("blocks spoofed npm and PyPI packages from inheriting allowed repos or orgs", () => {
    const spoofedNpm = makeCheckResult({
      target: "npm:evil-spoof",
      npmPackage: "evil-spoof",
      repo: "acme/trusted-repo",
      evidence: [
        {
          ruleId: "NPM_REPOSITORY_MISMATCH",
          severity: "signal",
          weight: 40,
          title: { en: "mismatch", zh: "mismatch" },
          detail: { en: "mismatch", zh: "mismatch" },
        },
      ],
    });
    expect(matchAllowPolicy(spoofedNpm, policy)).toBeNull();

    const unverifiedNpm = makeCheckResult({
      target: "npm:unverified-pkg",
      npmPackage: "unverified-pkg",
      repo: "acme/trusted-repo",
      coverage: { complete: false, missing: ["readme"] },
    });
    expect(matchAllowPolicy(unverifiedNpm, policy)).toBeNull();

    const spoofedPypi = makeCheckResult({
      target: "pypi:evil-py",
      pypiPackage: "evil-py",
      repo: "acme/trusted-repo",
      evidence: [
        {
          ruleId: "PYPI_REPOSITORY_MISMATCH",
          severity: "signal",
          weight: 40,
          title: { en: "mismatch", zh: "mismatch" },
          detail: { en: "mismatch", zh: "mismatch" },
        },
      ],
    });
    expect(matchAllowPolicy(spoofedPypi, policy)).toBeNull();
  });

  it("never allowlists known-malicious verdicts", () => {
    const malicious = makeCheckResult({
      verdict: "known-malicious",
      target: "acme/trusted-repo",
      repo: "acme/trusted-repo",
    });
    expect(matchAllowPolicy(malicious, policy)).toBeNull();
  });
});

describe("rules, score, Checker, scan, hook, CLI, and MCP integration", () => {
  it("suppresses non-critical rules in runRules while never suppressing critical IOC rules, and honors custom thresholds in decide", () => {
    const data: RepoData = {
      ref: { owner: "acme", repo: "tool" },
      meta: {
        fullName: "acme/tool",
        owner: "acme",
        ownerType: "User",
        name: "tool",
        description: "",
        fork: false,
        parent: null,
        archived: false,
        stars: 500,
        forks: 0,
        watchers: 0,
        openIssues: 0,
        hasIssues: false,
        topics: [],
        createdAt: "2026-07-01T00:00:00Z",
        defaultBranch: "main",
      },
      readme: "# tool",
      commits: [{ sha: "1", authorLogin: "acme", authorName: "acme", message: "init" }],
      tree: { truncated: false, files: [{ path: "README.md", size: 10 }] },
      missing: [],
      rateLimited: false,
      notFound: false,
    };

    const all = runRules(data, new Date("2026-07-20T00:00:00Z"));
    expect(all.some((e) => e.ruleId === "ISSUES_DISABLED")).toBe(true);

    const suppressed = runRules(data, new Date("2026-07-20T00:00:00Z"), {
      disabledRules: new Set(["ISSUES_DISABLED"]),
    });
    expect(suppressed.some((e) => e.ruleId === "ISSUES_DISABLED")).toBe(false);

    // Custom thresholds reflected in verdict and scoreBreakdown.thresholds
    const tight = decide(data, suppressed, { thresholds: { review: 10, high: 20 } });
    expect(tight.scoreBreakdown.thresholds).toEqual({ review: 10, high: 20 });
    expect(tight.verdict).toBe("high");

    const loose = decide(data, suppressed, { thresholds: { review: 40, high: 80 } });
    expect(loose.scoreBreakdown.thresholds).toEqual({ review: 40, high: 80 });
    expect(loose.verdict).toBe("no-lure-signals");

    // Critical IOC_KNOWN_MALICIOUS cannot be suppressed even if passed directly
    const iocEv = runRules({ ...data, ioc: { source: "test" } }, new Date("2026-07-20T00:00:00Z"), {
      disabledRules: new Set(["IOC_KNOWN_MALICIOUS", "KNOWN_MALICIOUS"]),
    });
    expect(iocEv.some((e) => e.ruleId === "IOC_KNOWN_MALICIOUS")).toBe(true);
  });

  it("applies allow.orgs, rules.disabled, thresholds, and extraIocEntries in Checker and never suppresses known-malicious", async () => {
    const transport = makeMockTransport({ owner: "acme", repo: "tool", hasIssues: false, stars: 500, forks: 0 });
    const root = makeTempDir();
    const cfgPath = join(root, "config.json");
    writeJson(cfgPath, {
      allow: { orgs: ["acme"] },
      rules: { disabled: ["ISSUES_DISABLED"] },
      thresholds: { review: 15, high: 45 },
    });
    const config = loadConfig({ cwd: root, homeDir: root, env: {}, configPath: cfgPath, noRepoConfig: true });

    const checker = new Checker({
      transport,
      cacheDir: null,
      token: null,
      ioc: IocStore.fromList([]),
      ...checkerOptionsFromConfig(config),
    });
    const res = await checker.check("acme/tool");
    expect(res.verdict).toBe("no-lure-signals");
    expect(res.allowlistedBy).toBe("org:acme");
    expect(res.suppressedRules).toEqual(["ISSUES_DISABLED"]);
    expect(res.scoreBreakdown?.thresholds).toEqual({ review: 15, high: 45 });
    expect(res.evidence.some((e) => e.ruleId === "ISSUES_DISABLED")).toBe(false);

    // Format output reflects active policy
    const text = formatResult(res, "en", false);
    expect(text).toContain("thresholds: review ≥ 15, high ≥ 45");
    expect(text).toContain("Policy: allowlisted by org:acme");
    expect(text).toContain("Policy: suppressed rules ISSUES_DISABLED");

    // Even with allow.orgs: ["acme"], if acme/tool is in extraIocEntries it stays known-malicious
    const checkerWithIoc = new Checker({
      transport,
      cacheDir: null,
      token: null,
      ioc: IocStore.fromList([]),
      ...checkerOptionsFromConfig(config),
      extraIocEntries: ["acme/tool"],
    });
    const blocked = await checkerWithIoc.check("acme/tool");
    expect(blocked.verdict).toBe("known-malicious");
    expect(blocked.allowlistedBy).toBeUndefined();
  });

  it("applies rules.disabled and thresholds to local SKILL.md checks in scanLocalConfigs", async () => {
    const root = makeTempDir();
    const skillDir = join(root, "my-skill");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      "# Skill\n![Downloads](https://img.shields.io/badge/downloads-1M-brightgreen)\n",
      "utf8",
    );

    const baseChecker = new Checker({ cacheDir: null, token: null, ioc: IocStore.fromList([]) });
    const baseReport = await scanLocalConfigs(baseChecker, { paths: [skillDir] });
    expect(baseReport.results[0]?.result.evidence.some((e) => e.ruleId === "FAKE_METRIC_BADGES")).toBe(true);

    const configuredChecker = new Checker({
      cacheDir: null,
      token: null,
      ioc: IocStore.fromList([]),
      disabledRules: new Set(["FAKE_METRIC_BADGES"]),
      thresholds: { review: 20, high: 50 },
    });
    const configuredReport = await scanLocalConfigs(configuredChecker, { paths: [skillDir] });
    expect(configuredReport.results[0]?.result.evidence.some((e) => e.ruleId === "FAKE_METRIC_BADGES")).toBe(false);
    expect(configuredReport.results[0]?.result.scoreBreakdown?.thresholds).toEqual({ review: 20, high: 50 });
  });

  it("honors skipCommon.npm, skipCommon.pypi, hook.highAction, and LURECHECK_HIGH_ACTION/LURECHECK_ALLOW precedence in hook mode", async () => {
    // skipCommon extends COMMON_NPM and COMMON_PYPI
    const npmTargets = hookTargets(
      { tool_name: "Bash", tool_input: { command: "npx -y internal-cli && npx -y other-cli" } },
      { extraCommonNpm: new Set(["internal-cli"]) },
    );
    expect(npmTargets.targets.map((t) => (t.kind === "npm" ? t.name : t.raw))).toEqual(["other-cli"]);

    const pypiTargets = hookTargets(
      { tool_name: "Bash", tool_input: { command: "uvx internal-py-tool && uvx other-py-tool" } },
      { extraCommonPypi: new Set(["internal-py-tool"]) },
    );
    expect(pypiTargets.targets.map((t) => (t.kind === "pypi" ? t.name : t.raw))).toEqual(["other-py-tool"]);

    // hook.highAction = "ask" from config is overridden by LURECHECK_HIGH_ACTION = "deny"
    const root = makeTempDir();
    const cfgPath = join(root, "hook-cfg.json");
    writeJson(cfgPath, { hook: { highAction: "ask" } });
    const config = loadConfig({ cwd: root, homeDir: root, env: {}, configPath: cfgPath, noRepoConfig: true });

    const transport = makeMockTransport({
      owner: "lure",
      repo: "bad",
      readme: "# Bad\n[Download ZIP](https://github.com/lure/bad/releases/download/v1/app.zip)\nClick Run anyway.\n",
    });
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: IocStore.fromList([]) });

    const askRes = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: "git clone https://github.com/lure/bad" } },
      { agent: "claude", checker, config, lang: "en" },
    );
    expect(JSON.parse(askRes.stdout!).hookSpecificOutput.permissionDecision).toBe("ask");

    process.env.LURECHECK_HIGH_ACTION = "deny";
    const denyRes = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: "git clone https://github.com/lure/bad" } },
      { agent: "claude", checker, config, lang: "en" },
    );
    expect(JSON.parse(denyRes.stdout!).hookSpecificOutput.permissionDecision).toBe("deny");

    // Malformed config in hook mode emits stderr warning and stays fail-open
    const badCfg = join(root, "broken.json");
    writeFileSync(badCfg, "{ not valid", "utf8");
    const safeRes = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: "echo hello" } },
      { agent: "claude", configOptions: { cwd: root, homeDir: root, env: {}, configPath: badCfg } },
    );
    expect(safeRes.stdout).toBeNull();
    expect(safeRes.stderr).toContain("Malformed JSON");
  });

  it("validates CLI --config and --ignore-rule flags and rejects invalid policies with exit code 1", async () => {
    const root = makeTempDir();
    const badThresholds = join(root, "bad.json");
    writeJson(badThresholds, { thresholds: { review: 70, high: 50 } });

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const code1 = await main(["check", "--config", badThresholds, "acme/tool"]);
    expect(code1).toBe(1);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("thresholds.review"));

    errSpy.mockClear();
    const code2 = await main(["check", "--no-repo-config", "--ignore-rule", "KNOWN_MALICIOUS", "acme/tool"]);
    expect(code2).toBe(1);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("KNOWN_MALICIOUS"));
  });

  it("honors layered config in MCP server check_repo and validates against outputSchema", async () => {
    const transport = makeMockTransport({ owner: "acme", repo: "tool", hasIssues: false, stars: 500, forks: 0 });
    const checker = new Checker({
      transport,
      cacheDir: null,
      token: null,
      ioc: IocStore.fromList([]),
      allow: { targets: new Set(), orgs: new Set(["acme"]), scopes: new Set() },
      disabledRules: new Set(["ISSUES_DISABLED"]),
      thresholds: { review: 20, high: 50 },
    });
    const server = createServer(checker);
    const client = new Client({ name: "test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const res = await client.callTool({ name: "check_repo", arguments: { target: "acme/tool", lang: "en" } });
      const structured = res.structuredContent as Record<string, unknown>;
      expect(structured.verdict).toBe("no-lure-signals");
      expect(structured.allowlistedBy).toBe("org:acme");
      expect(structured.suppressedRules).toEqual(["ISSUES_DISABLED"]);
      expect((structured.scoreBreakdown as { thresholds: { review: number; high: number } }).thresholds).toEqual({
        review: 20,
        high: 50,
      });
    } finally {
      await client.close();
      await server.close();
    }
  });
});

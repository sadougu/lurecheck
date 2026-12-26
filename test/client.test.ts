import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Checker } from "../src/check.js";
import { collectRepo, findImpersonation, parseMeta } from "../src/collect.js";
import { IocStore } from "../src/sources/ioc.js";
import { GitHubClient, resourceFor } from "../src/github/client.js";
import { BudgetError, Http, HttpStatusError, RateLimitError, type HttpResponse, type Transport } from "../src/github/http.js";
import type { CommitInfo, RepoMeta } from "../src/types.js";

function fakeTransport(): { transport: Transport; urls: string[] } {
  const urls: string[] = [];
  const transport: Transport = async (url): Promise<HttpResponse> => {
    urls.push(url);
    if (url.includes("/search/")) {
      return {
        status: 403,
        headers: { "x-ratelimit-resource": "search", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600) },
        body: '{"message":"API rate limit exceeded"}',
      };
    }
    return { status: 200, headers: { "x-ratelimit-resource": "core", "x-ratelimit-remaining": "4321" }, body: '{"ok":true}' };
  };
  return { transport, urls };
}

describe("GitHubClient rate-limit pools", () => {
  it("classifies search paths", () => {
    expect(resourceFor("/search/repositories?q=x")).toBe("search");
    expect(resourceFor("https://api.github.com/search/code?q=x")).toBe("search");
    expect(resourceFor("/repos/a/b")).toBe("core");
  });

  it("a search rate limit does not block core calls or overwrite the core quota", async () => {
    const { transport } = fakeTransport();
    const gh = new GitHubClient({ transport, cacheDir: null, token: null });
    expect(await gh.json("/repos/a/b")).toEqual({ ok: true });
    await expect(gh.get("/search/repositories?q=x")).rejects.toBeInstanceOf(RateLimitError);
    expect(gh.rateLimited).toBe(false);
    expect(gh.remaining).toBe(4321);
    expect(await gh.json("/repos/c/d")).toEqual({ ok: true });
    // Further searches fail fast without another request.
    await expect(gh.get("/search/repositories?q=y")).rejects.toBeInstanceOf(RateLimitError);
  });

  it("isolates per-check call budgets across concurrent forCheck views while sharing rate-limit state", async () => {
    const { transport } = fakeTransport();
    const gh = new GitHubClient({ transport, cacheDir: null, token: null, budget: 3 });
    const a = gh.forCheck();
    const b = gh.forCheck();
    await Promise.all([
      Promise.all([a.json("/repos/a/1"), a.json("/repos/a/2"), a.json("/repos/a/3")]),
      Promise.all([b.json("/repos/b/1"), b.json("/repos/b/2"), b.json("/repos/b/3")]),
    ]);
    expect(a.calls).toBe(3);
    expect(b.calls).toBe(3);
    expect(gh.remaining).toBe(4321);
  });

  it("falls back to unauthenticated requests when a token returns 401 instead of returning null", async () => {
    const seenAuth: boolean[] = [];
    const transport: Transport = async (_url, headers): Promise<HttpResponse> => {
      const authed = Boolean(headers.Authorization);
      seenAuth.push(authed);
      if (authed) {
        return { status: 401, headers: {}, body: '{"message":"Bad credentials"}' };
      }
      return { status: 200, headers: {}, body: '{"full_name":"a/b"}' };
    };
    const gh = new GitHubClient({ transport, cacheDir: null, token: "expired_tok" });
    expect(await gh.json("/repos/a/b")).toEqual({ full_name: "a/b" });
    // Second call skips the invalidated token immediately.
    expect(await gh.json("/repos/c/d")).toEqual({ full_name: "a/b" });
    expect(seenAuth).toEqual([true, false, false]);
  });

  it("throws on unauthenticated 401 instead of misreporting not-found", async () => {
    const transport: Transport = async (): Promise<HttpResponse> => ({
      status: 401,
      headers: {},
      body: '{"message":"Requires authentication"}',
    });
    const gh = new GitHubClient({ transport, cacheDir: null, token: null });
    await expect(gh.get("/repos/a/b")).rejects.toThrow(/401/);
  });

  it("does not infinitely recurse on search 429 with waitOnSearchLimit", async () => {
    vi.useFakeTimers();
    try {
      let count = 0;
      const transport: Transport = async (): Promise<HttpResponse> => {
        count++;
        return {
          status: 429,
          headers: { "x-ratelimit-resource": "search", "retry-after": "1" },
          body: '{"message":"You have exceeded a secondary rate limit"}',
        };
      };
      const gh = new GitHubClient({ transport, cacheDir: null, token: null, waitOnSearchLimit: true });
      const pending = expect(gh.get("/search/repositories?q=x")).rejects.toBeInstanceOf(RateLimitError);
      await vi.advanceTimersByTimeAsync(5000);
      await pending;
      // Retries at most once instead of looping until the budget runs out.
      expect(count).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("findImpersonation for organization-owned originals", () => {
  it("requests application/vnd.github.sha for direct author-repo commit existence checks", async () => {
    const commitAccepts: string[] = [];
    const transport: Transport = async (url, headers): Promise<HttpResponse> => {
      if (url.endsWith("/repos/alice/cool-tool")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ full_name: "alice/cool-tool", stargazers_count: 500, owner: { login: "alice" } }),
        };
      }
      if (url.endsWith("/repos/alice/cool-tool/commits/deadbeef1234")) {
        commitAccepts.push(headers.Accept ?? "");
        return { status: 200, headers: { "content-type": "application/vnd.github.sha; charset=utf-8" }, body: "deadbeef1234" };
      }
      return { status: 404, headers: {}, body: "{}" };
    };
    const gh = new GitHubClient({ transport, cacheDir: null, token: null });
    const meta: RepoMeta = {
      fullName: "faker/cool-tool",
      owner: "faker",
      ownerType: "User",
      name: "cool-tool",
      description: "",
      fork: false,
      parent: null,
      archived: false,
      stars: 2,
      forks: 0,
      watchers: 0,
      openIssues: 0,
      hasIssues: false,
      topics: [],
      createdAt: "2026-11-01T00:00:00Z",
      defaultBranch: "main",
    };
    const commits: CommitInfo[] = [
      { sha: "1111", authorLogin: "faker", authorName: "faker", message: "Update README.md" },
      { sha: "deadbeef1234", authorLogin: "alice", authorName: "Alice", message: "feat: real commit" },
    ];
    const imp = await findImpersonation(gh, meta, commits);
    expect(imp).toMatchObject({
      original: "alice/cool-tool",
      method: "copied-history",
      copiedSha: "deadbeef1234",
    });
    expect(commitAccepts).toEqual(["application/vnd.github.sha"]);
  });

  it("upgrades same-name match to copied-history when a foreign commit exists in the org repo", async () => {
    const commitAccepts: string[] = [];
    const transport: Transport = async (url, headers): Promise<HttpResponse> => {
      if (url.endsWith("/repos/alice/github-mcp-server")) {
        return { status: 404, headers: {}, body: '{"message":"Not Found"}' };
      }
      if (url.includes("/search/repositories?")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            items: [{ name: "github-mcp-server", full_name: "github/github-mcp-server", stargazers_count: 34000, owner: { login: "github" } }],
          }),
        };
      }
      if (url.endsWith("/repos/github/github-mcp-server/commits/deadbeef1234")) {
        commitAccepts.push(headers.Accept ?? "");
        return { status: 200, headers: { "content-type": "application/vnd.github.sha; charset=utf-8" }, body: "deadbeef1234" };
      }
      return { status: 404, headers: {}, body: "{}" };
    };
    const gh = new GitHubClient({ transport, cacheDir: null, token: null });
    const meta: RepoMeta = {
      fullName: "faker/github-mcp-server",
      owner: "faker",
      ownerType: "User",
      name: "github-mcp-server",
      description: "",
      fork: false,
      parent: null,
      archived: false,
      stars: 2,
      forks: 0,
      watchers: 0,
      openIssues: 0,
      hasIssues: false,
      topics: [],
      createdAt: "2026-11-01T00:00:00Z",
      defaultBranch: "main",
    };
    const commits: CommitInfo[] = [
      { sha: "1111", authorLogin: "faker", authorName: "faker", message: "Update README.md" },
      { sha: "deadbeef1234", authorLogin: "alice", authorName: "Alice", message: "feat: real commit" },
    ];
    const imp = await findImpersonation(gh, meta, commits);
    expect(imp).toMatchObject({
      original: "github/github-mcp-server",
      method: "copied-history",
      copiedSha: "deadbeef1234",
    });
    expect(commitAccepts).toEqual(["application/vnd.github.sha"]);
  });

  it("still finds copied history behind dozens of README bumps", async () => {
    const bumps = Array.from({ length: 90 }, (_, i) => ({ sha: `bump${i}`, author: { login: "faker" }, commit: { message: "Update README.md" } }));
    const copied = Array.from({ length: 50 }, (_, i) => ({ sha: `real${i}`, author: { login: "alice" }, commit: { message: "feat: real work" } }));
    const ok = (body: unknown): HttpResponse => ({ status: 200, headers: {}, body: typeof body === "string" ? body : JSON.stringify(body) });
    const transport: Transport = async (url): Promise<HttpResponse> => {
      const page = url.match(/\/repos\/faker\/cool-tool\/commits\?per_page=(\d+)$/);
      if (page) return ok([...bumps, ...copied].slice(0, Number(page[1])));
      if (url.endsWith("/repos/faker/cool-tool")) {
        return ok({ full_name: "faker/cool-tool", owner: { login: "faker", type: "User" }, name: "cool-tool", stargazers_count: 3, default_branch: "main", created_at: "2026-11-01T00:00:00Z" });
      }
      if (url.endsWith("/repos/alice/cool-tool")) return ok({ full_name: "alice/cool-tool", owner: { login: "alice" }, stargazers_count: 9_000 });
      if (url.endsWith("/repos/alice/cool-tool/commits/real0")) return ok("real0");
      return { status: 404, headers: {}, body: "{}" };
    };
    const d = await collectRepo(
      { owner: "faker", repo: "cool-tool" },
      { gh: new GitHubClient({ transport, cacheDir: null, token: null }), ioc: null, skipRegistry: true, now: new Date("2026-11-18T00:00:00Z") },
    );
    expect(d.impersonation).toMatchObject({ original: "alice/cool-tool", method: "copied-history", copiedSha: "real0" });
  });

  it("still runs the same-name search when the commit author's repo is blocked or taken down", async () => {
    for (const status of [403, 451]) {
      const transport: Transport = async (url): Promise<HttpResponse> => {
        if (url.endsWith("/repos/alice/cool-tool")) return { status, headers: {}, body: '{"message":"Repository access blocked"}' };
        if (url.includes("/search/repositories")) {
          return { status: 200, headers: {}, body: JSON.stringify({ items: [{ name: "cool-tool", full_name: "acme/cool-tool", stargazers_count: 9_000, owner: { login: "acme" } }] }) };
        }
        return { status: 404, headers: {}, body: "{}" };
      };
      const meta = parseMeta({ full_name: "faker/cool-tool", owner: { login: "faker" }, name: "cool-tool", stargazers_count: 3 });
      const commits: CommitInfo[] = [{ sha: "deadbeef", authorLogin: "alice", authorName: "Alice", message: "feat: x" }];
      const imp = await findImpersonation(new GitHubClient({ transport, cacheDir: null, token: null }), meta, commits);
      expect(imp).toMatchObject({ original: "acme/cool-tool", method: "same-name" });
    }
  });

  it("skips impersonation probes for giant repositories (>= 50k stars)", async () => {
    const { transport, urls } = fakeTransport();
    const gh = new GitHubClient({ transport, cacheDir: null, token: null });
    const meta: RepoMeta = {
      fullName: "microsoft/vscode",
      owner: "microsoft",
      ownerType: "Organization",
      name: "vscode",
      description: "",
      fork: false,
      parent: null,
      archived: false,
      stars: 170_000,
      forks: 30_000,
      watchers: 3_000,
      openIssues: 5_000,
      hasIssues: true,
      topics: [],
      createdAt: "2015-09-03T00:00:00Z",
      defaultBranch: "main",
    };
    const commits: CommitInfo[] = [
      { sha: "deadbeef", authorLogin: "alice", authorName: "Alice", message: "fix" },
    ];
    expect(await findImpersonation(gh, meta, commits)).toBeNull();
    expect(urls).toEqual([]);
  });
});

describe("collectRepo API call efficiency & canonical IOC matching", () => {
  function repoTransport(metaOverrides: Record<string, unknown>) {
    const urls: string[] = [];
    const transport: Transport = async (url): Promise<HttpResponse> => {
      urls.push(url);
      if (url.endsWith("/repos/old-org/app") || url.endsWith("/repos/canonical-org/app")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            full_name: "canonical-org/app",
            owner: { login: "canonical-org", type: "User" },
            name: "app",
            description: "demo",
            fork: false,
            archived: false,
            stargazers_count: 20,
            forks_count: 1,
            subscribers_count: 1,
            open_issues_count: 0,
            has_issues: true,
            topics: [],
            language: "TypeScript",
            created_at: "2026-11-01T00:00:00Z",
            pushed_at: "2026-11-10T00:00:00Z",
            default_branch: "main",
            size: 10,
            ...metaOverrides,
          }),
        };
      }
      if (url.includes("/readme")) return { status: 200, headers: {}, body: "# app" };
      if (url.includes("/commits")) return { status: 200, headers: {}, body: "[]" };
      if (url.includes("/git/trees/")) return { status: 200, headers: {}, body: '{"truncated":false,"tree":[]}' };
      if (url.includes("/releases")) return { status: 200, headers: {}, body: "[]" };
      if (url.includes("/stargazers/history")) return { status: 200, headers: {}, body: "[]" };
      if (url.includes("/users/")) return { status: 200, headers: {}, body: '{"login":"canonical-org","type":"User","created_at":"2020-01-01T00:00:00Z","followers":5,"public_repos":5}' };
      if (url.includes("/search/repositories")) return { status: 200, headers: {}, body: '{"items":[]}' };
      return { status: 404, headers: {}, body: "{}" };
    };
    return { transport, urls };
  }

  it("skips stargazers/history for repos with < 100 stars or older than 203 days, but fetches it for recent >= 100-star repos", async () => {
    const now = new Date("2026-11-18T00:00:00Z");

    const lowStars = repoTransport({ stargazers_count: 50, created_at: "2026-11-01T00:00:00Z" });
    const d1 = await collectRepo({ owner: "canonical-org", repo: "app" }, { gh: new GitHubClient({ transport: lowStars.transport, cacheDir: null, token: null }), ioc: null, skipRegistry: true, now });
    expect(d1.missing).toEqual([]);
    expect(lowStars.urls.some((u) => u.includes("/stargazers/history"))).toBe(false);

    const oldRepo = repoTransport({ stargazers_count: 5000, created_at: "2024-01-01T00:00:00Z" });
    const d2 = await collectRepo({ owner: "canonical-org", repo: "app" }, { gh: new GitHubClient({ transport: oldRepo.transport, cacheDir: null, token: null }), ioc: null, skipRegistry: true, now });
    expect(d2.missing).toEqual([]);
    expect(oldRepo.urls.some((u) => u.includes("/stargazers/history"))).toBe(false);

    const recentBurst = repoTransport({ stargazers_count: 500, created_at: "2026-10-15T00:00:00Z" });
    const d3 = await collectRepo({ owner: "canonical-org", repo: "app" }, { gh: new GitHubClient({ transport: recentBurst.transport, cacheDir: null, token: null }), ioc: null, skipRegistry: true, now });
    expect(d3.missing).toEqual([]);
    expect(d3.starHistoryComplete).toBe(true);
    expect(recentBurst.urls.some((u) => u.includes("/stargazers/history"))).toBe(true);

    // Exact thresholds: stars === 100 vs 99, age === 203 days (2026-04-29) vs 204 days (2026-04-28).
    const atMinStars = repoTransport({ stargazers_count: 100, created_at: "2026-10-15T00:00:00Z" });
    await collectRepo({ owner: "canonical-org", repo: "app" }, { gh: new GitHubClient({ transport: atMinStars.transport, cacheDir: null, token: null }), ioc: null, skipRegistry: true, now });
    expect(atMinStars.urls.some((u) => u.includes("/stargazers/history"))).toBe(true);

    const belowMinStars = repoTransport({ stargazers_count: 99, created_at: "2026-10-15T00:00:00Z" });
    await collectRepo({ owner: "canonical-org", repo: "app" }, { gh: new GitHubClient({ transport: belowMinStars.transport, cacheDir: null, token: null }), ioc: null, skipRegistry: true, now });
    expect(belowMinStars.urls.some((u) => u.includes("/stargazers/history"))).toBe(false);

    const atMaxAge = repoTransport({ stargazers_count: 500, created_at: "2026-04-29T00:00:00Z" });
    await collectRepo({ owner: "canonical-org", repo: "app" }, { gh: new GitHubClient({ transport: atMaxAge.transport, cacheDir: null, token: null }), ioc: null, skipRegistry: true, now });
    expect(atMaxAge.urls.some((u) => u.includes("/stargazers/history"))).toBe(true);

    const overMaxAge = repoTransport({ stargazers_count: 500, created_at: "2026-04-28T00:00:00Z" });
    await collectRepo({ owner: "canonical-org", repo: "app" }, { gh: new GitHubClient({ transport: overMaxAge.transport, cacheDir: null, token: null }), ioc: null, skipRegistry: true, now });
    expect(overMaxAge.urls.some((u) => u.includes("/stargazers/history"))).toBe(false);
  });

  it("checks the IOC store against the canonical repo name after a GitHub redirect", async () => {
    const { transport, urls } = repoTransport({ full_name: "canonical-org/app", owner: { login: "canonical-org", type: "User" }, name: "app" });
    const ioc = IocStore.fromList(["canonical-org/app"], "test-feed");
    const d = await collectRepo(
      { owner: "old-org", repo: "app" },
      { gh: new GitHubClient({ transport, cacheDir: null, token: null }), ioc, skipRegistry: true, now: new Date("2026-11-18T00:00:00Z") },
    );
    expect(d.ioc).toEqual({ source: "test-feed" });
    expect(urls).toContain("https://api.github.com/repos/canonical-org/app/commits?per_page=100");
  });
});

describe("Http disk cache", () => {
  it("separates authenticated and anonymous cache entries and honors ttlMs=0", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-http-"));
    const prevTtl = process.env.LURECHECK_CACHE_TTL_MS;
    try {
      let calls = 0;
      const transport: Transport = async (_url, headers): Promise<HttpResponse> => {
        calls++;
        if (headers.Authorization) return { status: 200, headers: {}, body: '{"private":true}' };
        return { status: 404, headers: {}, body: '{"message":"Not Found"}' };
      };
      const http = new Http({ transport, cacheDir: dir });
      const r1 = await http.get("https://api.github.com/repos/org/priv", { Accept: "application/json" }, 60_000);
      expect(r1.response.status).toBe(404);
      // Authenticated request must NOT receive the cached anonymous 404.
      const r2 = await http.get("https://api.github.com/repos/org/priv", { Accept: "application/json", Authorization: "Bearer tok" }, 60_000);
      expect(r2.response.status).toBe(200);
      expect(r2.fromNetwork).toBe(true);
      // Even with LURECHECK_CACHE_TTL_MS set, ttlMs=0 forces revalidation.
      process.env.LURECHECK_CACHE_TTL_MS = "99999999";
      const r3 = await http.get("https://api.github.com/repos/org/priv", { Accept: "application/json", Authorization: "Bearer tok" }, 0);
      expect(r3.fromNetwork).toBe(true);
      expect(calls).toBe(3);
    } finally {
      if (prevTtl === undefined) delete process.env.LURECHECK_CACHE_TTL_MS;
      else process.env.LURECHECK_CACHE_TTL_MS = prevTtl;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces bounded stale-if-error fallback and keeps ttlMs=0 strict (update-ioc)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-stale-http-"));
    try {
      const okTransport: Transport = async () => ({ status: 200, headers: {}, body: "malicious/repo\n" });
      const httpWarm = new Http({ transport: okTransport, cacheDir: dir, maxStaleMs: 60 * 60 * 1000 });
      const r1 = await httpWarm.get("https://example.com/ioc.csv", { Accept: "text/plain" }, 1000);
      expect(r1.fromNetwork).toBe(true);
      expect(r1.stale).toBe(false);

      // Age cache file by 30 minutes (stale past 1s TTL, within 1h maxStaleMs).
      const httpDir = join(dir, "http");
      const files = readdirSync(httpDir);
      expect(files).toHaveLength(1);
      const cacheFile = join(httpDir, files[0]!);
      const entry = JSON.parse(readFileSync(cacheFile, "utf8")) as { fetchedAt: number };
      const thirtyMinAgo = Date.now() - 30 * 60 * 1000;
      entry.fetchedAt = thirtyMinAgo;
      writeFileSync(cacheFile, JSON.stringify(entry));

      const downTransport: Transport = async () => {
        throw new TypeError("fetch failed");
      };
      const httpDown = new Http({ transport: downTransport, cacheDir: dir, maxStaleMs: 60 * 60 * 1000 });

      // With ttlMs > 0, bounded stale cache is returned with original fetchedAt.
      const rStale = await httpDown.get("https://example.com/ioc.csv", { Accept: "text/plain" }, 1000);
      expect(rStale.fromNetwork).toBe(false);
      expect(rStale.stale).toBe(true);
      expect(rStale.fetchedAt).toBe(thirtyMinAgo);
      expect(rStale.response.body).toBe("malicious/repo\n");

      // With ttlMs === 0 (like update-ioc), stale fallback is strictly disabled!
      await expect(httpDown.get("https://example.com/ioc.csv", { Accept: "text/plain" }, 0)).rejects.toThrow("fetch failed");

      // If stale entry exceeds maxStaleMs, do NOT serve stale cache.
      entry.fetchedAt = Date.now() - 2 * 60 * 60 * 1000;
      writeFileSync(cacheFile, JSON.stringify(entry));
      await expect(httpDown.get("https://example.com/ioc.csv", { Accept: "text/plain" }, 1000)).rejects.toThrow("fetch failed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks fresh disk cache before rate-limit and budget gates in GitHubClient.get", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-gh-cache-"));
    try {
      let calls = 0;
      const transport: Transport = async (url): Promise<HttpResponse> => {
        calls++;
        if (url.endsWith("/repos/a/cached")) {
          return { status: 200, headers: {}, body: '{"full_name":"a/cached"}' };
        }
        return {
          status: 403,
          headers: { "x-ratelimit-resource": "core", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600) },
          body: '{"message":"API rate limit exceeded"}',
        };
      };
      const gh = new GitHubClient({ transport, cacheDir: dir, token: null, budget: 2 });
      expect(await gh.json("/repos/a/cached")).toEqual({ full_name: "a/cached" });
      await expect(gh.get("/repos/a/uncached")).rejects.toBeInstanceOf(RateLimitError);
      expect(gh.rateLimited).toBe(true);
      expect(calls).toBe(2);

      // Fresh cache hit succeeds with zero network calls even when rateLimited AND budget is 0.
      const view = gh.forCheck(0);
      expect(await view.json("/repos/a/cached")).toEqual({ full_name: "a/cached" });
      expect(view.calls).toBe(0);
      expect(calls).toBe(2);

      // Uncached endpoint with budget 0 throws BudgetError when not rate-limited.
      const ghBudget = new GitHubClient({ transport, cacheDir: dir, token: null, budget: 0 });
      await expect(ghBudget.get("/repos/a/other")).rejects.toBeInstanceOf(BudgetError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves HTTP 403 forbidden, 451 legal-unavailable, 5xx server-error, and timeout causes", async () => {
    const statusTransport = (status: number): Transport => async () => ({ status, headers: {}, body: "{}" });
    const gh403 = new GitHubClient({ transport: statusTransport(403), cacheDir: null, token: null });
    await expect(gh403.get("/repos/a/b")).rejects.toMatchObject({ status: 403, reason: "forbidden" });
    await expect(gh403.get("/repos/a/b")).rejects.toBeInstanceOf(HttpStatusError);

    const gh451 = new GitHubClient({ transport: statusTransport(451), cacheDir: null, token: null });
    await expect(gh451.get("/repos/a/b")).rejects.toMatchObject({ status: 451, reason: "legal-unavailable" });

    const gh503 = new GitHubClient({ transport: statusTransport(503), cacheDir: null, token: null });
    await expect(gh503.get("/repos/a/b")).rejects.toMatchObject({ status: 503, reason: "server-error" });

    const timeoutTransport: Transport = async () => {
      const err = new Error("The operation was aborted due to timeout");
      err.name = "TimeoutError";
      throw err;
    };
    const d = await collectRepo(
      { owner: "a", repo: "b" },
      { gh: new GitHubClient({ transport: timeoutTransport, cacheDir: null, token: null }), ioc: null, skipRegistry: true },
    );
    expect(d.notFound).toBe(false);
    expect(d.failures).toEqual([{ collector: "meta", reason: "timeout" }]);
  });
});

describe("concurrent stage overlap in Checker.check and collectRepo", () => {
  const sleep = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason ?? new Error("aborted"));
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason ?? new Error("aborted"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });

  it("overlaps IOC loading with lookupNpm, overlaps lookupMcpRegistry with repo fetches, and starts findImpersonation right after commits settle", async () => {
    const timeline: Record<string, { start: number; end: number }> = {};
    const t0 = performance.now();
    const record = async <T>(key: string, delayMs: number, signal: AbortSignal | undefined, value: T): Promise<T> => {
      const start = performance.now() - t0;
      await sleep(delayMs, signal);
      const end = performance.now() - t0;
      timeline[key] = { start, end };
      return value;
    };

    const transport: Transport = async (url, _headers, signal): Promise<HttpResponse> => {
      if (url.includes("registry.npmjs.org/github-mcp-server")) {
        return record("npm", 50, signal, {
          status: 200,
          headers: {},
          body: JSON.stringify({
            "dist-tags": { latest: "1.0.0" },
            versions: {
              "1.0.0": {
                repository: { url: "https://github.com/github/github-mcp-server.git" },
              },
            },
          }),
        });
      }
      if (url.includes("raw.githubusercontent.com/island-io/")) {
        return record("ioc", 50, signal, {
          status: 200,
          headers: {},
          body: "repository,zip_sha256\n",
        });
      }
      if (url.endsWith("/repos/github/github-mcp-server")) {
        return record("meta", 50, signal, {
          status: 200,
          headers: {},
          body: JSON.stringify({
            full_name: "github/github-mcp-server",
            owner: { login: "github", type: "Organization" },
            name: "github-mcp-server",
            description: "GitHub official MCP server",
            fork: false,
            archived: false,
            stargazers_count: 34_000,
            forks_count: 2_000,
            subscribers_count: 200,
            open_issues_count: 50,
            has_issues: true,
            topics: ["mcp"],
            language: "Go",
            created_at: "2024-01-01T00:00:00Z",
            pushed_at: "2026-11-10T00:00:00Z",
            default_branch: "main",
            size: 1000,
          }),
        });
      }
      if (url.endsWith("/repos/github/github-mcp-server/commits?per_page=100")) {
        return record("commits", 20, signal, {
          status: 200,
          headers: {},
          body: JSON.stringify([
            {
              sha: "abc123",
              author: { login: "alice" },
              committer: { login: "alice" },
              commit: { author: { name: "Alice", date: "2026-11-01T00:00:00Z" }, message: "feat: server" },
            },
          ]),
        });
      }
      if (url.endsWith("/repos/github/github-mcp-server/readme")) {
        // Deliberately slower than commits so we can verify impersonation starts before readme settles.
        return record("readme", 110, signal, { status: 200, headers: {}, body: "# GitHub MCP Server\nRun `npx github-mcp-server`" });
      }
      if (url.includes("/git/trees/")) {
        return record("tree", 50, signal, { status: 200, headers: {}, body: '{"truncated":false,"tree":[{"path":"go.mod","type":"blob","size":100}]}' });
      }
      if (url.includes("/releases?")) {
        return record("releases", 50, signal, { status: 200, headers: {}, body: "[]" });
      }
      if (url.endsWith("/orgs/github")) {
        return record("owner", 50, signal, {
          status: 200,
          headers: {},
          body: JSON.stringify({ login: "github", type: "Organization", created_at: "2008-05-11T00:00:00Z", followers: 10000, public_repos: 500, is_verified: true }),
        });
      }
      if (url.includes("registry.modelcontextprotocol.io")) {
        return record("mcpRegistry", 50, signal, {
          status: 200,
          headers: {},
          body: JSON.stringify({
            servers: [{ server: { name: "com.github/github-mcp-server", repository: { url: "https://github.com/github/github-mcp-server" } } }],
          }),
        });
      }
      if (url.endsWith("/repos/alice/github-mcp-server")) {
        return record("impersonation", 40, signal, { status: 404, headers: {}, body: '{"message":"Not Found"}' });
      }
      return { status: 404, headers: {}, body: "{}" };
    };

    const checker = new Checker({ transport, cacheDir: null, token: null, now: () => new Date("2026-11-18T00:00:00Z") });
    const res = await checker.check("npm:github-mcp-server");

    expect(res.verdict).toBe("no-lure-signals");
    expect(res.coverage.complete).toBe(true);
    expect(res.trust.map((t) => t.ruleId)).toContain("OFFICIAL_MCP_REGISTRY");

    // 1. IOC loading overlaps with lookupNpm.
    expect(timeline.ioc!.start).toBeLessThan(timeline.npm!.end);
    // 2. MCP registry lookup overlaps with repo data fetches (starts before readme and impersonation finish).
    expect(timeline.mcpRegistry!.start).toBeLessThan(timeline.readme!.end);
    expect(timeline.mcpRegistry!.start).toBeLessThan(timeline.impersonation!.end);
    // 3. findImpersonation starts right after commits settles, without waiting for slow readme.
    expect(timeline.impersonation!.start).toBeGreaterThanOrEqual(timeline.commits!.end - 1);
    expect(timeline.impersonation!.start).toBeLessThan(timeline.readme!.end);
  });

  it("applies async IOC promises to canonical redirects and early-return notFound/meta-error paths", async () => {
    const delayedIoc = new Promise<IocStore>((resolve) => {
      setTimeout(() => resolve(IocStore.fromList(["canonical-org/app", "deleted-org/lure"], "async-feed")), 25);
    });

    const notFoundTransport: Transport = async (): Promise<HttpResponse> => ({
      status: 404,
      headers: {},
      body: '{"message":"Not Found"}',
    });
    const dNotFound = await collectRepo(
      { owner: "deleted-org", repo: "lure" },
      { gh: new GitHubClient({ transport: notFoundTransport, cacheDir: null, token: null }), ioc: delayedIoc, skipRegistry: true },
    );
    expect(dNotFound.notFound).toBe(true);
    expect(dNotFound.ioc).toEqual({ source: "async-feed" });

    const errorTransport: Transport = async (): Promise<HttpResponse> => ({
      status: 500,
      headers: {},
      body: '{"message":"boom"}',
    });
    const dMetaErr = await collectRepo(
      { owner: "deleted-org", repo: "lure" },
      { gh: new GitHubClient({ transport: errorTransport, cacheDir: null, token: null }), ioc: delayedIoc, skipRegistry: true },
    );
    expect(dMetaErr.missing).toContain("meta");
    expect(dMetaErr.ioc).toEqual({ source: "async-feed" });
  });

  it("aborts overlapped IOC and repo requests cleanly without unhandled rejections", async () => {
    let abortedCount = 0;
    const transport: Transport = (_url, _headers, signal) =>
      new Promise<HttpResponse>((_resolve, reject) => {
        if (signal?.aborted) {
          abortedCount++;
          reject(new Error("aborted"));
          return;
        }
        signal?.addEventListener("abort", () => {
          abortedCount++;
          reject(new Error("aborted"));
        });
      });

    const ac = new AbortController();
    const checker = new Checker({ transport, cacheDir: null, token: null });
    const pending = checker.check("npm:github-mcp-server", { signal: ac.signal });
    setTimeout(() => ac.abort(), 15);
    const res = await pending;
    expect(res.verdict).toBe("error");
    expect(abortedCount).toBeGreaterThanOrEqual(2); // both npm and IOC in-flight requests aborted
  });
});

describe("Http single-flight coalescing, memory LRU cache, and async disk I/O", () => {
  it("coalesces three concurrent cold Http.get calls into one transport call and marks joined callers fromNetwork=false", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-coalesce-"));
    try {
      let transportCalls = 0;
      let release!: (res: HttpResponse) => void;
      const transport: Transport = () => {
        transportCalls++;
        return new Promise<HttpResponse>((resolve) => {
          release = resolve;
        });
      };

      const http = new Http({ transport, cacheDir: dir });
      const url = "https://api.github.com/repos/thedotmack/claude-mem";
      const p1 = http.get(url, { Accept: "application/vnd.github+json" }, 60_000);
      const p2 = http.get(url, { Accept: "application/vnd.github+json" }, 60_000);
      const p3 = http.get(url, { Accept: "application/vnd.github+json" }, 60_000);

      // Allow async disk cache misses to settle and reach transport.
      await new Promise((r) => setTimeout(r, 15));
      expect(transportCalls).toBe(1);

      release({ status: 200, headers: { etag: '"v1"' }, body: '{"full_name":"thedotmack/claude-mem"}' });
      const [r1, r2, r3] = await Promise.all([p1, p2, p3]);

      expect(transportCalls).toBe(1);
      expect(r1.response.body).toBe('{"full_name":"thedotmack/claude-mem"}');
      expect(r2.response.body).toBe(r1.response.body);
      expect(r3.response.body).toBe(r1.response.body);
      expect([r1.fromNetwork, r2.fromNetwork, r3.fromNetwork].filter(Boolean)).toHaveLength(1);
      expect([r1.fromNetwork, r2.fromNetwork, r3.fromNetwork].filter((v) => !v)).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("issues 6 upstream HTTP calls instead of 18 on three concurrent cold Checker checks of the same repo", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-concurrent-check-"));
    try {
      const urls: string[] = [];
      const transport: Transport = async (url): Promise<HttpResponse> => {
        urls.push(url);
        await new Promise((r) => setTimeout(r, 15));
        if (url.endsWith("/repos/thedotmack/claude-mem")) {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              full_name: "thedotmack/claude-mem",
              owner: { login: "thedotmack", type: "User" },
              name: "claude-mem",
              description: "memory plugin",
              fork: false,
              archived: false,
              stargazers_count: 55_000,
              forks_count: 2,
              subscribers_count: 2,
              open_issues_count: 0,
              has_issues: true,
              topics: [],
              language: "TypeScript",
              created_at: "2025-01-01T00:00:00Z",
              pushed_at: "2026-11-10T00:00:00Z",
              default_branch: "main",
              size: 100,
            }),
          };
        }
        if (url.endsWith("/repos/thedotmack/claude-mem/readme")) return { status: 200, headers: {}, body: "# claude-mem" };
        if (url.includes("/commits")) return { status: 200, headers: {}, body: "[]" };
        if (url.includes("/git/trees/")) return { status: 200, headers: {}, body: '{"truncated":false,"tree":[]}' };
        if (url.includes("/releases")) return { status: 200, headers: {}, body: "[]" };
        if (url.endsWith("/users/thedotmack")) {
          return {
            status: 200,
            headers: {},
            body: '{"login":"thedotmack","type":"User","created_at":"2020-01-01T00:00:00Z","followers":10,"public_repos":5}',
          };
        }
        return { status: 404, headers: {}, body: "{}" };
      };

      const checker = new Checker({
        transport,
        cacheDir: dir,
        token: null,
        ioc: null,
        skipRegistry: true,
        now: () => new Date("2026-11-18T00:00:00Z"),
      });

      const results = await Promise.all([
        checker.check("thedotmack/claude-mem"),
        checker.check("thedotmack/claude-mem"),
        checker.check("thedotmack/claude-mem"),
      ]);

      expect(results.every((r) => r.verdict === "no-lure-signals")).toBe(true);
      expect(urls).toHaveLength(6);

      // Remove disk cache files and verify a subsequent warm check serves purely from memory with 0 network calls.
      rmSync(join(dir, "http"), { recursive: true, force: true });
      const warmRes = await checker.check("thedotmack/claude-mem");
      expect(warmRes.verdict).toBe("no-lure-signals");
      expect(urls).toHaveLength(6);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not coalesce concurrent authenticated and anonymous requests or share cache entries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-auth-coalesce-"));
    try {
      let calls = 0;
      const transport: Transport = async (_url, headers): Promise<HttpResponse> => {
        calls++;
        await new Promise((r) => setTimeout(r, 15));
        if (headers.Authorization) {
          return { status: 200, headers: {}, body: '{"scope":"authed"}' };
        }
        return { status: 200, headers: {}, body: '{"scope":"anon"}' };
      };

      const http = new Http({ transport, cacheDir: dir });
      const url = "https://api.github.com/repos/org/dual";
      const [anon, auth] = await Promise.all([
        http.get(url, { Accept: "application/json" }, 60_000),
        http.get(url, { Accept: "application/json", Authorization: "Bearer secret" }, 60_000),
      ]);

      expect(calls).toBe(2);
      expect(anon.response.body).toBe('{"scope":"anon"}');
      expect(auth.response.body).toBe('{"scope":"authed"}');

      // Warm memory hits stay isolated by auth state.
      const anonWarm = await http.get(url, { Accept: "application/json" }, 60_000);
      const authWarm = await http.get(url, { Accept: "application/json", Authorization: "Bearer secret" }, 60_000);
      expect(calls).toBe(2);
      expect(anonWarm.response.body).toBe('{"scope":"anon"}');
      expect(authWarm.response.body).toBe('{"scope":"authed"}');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("isolates ttlMs=0 forced revalidation from concurrent ttlMs>0 callers and memory cache", async () => {
    let calls = 0;
    const transport: Transport = async (): Promise<HttpResponse> => {
      const id = ++calls;
      await new Promise((r) => setTimeout(r, 15));
      return { status: 200, headers: {}, body: `{"call":${id}}` };
    };

    const http = new Http({ transport, cacheDir: null });
    const url = "https://example.com/feed.csv";
    const [rNormal, rForced] = await Promise.all([
      http.get(url, { Accept: "text/plain" }, 60_000),
      http.get(url, { Accept: "text/plain" }, 0),
    ]);

    expect(calls).toBe(2);
    expect(rNormal.fromNetwork).toBe(true);
    expect(rForced.fromNetwork).toBe(true);

    // Subsequent ttlMs=0 still bypasses memory cache.
    const rForced2 = await http.get(url, { Accept: "text/plain" }, 0);
    expect(calls).toBe(3);
    expect(rForced2.fromNetwork).toBe(true);
    expect(rForced2.response.body).toBe('{"call":3}');
  });

  it("ref-counts AbortSignals on coalesced requests: aborting one waiter does not abort active waiters, aborting all aborts upstream", async () => {
    let transportCalls = 0;
    let upstreamAborted = 0;
    let release!: (res: HttpResponse) => void;

    const transport: Transport = (_url, _headers, signal) => {
      transportCalls++;
      return new Promise<HttpResponse>((resolve, reject) => {
        release = resolve;
        const onAbort = () => {
          upstreamAborted++;
          reject(signal?.reason ?? new Error("aborted"));
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    };

    const http = new Http({ transport, cacheDir: null });
    const url = "https://api.github.com/repos/org/abort-test";

    // Case 1: 2 waiters, 1 aborts -> upstream stays alive, waiter 2 resolves.
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = http.get(url, { Accept: "application/json" }, 60_000, ac1.signal);
    const p2 = http.get(url, { Accept: "application/json" }, 60_000, ac2.signal);
    await new Promise((r) => setTimeout(r, 10));
    expect(transportCalls).toBe(1);

    // Joining with an already-aborted signal rejects immediately without aborting upstream.
    const acPre = new AbortController();
    acPre.abort();
    await expect(http.get(url, { Accept: "application/json" }, 60_000, acPre.signal)).rejects.toThrow();
    expect(upstreamAborted).toBe(0);

    ac1.abort();
    await expect(p1).rejects.toThrow();
    expect(upstreamAborted).toBe(0);

    release({ status: 200, headers: {}, body: '{"ok":true}' });
    const r2 = await p2;
    expect(r2.response.body).toBe('{"ok":true}');
    expect(r2.fromNetwork).toBe(false);
    expect(upstreamAborted).toBe(0);

    // Case 2: 2 waiters on a new URL, BOTH abort -> upstream transport is aborted.
    const url2 = "https://api.github.com/repos/org/abort-all";
    const ac3 = new AbortController();
    const ac4 = new AbortController();
    const p3 = http.get(url2, { Accept: "application/json" }, 60_000, ac3.signal);
    const p4 = http.get(url2, { Accept: "application/json" }, 60_000, ac4.signal);
    await new Promise((r) => setTimeout(r, 10));
    expect(transportCalls).toBe(2);

    ac3.abort();
    await expect(p3).rejects.toThrow();
    expect(upstreamAborted).toBe(0);

    ac4.abort();
    await expect(p4).rejects.toThrow();
    expect(upstreamAborted).toBe(1);

    // Next caller after full abort starts a fresh upstream request rather than joining the aborted one.
    const p5 = http.get(url2, { Accept: "application/json" }, 60_000);
    await new Promise((r) => setTimeout(r, 10));
    expect(transportCalls).toBe(3);
    release({ status: 200, headers: {}, body: '{"recovered":true}' });
    const r5 = await p5;
    expect(r5.response.body).toBe('{"recovered":true}');
  });

  it("evicts least-recently-used entries when memoryCacheMaxEntries or memoryCacheMaxBytes is exceeded", async () => {
    const fetched: string[] = [];
    const transport: Transport = async (url): Promise<HttpResponse> => {
      fetched.push(url);
      return { status: 200, headers: {}, body: `body:${url}` };
    };

    // Entry-count LRU bound = 2.
    const httpEntries = new Http({ transport, cacheDir: null, memoryCacheMaxEntries: 2, memoryCacheMaxBytes: 1024 * 1024 });
    await httpEntries.get("https://example.com/a", {}, 60_000);
    await httpEntries.get("https://example.com/b", {}, 60_000);
    // Touch /a so /b becomes least-recently-used.
    await httpEntries.get("https://example.com/a", {}, 60_000);
    expect(fetched).toEqual(["https://example.com/a", "https://example.com/b"]);

    // Adding /c evicts /b while keeping /a and /c in memory.
    await httpEntries.get("https://example.com/c", {}, 60_000);
    await httpEntries.get("https://example.com/a", {}, 60_000);
    await httpEntries.get("https://example.com/c", {}, 60_000);
    expect(fetched).toEqual(["https://example.com/a", "https://example.com/b", "https://example.com/c"]);

    // /b was evicted so it must hit transport again.
    await httpEntries.get("https://example.com/b", {}, 60_000);
    expect(fetched).toEqual(["https://example.com/a", "https://example.com/b", "https://example.com/c", "https://example.com/b"]);

    // Byte-size LRU bound: each entry is ~130 bytes (100-byte body + URL), cap at 200 bytes -> holds at most 1 entry.
    const byteFetched: string[] = [];
    const byteTransport: Transport = async (url): Promise<HttpResponse> => {
      byteFetched.push(url);
      if (url.endsWith("/huge")) {
        return { status: 200, headers: {}, body: "x".repeat(500) };
      }
      return { status: 200, headers: {}, body: "a".repeat(100) };
    };
    const httpBytes = new Http({ transport: byteTransport, cacheDir: null, memoryCacheMaxEntries: 10, memoryCacheMaxBytes: 200 });
    await httpBytes.get("https://example.com/1", {}, 60_000);
    await httpBytes.get("https://example.com/1", {}, 60_000); // memory hit
    expect(byteFetched).toEqual(["https://example.com/1"]);

    await httpBytes.get("https://example.com/2", {}, 60_000); // evicts /1 due to byte cap
    await httpBytes.get("https://example.com/1", {}, 60_000); // evicted -> misses memory
    expect(byteFetched).toEqual(["https://example.com/1", "https://example.com/2", "https://example.com/1"]);

    // Entry exceeding memoryCacheMaxBytes is never stored in memory cache.
    await httpBytes.get("https://example.com/huge", {}, 60_000);
    await httpBytes.get("https://example.com/huge", {}, 60_000);
    expect(byteFetched.filter((u) => u.endsWith("/huge"))).toHaveLength(2);
  });

  it("refreshes memory and async disk cache on 304 ETag revalidation and keeps disk write errors non-fatal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-304-"));
    try {
      let calls = 0;
      const seenEtags: Array<string | undefined> = [];
      const transport: Transport = async (_url, headers): Promise<HttpResponse> => {
        calls++;
        seenEtags.push(headers["If-None-Match"]);
        if (calls === 1) {
          return { status: 200, headers: { etag: '"abc"' }, body: '{"v":1}' };
        }
        return { status: 304, headers: {}, body: "" };
      };

      const http = new Http({ transport, cacheDir: dir });
      const url = "https://api.github.com/repos/org/etag";
      const r1 = await http.get(url, { Accept: "application/json" }, 60_000);
      expect(r1.fromNetwork).toBe(true);

      // Force revalidation with ttlMs=0 -> receives 304 and refreshes memory + disk.
      const r2 = await http.get(url, { Accept: "application/json" }, 0);
      expect(r2.fromNetwork).toBe(false);
      expect(r2.response.body).toBe('{"v":1}');
      expect(seenEtags).toEqual([undefined, '"abc"']);

      // Subsequent warm call hits memory cache without touching network or disk.
      rmSync(join(dir, "http"), { recursive: true, force: true });
      const r3 = await http.get(url, { Accept: "application/json" }, 60_000);
      expect(r3.fromNetwork).toBe(false);
      expect(r3.response.body).toBe('{"v":1}');
      expect(calls).toBe(2);

      // Non-fatal disk write failure when cacheDir is a regular file instead of a directory.
      const blockerFile = join(dir, "not-a-dir");
      writeFileSync(blockerFile, "readonly");
      let roCalls = 0;
      const roHttp = new Http({
        transport: async () => {
          roCalls++;
          return { status: 200, headers: {}, body: '{"ok":true}' };
        },
        cacheDir: blockerFile,
      });
      const ro1 = await roHttp.get("https://example.com/ro", {}, 60_000);
      expect(ro1.fromNetwork).toBe(true);
      expect(ro1.response.body).toBe('{"ok":true}');
      const ro2 = await roHttp.get("https://example.com/ro", {}, 60_000);
      expect(ro2.fromNetwork).toBe(false);
      expect(roCalls).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

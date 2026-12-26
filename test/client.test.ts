import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { collectRepo, findImpersonation } from "../src/collect.js";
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
  it("upgrades same-name match to copied-history when a foreign commit exists in the org repo", async () => {
    const transport: Transport = async (url): Promise<HttpResponse> => {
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
        return { status: 200, headers: {}, body: '{"sha":"deadbeef1234"}' };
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
      language: "Go",
      createdAt: "2026-11-01T00:00:00Z",
      pushedAt: "2026-11-02T00:00:00Z",
      homepage: null,
      defaultBranch: "main",
      sizeKb: 100,
    };
    const commits: CommitInfo[] = [
      { sha: "1111", authorLogin: "faker", committerLogin: "faker", authorName: "faker", date: null, message: "Update README.md" },
      { sha: "deadbeef1234", authorLogin: "alice", committerLogin: "alice", authorName: "Alice", date: null, message: "feat: real commit" },
    ];
    const imp = await findImpersonation(gh, meta, commits);
    expect(imp).toMatchObject({
      original: "github/github-mcp-server",
      method: "copied-history",
      copiedSha: "deadbeef1234",
    });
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
      language: "TypeScript",
      createdAt: "2015-09-03T00:00:00Z",
      pushedAt: "2026-11-02T00:00:00Z",
      homepage: null,
      defaultBranch: "main",
      sizeKb: 500_000,
    };
    const commits: CommitInfo[] = [
      { sha: "deadbeef", authorLogin: "alice", committerLogin: "alice", authorName: "Alice", date: null, message: "fix" },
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
    const { transport } = repoTransport({ full_name: "canonical-org/app", owner: { login: "canonical-org", type: "User" }, name: "app" });
    const ioc = IocStore.fromList(["canonical-org/app"], "test-feed");
    const d = await collectRepo(
      { owner: "old-org", repo: "app" },
      { gh: new GitHubClient({ transport, cacheDir: null, token: null }), ioc, skipRegistry: true, now: new Date("2026-11-18T00:00:00Z") },
    );
    expect(d.ioc).toEqual({ source: "test-feed" });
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

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { findImpersonation } from "../src/collect.js";
import { GitHubClient, resourceFor } from "../src/github/client.js";
import { Http, RateLimitError, type HttpResponse, type Transport } from "../src/github/http.js";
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
});

import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const childProcessMock = vi.hoisted(() => ({
  execFile: vi.fn(),
  execFileSync: vi.fn(),
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFile: childProcessMock.execFile,
    execFileSync: childProcessMock.execFileSync,
  };
});

import { Checker } from "../src/check.js";
import { collectRepo, findImpersonation, MAX_README_BYTES, parseMeta } from "../src/collect.js";
import { discoverToken, GitHubClient, resourceFor } from "../src/github/client.js";
import {
  BudgetError,
  fetchTransport,
  Http,
  type HttpResponse,
  HttpStatusError,
  RateLimitError,
  readJsonObjectPrefix,
  readResponseBody,
  type Transport,
} from "../src/github/http.js";
import { runHookOnInput } from "../src/hook.js";
import { IocStore } from "../src/sources/ioc.js";
import { lookupPypi } from "../src/sources/registries.js";
import type { CommitInfo, RepoMeta } from "../src/types.js";

function fakeTransport(): { transport: Transport; urls: string[] } {
  const urls: string[] = [];
  const transport: Transport = async (url): Promise<HttpResponse> => {
    urls.push(url);
    if (url.includes("/search/")) {
      return {
        status: 403,
        headers: {
          "x-ratelimit-resource": "search",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600),
        },
        body: '{"message":"API rate limit exceeded"}',
      };
    }
    return {
      status: 200,
      headers: { "x-ratelimit-resource": "core", "x-ratelimit-remaining": "4321" },
      body: '{"ok":true}',
    };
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

  it("waits in beforeNetwork when search pool is pre-limited, clears the limit, and completes the request", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-18T00:00:00Z"));
      const resetEpochSec = Math.floor(Date.now() / 1000) + 10;
      let count = 0;
      const transport: Transport = async (): Promise<HttpResponse> => {
        count++;
        if (count === 1) {
          return {
            status: 429,
            headers: {
              "x-ratelimit-resource": "search",
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": String(resetEpochSec),
            },
            body: '{"message":"API rate limit exceeded"}',
          };
        }
        return {
          status: 200,
          headers: { "x-ratelimit-resource": "search", "x-ratelimit-remaining": "29" },
          body: '{"items":[]}',
        };
      };
      const gh = new GitHubClient({ transport, cacheDir: null, token: null, waitOnSearchLimit: true });
      // Seed the search pool as limited with a 10s reset window without retrying immediately.
      await expect(gh.get("/search/repositories?q=seed", undefined, false)).rejects.toBeInstanceOf(RateLimitError);
      expect(count).toBe(1);

      let settled = false;
      const pending = gh.json<{ items: unknown[] }>("/search/repositories?q=next").then((res) => {
        settled = true;
        return res;
      });

      // Should still be waiting just before resetMs (10_000) + buffer (1500).
      await vi.advanceTimersByTimeAsync(11_499);
      expect(settled).toBe(false);
      expect(count).toBe(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toEqual({ items: [] });
      expect(count).toBe(2);

      // Limit was cleared, so a follow-up request proceeds immediately without waiting.
      expect(await gh.json("/search/repositories?q=after")).toEqual({ items: [] });
      expect(count).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears an expired search limit in beforeNetwork without sleeping and still rejects windows >= 70_000 ms", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-18T00:00:00Z"));
      const expiredResetSec = Math.floor(Date.now() / 1000) + 5;
      let count = 0;
      const transport: Transport = async (url): Promise<HttpResponse> => {
        count++;
        if (url.includes("q=expired")) {
          return {
            status: 403,
            headers: {
              "x-ratelimit-resource": "search",
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": String(expiredResetSec),
            },
            body: '{"message":"API rate limit exceeded"}',
          };
        }
        if (url.includes("q=long")) {
          return {
            status: 403,
            headers: {
              "x-ratelimit-resource": "search",
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 70),
            },
            body: '{"message":"API rate limit exceeded"}',
          };
        }
        return {
          status: 200,
          headers: { "x-ratelimit-resource": "search", "x-ratelimit-remaining": "29" },
          body: '{"ok":true}',
        };
      };

      const gh = new GitHubClient({ transport, cacheDir: null, token: null, waitOnSearchLimit: true });
      await expect(gh.get("/search/repositories?q=expired", undefined, false)).rejects.toBeInstanceOf(RateLimitError);
      expect(count).toBe(1);

      // Advance clock past the reset timestamp; beforeNetwork should clear the limit without sleeping.
      vi.setSystemTime(new Date("2026-11-18T00:00:06Z"));
      expect(await gh.json("/search/repositories?q=after-expiry")).toEqual({ ok: true });
      expect(count).toBe(2);

      // A reset window of exactly 70_000 ms must not sleep and must throw RateLimitError.
      await expect(gh.get("/search/repositories?q=long", undefined, false)).rejects.toBeInstanceOf(RateLimitError);
      expect(count).toBe(3);
      await expect(gh.get("/search/repositories?q=blocked")).rejects.toBeInstanceOf(RateLimitError);
      expect(count).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps search pool limited when aborted during beforeNetwork wait or when reset timestamp is missing", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-18T00:00:00Z"));
      let count = 0;
      const transport: Transport = async (url): Promise<HttpResponse> => {
        count++;
        if (url.includes("q=with-reset")) {
          return {
            status: 429,
            headers: {
              "x-ratelimit-resource": "search",
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 10),
            },
            body: '{"message":"API rate limit exceeded"}',
          };
        }
        return {
          status: 403,
          headers: {
            "x-ratelimit-resource": "search",
            "x-ratelimit-remaining": "0",
          },
          body: '{"message":"API rate limit exceeded"}',
        };
      };

      const gh = new GitHubClient({ transport, cacheDir: null, token: null, waitOnSearchLimit: true });
      await expect(gh.get("/search/repositories?q=with-reset", undefined, false)).rejects.toBeInstanceOf(
        RateLimitError,
      );
      expect(count).toBe(1);

      const ac = new AbortController();
      const view = gh.forCheck(14, ac.signal);
      const pending = expect(view.get("/search/repositories?q=aborted")).rejects.toThrow("canceled");
      await vi.advanceTimersByTimeAsync(1000);
      ac.abort(new Error("canceled"));
      await pending;

      // Pool must remain limited after abort so a non-retrying call fails fast without hitting transport.
      await expect(gh.get("/search/repositories?q=still-limited", undefined, false)).rejects.toBeInstanceOf(
        RateLimitError,
      );
      expect(count).toBe(1);

      // Without a reset timestamp the pool stays limited for the fallback cooldown instead of being cleared at once.
      const ghMissingReset = new GitHubClient({ transport, cacheDir: null, token: null });
      await expect(ghMissingReset.get("/search/repositories?q=no-reset")).rejects.toBeInstanceOf(RateLimitError);
      expect(count).toBe(2);
      await expect(ghMissingReset.get("/search/repositories?q=no-reset-2")).rejects.toBeInstanceOf(RateLimitError);
      expect(count).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("unblocks headerless HTTP 403 /rate limit/i and HTTP 429 responses after the bounded fallback cooldown", async () => {
    for (const rateLimitRes of [
      { status: 403, headers: {}, body: '{"message":"You have exceeded a secondary rate limit"}' },
      { status: 429, headers: {}, body: '{"message":"Too Many Requests"}' },
    ] as HttpResponse[]) {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        let calls = 0;
        let sendLimit = false;
        const transport: Transport = async (url): Promise<HttpResponse> => {
          calls++;
          if (url.endsWith("/repos/a/warm")) {
            return {
              status: 200,
              headers: {
                "x-ratelimit-resource": "core",
                "x-ratelimit-remaining": "4500",
                "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600),
              },
              body: '{"warm":true}',
            };
          }
          if (sendLimit) return rateLimitRes;
          return { status: 200, headers: {}, body: '{"recovered":true}' };
        };

        const gh = new GitHubClient({
          transport,
          cacheDir: null,
          token: null,
          rateLimitFallbackMs: 60_000,
        });

        // A prior 200 with a 1-hour x-ratelimit-reset must not lock out a headerless secondary limit for 1 hour.
        expect(await gh.json("/repos/a/warm")).toEqual({ warm: true });
        sendLimit = true;
        await expect(gh.get("/repos/a/1")).rejects.toBeInstanceOf(RateLimitError);
        expect(gh.rateLimited).toBe(true);
        expect(gh.coreResetAt).not.toBeNull();
        expect(gh.coreResetAt! - Date.now()).toBeLessThanOrEqual(61_000);

        // During the fallback cooldown, calls fail fast without hitting the network.
        sendLimit = false;
        const callsBeforeBlock = calls;
        await expect(gh.get("/repos/a/2")).rejects.toBeInstanceOf(RateLimitError);
        expect(calls).toBe(callsBeforeBlock);

        // Once the fallback cooldown expires, live requests automatically resume.
        vi.setSystemTime(Date.now() + 61_000);
        expect(await gh.json("/repos/a/3")).toEqual({ recovered: true });
        expect(gh.rateLimited).toBe(false);
        expect(calls).toBe(callsBeforeBlock + 1);
      } finally {
        vi.useRealTimers();
      }
    }
  });
});

describe("GitHubClient lazy async token discovery", () => {
  const ENV_KEYS = ["LURECHECK_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN", "LURECHECK_NO_GH"] as const;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = {};
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    childProcessMock.execFile.mockReset();
    childProcessMock.execFileSync.mockReset();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it("does not spawn gh on construction when opts.token and env tokens are unset", () => {
    const { transport } = fakeTransport();
    const gh = new GitHubClient({ transport, cacheDir: null });
    expect(childProcessMock.execFileSync).not.toHaveBeenCalled();
    expect(childProcessMock.execFile).not.toHaveBeenCalled();
    expect(gh.token).toBeNull();
    expect(gh.hasActiveToken).toBe(false);
  });

  it("shares a single async gh lookup across concurrent forCheck views and caches the result", async () => {
    let finishGh!: (err: Error | null, stdout: string, stderr: string) => void;
    childProcessMock.execFile.mockImplementation(
      (_cmd: string, _args: string[], _opts: unknown, cb: typeof finishGh) => {
        finishGh = cb;
        return {} as never;
      },
    );

    const authHeaders: Array<string | undefined> = [];
    const transport: Transport = async (_url, headers): Promise<HttpResponse> => {
      authHeaders.push(headers.Authorization);
      return { status: 200, headers: {}, body: '{"ok":true}' };
    };

    const gh = new GitHubClient({ transport, cacheDir: null });
    const a = gh.forCheck();
    const b = gh.forCheck();

    const pA = a.json("/repos/a/1");
    const pB = b.json("/repos/b/2");

    expect(childProcessMock.execFile).toHaveBeenCalledTimes(1);
    expect(childProcessMock.execFile).toHaveBeenCalledWith(
      "gh",
      ["auth", "token"],
      expect.objectContaining({ timeout: 1500 }),
      expect.any(Function),
    );
    expect(childProcessMock.execFileSync).not.toHaveBeenCalled();

    finishGh(null, "gho_discovered\n", "");
    expect(await pA).toEqual({ ok: true });
    expect(await pB).toEqual({ ok: true });
    expect(authHeaders).toEqual(["Bearer gho_discovered", "Bearer gho_discovered"]);
    expect(gh.token).toBe("gho_discovered");
    expect(a.token).toBe("gho_discovered");
    expect(b.token).toBe("gho_discovered");
    expect(gh.hasActiveToken).toBe(true);

    // Subsequent requests reuse the cached token without spawning gh again.
    expect(await a.json("/repos/a/3")).toEqual({ ok: true });
    expect(childProcessMock.execFile).toHaveBeenCalledTimes(1);
  });

  it("caches null once after gh errors, timeouts, or empty output", async () => {
    const authHeaders: Array<string | undefined> = [];
    const transport: Transport = async (_url, headers): Promise<HttpResponse> => {
      authHeaders.push(headers.Authorization);
      return { status: 200, headers: {}, body: '{"ok":true}' };
    };

    // Error / timeout case
    childProcessMock.execFile.mockImplementation(
      (
        _cmd: string,
        _args: string[],
        _opts: unknown,
        cb: (err: Error | null, stdout: string, stderr: string) => void,
      ) => {
        const err = Object.assign(new Error("Command timed out"), { killed: true, signal: "SIGTERM" });
        cb(err, "", "");
        return {} as never;
      },
    );

    const ghErr = new GitHubClient({ transport, cacheDir: null });
    expect(await ghErr.json("/repos/a/1")).toEqual({ ok: true });
    expect(await ghErr.json("/repos/a/2")).toEqual({ ok: true });
    expect(childProcessMock.execFile).toHaveBeenCalledTimes(1);
    expect(ghErr.token).toBeNull();
    expect(ghErr.hasActiveToken).toBe(false);
    expect(authHeaders).toEqual([undefined, undefined]);

    // Empty output case
    childProcessMock.execFile.mockReset();
    childProcessMock.execFile.mockImplementation(
      (
        _cmd: string,
        _args: string[],
        _opts: unknown,
        cb: (err: Error | null, stdout: string, stderr: string) => void,
      ) => {
        cb(null, "   \n", "");
        return {} as never;
      },
    );

    const ghEmpty = new GitHubClient({ transport, cacheDir: null });
    expect(await ghEmpty.json("/repos/b/1")).toEqual({ ok: true });
    expect(await ghEmpty.json("/repos/b/2")).toEqual({ ok: true });
    expect(childProcessMock.execFile).toHaveBeenCalledTimes(1);
    expect(ghEmpty.token).toBeNull();
  });

  it("resolves explicit opts.token, env tokens, and LURECHECK_NO_GH synchronously without spawning gh", async () => {
    const authHeaders: Array<string | undefined> = [];
    const transport: Transport = async (_url, headers): Promise<HttpResponse> => {
      authHeaders.push(headers.Authorization);
      return { status: 200, headers: {}, body: '{"ok":true}' };
    };

    const ghExplicit = new GitHubClient({ transport, cacheDir: null, token: "explicit_tok" });
    expect(ghExplicit.token).toBe("explicit_tok");
    expect(ghExplicit.hasActiveToken).toBe(true);
    await ghExplicit.json("/repos/a/1");

    const ghNull = new GitHubClient({ transport, cacheDir: null, token: null });
    expect(ghNull.token).toBeNull();
    await ghNull.json("/repos/a/2");

    process.env.GITHUB_TOKEN = "env_tok";
    const ghEnv = new GitHubClient({ transport, cacheDir: null });
    expect(ghEnv.token).toBe("env_tok");
    await ghEnv.json("/repos/a/3");
    delete process.env.GITHUB_TOKEN;

    process.env.LURECHECK_NO_GH = "1";
    const ghNoGh = new GitHubClient({ transport, cacheDir: null });
    expect(ghNoGh.token).toBeNull();
    await ghNoGh.json("/repos/a/4");

    expect(childProcessMock.execFile).not.toHaveBeenCalled();
    expect(childProcessMock.execFileSync).not.toHaveBeenCalled();
    expect(authHeaders).toEqual(["Bearer explicit_tok", undefined, "Bearer env_tok", undefined]);
  });

  it("does not trigger a second gh lookup after 401 invalidation", async () => {
    childProcessMock.execFile.mockImplementation(
      (
        _cmd: string,
        _args: string[],
        _opts: unknown,
        cb: (err: Error | null, stdout: string, stderr: string) => void,
      ) => {
        cb(null, "gho_revoked\n", "");
        return {} as never;
      },
    );

    const seenAuth: boolean[] = [];
    const transport: Transport = async (_url, headers): Promise<HttpResponse> => {
      const authed = Boolean(headers.Authorization);
      seenAuth.push(authed);
      if (authed) {
        return { status: 401, headers: {}, body: '{"message":"Bad credentials"}' };
      }
      return { status: 200, headers: {}, body: '{"full_name":"a/b"}' };
    };

    const gh = new GitHubClient({ transport, cacheDir: null });
    expect(await gh.json("/repos/a/b")).toEqual({ full_name: "a/b" });
    expect(gh.tokenInvalid).toBe(true);
    expect(gh.hasActiveToken).toBe(false);
    expect(await gh.json("/repos/c/d")).toEqual({ full_name: "a/b" });
    expect(seenAuth).toEqual([true, false, false]);
    expect(childProcessMock.execFile).toHaveBeenCalledTimes(1);
  });

  it("does not abort or poison the shared gh lookup when one forCheck view is aborted", async () => {
    let finishGh!: (err: Error | null, stdout: string, stderr: string) => void;
    let passedOpts: Record<string, unknown> | undefined;
    childProcessMock.execFile.mockImplementation(
      (_cmd: string, _args: string[], opts: Record<string, unknown>, cb: typeof finishGh) => {
        passedOpts = opts;
        finishGh = cb;
        return {} as never;
      },
    );

    const authHeaders: Array<string | undefined> = [];
    const transport: Transport = async (_url, headers, signal): Promise<HttpResponse> => {
      if (signal?.aborted) throw signal.reason ?? new Error("aborted");
      authHeaders.push(headers.Authorization);
      return { status: 200, headers: {}, body: '{"ok":true}' };
    };

    const gh = new GitHubClient({ transport, cacheDir: null });
    const ac = new AbortController();
    const viewA = gh.forCheck(14, ac.signal);
    const viewB = gh.forCheck();

    const pA = viewA.json("/repos/a/1");
    const pB = viewB.json("/repos/b/2");

    ac.abort(new Error("viewA canceled"));
    expect(passedOpts?.signal).toBeUndefined();

    finishGh(null, "gho_shared\n", "");

    await expect(pA).rejects.toThrow("viewA canceled");
    expect(await pB).toEqual({ ok: true });
    expect(authHeaders).toEqual(["Bearer gho_shared"]);
    expect(gh.token).toBe("gho_shared");
    expect(childProcessMock.execFile).toHaveBeenCalledTimes(1);
  });

  it("keeps exported discoverToken working synchronously for external callers", () => {
    childProcessMock.execFileSync.mockReturnValue(Buffer.from("gho_sync\n"));
    expect(discoverToken({})).toBe("gho_sync");
    expect(discoverToken({ GITHUB_TOKEN: "env_sync" })).toBe("env_sync");
    expect(discoverToken({ LURECHECK_NO_GH: "1" })).toBeNull();
    expect(childProcessMock.execFileSync).toHaveBeenCalledTimes(1);
  });

  it("prefetches gh token while npm and PyPI registry lookups are in flight and shares one lookup across concurrent checks", async () => {
    let finishGh!: (err: Error | null, stdout: string, stderr: string) => void;
    childProcessMock.execFile.mockImplementation(
      (_cmd: string, _args: string[], _opts: unknown, cb: typeof finishGh) => {
        finishGh = cb;
        return { kill: vi.fn() } as never;
      },
    );

    const ghAuthHeaders: Array<string | undefined> = [];
    const seenBeforeRegistryResolve: Array<{ url: string; ghCalls: number }> = [];
    const releaseRegistry: Array<() => void> = [];
    let released = false;

    const transport: Transport = async (url, headers): Promise<HttpResponse> => {
      if (url.startsWith("https://registry.npmjs.org/") || url.startsWith("https://pypi.org/")) {
        seenBeforeRegistryResolve.push({ url, ghCalls: childProcessMock.execFile.mock.calls.length });
        if (!released) {
          await new Promise<void>((resolve) => {
            releaseRegistry.push(resolve);
          });
        }
        if (url.startsWith("https://registry.npmjs.org/")) {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              name: "acme-widget",
              version: "1.0.0",
              repository: { url: "https://github.com/acme/widget" },
            }),
          };
        }
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            info: {
              name: "acme-py",
              version: "1.0.0",
              project_urls: { Source: "https://github.com/acme/widget" },
            },
          }),
        };
      }
      if (url.startsWith("https://api.github.com/")) {
        ghAuthHeaders.push(headers.Authorization);
        if (url.endsWith("/repos/acme/widget")) {
          return { status: 404, headers: {}, body: '{"message":"Not Found"}' };
        }
      }
      return { status: 404, headers: {}, body: "{}" };
    };

    const checker = new Checker({ transport, cacheDir: null, ioc: null, skipRegistry: true });
    expect(childProcessMock.execFile).not.toHaveBeenCalled();

    const pNpm = checker.check("npm:acme-widget");
    const pPypi = checker.check("pypi:acme-py");

    // Wait a microtask for both registry requests to enter transport.
    await new Promise((r) => setTimeout(r, 0));

    expect(seenBeforeRegistryResolve).toEqual([
      { url: "https://registry.npmjs.org/acme-widget/latest", ghCalls: 1 },
      { url: "https://pypi.org/pypi/acme-py/json", ghCalls: 1 },
    ]);
    expect(childProcessMock.execFile).toHaveBeenCalledTimes(1);
    expect(childProcessMock.execFile).toHaveBeenCalledWith(
      "gh",
      ["auth", "token"],
      expect.objectContaining({ timeout: 1500 }),
      expect.any(Function),
    );

    // Finish gh before registry responses resolve so GitHub calls use the prefetched token immediately.
    finishGh(null, "gho_prefetched\n", "");
    released = true;
    for (const release of releaseRegistry) release();

    const [npmRes, pypiRes] = await Promise.all([pNpm, pPypi]);
    expect(npmRes.verdict).toBe("not-found");
    expect(pypiRes.verdict).toBe("not-found");
    expect(ghAuthHeaders.length).toBeGreaterThan(0);
    expect(ghAuthHeaders.every((h) => h === "Bearer gho_prefetched")).toBe(true);
    expect(childProcessMock.execFile).toHaveBeenCalledTimes(1);
  });

  it("skips gh prefetch on construction, invalid targets, explicit tokens, env tokens, LURECHECK_NO_GH=1, and fixtureDir", async () => {
    const transport: Transport = async (): Promise<HttpResponse> => ({
      status: 404,
      headers: {},
      body: "{}",
    });

    // Construction and invalid target
    const checkerDefault = new Checker({ transport, cacheDir: null, ioc: null });
    expect(childProcessMock.execFile).not.toHaveBeenCalled();
    const invalidRes = await checkerDefault.check("not a valid target!!!");
    expect(invalidRes.verdict).toBe("error");
    expect(childProcessMock.execFile).not.toHaveBeenCalled();

    // Explicit token string and null
    const checkerTok = new Checker({ transport, cacheDir: null, ioc: null, token: "explicit_tok" });
    await checkerTok.check("npm:missing-pkg");
    const checkerNull = new Checker({ transport, cacheDir: null, ioc: null, token: null });
    await checkerNull.check("pypi:missing-pkg");

    // Env token
    process.env.GITHUB_TOKEN = "env_tok";
    const checkerEnv = new Checker({ transport, cacheDir: null, ioc: null });
    await checkerEnv.check("npm:missing-pkg");
    delete process.env.GITHUB_TOKEN;

    // LURECHECK_NO_GH=1
    process.env.LURECHECK_NO_GH = "1";
    const checkerNoGh = new Checker({ transport, cacheDir: null, ioc: null });
    await checkerNoGh.check("pypi:missing-pkg");
    delete process.env.LURECHECK_NO_GH;

    // fixtureDir without explicit token: null
    const fixtureDir = mkdtempSync(join(tmpdir(), "lurecheck-prefetch-fixture-"));
    try {
      const checkerFixture = new Checker({ fixtureDir, cacheDir: null, ioc: null });
      await checkerFixture.check("npm:missing-pkg");
      await checkerFixture.check("pypi:missing-pkg");
    } finally {
      rmSync(fixtureDir, { recursive: true, force: true });
    }

    expect(childProcessMock.execFile).not.toHaveBeenCalled();
    expect(childProcessMock.execFileSync).not.toHaveBeenCalled();
  });

  it("kills an in-flight gh subprocess on Checker.dispose() when registry lookup exits early", async () => {
    for (const status of [404, 500]) {
      childProcessMock.execFile.mockReset();
      const kill = vi.fn();
      let finishGh!: (err: Error | null, stdout: string, stderr: string) => void;
      childProcessMock.execFile.mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: typeof finishGh) => {
          finishGh = cb;
          return { kill } as never;
        },
      );

      const transport: Transport = async (): Promise<HttpResponse> => ({
        status,
        headers: {},
        body: "{}",
      });

      const checker = new Checker({ transport, cacheDir: null, ioc: null });
      const res = await checker.check("npm:early-exit-pkg");
      expect(res.verdict).toBe(status === 404 ? "not-found" : "incomplete");
      expect(childProcessMock.execFile).toHaveBeenCalledTimes(1);
      expect(kill).not.toHaveBeenCalled();

      checker.dispose();
      expect(kill).toHaveBeenCalledTimes(1);

      // Disposing again is a no-op; late callback after kill resolves cleanly.
      checker.dispose();
      expect(kill).toHaveBeenCalledTimes(1);
      finishGh(Object.assign(new Error("killed"), { killed: true }), "", "");
    }
  });

  it("disposes internally created checkers in runHookOnInput while leaving caller-supplied checkers untouched", async () => {
    const killCaller = vi.fn();
    childProcessMock.execFile.mockImplementation(() => ({ kill: killCaller }) as never);

    const transport: Transport = async (): Promise<HttpResponse> => ({
      status: 404,
      headers: {},
      body: "{}",
    });
    const callerChecker = new Checker({ transport, cacheDir: null, ioc: null });
    await runHookOnInput(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npx acme-missing" } },
      { checker: callerChecker, lang: "en" },
    );
    expect(childProcessMock.execFile).toHaveBeenCalledTimes(1);
    expect(killCaller).not.toHaveBeenCalled();
    callerChecker.dispose();
    expect(killCaller).toHaveBeenCalledTimes(1);

    // Internal checker created by runHookOnInput is disposed on completion.
    childProcessMock.execFile.mockReset();
    const killInternal = vi.fn();
    childProcessMock.execFile.mockImplementation(() => ({ kill: killInternal }) as never);
    const prevNoIoc = process.env.LURECHECK_NO_IOC;
    process.env.LURECHECK_NO_IOC = "1";
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("{}", { status: 404, headers: { "content-type": "application/json" } }));
    try {
      await runHookOnInput(
        { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npx acme-missing-2" } },
        { lang: "en" },
      );
      expect(childProcessMock.execFile).toHaveBeenCalledTimes(1);
      expect(killInternal).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
      if (prevNoIoc === undefined) delete process.env.LURECHECK_NO_IOC;
      else process.env.LURECHECK_NO_IOC = prevNoIoc;
    }
  });

  it("re-probes gh auth token after cooldown from an unauthenticated start and clears unauthenticated rate limits", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let ghToken: string | null = null;
      childProcessMock.execFile.mockImplementation(
        (
          _cmd: string,
          _args: string[],
          _opts: unknown,
          cb: (err: Error | null, stdout: string, stderr: string) => void,
        ) => {
          if (ghToken) cb(null, `${ghToken}\n`, "");
          else cb(new Error("not logged in"), "", "");
          return {} as never;
        },
      );

      const authHeaders: Array<string | undefined> = [];
      const transport: Transport = async (_url, headers): Promise<HttpResponse> => {
        authHeaders.push(headers.Authorization);
        if (!headers.Authorization) {
          return {
            status: 403,
            headers: {
              "x-ratelimit-resource": "core",
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600),
            },
            body: '{"message":"API rate limit exceeded"}',
          };
        }
        return {
          status: 200,
          headers: { "x-ratelimit-resource": "core", "x-ratelimit-remaining": "4999" },
          body: '{"ok":true}',
        };
      };

      const gh = new GitHubClient({ transport, cacheDir: null, tokenRetryMs: 60_000 });
      await expect(gh.forCheck().get("/repos/a/1")).rejects.toBeInstanceOf(RateLimitError);
      expect(gh.rateLimited).toBe(true);
      expect(gh.coreResetAt).not.toBeNull();
      expect(childProcessMock.execFile).toHaveBeenCalledTimes(1);

      // User logs in via `gh auth login`, but cooldown has not elapsed yet -> no second lookup.
      ghToken = "gho_fresh_login";
      await expect(gh.forCheck().get("/repos/a/2")).rejects.toBeInstanceOf(RateLimitError);
      expect(childProcessMock.execFile).toHaveBeenCalledTimes(1);

      // After cooldown expires, concurrent checks share one gh re-probe, clear rate-limit state, and succeed authenticated.
      vi.setSystemTime(Date.now() + 60_000);
      const [r1, r2] = await Promise.all([gh.forCheck().json("/repos/a/3"), gh.forCheck().json("/repos/a/4")]);
      expect(r1).toEqual({ ok: true });
      expect(r2).toEqual({ ok: true });
      expect(childProcessMock.execFile).toHaveBeenCalledTimes(2);
      expect(gh.hasActiveToken).toBe(true);
      expect(gh.token).toBe("gho_fresh_login");
      expect(gh.rateLimited).toBe(false);
      expect(gh.remaining).toBe(4999);
      expect(authHeaders).toEqual([undefined, "Bearer gho_fresh_login", "Bearer gho_fresh_login"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("recovers from HTTP 401 after cooldown only when gh returns a different token", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let ghToken = "gho_revoked";
      childProcessMock.execFile.mockImplementation(
        (
          _cmd: string,
          _args: string[],
          _opts: unknown,
          cb: (err: Error | null, stdout: string, stderr: string) => void,
        ) => {
          cb(null, `${ghToken}\n`, "");
          return {} as never;
        },
      );

      const authHeaders: Array<string | undefined> = [];
      const transport: Transport = async (_url, headers): Promise<HttpResponse> => {
        authHeaders.push(headers.Authorization);
        if (headers.Authorization === "Bearer gho_revoked") {
          return { status: 401, headers: {}, body: '{"message":"Bad credentials"}' };
        }
        return { status: 200, headers: {}, body: '{"ok":true}' };
      };

      const gh = new GitHubClient({ transport, cacheDir: null, tokenRetryMs: 60_000 });
      expect(await gh.forCheck().json("/repos/a/1")).toEqual({ ok: true });
      expect(gh.tokenInvalid).toBe(true);
      expect(gh.hasActiveToken).toBe(false);
      expect(childProcessMock.execFile).toHaveBeenCalledTimes(1);

      // Cooldown expires, but user has not re-authenticated yet -> same revoked token stays invalid.
      vi.setSystemTime(Date.now() + 60_000);
      expect(await gh.forCheck().json("/repos/a/2")).toEqual({ ok: true });
      expect(childProcessMock.execFile).toHaveBeenCalledTimes(2);
      expect(gh.tokenInvalid).toBe(true);
      expect(gh.hasActiveToken).toBe(false);
      expect(authHeaders).toEqual(["Bearer gho_revoked", undefined, undefined]);

      // Within the new cooldown window, no extra gh probe occurs.
      ghToken = "gho_rotated";
      expect(await gh.forCheck().json("/repos/a/3")).toEqual({ ok: true });
      expect(childProcessMock.execFile).toHaveBeenCalledTimes(2);

      // After cooldown expires, new token clears tokenInvalid and restores authenticated requests.
      vi.setSystemTime(Date.now() + 60_000);
      expect(await gh.forCheck().json("/repos/a/4")).toEqual({ ok: true });
      expect(childProcessMock.execFile).toHaveBeenCalledTimes(3);
      expect(gh.tokenInvalid).toBe(false);
      expect(gh.hasActiveToken).toBe(true);
      expect(gh.token).toBe("gho_rotated");
      expect(authHeaders).toEqual(["Bearer gho_revoked", undefined, undefined, undefined, "Bearer gho_rotated"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips gh re-probes after cooldown when opts.token, env token, or LURECHECK_NO_GH=1 is set", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const transport: Transport = async (_url, headers): Promise<HttpResponse> => {
        if (headers.Authorization) return { status: 401, headers: {}, body: '{"message":"Bad credentials"}' };
        return { status: 200, headers: {}, body: '{"ok":true}' };
      };

      const ghStatic = new GitHubClient({ transport, cacheDir: null, token: "static_bad", tokenRetryMs: 1000 });
      expect(await ghStatic.json("/repos/a/1")).toEqual({ ok: true });
      expect(ghStatic.tokenInvalid).toBe(true);

      const ghExplicitNull = new GitHubClient({ transport, cacheDir: null, token: null, tokenRetryMs: 1000 });
      expect(await ghExplicitNull.json("/repos/a/2")).toEqual({ ok: true });

      process.env.GITHUB_TOKEN = "env_bad";
      const ghEnv = new GitHubClient({ transport, cacheDir: null, tokenRetryMs: 1000 });
      expect(await ghEnv.json("/repos/a/3")).toEqual({ ok: true });
      expect(ghEnv.tokenInvalid).toBe(true);
      delete process.env.GITHUB_TOKEN;

      process.env.LURECHECK_NO_GH = "1";
      const ghNoGh = new GitHubClient({ transport, cacheDir: null, tokenRetryMs: 1000 });
      expect(await ghNoGh.json("/repos/a/4")).toEqual({ ok: true });

      vi.setSystemTime(Date.now() + 120_000);
      await ghStatic.json("/repos/a/5");
      await ghExplicitNull.json("/repos/a/6");
      await ghEnv.json("/repos/a/7");
      await ghNoGh.json("/repos/a/8");

      expect(childProcessMock.execFile).not.toHaveBeenCalled();
      expect(childProcessMock.execFileSync).not.toHaveBeenCalled();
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
        return {
          status: 200,
          headers: { "content-type": "application/vnd.github.sha; charset=utf-8" },
          body: "deadbeef1234",
        };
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
            items: [
              {
                name: "github-mcp-server",
                full_name: "github/github-mcp-server",
                stargazers_count: 34000,
                owner: { login: "github" },
              },
            ],
          }),
        };
      }
      if (url.endsWith("/repos/github/github-mcp-server/commits/deadbeef1234")) {
        commitAccepts.push(headers.Accept ?? "");
        return {
          status: 200,
          headers: { "content-type": "application/vnd.github.sha; charset=utf-8" },
          body: "deadbeef1234",
        };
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

  it("propagates non-blocked commit-probe errors in the direct-author branch while falling back to same-name in the same-name branch", async () => {
    const directMeta = parseMeta({
      full_name: "faker/cool-tool",
      owner: { login: "faker" },
      name: "cool-tool",
      stargazers_count: 2,
    });
    const commits: CommitInfo[] = [
      { sha: "deadbeef1234", authorLogin: "alice", authorName: "Alice", message: "feat: real commit" },
    ];
    const directTransport: Transport = async (url): Promise<HttpResponse> => {
      if (url.endsWith("/repos/alice/cool-tool")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ full_name: "alice/cool-tool", stargazers_count: 500, owner: { login: "alice" } }),
        };
      }
      if (url.endsWith("/repos/alice/cool-tool/commits/deadbeef1234")) {
        return { status: 500, headers: {}, body: '{"message":"Internal Server Error"}' };
      }
      return { status: 404, headers: {}, body: "{}" };
    };
    const directGh = new GitHubClient({ transport: directTransport, cacheDir: null, token: null });
    await expect(findImpersonation(directGh, directMeta, commits)).rejects.toThrow(HttpStatusError);

    const sameNameMeta = parseMeta({
      full_name: "faker/github-mcp-server",
      owner: { login: "faker" },
      name: "github-mcp-server",
      stargazers_count: 2,
    });
    const sameNameTransport: Transport = async (url): Promise<HttpResponse> => {
      if (url.endsWith("/repos/alice/github-mcp-server")) {
        return { status: 404, headers: {}, body: '{"message":"Not Found"}' };
      }
      if (url.includes("/search/repositories?")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            items: [
              {
                name: "github-mcp-server",
                full_name: "github/github-mcp-server",
                stargazers_count: 34000,
                owner: { login: "github" },
              },
            ],
          }),
        };
      }
      if (url.endsWith("/repos/github/github-mcp-server/commits/deadbeef1234")) {
        return { status: 500, headers: {}, body: '{"message":"Internal Server Error"}' };
      }
      return { status: 404, headers: {}, body: "{}" };
    };
    const sameNameGh = new GitHubClient({ transport: sameNameTransport, cacheDir: null, token: null });
    const imp = await findImpersonation(sameNameGh, sameNameMeta, commits);
    expect(imp).toMatchObject({
      original: "github/github-mcp-server",
      originalStars: 34000,
      method: "same-name",
    });
  });

  it("still finds copied history behind dozens of README bumps", async () => {
    const bumps = Array.from({ length: 90 }, (_, i) => ({
      sha: `bump${i}`,
      author: { login: "faker" },
      commit: { message: "Update README.md" },
    }));
    const copied = Array.from({ length: 50 }, (_, i) => ({
      sha: `real${i}`,
      author: { login: "alice" },
      commit: { message: "feat: real work" },
    }));
    const ok = (body: unknown): HttpResponse => ({
      status: 200,
      headers: {},
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const transport: Transport = async (url): Promise<HttpResponse> => {
      const page = url.match(/\/repos\/faker\/cool-tool\/commits\?per_page=(\d+)$/);
      if (page) return ok([...bumps, ...copied].slice(0, Number(page[1])));
      if (url.endsWith("/repos/faker/cool-tool")) {
        return ok({
          full_name: "faker/cool-tool",
          owner: { login: "faker", type: "User" },
          name: "cool-tool",
          stargazers_count: 3,
          default_branch: "main",
          created_at: "2026-11-01T00:00:00Z",
        });
      }
      if (url.endsWith("/repos/alice/cool-tool"))
        return ok({ full_name: "alice/cool-tool", owner: { login: "alice" }, stargazers_count: 9_000 });
      if (url.endsWith("/repos/alice/cool-tool/commits/real0")) return ok("real0");
      return { status: 404, headers: {}, body: "{}" };
    };
    const d = await collectRepo(
      { owner: "faker", repo: "cool-tool" },
      {
        gh: new GitHubClient({ transport, cacheDir: null, token: null }),
        ioc: null,
        skipRegistry: true,
        now: new Date("2026-11-18T00:00:00Z"),
      },
    );
    expect(d.impersonation).toMatchObject({
      original: "alice/cool-tool",
      method: "copied-history",
      copiedSha: "real0",
    });
  });

  it("fetches 5 commits when impersonation skips and 100 otherwise", async () => {
    const cases: Array<{ name: string; fork: boolean; stars: number; expectedPerPage: number }> = [
      { name: "fork with low stars", fork: true, stars: 3, expectedPerPage: 5 },
      { name: "exact 50k-star threshold", fork: false, stars: 50_000, expectedPerPage: 5 },
      { name: "above 50k-star threshold", fork: false, stars: 120_000, expectedPerPage: 5 },
      { name: "just below 50k-star threshold", fork: false, stars: 49_999, expectedPerPage: 100 },
      { name: "non-fork with low stars", fork: false, stars: 10, expectedPerPage: 100 },
    ];
    for (const c of cases) {
      const requestedCommitUrls: string[] = [];
      const transport: Transport = async (url): Promise<HttpResponse> => {
        if (url.includes("/commits?per_page=")) {
          requestedCommitUrls.push(url);
          return { status: 200, headers: {}, body: "[]" };
        }
        if (url.endsWith("/repos/acme/tool")) {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              full_name: "acme/tool",
              owner: { login: "acme", type: "User" },
              name: "tool",
              fork: c.fork,
              stargazers_count: c.stars,
              default_branch: "main",
              created_at: "2020-01-01T00:00:00Z",
            }),
          };
        }
        return { status: 404, headers: {}, body: "{}" };
      };
      const d = await collectRepo(
        { owner: "acme", repo: "tool" },
        {
          gh: new GitHubClient({ transport, cacheDir: null, token: null }),
          ioc: null,
          skipRegistry: true,
          now: new Date("2026-11-18T00:00:00Z"),
        },
      );
      expect(requestedCommitUrls, c.name).toEqual([
        `https://api.github.com/repos/acme/tool/commits?per_page=${c.expectedPerPage}`,
      ]);
      if (c.expectedPerPage === 5) {
        expect(d.impersonation, c.name).toBeNull();
      }
    }
  });

  it("still evaluates keepalive on the 5 returned commits when impersonation skips", async () => {
    const readmeCommits = Array.from({ length: 10 }, (_, i) => ({
      sha: `sha${i}`,
      author: { login: "acme" },
      commit: { author: { name: "acme" }, message: "Update README.md" },
    }));
    for (const metaOverrides of [
      { fork: true, stargazers_count: 5 },
      { fork: false, stargazers_count: 50_000 },
    ]) {
      const requestedCommitUrls: string[] = [];
      const transport: Transport = async (url): Promise<HttpResponse> => {
        const page = url.match(/\/repos\/acme\/tool\/commits\?per_page=(\d+)$/);
        if (page) {
          requestedCommitUrls.push(url);
          return { status: 200, headers: {}, body: JSON.stringify(readmeCommits.slice(0, Number(page[1]))) };
        }
        if (url.endsWith("/repos/acme/tool")) {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              full_name: "acme/tool",
              owner: { login: "acme", type: "User" },
              name: "tool",
              default_branch: "main",
              created_at: "2020-01-01T00:00:00Z",
              ...metaOverrides,
            }),
          };
        }
        if (url.endsWith("/repos/acme/tool/readme")) return { status: 200, headers: {}, body: "# Tool\n" };
        if (url.endsWith("/repos/acme/tool/git/trees/main?recursive=1")) {
          return { status: 200, headers: {}, body: JSON.stringify({ truncated: false, tree: [] }) };
        }
        if (url.endsWith("/repos/acme/tool/releases?per_page=5")) return { status: 200, headers: {}, body: "[]" };
        if (url.endsWith("/users/acme")) {
          return { status: 200, headers: {}, body: JSON.stringify({ login: "acme", type: "User" }) };
        }
        return { status: 404, headers: {}, body: "{}" };
      };
      const checker = new Checker({
        transport,
        cacheDir: null,
        token: null,
        ioc: null,
        skipRegistry: true,
        now: () => new Date("2026-11-18T00:00:00Z"),
      });
      const result = await checker.check("acme/tool");
      expect(requestedCommitUrls).toEqual(["https://api.github.com/repos/acme/tool/commits?per_page=5"]);
      expect(result.evidence.map((e) => e.ruleId)).toContain("README_ONLY_ACTIVITY");
    }
  });

  it("still runs the same-name search when the commit author's repo is blocked or taken down", async () => {
    for (const status of [403, 451]) {
      const transport: Transport = async (url): Promise<HttpResponse> => {
        if (url.endsWith("/repos/alice/cool-tool"))
          return { status, headers: {}, body: '{"message":"Repository access blocked"}' };
        if (url.includes("/search/repositories")) {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              items: [
                { name: "cool-tool", full_name: "acme/cool-tool", stargazers_count: 9_000, owner: { login: "acme" } },
              ],
            }),
          };
        }
        return { status: 404, headers: {}, body: "{}" };
      };
      const meta = parseMeta({
        full_name: "faker/cool-tool",
        owner: { login: "faker" },
        name: "cool-tool",
        stargazers_count: 3,
      });
      const commits: CommitInfo[] = [
        { sha: "deadbeef", authorLogin: "alice", authorName: "Alice", message: "feat: x" },
      ];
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
    const commits: CommitInfo[] = [{ sha: "deadbeef", authorLogin: "alice", authorName: "Alice", message: "fix" }];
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
      if (url.includes("/users/"))
        return {
          status: 200,
          headers: {},
          body: '{"login":"canonical-org","type":"User","created_at":"2020-01-01T00:00:00Z","followers":5,"public_repos":5}',
        };
      if (url.includes("/search/repositories")) return { status: 200, headers: {}, body: '{"items":[]}' };
      return { status: 404, headers: {}, body: "{}" };
    };
    return { transport, urls };
  }

  it("skips stargazers/history for repos with < 100 stars or older than 203 days, but fetches it for recent >= 100-star repos", async () => {
    const now = new Date("2026-11-18T00:00:00Z");

    const lowStars = repoTransport({ stargazers_count: 50, created_at: "2026-11-01T00:00:00Z" });
    const d1 = await collectRepo(
      { owner: "canonical-org", repo: "app" },
      {
        gh: new GitHubClient({ transport: lowStars.transport, cacheDir: null, token: null }),
        ioc: null,
        skipRegistry: true,
        now,
      },
    );
    expect(d1.missing).toEqual([]);
    expect(lowStars.urls.some((u) => u.includes("/stargazers/history"))).toBe(false);

    const oldRepo = repoTransport({ stargazers_count: 5000, created_at: "2024-01-01T00:00:00Z" });
    const d2 = await collectRepo(
      { owner: "canonical-org", repo: "app" },
      {
        gh: new GitHubClient({ transport: oldRepo.transport, cacheDir: null, token: null }),
        ioc: null,
        skipRegistry: true,
        now,
      },
    );
    expect(d2.missing).toEqual([]);
    expect(oldRepo.urls.some((u) => u.includes("/stargazers/history"))).toBe(false);

    const recentBurst = repoTransport({ stargazers_count: 500, created_at: "2026-10-15T00:00:00Z" });
    const d3 = await collectRepo(
      { owner: "canonical-org", repo: "app" },
      {
        gh: new GitHubClient({ transport: recentBurst.transport, cacheDir: null, token: null }),
        ioc: null,
        skipRegistry: true,
        now,
      },
    );
    expect(d3.missing).toEqual([]);
    expect(d3.starHistoryComplete).toBe(true);
    expect(recentBurst.urls.some((u) => u.includes("/stargazers/history"))).toBe(true);

    // Exact thresholds: stars === 100 vs 99, age === 203 days (2026-04-29) vs 204 days (2026-04-28).
    const atMinStars = repoTransport({ stargazers_count: 100, created_at: "2026-10-15T00:00:00Z" });
    await collectRepo(
      { owner: "canonical-org", repo: "app" },
      {
        gh: new GitHubClient({ transport: atMinStars.transport, cacheDir: null, token: null }),
        ioc: null,
        skipRegistry: true,
        now,
      },
    );
    expect(atMinStars.urls.some((u) => u.includes("/stargazers/history"))).toBe(true);

    const belowMinStars = repoTransport({ stargazers_count: 99, created_at: "2026-10-15T00:00:00Z" });
    await collectRepo(
      { owner: "canonical-org", repo: "app" },
      {
        gh: new GitHubClient({ transport: belowMinStars.transport, cacheDir: null, token: null }),
        ioc: null,
        skipRegistry: true,
        now,
      },
    );
    expect(belowMinStars.urls.some((u) => u.includes("/stargazers/history"))).toBe(false);

    const atMaxAge = repoTransport({ stargazers_count: 500, created_at: "2026-04-29T00:00:00Z" });
    await collectRepo(
      { owner: "canonical-org", repo: "app" },
      {
        gh: new GitHubClient({ transport: atMaxAge.transport, cacheDir: null, token: null }),
        ioc: null,
        skipRegistry: true,
        now,
      },
    );
    expect(atMaxAge.urls.some((u) => u.includes("/stargazers/history"))).toBe(true);

    const overMaxAge = repoTransport({ stargazers_count: 500, created_at: "2026-04-28T00:00:00Z" });
    await collectRepo(
      { owner: "canonical-org", repo: "app" },
      {
        gh: new GitHubClient({ transport: overMaxAge.transport, cacheDir: null, token: null }),
        ioc: null,
        skipRegistry: true,
        now,
      },
    );
    expect(overMaxAge.urls.some((u) => u.includes("/stargazers/history"))).toBe(false);
  });

  it("checks the IOC store against the canonical repo name after a GitHub redirect", async () => {
    const { transport, urls } = repoTransport({
      full_name: "canonical-org/app",
      owner: { login: "canonical-org", type: "User" },
      name: "app",
    });
    const ioc = IocStore.fromList(["canonical-org/app"], "test-feed");
    const d = await collectRepo(
      { owner: "old-org", repo: "app" },
      {
        gh: new GitHubClient({ transport, cacheDir: null, token: null }),
        ioc,
        skipRegistry: true,
        now: new Date("2026-11-18T00:00:00Z"),
      },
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
      const r2 = await http.get(
        "https://api.github.com/repos/org/priv",
        { Accept: "application/json", Authorization: "Bearer tok" },
        60_000,
      );
      expect(r2.response.status).toBe(200);
      expect(r2.fromNetwork).toBe(true);
      // Even with LURECHECK_CACHE_TTL_MS set, ttlMs=0 forces revalidation.
      process.env.LURECHECK_CACHE_TTL_MS = "99999999";
      const r3 = await http.get(
        "https://api.github.com/repos/org/priv",
        { Accept: "application/json", Authorization: "Bearer tok" },
        0,
      );
      expect(r3.fromNetwork).toBe(true);
      expect(calls).toBe(3);
    } finally {
      if (prevTtl === undefined) delete process.env.LURECHECK_CACHE_TTL_MS;
      else process.env.LURECHECK_CACHE_TTL_MS = prevTtl;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "restricts cache directories and cache files to owner-only permissions",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "lurecheck-perms-"));
      const prevUmask = process.umask(0o022);
      try {
        const transport: Transport = async (): Promise<HttpResponse> => ({
          status: 200,
          headers: {},
          body: '{"private":true}',
        });

        // Fresh cache directory creation under permissive umask 0022.
        const cacheDir = join(root, "lurecheck");
        const http = new Http({ transport, cacheDir });
        await http.get(
          "https://api.github.com/repos/org/priv",
          { Accept: "application/json", Authorization: "Bearer tok" },
          60_000,
        );

        const httpDir = join(cacheDir, "http");
        expect(statSync(cacheDir).mode & 0o777).toBe(0o700);
        expect(statSync(httpDir).mode & 0o777).toBe(0o700);
        expect(statSync(httpDir).mode & 0o077).toBe(0);

        const files = readdirSync(httpDir);
        const authedFile = files.find((f) => f.endsWith("_a.json"));
        expect(authedFile).toBeDefined();
        const authedMode = statSync(join(httpDir, authedFile!)).mode;
        expect(authedMode & 0o777).toBe(0o600);
        expect(authedMode & 0o077).toBe(0);

        // Pre-existing 0755 cache directories are hardened in place.
        const existingCacheDir = join(root, "existing", "lurecheck");
        const existingHttpDir = join(existingCacheDir, "http");
        mkdirSync(existingHttpDir, { recursive: true });
        chmodSync(existingCacheDir, 0o755);
        chmodSync(existingHttpDir, 0o755);

        const httpExisting = new Http({ transport, cacheDir: existingCacheDir });
        await httpExisting.get(
          "https://api.github.com/repos/org/priv2",
          { Accept: "application/json", Authorization: "Bearer tok" },
          60_000,
        );
        expect(statSync(existingCacheDir).mode & 0o777).toBe(0o700);
        expect(statSync(existingHttpDir).mode & 0o777).toBe(0o700);
      } finally {
        process.umask(prevUmask);
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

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
      await expect(httpDown.get("https://example.com/ioc.csv", { Accept: "text/plain" }, 0)).rejects.toThrow(
        "fetch failed",
      );

      // If stale entry exceeds maxStaleMs, do NOT serve stale cache.
      entry.fetchedAt = Date.now() - 2 * 60 * 60 * 1000;
      writeFileSync(cacheFile, JSON.stringify(entry));
      await expect(httpDown.get("https://example.com/ioc.csv", { Accept: "text/plain" }, 1000)).rejects.toThrow(
        "fetch failed",
      );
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
          headers: {
            "x-ratelimit-resource": "core",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600),
          },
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
    const statusTransport =
      (status: number): Transport =>
      async () => ({ status, headers: {}, body: "{}" });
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
      {
        gh: new GitHubClient({ transport: timeoutTransport, cacheDir: null, token: null }),
        ioc: null,
        skipRegistry: true,
      },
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
        return record("readme", 110, signal, {
          status: 200,
          headers: {},
          body: "# GitHub MCP Server\nRun `npx github-mcp-server`",
        });
      }
      if (url.includes("/git/trees/")) {
        return record("tree", 50, signal, {
          status: 200,
          headers: {},
          body: '{"truncated":false,"tree":[{"path":"go.mod","type":"blob","size":100}]}',
        });
      }
      if (url.includes("/releases?")) {
        return record("releases", 50, signal, { status: 200, headers: {}, body: "[]" });
      }
      if (url.endsWith("/orgs/github")) {
        return record("owner", 50, signal, {
          status: 200,
          headers: {},
          body: JSON.stringify({
            login: "github",
            type: "Organization",
            created_at: "2008-05-11T00:00:00Z",
            followers: 10000,
            public_repos: 500,
            is_verified: true,
          }),
        });
      }
      if (url.includes("registry.modelcontextprotocol.io")) {
        return record("mcpRegistry", 50, signal, {
          status: 200,
          headers: {},
          body: JSON.stringify({
            servers: [
              {
                server: {
                  name: "com.github/github-mcp-server",
                  repository: { url: "https://github.com/github/github-mcp-server" },
                },
              },
            ],
          }),
        });
      }
      if (url.endsWith("/repos/alice/github-mcp-server")) {
        return record("impersonation", 40, signal, { status: 404, headers: {}, body: '{"message":"Not Found"}' });
      }
      return { status: 404, headers: {}, body: "{}" };
    };

    const checker = new Checker({
      transport,
      cacheDir: null,
      token: null,
      now: () => new Date("2026-11-18T00:00:00Z"),
    });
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
      {
        gh: new GitHubClient({ transport: notFoundTransport, cacheDir: null, token: null }),
        ioc: delayedIoc,
        skipRegistry: true,
      },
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
      {
        gh: new GitHubClient({ transport: errorTransport, cacheDir: null, token: null }),
        ioc: delayedIoc,
        skipRegistry: true,
      },
    );
    expect(dMetaErr.missing).toContain("meta");
    expect(dMetaErr.ioc).toEqual({ source: "async-feed" });
  });

  it("aborts repo requests cleanly on caller cancel without aborting the shared IOC load or causing unhandled rejections", async () => {
    const abortedUrls: string[] = [];
    const transport: Transport = (url, _headers, signal) =>
      new Promise<HttpResponse>((_resolve, reject) => {
        if (signal?.aborted) {
          abortedUrls.push(url);
          reject(new Error("aborted"));
          return;
        }
        signal?.addEventListener("abort", () => {
          abortedUrls.push(url);
          reject(new Error("aborted"));
        });
      });

    const ac = new AbortController();
    const checker = new Checker({ transport, cacheDir: null, token: null });
    const pending = checker.check("npm:github-mcp-server", { signal: ac.signal });
    setTimeout(() => ac.abort(), 15);
    const res = await pending;
    expect(res.verdict).toBe("incomplete");
    expect(res.coverage.complete).toBe(false);
    expect(res.coverage.missing).toEqual(["npm"]);
    expect(res.coverage.reason).toBe("fetch-errors");
    expect(abortedUrls).toHaveLength(1);
    expect(abortedUrls[0]).toContain("registry.npmjs.org");
  });
});

describe("IOC stale-if-error fallback, abort isolation, and coverage reporting", () => {
  const IOC_URL = "https://example.com/malicious.csv";

  function ageCacheDir(dir: string, ageMs: number): number {
    const httpDir = join(dir, "http");
    const ts = Date.now() - ageMs;
    for (const file of readdirSync(httpDir)) {
      const full = join(httpDir, file);
      const entry = JSON.parse(readFileSync(full, "utf8")) as { fetchedAt: number };
      entry.fetchedAt = ts;
      writeFileSync(full, JSON.stringify(entry));
    }
    return ts;
  }

  function cleanRepoTransport(iocHandler: (url: string, signal?: AbortSignal) => Promise<HttpResponse>): Transport {
    return async (url, _headers, signal): Promise<HttpResponse> => {
      if (url.includes("raw.githubusercontent.com/island-io/")) {
        return iocHandler(url, signal);
      }
      if (url.endsWith("/repos/acme/clean") || url.endsWith("/repos/evil/lure")) {
        const isEvil = url.endsWith("/repos/evil/lure");
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            full_name: isEvil ? "evil/lure" : "acme/clean",
            owner: { login: isEvil ? "evil" : "acme", type: "User" },
            name: isEvil ? "lure" : "clean",
            description: "demo",
            fork: false,
            archived: false,
            stargazers_count: 10,
            forks_count: 1,
            subscribers_count: 1,
            open_issues_count: 0,
            has_issues: true,
            topics: [],
            language: "TypeScript",
            created_at: "2024-01-01T00:00:00Z",
            pushed_at: "2026-11-01T00:00:00Z",
            default_branch: "main",
            size: 10,
          }),
        };
      }
      if (url.includes("/readme")) return { status: 200, headers: {}, body: "# demo" };
      if (url.includes("/commits")) return { status: 200, headers: {}, body: "[]" };
      if (url.includes("/git/trees/")) return { status: 200, headers: {}, body: '{"truncated":false,"tree":[]}' };
      if (url.includes("/releases")) return { status: 200, headers: {}, body: "[]" };
      if (url.includes("/users/")) {
        return {
          status: 200,
          headers: {},
          body: '{"login":"acme","type":"User","created_at":"2020-01-01T00:00:00Z","followers":10,"public_repos":5}',
        };
      }
      if (url.includes("/search/repositories")) return { status: 200, headers: {}, body: '{"items":[]}' };
      return { status: 404, headers: {}, body: "{}" };
    };
  }

  it("Http.get with staleIfError returns expired (>24h) cached 200 on network error or non-200 and stays strict on ttlMs=0", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-ioc-http-"));
    try {
      const okHttp = new Http({
        transport: async () => ({ status: 200, headers: {}, body: "evil/lure\n" }),
        cacheDir: dir,
      });
      const r1 = await okHttp.get(IOC_URL, { Accept: "text/plain" }, 24 * 60 * 60 * 1000, undefined, {
        staleIfError: true,
      });
      expect(r1.response.status).toBe(200);
      expect(r1.stale).toBe(false);

      // Expire well beyond the 24h TTL and DEFAULT_MAX_STALE_MS (48h old).
      const oldTs = ageCacheDir(dir, 48 * 60 * 60 * 1000);

      // Network failure -> returns stale 200.
      const netErrHttp = new Http({
        transport: async () => {
          throw new TypeError("fetch failed");
        },
        cacheDir: dir,
      });
      const rNet = await netErrHttp.get(IOC_URL, { Accept: "text/plain" }, 24 * 60 * 60 * 1000, undefined, {
        staleIfError: true,
      });
      expect(rNet.stale).toBe(true);
      expect(rNet.fromNetwork).toBe(false);
      expect(rNet.fetchedAt).toBe(oldTs);
      expect(rNet.response.body).toBe("evil/lure\n");

      // Non-200 (404 / 503) -> returns stale 200 and does NOT overwrite the cached 200 on disk.
      const http404 = new Http({
        transport: async () => ({ status: 404, headers: {}, body: "Not Found" }),
        cacheDir: dir,
      });
      const r404 = await http404.get(IOC_URL, { Accept: "text/plain" }, 24 * 60 * 60 * 1000, undefined, {
        staleIfError: true,
      });
      expect(r404.stale).toBe(true);
      expect(r404.response.status).toBe(200);
      expect(r404.response.body).toBe("evil/lure\n");

      // ttlMs === 0 stays strict even with staleIfError: true.
      await expect(
        netErrHttp.get(IOC_URL, { Accept: "text/plain" }, 0, undefined, { staleIfError: true }),
      ).rejects.toThrow("fetch failed");
      const rStrict404 = await http404.get(IOC_URL, { Accept: "text/plain" }, 0, undefined, { staleIfError: true });
      expect(rStrict404.response.status).toBe(404);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("IocStore.load populates entries from expired disk cache on network error or HTTP 503 and tracks stale separately", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-ioc-store-"));
    try {
      const sources = [{ id: "test-ioc", url: IOC_URL, attribution: "Test IOC Feed" }];
      const warmHttp = new Http({
        transport: async () => ({ status: 200, headers: {}, body: "repository,zip_sha256\nevil/lure,abc\n" }),
        cacheDir: dir,
      });
      const fresh = await IocStore.load(warmHttp, { sources });
      expect(fresh.loaded).toEqual(["test-ioc"]);
      expect(fresh.stale).toEqual([]);
      expect(fresh.failed).toEqual([]);
      expect(fresh.lookup({ owner: "evil", repo: "lure" })).toEqual({ source: "Test IOC Feed" });

      // Expire beyond 24h TTL (36h old).
      const oldTs = ageCacheDir(dir, 36 * 60 * 60 * 1000);

      for (const transport of [
        (async () => {
          throw new TypeError("fetch failed");
        }) as Transport,
        (async () => ({ status: 503, headers: {}, body: "Service Unavailable" })) as Transport,
      ]) {
        const store = await IocStore.load(new Http({ transport, cacheDir: dir }), { sources });
        expect(store.loaded).toEqual([]);
        expect(store.stale).toEqual(["test-ioc"]);
        expect(store.failed).toEqual([]);
        expect(store.staleFetchedAt).toBe(oldTs);
        expect(store.size).toBe(1);
        expect(store.lookup({ owner: "evil", repo: "lure" })).toEqual({ source: "Test IOC Feed" });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("decouples Checker.ioc from caller aborts so caller B still receives the loaded IocStore and iocNeedsRetry stays false", async () => {
    let iocCalls = 0;
    let resolveIoc!: (res: HttpResponse) => void;
    const transport: Transport = (url) => {
      if (url.includes("raw.githubusercontent.com/island-io/")) {
        iocCalls++;
        return new Promise<HttpResponse>((resolve) => {
          resolveIoc = resolve;
        });
      }
      return Promise.resolve({ status: 404, headers: {}, body: "{}" });
    };

    const checker = new Checker({ transport, cacheDir: null, token: null });
    const acA = new AbortController();
    const acB = new AbortController();

    const pA = checker.ioc(acA.signal);
    const pB = checker.ioc(acB.signal);

    // Caller A aborts mid-flight.
    acA.abort();
    expect(await pA).toBeNull();

    // Shared IOC load finishes in the background.
    resolveIoc({ status: 200, headers: {}, body: "repository,zip_sha256\nevil/lure,deadbeef\n" });

    const storeB = await pB;
    expect(storeB).not.toBeNull();
    expect(storeB!.loaded).toEqual(["island-agentbaiting-2026-07"]);
    expect(storeB!.lookup({ owner: "evil", repo: "lure" })).toBeTruthy();

    // Subsequent caller reuses the loaded store without retrying; iocNeedsRetry stayed false.
    const storeC = await checker.ioc();
    expect(storeC).toBe(storeB);
    expect(iocCalls).toBe(1);
    expect((checker as unknown as { iocNeedsRetry: boolean }).iocNeedsRetry).toBe(false);
  });

  it("records ioc in coverage.missing when IOC load fails without cache, and omits it when IOC is disabled", async () => {
    const failingIocTransport = cleanRepoTransport(async () => {
      throw new TypeError("fetch failed");
    });

    // IOC enabled, no cache, fetch fails -> missing: ["ioc"], complete: false, verdict stays no-lure-signals (exit 0).
    const checkerEnabled = new Checker({
      transport: failingIocTransport,
      cacheDir: null,
      token: null,
      skipRegistry: true,
    });
    const resMissing = await checkerEnabled.check("acme/clean");
    expect(resMissing.verdict).toBe("no-lure-signals");
    expect(resMissing.coverage.complete).toBe(false);
    expect(resMissing.coverage.missing).toEqual(["ioc"]);

    // IOC explicitly disabled (ioc: null / --no-ioc / LURECHECK_NO_IOC=1) -> missing does NOT include ioc.
    const checkerDisabled = new Checker({
      transport: failingIocTransport,
      cacheDir: null,
      token: null,
      ioc: null,
      skipRegistry: true,
    });
    const resDisabled = await checkerDisabled.check("acme/clean");
    expect(resDisabled.verdict).toBe("no-lure-signals");
    expect(resDisabled.coverage.complete).toBe(true);
    expect(resDisabled.coverage.missing).toEqual([]);
  });

  it("reports a missing public list even when a local list loaded", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-ioc-local-"));
    const localFile = join(dir, "local.txt");
    writeFileSync(localFile, "mine/blocked\n");
    vi.stubEnv("LURECHECK_IOC_FILE", localFile);
    try {
      const transport = cleanRepoTransport(async () => {
        throw new TypeError("fetch failed");
      });
      const checker = new Checker({ transport, cacheDir: null, token: null, skipRegistry: true });
      expect((await checker.ioc())!.lookup({ owner: "mine", repo: "blocked" })).toBeTruthy();
      expect((await checker.check("acme/clean")).coverage.missing).toEqual(["ioc"]);
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("retries a stale list after a minute instead of keeping it for a day", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-ioc-retry-"));
    let online = true;
    let calls = 0;
    const transport = cleanRepoTransport(async () => {
      calls++;
      if (!online) throw new TypeError("fetch failed");
      return { status: 200, headers: {}, body: "repository\nevil/lure\n" };
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await new Checker({ transport, cacheDir: dir, token: null }).ioc();
      vi.setSystemTime(Date.now() + 36 * 60 * 60 * 1000);
      online = false;
      const checker = new Checker({ transport, cacheDir: dir, token: null });
      expect((await checker.ioc())!.stale).toHaveLength(1);

      online = true;
      await checker.ioc();
      expect(calls).toBe(2);
      vi.setSystemTime(Date.now() + 61 * 1000);
      const store = (await checker.ioc())!;
      expect(calls).toBe(3);
      expect(store.stale).toEqual([]);
      expect(store.loaded).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("dispose cancels a list download still in flight", async () => {
    let aborted = false;
    const transport: Transport = (_url, _headers, signal) =>
      new Promise((_resolve, reject) => {
        signal!.addEventListener("abort", () => {
          aborted = true;
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    const checker = new Checker({ transport, cacheDir: null, token: null });
    const pending = checker.ioc();
    checker.dispose();
    await pending;
    expect(aborted).toBe(true);
  });

  it("matches known-malicious repos from expired IOC cache on 503 while keeping clean repos at no-lure-signals with iocStale", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-ioc-e2e-"));
    try {
      const warmTransport = cleanRepoTransport(async () => ({
        status: 200,
        headers: {},
        body: "repository,zip_sha256\nevil/lure,abc\n",
      }));
      const warmChecker = new Checker({ transport: warmTransport, cacheDir: dir, token: null, skipRegistry: true });
      expect((await warmChecker.check("evil/lure")).verdict).toBe("known-malicious");

      // Expire cache beyond 24h TTL.
      ageCacheDir(dir, 36 * 60 * 60 * 1000);

      const outageTransport = cleanRepoTransport(async () => ({
        status: 503,
        headers: {},
        body: "Service Unavailable",
      }));
      const offlineChecker = new Checker({
        transport: outageTransport,
        cacheDir: dir,
        token: null,
        skipRegistry: true,
      });

      const evilRes = await offlineChecker.check("evil/lure");
      expect(evilRes.verdict).toBe("known-malicious");
      expect(evilRes.coverage.complete).toBe(true);
      expect(evilRes.coverage.missing).toEqual([]);
      expect(evilRes.coverage.iocStale).toBe(true);
      expect(evilRes.coverage.iocStaleFetchedAt).toBeTruthy();

      const cleanRes = await offlineChecker.check("acme/clean");
      expect(cleanRes.verdict).toBe("no-lure-signals");
      expect(cleanRes.coverage.complete).toBe(true);
      expect(cleanRes.coverage.missing).toEqual([]);
      expect(cleanRes.coverage.iocStale).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("loads externally refreshed IOC disk cache on the next check without waiting 60 seconds", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-ioc-external-"));
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let iocFetchCalls = 0;
      const offlineTransport = cleanRepoTransport(async () => {
        iocFetchCalls++;
        throw new TypeError("fetch failed");
      });

      const checker = new Checker({
        transport: offlineTransport,
        cacheDir: dir,
        token: null,
        skipRegistry: true,
      });

      // Initial check fails to load IOC (no cache yet) -> iocNeedsRetry is true.
      const before = await checker.check("evil/lure");
      expect(before.verdict).toBe("no-lure-signals");
      expect(before.coverage.missing).toEqual(["ioc"]);
      expect(iocFetchCalls).toBe(1);

      // Still offline and no external update -> enforces 60s IOC_RETRY_MS without extra network calls.
      vi.setSystemTime(Date.now() + 5_000);
      const stillMissing = await checker.check("evil/lure");
      expect(stillMissing.coverage.missing).toEqual(["ioc"]);
      expect(iocFetchCalls).toBe(1);

      // Simulate `lurecheck update-ioc` writing a fresh IOC cache entry to disk from another process.
      const updaterHttp = new Http({
        cacheDir: dir,
        transport: async () => ({
          status: 200,
          headers: {},
          body: "repository,zip_sha256\nevil/lure,deadbeef\n",
        }),
      });
      await updaterHttp.get(
        "https://raw.githubusercontent.com/island-io/island-security-research-artifacts/main/agentbaiting/malicious-repositories-and-zip-hashes-2026-07.csv",
        { Accept: "text/plain" },
        0,
      );

      // Next check immediately detects the refreshed disk cache (still well within 60s) with zero IOC network calls.
      vi.setSystemTime(Date.now() + 1_000);
      const after = await checker.check("evil/lure");
      expect(after.verdict).toBe("known-malicious");
      expect(after.coverage.complete).toBe(true);
      expect(after.coverage.missing).toEqual([]);
      expect(after.coverage.iocStale).toBeUndefined();
      expect(iocFetchCalls).toBe(1);
    } finally {
      vi.useRealTimers();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("response body and README size caps", () => {
  it("readResponseBody truncates oversized streams cleanly, retains initial bytes, and cancels the stream", async () => {
    let canceled = false;
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        if (pulled > 100) {
          controller.close();
          return;
        }
        controller.enqueue(new TextEncoder().encode("A".repeat(1024)));
      },
      cancel() {
        canceled = true;
      },
    });
    const res = new Response(stream);
    const body = await readResponseBody(res, 2500);
    expect(body).toBe("A".repeat(2500));
    expect(canceled).toBe(true);
    expect(pulled).toBeLessThan(10);
  });

  it("rejects an oversized body that must arrive whole instead of cutting it", async () => {
    await expect(readResponseBody(new Response(`{"a":"${"x".repeat(5000)}"}`), 1000, true)).rejects.toThrow(
      "exceeds 1000 bytes",
    );
    expect(await readResponseBody(new Response('{"a":1}'), 1000, true)).toBe('{"a":1}');
  });

  it("collectRepo passes MAX_README_BYTES to transport and caps oversized READMEs without failing", async () => {
    let seenReadmeCap: number | undefined;
    const prefix = "# Intro\nDownload https://raw.githubusercontent.com/a/big/main/app.zip\n";
    const oversizedReadme = prefix + "x".repeat(MAX_README_BYTES + 50_000);
    const transport: Transport = async (url, _headers, _signal, opts): Promise<HttpResponse> => {
      if (url.endsWith("/repos/a/big")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            full_name: "a/big",
            owner: { login: "a", type: "User" },
            name: "big",
            stargazers_count: 10,
            forks_count: 1,
            subscribers_count: 1,
            open_issues_count: 0,
            has_issues: true,
            default_branch: "main",
            created_at: "2024-01-01T00:00:00Z",
          }),
        };
      }
      if (url.endsWith("/repos/a/big/readme")) {
        seenReadmeCap = opts?.maxBodyBytes;
        return { status: 200, headers: {}, body: oversizedReadme };
      }
      if (url.includes("/commits")) return { status: 200, headers: {}, body: "[]" };
      if (url.includes("/git/trees/")) return { status: 200, headers: {}, body: '{"truncated":false,"tree":[]}' };
      if (url.includes("/releases")) return { status: 200, headers: {}, body: "[]" };
      if (url.includes("/users/"))
        return {
          status: 200,
          headers: {},
          body: '{"login":"a","type":"User","created_at":"2020-01-01T00:00:00Z","followers":5,"public_repos":5}',
        };
      return { status: 404, headers: {}, body: "{}" };
    };

    const d = await collectRepo(
      { owner: "a", repo: "big" },
      { gh: new GitHubClient({ transport, cacheDir: null, token: null }), ioc: null, skipRegistry: true },
    );
    expect(seenReadmeCap).toBe(MAX_README_BYTES);
    expect(d.missing).toEqual([]);
    expect(d.readme).toBeDefined();
    expect(d.readme!.length).toBe(MAX_README_BYTES);
    expect(d.readme!.startsWith(prefix)).toBe(true);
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
        if (url.endsWith("/repos/thedotmack/claude-mem/readme"))
          return { status: 200, headers: {}, body: "# claude-mem" };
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
    const httpEntries = new Http({
      transport,
      cacheDir: null,
      memoryCacheMaxEntries: 2,
      memoryCacheMaxBytes: 1024 * 1024,
    });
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
    expect(fetched).toEqual([
      "https://example.com/a",
      "https://example.com/b",
      "https://example.com/c",
      "https://example.com/b",
    ]);

    // Byte-size LRU bound: each entry is ~130 bytes (100-byte body + URL), cap at 200 bytes -> holds at most 1 entry.
    const byteFetched: string[] = [];
    const byteTransport: Transport = async (url): Promise<HttpResponse> => {
      byteFetched.push(url);
      if (url.endsWith("/huge")) {
        return { status: 200, headers: {}, body: "x".repeat(500) };
      }
      return { status: 200, headers: {}, body: "a".repeat(100) };
    };
    const httpBytes = new Http({
      transport: byteTransport,
      cacheDir: null,
      memoryCacheMaxEntries: 10,
      memoryCacheMaxBytes: 200,
    });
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

  it("prefers a newer copy that another process wrote to disk over an expired one in memory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-http-shared-"));
    let version = 1;
    let online = true;
    let calls = 0;
    const transport: Transport = async () => {
      calls++;
      if (!online) throw new TypeError("fetch failed");
      return { status: 200, headers: {}, body: `v${version}` };
    };
    const url = "https://example.com/list";
    const headers = { Accept: "text/plain" };
    const ttl = 15 * 60 * 1000;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const server = new Http({ transport, cacheDir: dir });
      const other = new Http({ transport, cacheDir: dir });
      await server.get(url, headers, ttl);

      vi.setSystemTime(Date.now() + ttl + 1);
      version = 2;
      await other.get(url, headers, 0);
      calls = 0;
      const fresh = await server.get(url, headers, ttl);
      expect(fresh.response.body).toBe("v2");
      expect(calls).toBe(0);

      // Offline, the newest copy is the right fallback too.
      vi.setSystemTime(Date.now() + ttl + 1);
      version = 3;
      await other.get(url, headers, 0);
      vi.setSystemTime(Date.now() + ttl + 1);
      online = false;
      const stale = await server.get(url, headers, ttl);
      expect(stale.stale).toBe(true);
      expect(stale.response.body).toBe("v3");
    } finally {
      vi.useRealTimers();
      rmSync(dir, { recursive: true, force: true });
    }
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

describe("PyPI streaming prefix extraction and trimmed caching", () => {
  function chunkedStream(
    payload: Uint8Array,
    chunkSize: number,
  ): { stream: ReadableStream<Uint8Array>; stats: { bytesSent: number; canceled: boolean } } {
    const stats = { bytesSent: 0, canceled: false };
    let offset = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= payload.byteLength) {
          controller.close();
          return;
        }
        const end = Math.min(offset + chunkSize, payload.byteLength);
        const chunk = payload.subarray(offset, end);
        offset = end;
        stats.bytesSent += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel() {
        stats.canceled = true;
      },
    });
    return { stream, stats };
  }

  it("fetchTransport cancels a 3.3 MB boto3-shaped stream once info closes, reading under 32 KB", async () => {
    const infoObj = {
      name: "boto3",
      version: "1.35.99",
      summary: "The AWS SDK for Python",
      description: `Boto3 docs ${"x".repeat(6000)}`,
      home_page: "https://github.com/boto/boto3",
      project_urls: {
        Documentation: "https://boto3.amazonaws.com/v1/documentation/api/latest/index.html",
        Source: "https://github.com/boto/boto3",
      },
    };
    const releasesPadding = `"releases":{"1.0.0":[{"comment_text":"${"r".repeat(3_350_000)}"}]}`;
    const fullPayload = `{"info":${JSON.stringify(infoObj)},"last_serial":123456,${releasesPadding}}`;
    const bytes = new TextEncoder().encode(fullPayload);
    expect(bytes.byteLength).toBeGreaterThan(3_300_000);

    const { stream, stats } = chunkedStream(bytes, 4096);
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(stream, { status: 200, headers: { "content-type": "application/json", etag: '"boto3-etag"' } }),
      );
    try {
      const res = await fetchTransport("https://pypi.org/pypi/boto3/json", { Accept: "application/json" }, undefined, {
        jsonPrefixKey: "info",
      });
      expect(res.status).toBe(200);
      expect(res.headers.etag).toBe('"boto3-etag"');
      expect(stats.canceled).toBe(true);
      expect(stats.bytesSent).toBeLessThan(32 * 1024);
      const parsed = JSON.parse(res.body) as { info: typeof infoObj };
      expect(parsed.info).toEqual(infoObj);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("handles chunk-split multi-byte UTF-8, braces inside strings, and escaped quotes/backslashes", async () => {
    const infoObj = {
      name: "tricky-pkg",
      version: "2.3.4",
      summary: 'Emoji 🚀 Euro € braces }{{{}}} quote \\" slash \\\\ combo \\\\" } end',
      description: 'Path C:\\\\users\\\\"quoted}"\\\\{nested}',
      home_page: "https://example.com",
      project_urls: {
        Repository: "https://github.com/acme/tricky-pkg",
      },
      nested: { a: { b: "}}}" } },
    };
    const fullPayload = `{"info":${JSON.stringify(infoObj)},"releases":{"2.3.4":[{"padding":"${"z".repeat(65_536)}"}]}}`;
    const bytes = new TextEncoder().encode(fullPayload);

    // Test 1-byte chunks so every multi-byte UTF-8 sequence and every `\` / `"` escape is split across chunks.
    const { stream, stats } = chunkedStream(bytes, 1);
    const body = await readJsonObjectPrefix(new Response(stream), "info");
    expect(stats.canceled).toBe(true);
    expect(stats.bytesSent).toBeLessThan(2048);
    expect(JSON.parse(body)).toEqual({ info: infoObj });
  });

  it("falls back to reading the full body when info is not the leading key", async () => {
    const payload = JSON.stringify({
      last_serial: 99,
      releases: { "1.0.0": [] },
      info: {
        version: "1.0.0",
        home_page: "https://github.com/acme/reordered",
        project_urls: null,
      },
    });
    const bytes = new TextEncoder().encode(payload);
    const { stream, stats } = chunkedStream(bytes, 16);
    const body = await readJsonObjectPrefix(new Response(stream), "info");
    expect(stats.canceled).toBe(false);
    expect(stats.bytesSent).toBe(bytes.byteLength);
    expect(JSON.parse(body)).toEqual(JSON.parse(payload));
  });

  it("does not fabricate a closing brace or cache when the stream is truncated before info closes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-pypi-trunc-"));
    try {
      const truncated = '{"info":{"version":"1.0.0","description":"unterminated';
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(truncated, { status: 200 }));
      try {
        const http = new Http({ transport: fetchTransport, cacheDir: dir });
        await expect(lookupPypi(http, "broken-pkg")).rejects.toThrow(SyntaxError);
        // Must not have written a corrupted cache file to disk.
        const httpCacheDir = join(dir, "http");
        expect(() => readdirSync(httpCacheDir)).toThrow();
      } finally {
        fetchSpy.mockRestore();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falls back to readResponseBody on HTTP 404 and 5xx responses and preserves lookupPypi behavior", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response('{"message":"Not Found"}', { status: 404 }))
      .mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }));
    try {
      const http = new Http({ transport: fetchTransport, cacheDir: null });
      expect(await lookupPypi(http, "missing-pkg")).toBeNull();
      await expect(lookupPypi(http, "flaky-pkg")).rejects.toMatchObject({
        name: "HttpStatusError",
        status: 503,
        reason: "server-error",
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("reads the dates of a short PyPI release history and gives up on a long one", async () => {
    const info = { version: "1.0.0", project_urls: { Source: "https://github.com/acme/tool" } };
    const file = { upload_time_iso_8601: "2026-11-17T10:00:00Z" };
    const lookup = async (rest: Record<string, unknown>, failAfter = Number.POSITIVE_INFINITY) => {
      const bytes = new TextEncoder().encode(JSON.stringify({ info, ...rest }));
      let sent = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= bytes.length) return controller.close();
          if (sent >= failAfter) return controller.error(new Error("connection reset"));
          controller.enqueue(bytes.slice(sent, sent + 16_384));
          sent += 16_384;
        },
      });
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(stream, { status: 200 }));
      try {
        return { result: await lookupPypi(new Http({ cacheDir: null }), "tool"), sent };
      } finally {
        fetchSpy.mockRestore();
      }
    };
    const repository = { owner: "acme", repo: "tool" };

    const short = await lookup({ releases: { "1.0.0": [file] }, urls: [file] });
    expect(short.result).toEqual({
      name: "tool",
      repository,
      latest: "1.0.0",
      createdAt: "2026-11-17T10:00:00Z",
      publishedAt: "2026-11-17T10:00:00Z",
    });

    const long = await lookup({ releases: { "1.0.0": [{ ...file, comment_text: "x".repeat(4_000_000) }] } });
    expect(long.result).toEqual({ name: "tool", repository, latest: "1.0.0" });
    expect(long.sent).toBeLessThan(400_000);

    const cut = await lookup({ releases: { "1.0.0": [{ ...file, comment_text: "x".repeat(200_000) }] } }, 50_000);
    expect(cut.result).toEqual({ name: "tool", repository, latest: "1.0.0" });
  });

  it("caches only trimmed PyPI metadata in memory and on disk while preserving ETag 304 revalidation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-pypi-cache-"));
    try {
      const seenIfNoneMatch: Array<string | undefined> = [];
      let calls = 0;
      const transport: Transport = async (_url, headers): Promise<HttpResponse> => {
        calls++;
        seenIfNoneMatch.push(headers["If-None-Match"]);
        if (calls === 2) {
          return { status: 304, headers: { etag: '"pypi-v1"' }, body: "" };
        }
        return {
          status: 200,
          headers: { etag: '"pypi-v1"', "content-type": "application/json" },
          body: JSON.stringify({
            info: {
              name: "pydantic",
              version: "2.10.0",
              summary: "Data validation using Python type hints",
              description: "Huge README ".repeat(10_000),
              home_page: "https://docs.pydantic.dev/",
              project_urls: {
                Source: "https://github.com/pydantic/pydantic",
                Homepage: "https://docs.pydantic.dev/",
              },
              classifiers: ["Programming Language :: Python :: 3"],
            },
            releases: {
              "2.10.0": [{ filename: "pydantic-2.10.0.tar.gz", comment_text: "x".repeat(500_000) }],
            },
          }),
        };
      };

      const http = new Http({ transport, cacheDir: dir });
      const info1 = await lookupPypi(http, "pydantic");
      expect(info1).toEqual({
        name: "pydantic",
        repository: { owner: "pydantic", repo: "pydantic" },
        latest: "2.10.0",
      });

      // Inspect the disk cache entry: must be compact (< 2 KB), trimmed to 3 fields and the dates, and keep etag.
      const files = readdirSync(join(dir, "http"));
      expect(files).toHaveLength(1);
      const cachePath = join(dir, "http", files[0]!);
      const rawDisk = readFileSync(cachePath, "utf8");
      expect(Buffer.byteLength(rawDisk, "utf8")).toBeLessThan(2048);
      const diskEntry = JSON.parse(rawDisk) as {
        headers: Record<string, string>;
        body: string;
        fetchedAt: number;
      };
      expect(diskEntry.headers.etag).toBe('"pypi-v1"');
      expect(JSON.parse(diskEntry.body)).toEqual({
        info: {
          version: "2.10.0",
          home_page: "https://docs.pydantic.dev/",
          project_urls: {
            Source: "https://github.com/pydantic/pydantic",
            Homepage: "https://docs.pydantic.dev/",
          },
        },
        times: {},
      });

      // Expire the cache entry on disk and use a fresh Http instance to verify If-None-Match + 304.
      diskEntry.fetchedAt = Date.now() - 24 * 60 * 60 * 1000;
      writeFileSync(cachePath, JSON.stringify(diskEntry));

      const http2 = new Http({ transport, cacheDir: dir });
      const info2 = await lookupPypi(http2, "pydantic");
      expect(info2).toEqual(info1);
      expect(seenIfNoneMatch).toEqual([undefined, '"pypi-v1"']);
      expect(calls).toBe(2);

      // Verify a fresh Http instance reads the refreshed disk cache without hitting the network.
      const http3 = new Http({ transport, cacheDir: dir });
      const info3 = await lookupPypi(http3, "pydantic");
      expect(info3).toEqual(info1);
      expect(calls).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stays compatible with legacy unprojected disk cache files and stale-if-error callbacks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-pypi-legacy-"));
    try {
      // Seed cache via a regular Http.get without transformBody (simulating a pre-existing legacy disk cache entry).
      const seedHttp = new Http({
        cacheDir: dir,
        transport: async () => ({
          status: 200,
          headers: { etag: '"legacy-etag"' },
          body: JSON.stringify({
            info: {
              name: "legacy-pkg",
              version: "0.9.1",
              description: "Full legacy body",
              home_page: "https://github.com/acme/legacy-pkg",
              project_urls: null,
            },
            releases: { "0.9.1": [] },
          }),
        }),
      });
      await seedHttp.get("https://pypi.org/pypi/legacy-pkg/json", { Accept: "application/json" }, 60_000);

      // lookupPypi reads the legacy disk cache entry without cache-key invalidation.
      let networkCalls = 0;
      const http = new Http({
        cacheDir: dir,
        transport: async () => {
          networkCalls++;
          return { status: 503, headers: {}, body: "down" };
        },
      });
      expect(await lookupPypi(http, "legacy-pkg")).toEqual({
        name: "legacy-pkg",
        repository: { owner: "acme", repo: "legacy-pkg" },
        latest: "0.9.1",
      });
      expect(networkCalls).toBe(0);

      // Expire the entry within maxStaleMs and verify stale-if-error + onStale still work on 503.
      const files = readdirSync(join(dir, "http"));
      const cachePath = join(dir, "http", files[0]!);
      const entry = JSON.parse(readFileSync(cachePath, "utf8")) as { fetchedAt: number };
      const staleTs = Date.now() - 8 * 60 * 60 * 1000;
      entry.fetchedAt = staleTs;
      writeFileSync(cachePath, JSON.stringify(entry));

      const staleHttp = new Http({
        cacheDir: dir,
        transport: async () => {
          networkCalls++;
          return { status: 503, headers: {}, body: "down" };
        },
      });
      let reportedStaleAt: number | undefined;
      expect(
        await lookupPypi(staleHttp, "legacy-pkg", undefined, (ts) => {
          reportedStaleAt = ts;
        }),
      ).toEqual({
        name: "legacy-pkg",
        repository: { owner: "acme", repo: "legacy-pkg" },
        latest: "0.9.1",
      });
      expect(networkCalls).toBe(1);
      expect(reportedStaleAt).toBe(staleTs);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("GitHubClient search quota getters and speculative impersonation search overlap", () => {
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  function makeRepoTransport(opts: {
    commitsDelayMs?: number;
    step1DelayMs?: number;
    searchDelayMs?: number;
    stars?: number;
    commits?: unknown[];
    step1Repo?: HttpResponse;
    step1Commit?: HttpResponse;
    searchResponse?: HttpResponse | (() => Promise<HttpResponse>);
  }) {
    const timeline: Record<string, { start: number; end: number }> = {};
    const searchUrls: string[] = [];
    const t0 = performance.now();

    const record = async (key: string, delayMs: number, fn: () => Promise<HttpResponse>): Promise<HttpResponse> => {
      const start = performance.now() - t0;
      if (delayMs > 0) await sleep(delayMs);
      const res = await fn();
      const end = performance.now() - t0;
      timeline[key] = { start, end };
      return res;
    };

    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url.endsWith("/repos/faker/cool-tool")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            full_name: "faker/cool-tool",
            owner: { login: "faker", type: "User" },
            name: "cool-tool",
            description: "demo",
            fork: false,
            archived: false,
            stargazers_count: opts.stars ?? 5,
            forks_count: 0,
            subscribers_count: 1,
            open_issues_count: 0,
            has_issues: true,
            topics: [],
            created_at: "2026-11-01T00:00:00Z",
            default_branch: "main",
          }),
        };
      }
      if (url.endsWith("/repos/faker/cool-tool/commits?per_page=100")) {
        return record("commits", opts.commitsDelayMs ?? 0, async () => ({
          status: 200,
          headers: {},
          body: JSON.stringify(
            opts.commits ?? [
              {
                sha: "deadbeef",
                author: { login: "alice" },
                commit: { author: { name: "Alice" }, message: "feat: real" },
              },
            ],
          ),
        }));
      }
      if (url.endsWith("/repos/alice/cool-tool")) {
        return record("step1", opts.step1DelayMs ?? 0, async () => {
          return opts.step1Repo ?? { status: 404, headers: {}, body: '{"message":"Not Found"}' };
        });
      }
      if (url.endsWith("/repos/alice/cool-tool/commits/deadbeef")) {
        return opts.step1Commit ?? { status: 404, headers: {}, body: "{}" };
      }
      if (url.includes("/search/repositories?")) {
        searchUrls.push(url);
        return record("search", opts.searchDelayMs ?? 0, async () => {
          if (typeof opts.searchResponse === "function") return opts.searchResponse();
          return (
            opts.searchResponse ?? {
              status: 200,
              headers: { "x-ratelimit-resource": "search", "x-ratelimit-remaining": "25" },
              body: JSON.stringify({
                items: [
                  {
                    name: "cool-tool",
                    full_name: "acme/cool-tool",
                    stargazers_count: 9_000,
                    owner: { login: "acme" },
                  },
                ],
              }),
            }
          );
        });
      }
      if (url.endsWith("/repos/faker/cool-tool/readme")) return { status: 200, headers: {}, body: "# cool-tool" };
      if (url.includes("/git/trees/")) return { status: 200, headers: {}, body: '{"truncated":false,"tree":[]}' };
      if (url.includes("/releases?")) return { status: 200, headers: {}, body: "[]" };
      if (url.endsWith("/users/faker")) {
        return {
          status: 200,
          headers: {},
          body: '{"login":"faker","type":"User","created_at":"2026-10-01T00:00:00Z","followers":1,"public_repos":1}',
        };
      }
      return { status: 404, headers: {}, body: "{}" };
    };

    return { transport, timeline, searchUrls };
  }

  it("exposes searchRemaining, searchRateLimited, and isWaitOnSearchLimit on GitHubClient and forCheck views", async () => {
    let call = 0;
    const transport: Transport = async (url): Promise<HttpResponse> => {
      call++;
      if (url.includes("/search/repositories") && call === 1) {
        return {
          status: 200,
          headers: { "x-ratelimit-resource": "search", "x-ratelimit-remaining": "12" },
          body: '{"items":[]}',
        };
      }
      if (url.includes("/search/repositories") && call === 2) {
        return {
          status: 429,
          headers: {
            "x-ratelimit-resource": "search",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 60),
          },
          body: '{"message":"rate limit"}',
        };
      }
      return { status: 200, headers: {}, body: "{}" };
    };

    const root = new GitHubClient({ transport, cacheDir: null, token: "gho_test", waitOnSearchLimit: true });
    const view = root.forCheck();
    expect(root.searchRemaining).toBeNull();
    expect(root.searchRateLimited).toBe(false);
    expect(root.isWaitOnSearchLimit).toBe(true);
    expect(view.isWaitOnSearchLimit).toBe(true);

    await view.json("/search/repositories?q=a");
    expect(root.searchRemaining).toBe(12);
    expect(view.searchRemaining).toBe(12);
    expect(root.searchRateLimited).toBe(false);

    const noWait = new GitHubClient({ transport, cacheDir: null, token: "gho_test" });
    expect(noWait.isWaitOnSearchLimit).toBe(false);
    await expect(noWait.json("/search/repositories?q=b")).rejects.toThrow(/rate limit/i);
    expect(noWait.searchRateLimited).toBe(true);
    expect(noWait.searchRemaining).toBe(0);
    expect(noWait.rateLimited).toBe(false);

    noWait.resetLimits();
    expect(noWait.searchRateLimited).toBe(false);
    expect(noWait.searchRemaining).toBeNull();
  });

  it("starts /search/repositories before commits?per_page=100 finishes for authenticated eligible repos below 2,000 stars", async () => {
    const { transport, timeline, searchUrls } = makeRepoTransport({
      commitsDelayMs: 60,
      step1DelayMs: 20,
      searchDelayMs: 20,
    });
    const gh = new GitHubClient({ transport, cacheDir: null, token: "gho_test" });
    const data = await collectRepo(
      { owner: "faker", repo: "cool-tool" },
      { gh, ioc: null, skipRegistry: true, now: new Date("2026-11-18T00:00:00Z") },
    );

    expect(data.impersonation).toMatchObject({ original: "acme/cool-tool", method: "same-name" });
    expect(data.missing).toEqual([]);
    expect(searchUrls).toHaveLength(1);
    expect(timeline.search!.start).toBeLessThan(timeline.commits!.end);
  });

  it("keeps /search/repositories sequential after Step 1 for unauthenticated checks, waitOnSearchLimit, and low search quota", async () => {
    // 1. Unauthenticated
    {
      const { transport, timeline, searchUrls } = makeRepoTransport({
        commitsDelayMs: 40,
        step1DelayMs: 25,
        searchDelayMs: 10,
      });
      const gh = new GitHubClient({ transport, cacheDir: null, token: null });
      const data = await collectRepo(
        { owner: "faker", repo: "cool-tool" },
        { gh, ioc: null, skipRegistry: true, now: new Date("2026-11-18T00:00:00Z") },
      );
      expect(data.impersonation).toMatchObject({ original: "acme/cool-tool", method: "same-name" });
      expect(searchUrls).toHaveLength(1);
      expect(timeline.search!.start).toBeGreaterThanOrEqual(timeline.step1!.end - 1);
    }

    // 2. Batch mode with waitOnSearchLimit: true
    {
      const { transport, timeline, searchUrls } = makeRepoTransport({
        commitsDelayMs: 40,
        step1DelayMs: 25,
        searchDelayMs: 10,
      });
      const gh = new GitHubClient({ transport, cacheDir: null, token: "gho_test", waitOnSearchLimit: true });
      const data = await collectRepo(
        { owner: "faker", repo: "cool-tool" },
        { gh, ioc: null, skipRegistry: true, now: new Date("2026-11-18T00:00:00Z") },
      );
      expect(data.impersonation).toMatchObject({ original: "acme/cool-tool", method: "same-name" });
      expect(searchUrls).toHaveLength(1);
      expect(timeline.search!.start).toBeGreaterThanOrEqual(timeline.step1!.end - 1);
    }

    // 3. Low search quota remaining (< 5)
    {
      const {
        transport: repoTransport,
        timeline,
        searchUrls,
      } = makeRepoTransport({
        commitsDelayMs: 40,
        step1DelayMs: 25,
        searchDelayMs: 10,
      });
      const transport: Transport = async (url, headers, signal, opts) => {
        if (url.includes("/search/repositories?q=seed")) {
          return {
            status: 200,
            headers: { "x-ratelimit-resource": "search", "x-ratelimit-remaining": "4" },
            body: '{"items":[]}',
          };
        }
        return repoTransport(url, headers, signal, opts);
      };
      const root = new GitHubClient({ transport, cacheDir: null, token: "gho_test" });
      await root.json("/search/repositories?q=seed");
      expect(root.searchRemaining).toBe(4);

      const data = await collectRepo(
        { owner: "faker", repo: "cool-tool" },
        { gh: root.forCheck(), ioc: null, skipRegistry: true, now: new Date("2026-11-18T00:00:00Z") },
      );
      expect(data.impersonation).toMatchObject({ original: "acme/cool-tool", method: "same-name" });
      expect(searchUrls).toHaveLength(1);
      expect(timeline.search!.start).toBeGreaterThanOrEqual(timeline.step1!.end - 1);
    }

    // 4. Unauthenticated / waitOnSearchLimit does not spend a search call when Step 1 matches
    for (const opts of [{ token: null }, { token: "gho_test", waitOnSearchLimit: true }]) {
      const { transport, searchUrls } = makeRepoTransport({
        step1Repo: {
          status: 200,
          headers: {},
          body: JSON.stringify({ full_name: "alice/cool-tool", stargazers_count: 5_000, owner: { login: "alice" } }),
        },
        step1Commit: { status: 200, headers: {}, body: "deadbeef" },
      });
      const gh = new GitHubClient({ transport, cacheDir: null, ...opts });
      const data = await collectRepo(
        { owner: "faker", repo: "cool-tool" },
        { gh, ioc: null, skipRegistry: true, now: new Date("2026-11-18T00:00:00Z") },
      );
      expect(data.impersonation).toMatchObject({ original: "alice/cool-tool", method: "copied-history" });
      expect(searchUrls).toEqual([]);
    }
  });

  it("preserves Step 1 copied-history precedence and ignores rejecting speculative search without unhandled rejections", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const errorScenarios: Array<{ name: string; searchResponse: () => Promise<HttpResponse> }> = [
        {
          name: "rate-limit",
          searchResponse: async () => ({
            status: 429,
            headers: { "x-ratelimit-resource": "search", "x-ratelimit-remaining": "0" },
            body: '{"message":"API rate limit exceeded"}',
          }),
        },
        {
          name: "network-error",
          searchResponse: async () => {
            throw new Error("ECONNRESET");
          },
        },
      ];

      for (const scenario of errorScenarios) {
        const { transport } = makeRepoTransport({
          commitsDelayMs: 15,
          searchDelayMs: 5,
          step1Repo: {
            status: 200,
            headers: {},
            body: JSON.stringify({ full_name: "alice/cool-tool", stargazers_count: 5_000, owner: { login: "alice" } }),
          },
          step1Commit: { status: 200, headers: {}, body: "deadbeef" },
          searchResponse: scenario.searchResponse,
        });
        const gh = new GitHubClient({ transport, cacheDir: null, token: "gho_test" });
        const data = await collectRepo(
          { owner: "faker", repo: "cool-tool" },
          { gh, ioc: null, skipRegistry: true, now: new Date("2026-11-18T00:00:00Z") },
        );
        expect(data.impersonation, scenario.name).toMatchObject({
          original: "alice/cool-tool",
          method: "copied-history",
          copiedSha: "deadbeef",
        });
        expect(data.missing, scenario.name).not.toContain("impersonation");
        expect(data.rateLimited, scenario.name).toBe(false);
      }

      // Direct findImpersonation check with a budget-rejected speculative search promise.
      const { transport: directTransport } = makeRepoTransport({
        step1Repo: {
          status: 200,
          headers: {},
          body: JSON.stringify({ full_name: "alice/cool-tool", stargazers_count: 5_000, owner: { login: "alice" } }),
        },
        step1Commit: { status: 200, headers: {}, body: "deadbeef" },
      });
      const gh = new GitHubClient({ transport: directTransport, cacheDir: null, token: "gho_test" });
      const meta = parseMeta({
        full_name: "faker/cool-tool",
        owner: { login: "faker" },
        name: "cool-tool",
        stargazers_count: 5,
      });
      const commits: CommitInfo[] = [
        { sha: "deadbeef", authorLogin: "alice", authorName: "Alice", message: "feat: real" },
      ];
      const budgetRejected = Promise.resolve({ ok: false as const, error: new Error("budget exceeded") });
      const imp = await findImpersonation(gh, meta, commits, budgetRejected);
      expect(imp).toMatchObject({
        original: "alice/cool-tool",
        method: "copied-history",
        copiedSha: "deadbeef",
      });

      await sleep(20);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("reuses the speculative search response without duplicate requests when Step 1 misses or hits a 403/451 blocked repo", async () => {
    for (const status of [404, 403, 451]) {
      const { transport, timeline, searchUrls } = makeRepoTransport({
        commitsDelayMs: 40,
        step1DelayMs: 15,
        searchDelayMs: 10,
        step1Repo: { status, headers: {}, body: '{"message":"unavailable"}' },
      });
      const gh = new GitHubClient({ transport, cacheDir: null, token: "gho_test" });
      const data = await collectRepo(
        { owner: "faker", repo: "cool-tool" },
        { gh, ioc: null, skipRegistry: true, now: new Date("2026-11-18T00:00:00Z") },
      );
      expect(data.impersonation, `status=${status}`).toMatchObject({
        original: "acme/cool-tool",
        method: "same-name",
      });
      expect(data.missing, `status=${status}`).toEqual([]);
      expect(searchUrls, `status=${status}`).toHaveLength(1);
      expect(timeline.search!.start, `status=${status}`).toBeLessThan(timeline.commits!.end);
    }
  });
});

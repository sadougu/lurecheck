import { execFileSync } from "node:child_process";
import { BudgetError, Http, RateLimitError, type HttpOptions } from "./http.js";

export const API = "https://api.github.com";
const API_TTL_MS = 15 * 60 * 1000;

/** Finds a GitHub token without ever asking for one: env vars first, then the gh CLI. */
export function discoverToken(env: NodeJS.ProcessEnv = process.env): string | null {
  for (const key of ["LURECHECK_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"]) {
    const v = env[key]?.trim();
    if (v) return v;
  }
  if (env.LURECHECK_NO_GH === "1") return null;
  try {
    const out = execFileSync("gh", ["auth", "token"], {
      timeout: 1500,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    return out || null;
  } catch {
    return null;
  }
}

export interface GitHubClientOptions extends HttpOptions {
  token?: string | null;
  /** Max network calls to api.github.com for one check. */
  budget?: number;
  /** When the per-minute search quota runs out, wait for it to reset (batch runs) instead of skipping the search. */
  waitOnSearchLimit?: boolean;
}

/** GitHub counts quota per pool: search has its own 30/minute (10 unauthenticated) budget. */
export function resourceFor(path: string): "core" | "search" {
  return /^(https:\/\/api\.github\.com)?\/search\//.test(path) ? "search" : "core";
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

interface PoolState {
  limited: Set<string>;
  remainingBy: Record<string, number>;
  resetBy: Record<string, number>;
  tokenInvalid: boolean;
}

export class GitHubClient {
  readonly http: Http;
  readonly token: string | null;
  budget: number;
  calls = 0;
  readonly signal?: AbortSignal;
  private readonly waitOnSearchLimit: boolean;
  private readonly state: PoolState;

  constructor(opts: GitHubClientOptions = {}, shared?: { http: Http; token: string | null; state: PoolState; signal?: AbortSignal }) {
    this.http = shared?.http ?? new Http(opts);
    this.token = shared ? shared.token : (opts.token === undefined ? discoverToken() : opts.token);
    this.budget = opts.budget ?? 14;
    this.waitOnSearchLimit = opts.waitOnSearchLimit ?? false;
    this.state = shared?.state ?? { limited: new Set(), remainingBy: {}, resetBy: {}, tokenInvalid: false };
    this.signal = shared?.signal;
  }

  /** Creates a per-check view with its own call counter and budget, sharing cache, token and rate-limit state. */
  forCheck(budget = this.budget, signal?: AbortSignal): GitHubClient {
    return new GitHubClient(
      { budget, waitOnSearchLimit: this.waitOnSearchLimit },
      { http: this.http, token: this.token, state: this.state, signal: signal ?? this.signal },
    );
  }

  /** True once the main (core) quota is used up. */
  get rateLimited(): boolean {
    return this.state.limited.has("core");
  }

  /** Remaining main (core) quota, as last reported by GitHub. */
  get remaining(): number | null {
    return this.state.remainingBy.core ?? null;
  }

  /** Forgets known limits after a reset (batch runs). */
  resetLimits(): void {
    this.state.limited.clear();
    delete this.state.remainingBy.core;
  }

  /** When the core quota resets (ms since epoch), if known. */
  get coreResetAt(): number | null {
    return this.state.resetBy.core ? this.state.resetBy.core * 1000 : null;
  }

  /** Resets per-check counters so one client can serve several checks sequentially. */
  startCheck(budget = this.budget): void {
    this.calls = 0;
    this.budget = budget;
  }

  private activeToken(): string | null {
    return this.state.tokenInvalid ? null : this.token;
  }

  private headers(accept: string, token: string | null): Record<string, string> {
    const h: Record<string, string> = {
      Accept: accept,
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }

  /**
   * GET an api.github.com path. Returns null on 404/409/451 (or 403 that is not a rate limit,
   * e.g. endpoints restricted to collaborators). Throws RateLimitError / BudgetError.
   */
  async get(path: string, accept = "application/vnd.github+json", allowRetry = true): Promise<{ status: number; body: string } | null> {
    const pool = resourceFor(path);
    if (this.state.limited.has(pool)) {
      const resetMs = (this.state.resetBy[pool] ?? 0) * 1000 - Date.now();
      if (pool === "search" && this.waitOnSearchLimit && allowRetry && resetMs > 0 && resetMs < 70_000) {
        await sleep(resetMs + 1500, this.signal);
        this.state.limited.delete(pool);
      } else if (resetMs <= 0 && this.state.resetBy[pool]) {
        this.state.limited.delete(pool);
      } else {
        throw new RateLimitError();
      }
    }
    if (this.calls >= this.budget) throw new BudgetError();
    const url = path.startsWith("http") ? path : `${API}${path}`;
    const token = this.activeToken();
    const { response, fromNetwork } = await this.http.get(url, this.headers(accept, token), API_TTL_MS, this.signal);
    if (fromNetwork) this.calls++;

    const reported = response.headers["x-ratelimit-resource"];
    const resource = reported === "core" || reported === "search" ? reported : pool;
    const rem = response.headers["x-ratelimit-remaining"];
    if (fromNetwork && rem !== undefined) this.state.remainingBy[resource] = Number(rem);
    const reset = response.headers["x-ratelimit-reset"];
    if (fromNetwork && reset !== undefined) this.state.resetBy[resource] = Number(reset);
    const retryAfter = response.headers["retry-after"];
    if (fromNetwork && retryAfter !== undefined) {
      const secs = Number(retryAfter);
      if (Number.isFinite(secs) && secs > 0) {
        const until = Math.ceil(Date.now() / 1000) + secs;
        if (!this.state.resetBy[resource] || until > this.state.resetBy[resource]!) {
          this.state.resetBy[resource] = until;
        }
      }
    }

    if (response.status === 401) {
      // A stale or revoked token must not make every repository look "not-found".
      if (token && allowRetry) {
        this.state.tokenInvalid = true;
        return this.get(path, accept, false);
      }
      throw new Error(`GitHub API 401 for ${path}`);
    }

    if (response.status === 403 || response.status === 429) {
      if (rem === "0" || response.status === 429 || /rate limit/i.test(response.body)) {
        this.state.limited.add(resource);
        if (resource === "search" && this.waitOnSearchLimit && allowRetry) {
          const resetMs = (this.state.resetBy[resource] ?? 0) * 1000 - Date.now();
          if (resetMs > 0 && resetMs < 70_000) {
            await sleep(resetMs + 1500, this.signal);
            this.state.limited.delete(resource);
            return this.get(path, accept, false);
          }
        }
        throw new RateLimitError();
      }
      return null;
    }
    if (response.status === 404 || response.status === 409 || response.status === 451) return null;
    if (response.status === 599) throw new Error(response.body);
    if (response.status >= 400) throw new Error(`GitHub API ${response.status} for ${path}`);
    return { status: response.status, body: response.body };
  }

  async json<T>(path: string, accept?: string): Promise<T | null> {
    const res = await this.get(path, accept);
    if (!res) return null;
    return JSON.parse(res.body) as T;
  }

  async text(path: string, accept: string): Promise<string | null> {
    const res = await this.get(path, accept);
    return res ? res.body : null;
  }
}

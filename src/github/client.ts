import { execFile, execFileSync } from "node:child_process";
import {
  BudgetError,
  Http,
  type HttpOptions,
  type HttpResponse,
  HttpStatusError,
  isRateLimitResponse,
  RateLimitError,
} from "./http.js";

export const API = "https://api.github.com";
const DEFAULT_HOST = "github.com";
const API_TTL_MS = 15 * 60 * 1000;
const TOKEN_ENV_KEYS = ["LURECHECK_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"] as const;
const GHES_TOKEN_ENV_KEYS = ["LURECHECK_GHES_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"] as const;
const GH_TOKEN_TIMEOUT_MS = 1500;
const SEARCH_RESET_MAX_WAIT_MS = 70_000;
const SEARCH_RESET_BUFFER_MS = 1500;

function normalizeGitHubHost(host?: string): string {
  const clean = (host ?? DEFAULT_HOST).trim().toLowerCase().replace(/\.+$/, "");
  return !clean || clean === "www.github.com" ? DEFAULT_HOST : clean;
}

export function apiBaseForGitHubHost(host?: string): string {
  const normalized = normalizeGitHubHost(host);
  return normalized === DEFAULT_HOST ? API : `https://${normalized}/api/v3`;
}

function discoverEnvToken(
  env: NodeJS.ProcessEnv = process.env,
  host?: string,
): { token: string | null; skipGh: boolean } {
  const normalized = normalizeGitHubHost(host);
  const keys = normalized === DEFAULT_HOST ? TOKEN_ENV_KEYS : GHES_TOKEN_ENV_KEYS;
  for (const key of keys) {
    const v = env[key]?.trim();
    if (v) return { token: v, skipGh: true };
  }
  return { token: null, skipGh: env.LURECHECK_NO_GH === "1" };
}

function ghAuthArgs(host?: string): string[] {
  const normalized = normalizeGitHubHost(host);
  return normalized === DEFAULT_HOST ? ["auth", "token"] : ["auth", "token", "--hostname", normalized];
}

/** Finds a GitHub token without ever asking for one: host-scoped env vars first, then the gh CLI. */
export function discoverToken(env: NodeJS.ProcessEnv = process.env, host?: string): string | null {
  const { token, skipGh } = discoverEnvToken(env, host);
  if (token || skipGh) return token;
  try {
    const out = execFileSync("gh", ghAuthArgs(host), {
      timeout: GH_TOKEN_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    return out || null;
  } catch {
    return null;
  }
}

/** Async version of discoverToken that avoids blocking startup with a synchronous gh subprocess. */
export function discoverTokenAsync(env: NodeJS.ProcessEnv = process.env, host?: string): Promise<string | null> {
  const { token, skipGh } = discoverEnvToken(env, host);
  if (token || skipGh) return Promise.resolve(token);
  return new Promise((resolve) => {
    try {
      execFile(
        "gh",
        ghAuthArgs(host),
        { timeout: GH_TOKEN_TIMEOUT_MS, encoding: "utf8", windowsHide: true },
        (err, stdout) => {
          if (err) {
            resolve(null);
            return;
          }
          const trimmed = String(stdout ?? "").trim();
          resolve(trimmed || null);
        },
      );
    } catch {
      resolve(null);
    }
  });
}

export interface GitHubClientOptions extends HttpOptions {
  /** Target GitHub host (defaults to "github.com"; set for GHES e.g. "github.corp.com"). */
  host?: string;
  /** Override REST API base URL (defaults to "https://api.github.com" or "https://<host>/api/v3"). */
  apiBaseUrl?: string;
  token?: string | null;
  /** Max network calls to the GitHub API for one check. */
  budget?: number;
  /** When the per-minute search quota runs out, wait for it to reset (batch runs) instead of skipping the search. */
  waitOnSearchLimit?: boolean;
  /** Environment override for host-scoped token discovery (tests). */
  env?: NodeJS.ProcessEnv;
}

/** GitHub counts quota per pool: search has its own 30/minute (10 unauthenticated) budget. */
export function resourceFor(path: string): "core" | "search" {
  return /^(?:https?:\/\/[^/]+)?(?:\/api\/v3)?\/search\//.test(path) ? "search" : "core";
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
  token: string | null;
  tokenResolved: boolean;
  tokenPromise: Promise<string | null> | null;
  tokenInvalid: boolean;
}

export class GitHubClient {
  readonly http: Http;
  readonly host: string;
  readonly apiBaseUrl: string;
  readonly budget: number;
  calls = 0;
  stale = false;
  staleFetchedAt: number | null = null;
  readonly signal?: AbortSignal;
  private readonly waitOnSearchLimit: boolean;
  private readonly env: NodeJS.ProcessEnv;
  private readonly state: PoolState;

  constructor(opts: GitHubClientOptions = {}, shared?: { http: Http; state: PoolState; signal?: AbortSignal }) {
    this.http = shared?.http ?? new Http(opts);
    this.host = normalizeGitHubHost(opts.host);
    this.apiBaseUrl = (opts.apiBaseUrl ?? apiBaseForGitHubHost(this.host)).replace(/\/+$/, "");
    this.budget = opts.budget ?? 14;
    this.waitOnSearchLimit = opts.waitOnSearchLimit ?? false;
    this.env = opts.env ?? process.env;
    if (shared) {
      this.state = shared.state;
    } else {
      let token: string | null = null;
      let tokenResolved = false;
      if (opts.token !== undefined) {
        token = opts.token;
        tokenResolved = true;
      } else {
        const env = discoverEnvToken(this.env, this.host);
        token = env.token;
        tokenResolved = env.token !== null || env.skipGh;
      }
      this.state = {
        limited: new Set(),
        remainingBy: {},
        resetBy: {},
        token,
        tokenResolved,
        tokenPromise: null,
        tokenInvalid: false,
      };
    }
    this.signal = shared?.signal;
  }

  /** Creates a per-check view with its own call counter and budget, sharing cache, token and rate-limit state. */
  forCheck(budget = this.budget, signal?: AbortSignal): GitHubClient {
    return new GitHubClient(
      {
        host: this.host,
        apiBaseUrl: this.apiBaseUrl,
        budget,
        waitOnSearchLimit: this.waitOnSearchLimit,
        env: this.env,
      },
      { http: this.http, state: this.state, signal: signal ?? this.signal },
    );
  }

  /** Cached GitHub token, or null if none is configured or async discovery has not completed yet. */
  get token(): string | null {
    return this.state.token;
  }

  /** True once the main (core) quota is used up. */
  get rateLimited(): boolean {
    return this.state.limited.has("core");
  }

  /** Remaining main (core) quota, as last reported by GitHub. */
  get remaining(): number | null {
    return this.state.remainingBy.core ?? null;
  }

  /** True once the search quota is used up. */
  get searchRateLimited(): boolean {
    return this.state.limited.has("search");
  }

  /** Remaining search quota, as last reported by GitHub. */
  get searchRemaining(): number | null {
    return this.state.remainingBy.search ?? null;
  }

  /** True when the client is configured to wait for search quota resets (batch runs). */
  get isWaitOnSearchLimit(): boolean {
    return this.waitOnSearchLimit;
  }

  /** True once the configured GitHub token was rejected with HTTP 401. */
  get tokenInvalid(): boolean {
    return this.state.tokenInvalid;
  }

  /** True when requests currently carry a valid GitHub token. */
  get hasActiveToken(): boolean {
    return !this.state.tokenInvalid && this.state.token !== null;
  }

  /** Forgets known limits after a reset (batch runs). */
  resetLimits(): void {
    this.state.limited.clear();
    delete this.state.remainingBy.core;
    delete this.state.remainingBy.search;
  }

  /** When the core quota resets (ms since epoch), if known. */
  get coreResetAt(): number | null {
    return this.state.resetBy.core ? this.state.resetBy.core * 1000 : null;
  }

  private async activeToken(): Promise<string | null> {
    if (this.state.tokenInvalid) return null;
    if (this.state.tokenResolved) return this.state.token;
    if (!this.state.tokenPromise) {
      this.state.tokenPromise = discoverTokenAsync(this.env, this.host).then((tok) => {
        this.state.token = tok;
        this.state.tokenResolved = true;
        this.state.tokenPromise = null;
        return tok;
      });
    }
    await this.state.tokenPromise;
    return this.state.tokenInvalid ? null : this.state.token;
  }

  private recordStale(fetchedAt?: number): void {
    this.stale = true;
    if (fetchedAt !== undefined && (this.staleFetchedAt === null || fetchedAt < this.staleFetchedAt)) {
      this.staleFetchedAt = fetchedAt;
    }
  }

  private recordResponseHeaders(
    response: HttpResponse,
    pool: "core" | "search",
    countCall: boolean,
  ): "core" | "search" {
    if (countCall) this.calls++;
    const reported = response.headers["x-ratelimit-resource"];
    const resource = reported === "core" || reported === "search" ? reported : pool;
    const rem = response.headers["x-ratelimit-remaining"];
    if (rem !== undefined) this.state.remainingBy[resource] = Number(rem);
    const reset = response.headers["x-ratelimit-reset"];
    if (reset !== undefined) this.state.resetBy[resource] = Number(reset);
    const retryAfter = response.headers["retry-after"];
    if (retryAfter !== undefined) {
      const secs = Number(retryAfter);
      if (Number.isFinite(secs) && secs > 0) {
        const until = Math.ceil(Date.now() / 1000) + secs;
        if (!this.state.resetBy[resource] || until > this.state.resetBy[resource]!) {
          this.state.resetBy[resource] = until;
        }
      }
    }
    if (isRateLimitResponse(response)) {
      this.state.limited.add(resource);
    }
    return resource;
  }

  private async waitForSearchReset(resource: "core" | "search", allowRetry: boolean): Promise<boolean> {
    if (resource !== "search" || !this.waitOnSearchLimit || !allowRetry) return false;
    const resetMs = (this.state.resetBy[resource] ?? 0) * 1000 - Date.now();
    if (resetMs <= 0 || resetMs >= SEARCH_RESET_MAX_WAIT_MS) return false;
    await sleep(resetMs + SEARCH_RESET_BUFFER_MS, this.signal);
    this.state.limited.delete(resource);
    return true;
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
   * GET an api.github.com path. Checks fresh disk cache before quota/budget gates.
   * Returns null on 404/409. Throws RateLimitError, BudgetError, or HttpStatusError on 401/403/451/5xx.
   */
  async get(
    path: string,
    accept = "application/vnd.github+json",
    allowRetry = true,
    maxBodyBytes?: number,
  ): Promise<{ status: number; body: string } | null> {
    const pool = resourceFor(path);
    const url = path.startsWith("http") ? path : `${this.apiBaseUrl}${path}`;
    const token = await this.activeToken();

    const { response, fromNetwork, stale, fetchedAt } = await this.http.get(
      url,
      this.headers(accept, token),
      API_TTL_MS,
      this.signal,
      {
        ...(maxBodyBytes !== undefined ? { maxBodyBytes } : {}),
        beforeNetwork: async () => {
          if (this.state.limited.has(pool)) {
            if (!(await this.waitForSearchReset(pool, allowRetry))) {
              const resetMs = (this.state.resetBy[pool] ?? 0) * 1000 - Date.now();
              if (resetMs <= 0 && this.state.resetBy[pool]) {
                this.state.limited.delete(pool);
              } else {
                throw new RateLimitError();
              }
            }
          }
          if (this.calls >= this.budget) throw new BudgetError();
        },
        onNetworkResponse: (res) => {
          this.recordResponseHeaders(res, pool, true);
        },
      },
    );

    if (stale) this.recordStale(fetchedAt);

    let resource = pool;
    if (fromNetwork) {
      resource = this.recordResponseHeaders(response, pool, true);
    }

    if (response.status === 401) {
      // A stale or revoked token must not make every repository look "not-found".
      if (token && allowRetry) {
        this.state.tokenInvalid = true;
        return this.get(path, accept, false, maxBodyBytes);
      }
      throw new HttpStatusError(401, "token-invalid", `GitHub API 401 for ${path}`);
    }

    if (response.status === 403 || response.status === 429) {
      if (isRateLimitResponse(response)) {
        this.state.limited.add(resource);
        if (await this.waitForSearchReset(resource, allowRetry)) {
          return this.get(path, accept, false, maxBodyBytes);
        }
        throw new RateLimitError();
      }
      throw new HttpStatusError(403, "forbidden", `GitHub API 403 for ${path}`);
    }
    if (response.status === 451) {
      throw new HttpStatusError(451, "legal-unavailable", `GitHub API 451 for ${path}`);
    }
    if (response.status === 404 || response.status === 409) return null;
    if (response.status === 599) throw new Error(response.body);
    if (response.status >= 500 && response.status < 600) {
      throw new HttpStatusError(response.status, "server-error", `GitHub API ${response.status} for ${path}`);
    }
    if (response.status >= 400) throw new Error(`GitHub API ${response.status} for ${path}`);
    return { status: response.status, body: response.body };
  }

  async json<T>(path: string, accept?: string): Promise<T | null> {
    const res = await this.get(path, accept);
    if (!res) return null;
    return JSON.parse(res.body) as T;
  }

  async text(path: string, accept: string, maxBodyBytes?: number): Promise<string | null> {
    const res = await this.get(path, accept, true, maxBodyBytes);
    return res ? res.body : null;
  }
}

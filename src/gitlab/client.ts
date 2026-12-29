import {
  BudgetError,
  Http,
  type HttpOptions,
  type HttpResponse,
  HttpStatusError,
  isRateLimitResponse,
  RateLimitError,
} from "../github/http.js";
import type { RepoRef } from "../types.js";

const DEFAULT_HOST = "gitlab.com";
const API_TTL_MS = 15 * 60 * 1000;
const GITLAB_TOKEN_ENV_KEYS = ["LURECHECK_GITLAB_TOKEN", "GITLAB_TOKEN", "GITLAB_AUTH_TOKEN"] as const;

function normalizeGitLabHost(host?: string): string {
  const clean = (host ?? DEFAULT_HOST).trim().toLowerCase().replace(/\.+$/, "");
  return !clean || clean === "www.gitlab.com" ? DEFAULT_HOST : clean;
}

export function apiBaseForGitLabHost(host?: string): string {
  return `https://${normalizeGitLabHost(host)}/api/v4`;
}

/** URL-encodes a GitLab project path including nested subgroups (`group/sub/repo` -> `group%2Fsub%2Frepo`). */
export function encodeProjectPath(ref: Pick<RepoRef, "owner" | "repo">): string {
  return encodeURIComponent(`${ref.owner}/${ref.repo}`);
}

/** Finds a GitLab token from environment variables (never reads GitHub tokens or calls `gh`). */
export function discoverGitLabToken(env: NodeJS.ProcessEnv = process.env): string | null {
  for (const key of GITLAB_TOKEN_ENV_KEYS) {
    const v = env[key]?.trim();
    if (v) return v;
  }
  return null;
}

export interface GitLabClientOptions extends HttpOptions {
  /** Target GitLab host (defaults to "gitlab.com"; set for self-hosted GitLab). */
  host?: string;
  /** Override REST API v4 base URL (defaults to "https://<host>/api/v4"). */
  apiBaseUrl?: string;
  token?: string | null;
  /** Max network calls to the GitLab API for one check. */
  budget?: number;
  /** Environment override for token discovery (tests). */
  env?: NodeJS.ProcessEnv;
}

interface GitLabPoolState {
  limited: boolean;
  remaining: number | null;
  resetAt: number | null;
  token: string | null;
  tokenInvalid: boolean;
}

export class GitLabClient {
  readonly http: Http;
  readonly host: string;
  readonly apiBaseUrl: string;
  budget: number;
  calls = 0;
  stale = false;
  staleFetchedAt: number | null = null;
  readonly signal?: AbortSignal;
  private readonly state: GitLabPoolState;

  constructor(opts: GitLabClientOptions = {}, shared?: { http: Http; state: GitLabPoolState; signal?: AbortSignal }) {
    this.http = shared?.http ?? new Http(opts);
    this.host = normalizeGitLabHost(opts.host);
    this.apiBaseUrl = (opts.apiBaseUrl ?? apiBaseForGitLabHost(this.host)).replace(/\/+$/, "");
    this.budget = opts.budget ?? 14;
    if (shared) {
      this.state = shared.state;
    } else {
      const token = opts.token !== undefined ? opts.token : discoverGitLabToken(opts.env);
      this.state = {
        limited: false,
        remaining: null,
        resetAt: null,
        token,
        tokenInvalid: false,
      };
    }
    this.signal = shared?.signal;
  }

  /** Creates a per-check view with its own call counter and budget, sharing cache, token and rate-limit state. */
  forCheck(budget = this.budget, signal?: AbortSignal): GitLabClient {
    return new GitLabClient(
      { host: this.host, apiBaseUrl: this.apiBaseUrl, budget },
      { http: this.http, state: this.state, signal: signal ?? this.signal },
    );
  }

  get token(): string | null {
    return this.state.token;
  }

  get rateLimited(): boolean {
    return this.state.limited;
  }

  get remaining(): number | null {
    return this.state.remaining;
  }

  get tokenInvalid(): boolean {
    return this.state.tokenInvalid;
  }

  get hasActiveToken(): boolean {
    return !this.state.tokenInvalid && this.state.token !== null;
  }

  get coreResetAt(): number | null {
    return this.state.resetAt ? this.state.resetAt * 1000 : null;
  }

  private recordStale(fetchedAt?: number): void {
    this.stale = true;
    if (fetchedAt !== undefined && (this.staleFetchedAt === null || fetchedAt < this.staleFetchedAt)) {
      this.staleFetchedAt = fetchedAt;
    }
  }

  private recordResponseHeaders(response: HttpResponse, countCall: boolean): void {
    if (countCall) this.calls++;
    const rem = response.headers["ratelimit-remaining"] ?? response.headers["x-ratelimit-remaining"];
    if (rem !== undefined && Number.isFinite(Number(rem))) this.state.remaining = Number(rem);
    const reset = response.headers["ratelimit-reset"] ?? response.headers["x-ratelimit-reset"];
    if (reset !== undefined && Number.isFinite(Number(reset))) this.state.resetAt = Number(reset);
    const retryAfter = response.headers["retry-after"];
    if (retryAfter !== undefined) {
      const secs = Number(retryAfter);
      if (Number.isFinite(secs) && secs > 0) {
        const until = Math.ceil(Date.now() / 1000) + secs;
        if (!this.state.resetAt || until > this.state.resetAt) {
          this.state.resetAt = until;
        }
      }
    }
    if (isRateLimitResponse(response)) {
      this.state.limited = true;
    }
  }

  private headers(accept: string, token: string | null): Record<string, string> {
    const h: Record<string, string> = { Accept: accept };
    if (token) h["PRIVATE-TOKEN"] = token;
    return h;
  }

  /**
   * GET a GitLab REST API v4 path. Checks fresh disk cache before quota/budget gates.
   * Returns null on 404. Throws RateLimitError, BudgetError, or HttpStatusError on 401/403/451/5xx.
   */
  async get(
    path: string,
    accept = "application/json",
    allowRetry = true,
    maxBodyBytes?: number,
  ): Promise<{ status: number; body: string } | null> {
    const url = path.startsWith("http") ? path : `${this.apiBaseUrl}${path}`;
    const token = this.state.tokenInvalid ? null : this.state.token;

    const { response, fromNetwork, stale, fetchedAt } = await this.http.get(
      url,
      this.headers(accept, token),
      API_TTL_MS,
      this.signal,
      {
        ...(maxBodyBytes !== undefined ? { maxBodyBytes } : {}),
        beforeNetwork: () => {
          if (this.state.limited) {
            const resetMs = (this.state.resetAt ?? 0) * 1000 - Date.now();
            if (resetMs <= 0 && this.state.resetAt) {
              this.state.limited = false;
            } else {
              throw new RateLimitError("GitLab API rate limit reached");
            }
          }
          if (this.calls >= this.budget) throw new BudgetError();
        },
        onNetworkResponse: (res) => {
          this.recordResponseHeaders(res, true);
        },
      },
    );

    if (stale) this.recordStale(fetchedAt);
    if (fromNetwork) this.recordResponseHeaders(response, true);

    if (response.status === 401) {
      if (token && allowRetry) {
        this.state.tokenInvalid = true;
        return this.get(path, accept, false, maxBodyBytes);
      }
      throw new HttpStatusError(401, "token-invalid", `GitLab API 401 for ${path}`);
    }

    if (response.status === 403 || response.status === 429) {
      if (isRateLimitResponse(response)) {
        this.state.limited = true;
        throw new RateLimitError("GitLab API rate limit reached");
      }
      throw new HttpStatusError(403, "forbidden", `GitLab API 403 for ${path}`);
    }
    if (response.status === 451) {
      throw new HttpStatusError(451, "legal-unavailable", `GitLab API 451 for ${path}`);
    }
    if (response.status === 404) return null;
    if (response.status === 599) throw new Error(response.body);
    if (response.status >= 500 && response.status < 600) {
      throw new HttpStatusError(response.status, "server-error", `GitLab API ${response.status} for ${path}`);
    }
    if (response.status >= 400) throw new Error(`GitLab API ${response.status} for ${path}`);
    return { status: response.status, body: response.body };
  }

  async json<T>(path: string, accept = "application/json"): Promise<T | null> {
    const res = await this.get(path, accept);
    if (!res) return null;
    return JSON.parse(res.body) as T;
  }

  async text(path: string, accept = "text/plain", maxBodyBytes?: number): Promise<string | null> {
    const res = await this.get(path, accept, true, maxBodyBytes);
    return res ? res.body : null;
  }
}

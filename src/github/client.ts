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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class GitHubClient {
  readonly http: Http;
  readonly token: string | null;
  budget: number;
  calls = 0;
  private readonly waitOnSearchLimit: boolean;
  private readonly limited = new Set<string>();
  private readonly remainingBy: Record<string, number> = {};
  private readonly resetBy: Record<string, number> = {};

  constructor(opts: GitHubClientOptions = {}) {
    this.http = new Http(opts);
    this.token = opts.token === undefined ? discoverToken() : opts.token;
    this.budget = opts.budget ?? 14;
    this.waitOnSearchLimit = opts.waitOnSearchLimit ?? false;
  }

  /** True once the main (core) quota is used up. */
  get rateLimited(): boolean {
    return this.limited.has("core");
  }

  /** Remaining main (core) quota, as last reported by GitHub. */
  get remaining(): number | null {
    return this.remainingBy.core ?? null;
  }

  /** Forgets known limits after a reset (batch runs). */
  resetLimits(): void {
    this.limited.clear();
    delete this.remainingBy.core;
  }

  /** When the core quota resets (ms since epoch), if known. */
  get coreResetAt(): number | null {
    return this.resetBy.core ? this.resetBy.core * 1000 : null;
  }

  /** Resets per-check counters so one client can serve several checks (MCP server, hook). */
  startCheck(budget = this.budget): void {
    this.calls = 0;
    this.budget = budget;
  }

  private headers(accept: string): Record<string, string> {
    const h: Record<string, string> = {
      Accept: accept,
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (this.token) h.Authorization = `Bearer ${this.token}`;
    return h;
  }

  /**
   * GET an api.github.com path. Returns null on 404 (or 401/403 that are not rate limits,
   * e.g. endpoints restricted to collaborators). Throws RateLimitError / BudgetError.
   */
  async get(path: string, accept = "application/vnd.github+json"): Promise<{ status: number; body: string } | null> {
    const pool = resourceFor(path);
    if (this.limited.has(pool)) {
      const resetMs = (this.resetBy[pool] ?? 0) * 1000 - Date.now();
      if (pool === "search" && this.waitOnSearchLimit && resetMs < 70_000) {
        await sleep(Math.max(0, resetMs) + 1500);
        this.limited.delete(pool);
      } else if (resetMs <= 0 && this.resetBy[pool]) {
        this.limited.delete(pool);
      } else {
        throw new RateLimitError();
      }
    }
    if (this.calls >= this.budget) throw new BudgetError();
    const url = path.startsWith("http") ? path : `${API}${path}`;
    const { response, fromNetwork } = await this.http.get(url, this.headers(accept), API_TTL_MS);
    if (fromNetwork) this.calls++;

    const reported = response.headers["x-ratelimit-resource"];
    const resource = reported === "core" || reported === "search" ? reported : pool;
    const rem = response.headers["x-ratelimit-remaining"];
    if (fromNetwork && rem !== undefined) this.remainingBy[resource] = Number(rem);
    const reset = response.headers["x-ratelimit-reset"];
    if (fromNetwork && reset !== undefined) this.resetBy[resource] = Number(reset);

    if (response.status === 403 || response.status === 429) {
      if (rem === "0" || /rate limit/i.test(response.body)) {
        this.limited.add(resource);
        if (resource === "search" && this.waitOnSearchLimit) return this.get(path, accept);
        throw new RateLimitError();
      }
      return null;
    }
    if (response.status === 404 || response.status === 401 || response.status === 409 || response.status === 451) return null;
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

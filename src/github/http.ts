import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export type Transport = (url: string, headers: Record<string, string>, signal?: AbortSignal) => Promise<HttpResponse>;

export class RateLimitError extends Error {
  constructor(message = "GitHub API rate limit reached") {
    super(message);
    this.name = "RateLimitError";
  }
}

export class BudgetError extends Error {
  constructor(message = "lurecheck API call budget for this check is used up") {
    super(message);
    this.name = "BudgetError";
  }
}

const KEPT_HEADERS = ["etag", "x-ratelimit-remaining", "x-ratelimit-reset", "x-ratelimit-resource", "retry-after", "content-type", "link"];

function combinedSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([timeout, signal]);
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  if (signal.aborted || timeout.aborted) {
    ac.abort();
  } else {
    signal.addEventListener("abort", onAbort, { once: true });
    timeout.addEventListener("abort", onAbort, { once: true });
  }
  return ac.signal;
}

export const fetchTransport: Transport = async (url, headers, signal) => {
  const res = await fetch(url, { headers, signal: combinedSignal(10_000, signal), redirect: "follow" });
  const out: Record<string, string> = {};
  for (const k of KEPT_HEADERS) {
    const v = res.headers.get(k);
    if (v !== null) out[k] = v;
  }
  return { status: res.status, headers: out, body: await res.text() };
};

export function defaultCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.LURECHECK_CACHE_DIR) return env.LURECHECK_CACHE_DIR;
  const base = env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "lurecheck");
}

function keyFor(url: string, accept: string): string {
  return createHash("sha1").update(`${accept} ${url}`).digest("hex").slice(0, 20);
}

function cacheKeyFor(url: string, accept: string, authed: boolean): string {
  return authed ? `${keyFor(url, accept)}_a` : keyFor(url, accept);
}

/** File name for a recorded fixture: readable prefix + hash. */
export function fixtureName(url: string, accept: string): string {
  const u = new URL(url);
  const slug = (u.host + u.pathname + u.search).replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 80);
  return `${slug}__${keyFor(url, accept).slice(0, 8)}.json`;
}

interface CacheEntry {
  url: string;
  accept: string;
  status: number;
  headers: Record<string, string>;
  body: string;
  fetchedAt: number;
}

export interface HttpOptions {
  transport?: Transport;
  /** Directory for the on-disk response cache; null disables caching. */
  cacheDir?: string | null;
  /** Replay responses from this directory instead of the network (tests). */
  fixtureDir?: string | null;
  /** Write every live response into this directory (fixture recording). */
  recordDir?: string | null;
  userAgent?: string;
}

/**
 * Small HTTP layer shared by the GitHub client and the other sources:
 * on-disk cache with ETag revalidation, fixture replay and fixture recording.
 */
export class Http {
  readonly transport: Transport;
  readonly cacheDir: string | null;
  readonly fixtureDir: string | null;
  readonly recordDir: string | null;
  readonly userAgent: string;

  constructor(opts: HttpOptions = {}) {
    this.transport = opts.transport ?? fetchTransport;
    this.cacheDir = opts.cacheDir === undefined ? defaultCacheDir() : opts.cacheDir;
    this.fixtureDir = opts.fixtureDir ?? null;
    this.recordDir = opts.recordDir ?? null;
    this.userAgent = opts.userAgent ?? "lurecheck";
  }

  /**
   * GET a URL. `ttlMs` is how long a cached copy is used without asking the server again.
   * Returns `{ response, fromNetwork }`; a 304 revalidation counts as not from the network.
   */
  async get(
    url: string,
    headers: Record<string, string>,
    ttlMs: number,
    signal?: AbortSignal,
  ): Promise<{ response: HttpResponse; fromNetwork: boolean }> {
    const accept = headers.Accept ?? headers.accept ?? "";
    const authed = Boolean(headers.Authorization ?? headers.authorization);

    if (this.fixtureDir) {
      const file = join(this.fixtureDir, fixtureName(url, accept));
      if (!existsSync(file)) {
        return { response: { status: 599, headers: {}, body: `no fixture for ${url}` }, fromNetwork: false };
      }
      const entry = JSON.parse(readFileSync(file, "utf8")) as CacheEntry;
      return { response: { status: entry.status, headers: entry.headers, body: entry.body }, fromNetwork: false };
    }

    const cached = this.readCache(url, accept, authed);
    // LURECHECK_CACHE_TTL_MS lets an evaluation re-score cached responses without touching the network.
    // Respect explicit ttlMs === 0 (forced revalidation, e.g. update-ioc).
    const envTtl = process.env.LURECHECK_CACHE_TTL_MS ? Number(process.env.LURECHECK_CACHE_TTL_MS) : Number.NaN;
    const ttl = ttlMs > 0 && Number.isFinite(envTtl) && envTtl >= 0 ? envTtl : ttlMs;
    if (cached && Date.now() - cached.fetchedAt < ttl) {
      return { response: cached, fromNetwork: false };
    }

    const reqHeaders: Record<string, string> = { "User-Agent": this.userAgent, ...headers };
    if (cached?.headers.etag) reqHeaders["If-None-Match"] = cached.headers.etag;

    const res = await this.transport(url, reqHeaders, signal);
    if (res.status === 304 && cached) {
      this.writeCache({ ...cached, fetchedAt: Date.now() }, authed);
      return { response: cached, fromNetwork: false };
    }

    const entry: CacheEntry = { url, accept, status: res.status, headers: res.headers, body: res.body, fetchedAt: Date.now() };
    if (res.status === 200 || res.status === 404) this.writeCache(entry, authed);
    if (this.recordDir) {
      mkdirSync(this.recordDir, { recursive: true });
      writeFileSync(join(this.recordDir, fixtureName(url, accept)), JSON.stringify(entry, null, 1));
    }
    return { response: res, fromNetwork: true };
  }

  private readCache(url: string, accept: string, authed: boolean): CacheEntry | null {
    if (!this.cacheDir) return null;
    const file = join(this.cacheDir, "http", `${cacheKeyFor(url, accept, authed)}.json`);
    try {
      return JSON.parse(readFileSync(file, "utf8")) as CacheEntry;
    } catch {
      return null;
    }
  }

  private writeCache(entry: CacheEntry, authed: boolean): void {
    if (!this.cacheDir) return;
    let tmp: string | null = null;
    try {
      const dir = join(this.cacheDir, "http");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${cacheKeyFor(entry.url, entry.accept, authed)}.json`);
      tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      writeFileSync(tmp, JSON.stringify(entry));
      renameSync(tmp, file);
      tmp = null;
    } catch {
      // A read-only cache directory must never break a check.
      if (tmp) {
        try {
          unlinkSync(tmp);
        } catch {
          /* ignore */
        }
      }
    }
  }
}

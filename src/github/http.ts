import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export type Transport = (url: string, headers: Record<string, string>) => Promise<HttpResponse>;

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

const KEPT_HEADERS = ["etag", "x-ratelimit-remaining", "x-ratelimit-reset", "x-ratelimit-resource", "content-type", "link"];

export const fetchTransport: Transport = async (url, headers) => {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000), redirect: "follow" });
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
  ): Promise<{ response: HttpResponse; fromNetwork: boolean }> {
    const accept = headers.Accept ?? headers.accept ?? "";

    if (this.fixtureDir) {
      const file = join(this.fixtureDir, fixtureName(url, accept));
      if (!existsSync(file)) {
        return { response: { status: 599, headers: {}, body: `no fixture for ${url}` }, fromNetwork: false };
      }
      const entry = JSON.parse(readFileSync(file, "utf8")) as CacheEntry;
      return { response: { status: entry.status, headers: entry.headers, body: entry.body }, fromNetwork: false };
    }

    const cached = this.readCache(url, accept);
    // LURECHECK_CACHE_TTL_MS lets an evaluation re-score cached responses without touching the network.
    const ttl = process.env.LURECHECK_CACHE_TTL_MS ? Number(process.env.LURECHECK_CACHE_TTL_MS) : ttlMs;
    if (cached && Date.now() - cached.fetchedAt < ttl) {
      return { response: cached, fromNetwork: false };
    }

    const reqHeaders: Record<string, string> = { "User-Agent": this.userAgent, ...headers };
    if (cached?.headers.etag) reqHeaders["If-None-Match"] = cached.headers.etag;

    const res = await this.transport(url, reqHeaders);
    if (res.status === 304 && cached) {
      this.writeCache({ ...cached, fetchedAt: Date.now() });
      return { response: cached, fromNetwork: false };
    }

    const entry: CacheEntry = { url, accept, status: res.status, headers: res.headers, body: res.body, fetchedAt: Date.now() };
    if (res.status === 200 || res.status === 404) this.writeCache(entry);
    if (this.recordDir) {
      mkdirSync(this.recordDir, { recursive: true });
      writeFileSync(join(this.recordDir, fixtureName(url, accept)), JSON.stringify(entry, null, 1));
    }
    return { response: res, fromNetwork: true };
  }

  private readCache(url: string, accept: string): CacheEntry | null {
    if (!this.cacheDir) return null;
    const file = join(this.cacheDir, "http", `${keyFor(url, accept)}.json`);
    try {
      return JSON.parse(readFileSync(file, "utf8")) as CacheEntry;
    } catch {
      return null;
    }
  }

  private writeCache(entry: CacheEntry): void {
    if (!this.cacheDir) return;
    try {
      const dir = join(this.cacheDir, "http");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${keyFor(entry.url, entry.accept)}.json`), JSON.stringify(entry));
    } catch {
      // A read-only cache directory must never break a check.
    }
  }
}

import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { access, chmod, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { FailureReason } from "../types.js";

export const DEFAULT_MAX_STALE_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_MEMORY_CACHE_MAX_ENTRIES = 256;
export const DEFAULT_MEMORY_CACHE_MAX_BYTES = 16 * 1024 * 1024;
/** Safety limit for responses that must arrive whole; full npm metadata of a popular package already exceeds 30 MB. */
export const DEFAULT_MAX_BODY_BYTES = 100 * 1024 * 1024;

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface TransportOptions {
  /** Keep only this many body bytes, for text that is still useful when cut. Without it, an oversized body is an error. */
  maxBodyBytes?: number;
}

export type Transport = (
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
  opts?: TransportOptions,
) => Promise<HttpResponse>;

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

export class HttpStatusError extends Error {
  readonly status: number;
  readonly reason: FailureReason;

  constructor(status: number, reason: FailureReason, message: string) {
    super(message);
    this.name = "HttpStatusError";
    this.status = status;
    this.reason = reason;
  }
}

export function isRateLimitResponse(res: HttpResponse): boolean {
  if (res.status === 429) return true;
  if (res.status === 403) {
    return res.headers["x-ratelimit-remaining"] === "0" || /rate limit/i.test(res.body);
  }
  return false;
}

function isStaleFallbackStatus(res: HttpResponse): boolean {
  return isRateLimitResponse(res) || (res.status >= 500 && res.status < 600);
}

export function classifyError(err: unknown): { reason: FailureReason; status?: number } {
  if (err instanceof RateLimitError) return { reason: "rate-limit" };
  if (err instanceof BudgetError) return { reason: "budget" };
  if (err instanceof HttpStatusError) return { reason: err.reason, status: err.status };

  if (err && typeof err === "object") {
    const e = err as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown };
    const name = typeof e.name === "string" ? e.name : "";
    const msg = typeof e.message === "string" ? e.message : "";
    const code = typeof e.code === "string" ? e.code : "";
    const causeCode =
      e.cause && typeof e.cause === "object" && typeof (e.cause as { code?: unknown }).code === "string"
        ? (e.cause as { code: string }).code
        : "";

    if (
      name === "TimeoutError" ||
      name === "AbortError" ||
      code === "ETIMEDOUT" ||
      causeCode === "ETIMEDOUT" ||
      /\b(timeout|timed out|aborted)\b/i.test(msg)
    ) {
      return { reason: "timeout" };
    }

    const httpMatch = /\bHTTP\s+(\d{3})\b/i.exec(msg) ?? /\bGitHub API\s+(\d{3})\b/i.exec(msg);
    if (httpMatch) {
      const status = Number(httpMatch[1]);
      if (status === 401) return { reason: "token-invalid", status };
      if (status === 403) return { reason: "forbidden", status };
      if (status === 429) return { reason: "rate-limit", status };
      if (status === 451) return { reason: "legal-unavailable", status };
      if (status >= 500 && status < 600) return { reason: "server-error", status };
    }
  }

  return { reason: "network" };
}

const KEPT_HEADERS = [
  "etag",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-ratelimit-resource",
  "retry-after",
  "content-type",
  "link",
];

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

/**
 * Reads a Response body as UTF-8 up to `maxBytes`, canceling the stream cleanly if the cap is reached.
 * With `whole`, a body over the cap throws: half a JSON document must not be parsed or cached.
 */
export async function readResponseBody(
  res: Response,
  maxBytes = DEFAULT_MAX_BODY_BYTES,
  whole = false,
): Promise<string> {
  if (maxBytes <= 0) {
    await res.body?.cancel().catch(() => {});
    return "";
  }
  if (!res.body) {
    const text = await res.text();
    return text.length > maxBytes ? text.slice(0, maxBytes) : text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        truncated = true;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    if (truncated) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }
  if (truncated && whole) throw new Error(`Response body exceeds ${maxBytes} bytes`);
  if (chunks.length === 0) return "";
  if (chunks.length === 1) return new TextDecoder("utf-8", { fatal: false }).decode(chunks[0]);
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(combined);
}

export const fetchTransport: Transport = async (url, headers, signal, opts) => {
  const res = await fetch(url, { headers, signal: combinedSignal(10_000, signal), redirect: "follow" });
  const out: Record<string, string> = {};
  for (const k of KEPT_HEADERS) {
    const v = res.headers.get(k);
    if (v !== null) out[k] = v;
  }
  const body = await readResponseBody(res, opts?.maxBodyBytes, opts?.maxBodyBytes === undefined);
  return { status: res.status, headers: out, body };
};

export function defaultCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.LURECHECK_CACHE_DIR) return env.LURECHECK_CACHE_DIR;
  const base = env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "lurecheck");
}

/** Redacts Authorization headers and GitHub token patterns before writing logs to stderr. */
export function redactSecrets(text: string): string {
  return text
    .replace(/\b(authorization\s*[:=]\s*)(?:bearer\s+|token\s+)?[^\s,;'"}\]]+/gi, "$1[REDACTED]")
    .replace(/\b(Bearer|token)\s+[A-Za-z0-9_.-]{8,}\b/g, "$1 [REDACTED]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,})\b/g, "[REDACTED]");
}

export interface CacheStats {
  path: string;
  exists: boolean;
  files: number;
  bytes: number;
  writable: boolean;
  error?: string;
}

export interface ClearCacheResult {
  path: string;
  removedFiles: number;
  freedBytes: number;
  errors: number;
}

export interface CachedUrlInfo {
  cached: boolean;
  fetchedAt: number | null;
  status: number | null;
}

async function isDirWritable(dir: string): Promise<boolean> {
  try {
    await access(dir, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Measures cached files and total size under `cacheDir` without throwing on missing or unreadable directories. */
export async function inspectCache(cacheDir: string = defaultCacheDir()): Promise<CacheStats> {
  let exists = false;
  try {
    const s = await stat(cacheDir);
    exists = s.isDirectory();
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { path: cacheDir, exists: false, files: 0, bytes: 0, writable: false };
    }
    return {
      path: cacheDir,
      exists: false,
      files: 0,
      bytes: 0,
      writable: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (!exists) {
    return { path: cacheDir, exists: false, files: 0, bytes: 0, writable: false };
  }

  let files = 0;
  let bytes = 0;
  let firstError: string | undefined;

  const walk = async (dir: string): Promise<void> => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (!firstError) firstError = err instanceof Error ? err.message : String(err);
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        try {
          const s = await stat(full);
          files++;
          bytes += s.size;
        } catch (err) {
          if (!firstError) firstError = err instanceof Error ? err.message : String(err);
        }
      }
    }
  };

  await walk(cacheDir);
  const writable = await isDirWritable(cacheDir);
  return {
    path: cacheDir,
    exists: true,
    files,
    bytes,
    writable,
    ...(firstError ? { error: firstError } : {}),
  };
}

/** Deletes cached files under `cacheDir` without throwing on missing or read-only directories. */
export async function clearCache(cacheDir: string = defaultCacheDir()): Promise<ClearCacheResult> {
  let removedFiles = 0;
  let freedBytes = 0;
  let errors = 0;

  try {
    const s = await stat(cacheDir);
    if (!s.isDirectory()) return { path: cacheDir, removedFiles: 0, freedBytes: 0, errors: 0 };
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { path: cacheDir, removedFiles: 0, freedBytes: 0, errors: 0 };
    }
    return { path: cacheDir, removedFiles: 0, freedBytes: 0, errors: 1 };
  }

  const sweep = async (dir: string): Promise<void> => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      errors++;
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await sweep(full);
      } else if (entry.isFile()) {
        let size = 0;
        try {
          size = (await stat(full)).size;
        } catch {
          /* ignore stat error before unlink */
        }
        try {
          await unlink(full);
          removedFiles++;
          freedBytes += size;
        } catch {
          errors++;
        }
      }
    }
  };

  await sweep(cacheDir);
  return { path: cacheDir, removedFiles, freedBytes, errors };
}

/** Inspects on-disk cache metadata for a specific URL and Accept header without making network calls. */
export async function inspectCachedUrl(
  url: string,
  accept: string,
  cacheDir: string = defaultCacheDir(),
): Promise<CachedUrlInfo> {
  const key = cacheKeyFor(url, accept, false);
  const file = join(cacheDir, "http", `${key}.json`);
  try {
    const entry = JSON.parse(await readFile(file, "utf8")) as Partial<CacheEntry>;
    const fetchedAt = typeof entry.fetchedAt === "number" && Number.isFinite(entry.fetchedAt) ? entry.fetchedAt : null;
    const status = typeof entry.status === "number" ? entry.status : null;
    return { cached: true, fetchedAt, status };
  } catch {
    return { cached: false, fetchedAt: null, status: null };
  }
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

function estimateEntryBytes(entry: CacheEntry): number {
  let bytes =
    Buffer.byteLength(entry.body, "utf8") +
    Buffer.byteLength(entry.url, "utf8") +
    Buffer.byteLength(entry.accept, "utf8");
  for (const [k, v] of Object.entries(entry.headers)) {
    bytes += Buffer.byteLength(k, "utf8") + Buffer.byteLength(v, "utf8");
  }
  return bytes;
}

function abortError(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const err = new Error("The operation was aborted");
  err.name = "AbortError";
  return err;
}

class MemoryLruCache {
  private readonly entries = new Map<string, { entry: CacheEntry; bytes: number }>();
  private totalBytes = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly maxBytes: number,
  ) {}

  get(key: string): CacheEntry | null {
    const item = this.entries.get(key);
    if (!item) return null;
    // Refresh recency in insertion-ordered Map.
    this.entries.delete(key);
    this.entries.set(key, item);
    return item.entry;
  }

  set(key: string, entry: CacheEntry): void {
    const existing = this.entries.get(key);
    if (existing) {
      this.entries.delete(key);
      this.totalBytes -= existing.bytes;
    }

    if (this.maxEntries <= 0 || this.maxBytes <= 0) return;

    const bytes = estimateEntryBytes(entry);
    if (bytes > this.maxBytes) return;

    this.entries.set(key, { entry, bytes });
    this.totalBytes += bytes;

    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxBytes) {
      const oldest = this.entries.entries().next().value;
      if (!oldest) break;
      this.entries.delete(oldest[0]);
      this.totalBytes -= oldest[1].bytes;
    }
  }
}

interface InFlightEntry {
  promise: Promise<HttpGetResult>;
  controller: AbortController;
  waiters: number;
  settled: boolean;
}

export interface HttpOptions {
  transport?: Transport;
  /** Directory for the on-disk response cache; null disables disk caching. */
  cacheDir?: string | null;
  /** Replay responses from this directory instead of the network (tests). */
  fixtureDir?: string | null;
  /** Write every live response into this directory (fixture recording). */
  recordDir?: string | null;
  userAgent?: string;
  /** Maximum age (ms) of a stale cache entry eligible for stale-if-error fallback. Default: 24h. */
  maxStaleMs?: number;
  /** Maximum number of entries in the in-memory LRU cache. Default: 256. Set to 0 to disable. */
  memoryCacheMaxEntries?: number;
  /** Maximum total approximate payload bytes in the in-memory LRU cache. Default: 16 MiB. Set to 0 to disable. */
  memoryCacheMaxBytes?: number;
  /** Optional debug logger receiving sanitized HTTP request diagnostics (cache status, HTTP status, duration). */
  debug?: (message: string) => void;
}

export interface HttpGetOptions {
  /** Pre-network gate (e.g. quota or budget check) called only when fresh cache misses. */
  beforeNetwork?: () => Promise<void> | void;
  /** Invoked when a live network error response triggers stale-if-error fallback. */
  onNetworkResponse?: (res: HttpResponse) => void;
  /** Override maximum stale age (ms) for this request. */
  maxStaleMs?: number;
  /** Maximum response body bytes to read from the network before truncating. */
  maxBodyBytes?: number;
  /** Opt-in stale-if-error mode: return an expired cached 200 response on transport failure or any non-200 status. */
  staleIfError?: boolean;
}

export interface HttpGetResult {
  response: HttpResponse;
  fromNetwork: boolean;
  stale?: boolean;
  fetchedAt?: number;
}

/**
 * Small HTTP layer shared by the GitHub client and the other sources:
 * single-flight coalescing, bounded in-memory LRU cache, async on-disk cache with ETag revalidation,
 * bounded stale-if-error fallback, fixture replay and fixture recording.
 */
export class Http {
  readonly transport: Transport;
  readonly cacheDir: string | null;
  readonly fixtureDir: string | null;
  readonly recordDir: string | null;
  readonly userAgent: string;
  readonly maxStaleMs: number;
  private readonly debug?: (message: string) => void;
  private readonly memoryCache: MemoryLruCache;
  private readonly inFlight = new Map<string, InFlightEntry>();

  constructor(opts: HttpOptions = {}) {
    this.transport = opts.transport ?? fetchTransport;
    this.cacheDir = opts.cacheDir === undefined ? defaultCacheDir() : opts.cacheDir;
    this.fixtureDir = opts.fixtureDir ?? null;
    this.recordDir = opts.recordDir ?? null;
    this.userAgent = opts.userAgent ?? "lurecheck";
    this.debug = opts.debug;
    const envMaxStale = process.env.LURECHECK_MAX_STALE_MS ? Number(process.env.LURECHECK_MAX_STALE_MS) : Number.NaN;
    this.maxStaleMs =
      opts.maxStaleMs !== undefined
        ? opts.maxStaleMs
        : Number.isFinite(envMaxStale) && envMaxStale >= 0
          ? envMaxStale
          : DEFAULT_MAX_STALE_MS;
    const maxEntries = opts.memoryCacheMaxEntries ?? DEFAULT_MEMORY_CACHE_MAX_ENTRIES;
    const maxBytes = opts.memoryCacheMaxBytes ?? DEFAULT_MEMORY_CACHE_MAX_BYTES;
    this.memoryCache = new MemoryLruCache(maxEntries, maxBytes);
  }

  private logDebug(url: string, cacheStatus: string, status: number | string, startMs: number, authed: boolean): void {
    if (!this.debug) return;
    const durationMs = Math.max(0, Date.now() - startMs);
    const authTag = authed ? " auth=Bearer [REDACTED]" : "";
    this.debug(redactSecrets(`GET ${url} [${cacheStatus}] status=${status} ${durationMs}ms${authTag}`));
  }

  /**
   * GET a URL. `ttlMs` is how long a cached copy is used without asking the server again.
   * Returns `{ response, fromNetwork, stale, fetchedAt }`; a 304 revalidation or coalesced in-flight
   * hit counts as not from the network.
   * When `ttlMs > 0`, bounded stale cache may be served if `beforeNetwork` throws, transport throws,
   * or the server responds with 403 rate-limit, 429, or 5xx. When `ttlMs === 0`, strict network revalidation is enforced.
   */
  async get(
    url: string,
    headers: Record<string, string>,
    ttlMs: number,
    signal?: AbortSignal,
    opts?: HttpGetOptions,
  ): Promise<HttpGetResult> {
    const startMs = Date.now();
    const accept = headers.Accept ?? headers.accept ?? "";
    const authed = Boolean(headers.Authorization ?? headers.authorization);

    if (this.fixtureDir) {
      const file = join(this.fixtureDir, fixtureName(url, accept));
      try {
        const entry = JSON.parse(await readFile(file, "utf8")) as CacheEntry;
        this.logDebug(url, "fixture", entry.status, startMs, authed);
        return { response: { status: entry.status, headers: entry.headers, body: entry.body }, fromNetwork: false };
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          this.logDebug(url, "fixture-miss", 599, startMs, authed);
          return { response: { status: 599, headers: {}, body: `no fixture for ${url}` }, fromNetwork: false };
        }
        throw err;
      }
    }

    const cacheKey = cacheKeyFor(url, accept, authed);
    // LURECHECK_CACHE_TTL_MS lets an evaluation re-score cached responses without touching the network.
    // Respect explicit ttlMs === 0 (forced revalidation, e.g. update-ioc).
    const envTtl = process.env.LURECHECK_CACHE_TTL_MS ? Number(process.env.LURECHECK_CACHE_TTL_MS) : Number.NaN;
    const ttl = ttlMs > 0 && Number.isFinite(envTtl) && envTtl >= 0 ? envTtl : ttlMs;
    const now = Date.now();

    const memCached = this.memoryCache.get(cacheKey);
    if (ttl > 0 && memCached && now - memCached.fetchedAt < ttl) {
      this.logDebug(url, "cache-hit:memory", memCached.status, startMs, authed);
      return { response: memCached, fromNetwork: false, stale: false, fetchedAt: memCached.fetchedAt };
    }

    // Coalesce with an already-running network request for the same cache key (skip for forced ttlMs === 0).
    if (ttlMs > 0) {
      const existing = this.inFlight.get(cacheKey);
      if (existing) {
        const res = await this.awaitInFlight(cacheKey, existing, signal, false);
        this.logDebug(url, "coalesced", res.response.status, startMs, authed);
        return res;
      }
    }

    // The memory copy is out of date. Another process (a hook, `update-ioc`) may have refreshed the file since.
    const onDisk = this.cacheDir ? await this.readCache(cacheKey) : null;
    const cached = onDisk && (!memCached || onDisk.fetchedAt > memCached.fetchedAt) ? onDisk : memCached;
    if (ttl > 0 && cached && Date.now() - cached.fetchedAt < ttl) {
      this.memoryCache.set(cacheKey, cached);
      this.logDebug(url, "cache-hit:disk", cached.status, startMs, authed);
      return { response: cached, fromNetwork: false, stale: false, fetchedAt: cached.fetchedAt };
    }

    const checkNow = Date.now();
    const maxStaleMs = opts?.maxStaleMs ?? this.maxStaleMs;
    const staleEligible = opts?.staleIfError
      ? ttlMs > 0 &&
        cached !== null &&
        cached.status === 200 &&
        (opts.maxStaleMs === undefined || (opts.maxStaleMs > 0 && checkNow - cached.fetchedAt <= opts.maxStaleMs))
      : ttlMs > 0 && cached !== null && maxStaleMs > 0 && checkNow - cached.fetchedAt <= maxStaleMs;

    if (opts?.beforeNetwork) {
      try {
        await opts.beforeNetwork();
      } catch (err) {
        if (staleEligible && cached) {
          this.logDebug(url, "stale-cache", cached.status, startMs, authed);
          return { response: cached, fromNetwork: false, stale: true, fetchedAt: cached.fetchedAt };
        }
        this.logDebug(url, "blocked", err instanceof Error ? err.name : "error", startMs, authed);
        throw err;
      }
    }

    const reqHeaders: Record<string, string> = { "User-Agent": this.userAgent, ...headers };
    if (cached?.headers.etag) reqHeaders["If-None-Match"] = cached.headers.etag;

    if (ttlMs > 0) {
      // Re-check in-flight map after async disk read / beforeNetwork so same-tick racers coalesce.
      const existing = this.inFlight.get(cacheKey);
      if (existing) {
        const res = await this.awaitInFlight(cacheKey, existing, signal, false);
        this.logDebug(url, "coalesced", res.response.status, startMs, authed);
        return res;
      }

      const controller = new AbortController();
      if (signal?.aborted) {
        controller.abort(signal.reason);
      }
      const entry: InFlightEntry = {
        promise: undefined as unknown as Promise<HttpGetResult>,
        controller,
        waiters: 0,
        settled: false,
      };
      entry.promise = this.fetchAndCache(
        url,
        accept,
        cacheKey,
        reqHeaders,
        cached,
        staleEligible,
        controller.signal,
        opts,
        startMs,
        authed,
      ).finally(() => {
        entry.settled = true;
        if (this.inFlight.get(cacheKey) === entry) {
          this.inFlight.delete(cacheKey);
        }
      });
      // Prevent unhandled rejection if all waiters abort before the upstream transport settles.
      entry.promise.catch(() => {});

      if (!signal?.aborted) {
        this.inFlight.set(cacheKey, entry);
      }
      return this.awaitInFlight(cacheKey, entry, signal, true);
    }

    return this.fetchAndCache(url, accept, cacheKey, reqHeaders, cached, staleEligible, signal, opts, startMs, authed);
  }

  private awaitInFlight(
    cacheKey: string,
    entry: InFlightEntry,
    signal: AbortSignal | undefined,
    isLeader: boolean,
  ): Promise<HttpGetResult> {
    if (signal?.aborted) {
      return Promise.reject(abortError(signal));
    }

    entry.waiters++;
    return new Promise<HttpGetResult>((resolve, reject) => {
      let done = false;

      const onAbort = () => {
        if (done) return;
        done = true;
        entry.waiters--;
        if (entry.waiters === 0 && !entry.settled) {
          if (this.inFlight.get(cacheKey) === entry) {
            this.inFlight.delete(cacheKey);
          }
          entry.controller.abort(signal?.reason);
        }
        reject(abortError(signal!));
      };

      signal?.addEventListener("abort", onAbort, { once: true });

      entry.promise.then(
        (res) => {
          if (done) return;
          done = true;
          signal?.removeEventListener("abort", onAbort);
          resolve(isLeader ? res : { ...res, fromNetwork: false });
        },
        (err) => {
          if (done) return;
          done = true;
          signal?.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
    });
  }

  private async fetchAndCache(
    url: string,
    accept: string,
    cacheKey: string,
    reqHeaders: Record<string, string>,
    cached: CacheEntry | null,
    staleEligible: boolean,
    signal: AbortSignal | undefined,
    opts: HttpGetOptions | undefined,
    startMs: number,
    authed: boolean,
  ): Promise<HttpGetResult> {
    let res: HttpResponse;
    try {
      res = await this.transport(
        url,
        reqHeaders,
        signal,
        opts?.maxBodyBytes !== undefined ? { maxBodyBytes: opts.maxBodyBytes } : undefined,
      );
    } catch (err) {
      if (staleEligible && cached && !signal?.aborted) {
        this.logDebug(url, "stale-cache", cached.status, startMs, authed);
        return { response: cached, fromNetwork: false, stale: true, fetchedAt: cached.fetchedAt };
      }
      this.logDebug(url, "network-error", err instanceof Error ? err.message : String(err), startMs, authed);
      throw err;
    }

    if (res.status === 304 && cached) {
      const refreshedAt = Date.now();
      const refreshed: CacheEntry = { ...cached, fetchedAt: refreshedAt };
      this.memoryCache.set(cacheKey, refreshed);
      await this.writeCache(cacheKey, refreshed);
      this.logDebug(url, "revalidated", 304, startMs, authed);
      return { response: cached, fromNetwork: false, stale: false, fetchedAt: refreshedAt };
    }

    if (staleEligible && cached && (opts?.staleIfError ? res.status !== 200 : isStaleFallbackStatus(res))) {
      opts?.onNetworkResponse?.(res);
      this.logDebug(url, "stale-cache", `${cached.status} (live ${res.status})`, startMs, authed);
      return { response: cached, fromNetwork: false, stale: true, fetchedAt: cached.fetchedAt };
    }

    const fetchedAt = Date.now();
    const entry: CacheEntry = { url, accept, status: res.status, headers: res.headers, body: res.body, fetchedAt };
    if (res.status === 200 || res.status === 404) {
      this.memoryCache.set(cacheKey, entry);
      await this.writeCache(cacheKey, entry);
    }
    if (this.recordDir) {
      await mkdir(this.recordDir, { recursive: true });
      await writeFile(join(this.recordDir, fixtureName(url, accept)), JSON.stringify(entry, null, 1));
    }
    this.logDebug(url, this.cacheDir ? "cache-miss" : "no-cache", res.status, startMs, authed);
    return { response: res, fromNetwork: true, stale: false, fetchedAt };
  }

  private async readCache(cacheKey: string): Promise<CacheEntry | null> {
    if (!this.cacheDir) return null;
    const file = join(this.cacheDir, "http", `${cacheKey}.json`);
    try {
      return JSON.parse(await readFile(file, "utf8")) as CacheEntry;
    } catch {
      return null;
    }
  }

  private async writeCache(cacheKey: string, entry: CacheEntry): Promise<void> {
    if (!this.cacheDir) return;
    let tmp: string | null = null;
    try {
      const dir = join(this.cacheDir, "http");
      await mkdir(this.cacheDir, { recursive: true, mode: 0o700 });
      await mkdir(dir, { recursive: true, mode: 0o700 });
      if (process.platform !== "win32") {
        if (basename(this.cacheDir) === "lurecheck") {
          await chmod(this.cacheDir, 0o700).catch(() => {});
        }
        await chmod(dir, 0o700).catch(() => {});
      }
      const file = join(dir, `${cacheKey}.json`);
      tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      await writeFile(tmp, JSON.stringify(entry), { mode: 0o600 });
      await rename(tmp, file);
      tmp = null;
    } catch {
      // A read-only cache directory must never break a check.
      if (tmp) {
        try {
          await unlink(tmp);
        } catch {
          /* ignore */
        }
      }
    }
  }
}

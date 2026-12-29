import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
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
  /**
   * When set on a 200 JSON response, stream only until the leading top-level object property
   * with this key closes (e.g. `"info"` for `{"info":{...}}`), then cancel the stream early.
   */
  jsonPrefixKey?: string;
  /** With `jsonPrefixKey`: read up to this many bytes more, and return the whole body if it ends within them. */
  jsonPrefixExtraBytes?: number;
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

function decodeChunks(chunks: Uint8Array[], total: number): string {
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

function isJsonWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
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
    if (whole && Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`Response body exceeds ${maxBytes} bytes`);
    }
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
  return decodeChunks(chunks, total);
}

/**
 * Streams a 200 JSON response until the leading top-level object property `key` (e.g. `{"info":{...}}`)
 * closes, cancels the stream immediately, and returns `{"<key>":{...}}`.
 * Falls back automatically to reading the full body (up to `maxBytes`) if the stream does not begin
 * with a leading `{"<key>":{` object or ends before that object closes.
 */
export async function readJsonObjectPrefix(
  res: Response,
  key: string,
  maxBytes = DEFAULT_MAX_BODY_BYTES,
  whole = true,
  extraBytes = 0,
): Promise<string> {
  if (maxBytes <= 0 || !res.body) {
    return readResponseBody(res, maxBytes, whole);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const chunks: Uint8Array[] = [];
  const decoded: string[] = [];
  let total = 0;
  let truncated = false;
  let extracted: string | null = null;

  type Phase = "open-root" | "open-key" | "key" | "colon" | "open-value" | "in-object" | "mismatch";
  let phase: Phase = "open-root";
  let keyPos = 0;
  let depth = 0;
  let inString = false;
  let escaped = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      let slice = value;
      const exceeded = total + value.byteLength > maxBytes;
      if (exceeded) {
        const remaining = maxBytes - total;
        slice = remaining > 0 ? value.subarray(0, remaining) : new Uint8Array(0);
      }

      if (slice.byteLength > 0) {
        chunks.push(slice);
        total += slice.byteLength;

        if (phase !== "mismatch") {
          const text = decoder.decode(slice, { stream: true });
          let closeIdx = -1;

          for (let i = 0; i < text.length; i++) {
            const ch = text[i]!;
            if (phase === "in-object") {
              if (inString) {
                if (escaped) {
                  escaped = false;
                } else if (ch === "\\") {
                  escaped = true;
                } else if (ch === '"') {
                  inString = false;
                }
                continue;
              }
              if (ch === '"') {
                inString = true;
              } else if (ch === "{") {
                depth++;
              } else if (ch === "}") {
                depth--;
                if (depth === 0) {
                  closeIdx = i;
                  break;
                }
              }
              continue;
            }

            if (phase === "key") {
              if (keyPos < key.length) {
                if (ch === key[keyPos]) {
                  keyPos++;
                } else {
                  phase = "mismatch";
                  break;
                }
              } else if (ch === '"') {
                phase = "colon";
              } else {
                phase = "mismatch";
                break;
              }
              continue;
            }

            if (isJsonWhitespace(ch)) continue;

            if (phase === "open-root") {
              if (ch === "{") {
                phase = "open-key";
              } else {
                phase = "mismatch";
                break;
              }
            } else if (phase === "open-key") {
              if (ch === '"') {
                keyPos = 0;
                phase = "key";
              } else {
                phase = "mismatch";
                break;
              }
            } else if (phase === "colon") {
              if (ch === ":") {
                phase = "open-value";
              } else {
                phase = "mismatch";
                break;
              }
            } else if (phase === "open-value") {
              if (ch === "{") {
                depth = 1;
                inString = false;
                escaped = false;
                phase = "in-object";
              } else {
                phase = "mismatch";
                break;
              }
            }
          }

          if (closeIdx !== -1) {
            decoded.push(text.slice(0, closeIdx + 1));
            extracted = `${decoded.join("")}}`;
            break;
          }
          if (phase === "mismatch") {
            decoded.length = 0;
          } else {
            decoded.push(text);
          }
        }
      }

      if (exceeded) {
        truncated = true;
        break;
      }
    }
    // A short body is worth having whole; a long one is not worth the wait.
    for (let extra = 0; extracted !== null && extra < extraBytes && total < maxBytes; ) {
      const next = await reader.read().catch(() => null);
      if (!next) break;
      const { done, value } = next;
      if (done) return decodeChunks(chunks, total);
      chunks.push(value);
      total += value.byteLength;
      extra += value.byteLength;
    }
  } finally {
    if (extracted !== null || truncated) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }

  if (extracted !== null) return extracted;
  if (truncated && whole) throw new Error(`Response body exceeds ${maxBytes} bytes`);
  return decodeChunks(chunks, total);
}

export const fetchTransport: Transport = async (url, headers, signal, opts) => {
  const res = await fetch(url, { headers, signal: combinedSignal(10_000, signal), redirect: "follow" });
  const out: Record<string, string> = {};
  for (const k of KEPT_HEADERS) {
    const v = res.headers.get(k);
    if (v !== null) out[k] = v;
  }
  const body =
    opts?.jsonPrefixKey && res.status === 200
      ? await readJsonObjectPrefix(
          res,
          opts.jsonPrefixKey,
          opts.maxBodyBytes,
          opts.maxBodyBytes === undefined,
          opts.jsonPrefixExtraBytes,
        )
      : await readResponseBody(res, opts?.maxBodyBytes, opts?.maxBodyBytes === undefined);
  return { status: res.status, headers: out, body };
};

export function defaultCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.LURECHECK_CACHE_DIR) return env.LURECHECK_CACHE_DIR;
  const base = env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "lurecheck");
}

function keyFor(url: string, accept: string): string {
  return createHash("sha1").update(`${accept} ${url}`).digest("hex").slice(0, 20);
}

function cacheKeyFor(url: string, accept: string, authed: boolean, variant?: string): string {
  const key = keyFor(url, variant ? `${accept} ${variant}` : accept);
  return authed ? `${key}_a` : key;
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
  /**
   * When set, `fetchTransport` streams 200 JSON responses until the leading top-level object
   * property with this key closes (e.g. `"info"`), then cancels the stream early.
   */
  jsonPrefixKey?: string;
  /** With `jsonPrefixKey`: read up to this many bytes more, and return the whole body if it ends within them. */
  jsonPrefixExtraBytes?: number;
  /** Keeps a projection of a URL apart from the cached full response of the same URL. */
  cacheVariant?: string;
  /** Optional projection hook applied to 200 responses before caching in memory and on disk. */
  transformBody?: (body: string, res: HttpResponse) => string;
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
  private readonly memoryCache: MemoryLruCache;
  private readonly inFlight = new Map<string, InFlightEntry>();

  constructor(opts: HttpOptions = {}) {
    this.transport = opts.transport ?? fetchTransport;
    this.cacheDir = opts.cacheDir === undefined ? defaultCacheDir() : opts.cacheDir;
    this.fixtureDir = opts.fixtureDir ?? null;
    this.recordDir = opts.recordDir ?? null;
    this.userAgent = opts.userAgent ?? "lurecheck";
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
    const accept = headers.Accept ?? headers.accept ?? "";
    const authed = Boolean(headers.Authorization ?? headers.authorization);

    if (this.fixtureDir) {
      const file = join(this.fixtureDir, fixtureName(url, accept));
      try {
        const entry = JSON.parse(await readFile(file, "utf8")) as CacheEntry;
        return { response: { status: entry.status, headers: entry.headers, body: entry.body }, fromNetwork: false };
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          return { response: { status: 599, headers: {}, body: `no fixture for ${url}` }, fromNetwork: false };
        }
        throw err;
      }
    }

    const cacheKey = cacheKeyFor(url, accept, authed, opts?.cacheVariant);
    // LURECHECK_CACHE_TTL_MS lets an evaluation re-score cached responses without touching the network.
    // Respect explicit ttlMs === 0 (forced revalidation, e.g. update-ioc).
    const envTtl = process.env.LURECHECK_CACHE_TTL_MS ? Number(process.env.LURECHECK_CACHE_TTL_MS) : Number.NaN;
    const ttl = ttlMs > 0 && Number.isFinite(envTtl) && envTtl >= 0 ? envTtl : ttlMs;
    const now = Date.now();

    const memCached = this.memoryCache.get(cacheKey);
    if (ttl > 0 && memCached && now - memCached.fetchedAt < ttl) {
      return { response: memCached, fromNetwork: false, stale: false, fetchedAt: memCached.fetchedAt };
    }

    // Coalesce with an already-running network request for the same cache key (skip for forced ttlMs === 0).
    if (ttlMs > 0) {
      const existing = this.inFlight.get(cacheKey);
      if (existing) {
        return this.awaitInFlight(cacheKey, existing, signal, false);
      }
    }

    // The memory copy is out of date. Another process (a hook, `update-ioc`) may have refreshed the file since.
    const onDisk = this.cacheDir ? await this.readCache(cacheKey) : null;
    const cached = onDisk && (!memCached || onDisk.fetchedAt > memCached.fetchedAt) ? onDisk : memCached;
    if (ttl > 0 && cached && Date.now() - cached.fetchedAt < ttl) {
      this.memoryCache.set(cacheKey, cached);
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
          return { response: cached, fromNetwork: false, stale: true, fetchedAt: cached.fetchedAt };
        }
        throw err;
      }
    }

    const reqHeaders: Record<string, string> = { "User-Agent": this.userAgent, ...headers };
    if (cached?.headers.etag) reqHeaders["If-None-Match"] = cached.headers.etag;

    if (ttlMs > 0) {
      // Re-check in-flight map after async disk read / beforeNetwork so same-tick racers coalesce.
      const existing = this.inFlight.get(cacheKey);
      if (existing) {
        return this.awaitInFlight(cacheKey, existing, signal, false);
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

    return this.fetchAndCache(url, accept, cacheKey, reqHeaders, cached, staleEligible, signal, opts);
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
  ): Promise<HttpGetResult> {
    let res: HttpResponse;
    try {
      const transportOpts: TransportOptions | undefined =
        opts?.maxBodyBytes !== undefined || opts?.jsonPrefixKey !== undefined
          ? {
              ...(opts.maxBodyBytes !== undefined ? { maxBodyBytes: opts.maxBodyBytes } : {}),
              ...(opts.jsonPrefixKey !== undefined ? { jsonPrefixKey: opts.jsonPrefixKey } : {}),
              ...(opts.jsonPrefixExtraBytes !== undefined ? { jsonPrefixExtraBytes: opts.jsonPrefixExtraBytes } : {}),
            }
          : undefined;
      res = await this.transport(url, reqHeaders, signal, transportOpts);
    } catch (err) {
      if (staleEligible && cached && !signal?.aborted) {
        return { response: cached, fromNetwork: false, stale: true, fetchedAt: cached.fetchedAt };
      }
      throw err;
    }

    if (res.status === 304 && cached) {
      const refreshedAt = Date.now();
      const refreshed: CacheEntry = { ...cached, fetchedAt: refreshedAt };
      this.memoryCache.set(cacheKey, refreshed);
      await this.writeCache(cacheKey, refreshed);
      return { response: cached, fromNetwork: false, stale: false, fetchedAt: refreshedAt };
    }

    if (staleEligible && cached && (opts?.staleIfError ? res.status !== 200 : isStaleFallbackStatus(res))) {
      opts?.onNetworkResponse?.(res);
      return { response: cached, fromNetwork: false, stale: true, fetchedAt: cached.fetchedAt };
    }

    if (res.status === 200 && opts?.transformBody) {
      res = { ...res, body: opts.transformBody(res.body, res) };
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
    return { response: res, fromNetwork: true, stale: false, fetchedAt };
  }

  /** Returns the on-disk `fetchedAt` timestamp for a 200 cache entry without touching memory cache or network. */
  async diskCacheFetchedAt(url: string, headers: Record<string, string> = {}): Promise<number | null> {
    if (!this.cacheDir) return null;
    const accept = headers.Accept ?? headers.accept ?? "";
    const authed = Boolean(headers.Authorization ?? headers.authorization);
    const entry = await this.readCache(cacheKeyFor(url, accept, authed));
    return entry && entry.status === 200 ? entry.fetchedAt : null;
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

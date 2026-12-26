import { createHash } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { FailureReason } from "../types.js";

export const DEFAULT_MAX_STALE_MS = 24 * 60 * 60 * 1000;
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
      e.cause &&
      typeof e.cause === "object" &&
      typeof (e.cause as { code?: unknown }).code === "string"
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
  const res = await fetch(url, {
    headers,
    signal: combinedSignal(10_000, signal),
    redirect: "follow",
  });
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
  /** Maximum age (ms) of a stale cache entry eligible for stale-if-error fallback. Default: 24h. */
  maxStaleMs?: number;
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
 * on-disk cache with ETag revalidation, bounded stale-if-error fallback, fixture replay and fixture recording.
 */
export class Http {
  readonly transport: Transport;
  readonly cacheDir: string | null;
  readonly fixtureDir: string | null;
  readonly recordDir: string | null;
  readonly userAgent: string;
  readonly maxStaleMs: number;

  constructor(opts: HttpOptions = {}) {
    this.transport = opts.transport ?? fetchTransport;
    this.cacheDir = opts.cacheDir === undefined ? defaultCacheDir() : opts.cacheDir;
    this.fixtureDir = opts.fixtureDir ?? null;
    this.recordDir = opts.recordDir ?? null;
    this.userAgent = opts.userAgent ?? "lurecheck";
    const envMaxStale = process.env.LURECHECK_MAX_STALE_MS
      ? Number(process.env.LURECHECK_MAX_STALE_MS)
      : Number.NaN;
    this.maxStaleMs =
      opts.maxStaleMs !== undefined
        ? opts.maxStaleMs
        : Number.isFinite(envMaxStale) && envMaxStale >= 0
          ? envMaxStale
          : DEFAULT_MAX_STALE_MS;
  }

  /**
   * GET a URL. `ttlMs` is how long a cached copy is used without asking the server again.
   * Returns `{ response, fromNetwork, stale, fetchedAt }`; a 304 revalidation counts as not from the network.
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
      if (!existsSync(file)) {
        return {
          response: { status: 599, headers: {}, body: `no fixture for ${url}` },
          fromNetwork: false,
        };
      }
      const entry = JSON.parse(readFileSync(file, "utf8")) as CacheEntry;
      return {
        response: { status: entry.status, headers: entry.headers, body: entry.body },
        fromNetwork: false,
      };
    }

    const cached = this.readCache(url, accept, authed);
    // LURECHECK_CACHE_TTL_MS lets an evaluation re-score cached responses without touching the network.
    // Respect explicit ttlMs === 0 (forced revalidation, e.g. update-ioc).
    const envTtl = process.env.LURECHECK_CACHE_TTL_MS
      ? Number(process.env.LURECHECK_CACHE_TTL_MS)
      : Number.NaN;
    const ttl = ttlMs > 0 && Number.isFinite(envTtl) && envTtl >= 0 ? envTtl : ttlMs;
    const now = Date.now();
    if (ttl > 0 && cached && now - cached.fetchedAt < ttl) {
      return { response: cached, fromNetwork: false, stale: false, fetchedAt: cached.fetchedAt };
    }

    const maxStaleMs = opts?.maxStaleMs ?? this.maxStaleMs;
    const staleEligible = opts?.staleIfError
      ? ttlMs > 0 &&
        cached !== null &&
        cached.status === 200 &&
        (opts.maxStaleMs === undefined ||
          (opts.maxStaleMs > 0 && now - cached.fetchedAt <= opts.maxStaleMs))
      : ttlMs > 0 && cached !== null && maxStaleMs > 0 && now - cached.fetchedAt <= maxStaleMs;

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
        return { response: cached, fromNetwork: false, stale: true, fetchedAt: cached.fetchedAt };
      }
      throw err;
    }

    if (res.status === 304 && cached) {
      const refreshedAt = Date.now();
      this.writeCache({ ...cached, fetchedAt: refreshedAt }, authed);
      return { response: cached, fromNetwork: false, stale: false, fetchedAt: refreshedAt };
    }

    if (
      staleEligible &&
      cached &&
      (opts?.staleIfError ? res.status !== 200 : isStaleFallbackStatus(res))
    ) {
      opts?.onNetworkResponse?.(res);
      return { response: cached, fromNetwork: false, stale: true, fetchedAt: cached.fetchedAt };
    }

    const fetchedAt = Date.now();
    const entry: CacheEntry = {
      url,
      accept,
      status: res.status,
      headers: res.headers,
      body: res.body,
      fetchedAt,
    };
    if (res.status === 200 || res.status === 404) this.writeCache(entry, authed);
    if (this.recordDir) {
      mkdirSync(this.recordDir, { recursive: true });
      writeFileSync(join(this.recordDir, fixtureName(url, accept)), JSON.stringify(entry, null, 1));
    }
    return { response: res, fromNetwork: true, stale: false, fetchedAt };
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

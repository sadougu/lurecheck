var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// src/github/http.ts
import { createHash } from "crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "fs/promises";
import { homedir } from "os";
import { basename, join } from "path";
var DEFAULT_MAX_STALE_MS = 24 * 60 * 60 * 1e3;
var DEFAULT_MEMORY_CACHE_MAX_ENTRIES = 256;
var DEFAULT_MEMORY_CACHE_MAX_BYTES = 16 * 1024 * 1024;
var DEFAULT_MAX_BODY_BYTES = 100 * 1024 * 1024;
var RateLimitError = class extends Error {
  constructor(message = "GitHub API rate limit reached") {
    super(message);
    this.name = "RateLimitError";
  }
};
var BudgetError = class extends Error {
  constructor(message = "lurecheck API call budget for this check is used up") {
    super(message);
    this.name = "BudgetError";
  }
};
var HttpStatusError = class extends Error {
  status;
  reason;
  constructor(status, reason, message) {
    super(message);
    this.name = "HttpStatusError";
    this.status = status;
    this.reason = reason;
  }
};
function isRateLimitResponse(res) {
  if (res.status === 429) return true;
  if (res.status === 403) {
    return res.headers["x-ratelimit-remaining"] === "0" || /rate limit/i.test(res.body);
  }
  return false;
}
function isStaleFallbackStatus(res) {
  return isRateLimitResponse(res) || res.status >= 500 && res.status < 600;
}
function classifyError(err) {
  if (err instanceof RateLimitError) return { reason: "rate-limit" };
  if (err instanceof BudgetError) return { reason: "budget" };
  if (err instanceof HttpStatusError) return { reason: err.reason, status: err.status };
  if (err && typeof err === "object") {
    const e = err;
    const name = typeof e.name === "string" ? e.name : "";
    const msg = typeof e.message === "string" ? e.message : "";
    const code = typeof e.code === "string" ? e.code : "";
    const causeCode = e.cause && typeof e.cause === "object" && typeof e.cause.code === "string" ? e.cause.code : "";
    if (name === "TimeoutError" || name === "AbortError" || code === "ETIMEDOUT" || causeCode === "ETIMEDOUT" || /\b(timeout|timed out|aborted)\b/i.test(msg)) {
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
var KEPT_HEADERS = [
  "etag",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-ratelimit-resource",
  "retry-after",
  "content-type",
  "link"
];
function combinedSignal(timeoutMs, signal) {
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
function decodeChunks(chunks, total) {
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
function isJsonWhitespace(ch) {
  return ch === " " || ch === "	" || ch === "\n" || ch === "\r";
}
async function readResponseBody(res, maxBytes = DEFAULT_MAX_BODY_BYTES, whole = false) {
  if (maxBytes <= 0) {
    await res.body?.cancel().catch(() => {
    });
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
  const chunks = [];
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
      await reader.cancel().catch(() => {
      });
    }
    reader.releaseLock();
  }
  if (truncated && whole) throw new Error(`Response body exceeds ${maxBytes} bytes`);
  return decodeChunks(chunks, total);
}
async function readJsonObjectPrefix(res, key, maxBytes = DEFAULT_MAX_BODY_BYTES, whole = true, extraBytes = 0) {
  if (maxBytes <= 0 || !res.body) {
    return readResponseBody(res, maxBytes, whole);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const chunks = [];
  const decoded = [];
  let total = 0;
  let truncated = false;
  let extracted = null;
  let phase = "open-root";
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
            const ch = text[i];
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
      await reader.cancel().catch(() => {
      });
    }
    reader.releaseLock();
  }
  if (extracted !== null) return extracted;
  if (truncated && whole) throw new Error(`Response body exceeds ${maxBytes} bytes`);
  return decodeChunks(chunks, total);
}
var fetchTransport = async (url, headers, signal, opts) => {
  const res = await fetch(url, { headers, signal: combinedSignal(1e4, signal), redirect: "follow" });
  const out = {};
  for (const k of KEPT_HEADERS) {
    const v = res.headers.get(k);
    if (v !== null) out[k] = v;
  }
  const body = opts?.jsonPrefixKey && res.status === 200 ? await readJsonObjectPrefix(
    res,
    opts.jsonPrefixKey,
    opts.maxBodyBytes,
    opts.maxBodyBytes === void 0,
    opts.jsonPrefixExtraBytes
  ) : await readResponseBody(res, opts?.maxBodyBytes, opts?.maxBodyBytes === void 0);
  return { status: res.status, headers: out, body };
};
function defaultCacheDir(env = process.env) {
  if (env.LURECHECK_CACHE_DIR) return env.LURECHECK_CACHE_DIR;
  const base = env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "lurecheck");
}
function keyFor(url, accept) {
  return createHash("sha1").update(`${accept} ${url}`).digest("hex").slice(0, 20);
}
function cacheKeyFor(url, accept, authed, variant) {
  const key = keyFor(url, variant ? `${accept} ${variant}` : accept);
  return authed ? `${key}_a` : key;
}
function fixtureName(url, accept) {
  const u = new URL(url);
  const slug = (u.host + u.pathname + u.search).replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 80);
  return `${slug}__${keyFor(url, accept).slice(0, 8)}.json`;
}
function estimateEntryBytes(entry) {
  let bytes = Buffer.byteLength(entry.body, "utf8") + Buffer.byteLength(entry.url, "utf8") + Buffer.byteLength(entry.accept, "utf8");
  for (const [k, v] of Object.entries(entry.headers)) {
    bytes += Buffer.byteLength(k, "utf8") + Buffer.byteLength(v, "utf8");
  }
  return bytes;
}
function abortError(signal) {
  if (signal.reason !== void 0) return signal.reason;
  const err = new Error("The operation was aborted");
  err.name = "AbortError";
  return err;
}
var MemoryLruCache = class {
  constructor(maxEntries, maxBytes) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
  }
  maxEntries;
  maxBytes;
  entries = /* @__PURE__ */ new Map();
  totalBytes = 0;
  get(key) {
    const item = this.entries.get(key);
    if (!item) return null;
    this.entries.delete(key);
    this.entries.set(key, item);
    return item.entry;
  }
  set(key, entry) {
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
};
var Http = class {
  transport;
  cacheDir;
  fixtureDir;
  recordDir;
  userAgent;
  maxStaleMs;
  memoryCache;
  inFlight = /* @__PURE__ */ new Map();
  constructor(opts = {}) {
    this.transport = opts.transport ?? fetchTransport;
    this.cacheDir = opts.cacheDir === void 0 ? defaultCacheDir() : opts.cacheDir;
    this.fixtureDir = opts.fixtureDir ?? null;
    this.recordDir = opts.recordDir ?? null;
    this.userAgent = opts.userAgent ?? "lurecheck";
    const envMaxStale = process.env.LURECHECK_MAX_STALE_MS ? Number(process.env.LURECHECK_MAX_STALE_MS) : Number.NaN;
    this.maxStaleMs = opts.maxStaleMs !== void 0 ? opts.maxStaleMs : Number.isFinite(envMaxStale) && envMaxStale >= 0 ? envMaxStale : DEFAULT_MAX_STALE_MS;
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
  async get(url, headers, ttlMs, signal, opts) {
    const accept = headers.Accept ?? headers.accept ?? "";
    const authed = Boolean(headers.Authorization ?? headers.authorization);
    if (this.fixtureDir) {
      const file = join(this.fixtureDir, fixtureName(url, accept));
      try {
        const entry = JSON.parse(await readFile(file, "utf8"));
        return { response: { status: entry.status, headers: entry.headers, body: entry.body }, fromNetwork: false };
      } catch (err) {
        if (err?.code === "ENOENT") {
          return { response: { status: 599, headers: {}, body: `no fixture for ${url}` }, fromNetwork: false };
        }
        throw err;
      }
    }
    const cacheKey = cacheKeyFor(url, accept, authed, opts?.cacheVariant);
    const envTtl = process.env.LURECHECK_CACHE_TTL_MS ? Number(process.env.LURECHECK_CACHE_TTL_MS) : Number.NaN;
    const ttl = ttlMs > 0 && Number.isFinite(envTtl) && envTtl >= 0 ? envTtl : ttlMs;
    const now = Date.now();
    const memCached = this.memoryCache.get(cacheKey);
    if (ttl > 0 && memCached && now - memCached.fetchedAt < ttl) {
      return { response: memCached, fromNetwork: false, stale: false, fetchedAt: memCached.fetchedAt };
    }
    if (ttlMs > 0) {
      const existing = this.inFlight.get(cacheKey);
      if (existing) {
        return this.awaitInFlight(cacheKey, existing, signal, false);
      }
    }
    const onDisk = this.cacheDir ? await this.readCache(cacheKey) : null;
    const cached = onDisk && (!memCached || onDisk.fetchedAt > memCached.fetchedAt) ? onDisk : memCached;
    if (ttl > 0 && cached && Date.now() - cached.fetchedAt < ttl) {
      this.memoryCache.set(cacheKey, cached);
      return { response: cached, fromNetwork: false, stale: false, fetchedAt: cached.fetchedAt };
    }
    const checkNow = Date.now();
    const maxStaleMs = opts?.maxStaleMs ?? this.maxStaleMs;
    const staleEligible = opts?.staleIfError ? ttlMs > 0 && cached !== null && cached.status === 200 && (opts.maxStaleMs === void 0 || opts.maxStaleMs > 0 && checkNow - cached.fetchedAt <= opts.maxStaleMs) : ttlMs > 0 && cached !== null && maxStaleMs > 0 && checkNow - cached.fetchedAt <= maxStaleMs;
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
    const reqHeaders = { "User-Agent": this.userAgent, ...headers };
    if (cached?.headers.etag) reqHeaders["If-None-Match"] = cached.headers.etag;
    if (ttlMs > 0) {
      const existing = this.inFlight.get(cacheKey);
      if (existing) {
        return this.awaitInFlight(cacheKey, existing, signal, false);
      }
      const controller = new AbortController();
      if (signal?.aborted) {
        controller.abort(signal.reason);
      }
      const entry = {
        promise: void 0,
        controller,
        waiters: 0,
        settled: false
      };
      entry.promise = this.fetchAndCache(
        url,
        accept,
        cacheKey,
        reqHeaders,
        cached,
        staleEligible,
        controller.signal,
        opts
      ).finally(() => {
        entry.settled = true;
        if (this.inFlight.get(cacheKey) === entry) {
          this.inFlight.delete(cacheKey);
        }
      });
      entry.promise.catch(() => {
      });
      if (!signal?.aborted) {
        this.inFlight.set(cacheKey, entry);
      }
      return this.awaitInFlight(cacheKey, entry, signal, true);
    }
    return this.fetchAndCache(url, accept, cacheKey, reqHeaders, cached, staleEligible, signal, opts);
  }
  awaitInFlight(cacheKey, entry, signal, isLeader) {
    if (signal?.aborted) {
      return Promise.reject(abortError(signal));
    }
    entry.waiters++;
    return new Promise((resolve2, reject) => {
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
        reject(abortError(signal));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      entry.promise.then(
        (res) => {
          if (done) return;
          done = true;
          signal?.removeEventListener("abort", onAbort);
          resolve2(isLeader ? res : { ...res, fromNetwork: false });
        },
        (err) => {
          if (done) return;
          done = true;
          signal?.removeEventListener("abort", onAbort);
          reject(err);
        }
      );
    });
  }
  async fetchAndCache(url, accept, cacheKey, reqHeaders, cached, staleEligible, signal, opts) {
    let res;
    try {
      const transportOpts = opts?.maxBodyBytes !== void 0 || opts?.jsonPrefixKey !== void 0 ? {
        ...opts.maxBodyBytes !== void 0 ? { maxBodyBytes: opts.maxBodyBytes } : {},
        ...opts.jsonPrefixKey !== void 0 ? { jsonPrefixKey: opts.jsonPrefixKey } : {},
        ...opts.jsonPrefixExtraBytes !== void 0 ? { jsonPrefixExtraBytes: opts.jsonPrefixExtraBytes } : {}
      } : void 0;
      res = await this.transport(url, reqHeaders, signal, transportOpts);
    } catch (err) {
      if (staleEligible && cached && !signal?.aborted) {
        return { response: cached, fromNetwork: false, stale: true, fetchedAt: cached.fetchedAt };
      }
      throw err;
    }
    if (res.status === 304 && cached) {
      const refreshedAt = Date.now();
      const refreshed = { ...cached, fetchedAt: refreshedAt };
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
    const entry = { url, accept, status: res.status, headers: res.headers, body: res.body, fetchedAt };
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
  async diskCacheFetchedAt(url, headers = {}) {
    if (!this.cacheDir) return null;
    const accept = headers.Accept ?? headers.accept ?? "";
    const authed = Boolean(headers.Authorization ?? headers.authorization);
    const entry = await this.readCache(cacheKeyFor(url, accept, authed));
    return entry && entry.status === 200 ? entry.fetchedAt : null;
  }
  async readCache(cacheKey) {
    if (!this.cacheDir) return null;
    const file = join(this.cacheDir, "http", `${cacheKey}.json`);
    try {
      return JSON.parse(await readFile(file, "utf8"));
    } catch {
      return null;
    }
  }
  async writeCache(cacheKey, entry) {
    if (!this.cacheDir) return;
    let tmp = null;
    try {
      const dir = join(this.cacheDir, "http");
      await mkdir(this.cacheDir, { recursive: true, mode: 448 });
      await mkdir(dir, { recursive: true, mode: 448 });
      if (process.platform !== "win32") {
        if (basename(this.cacheDir) === "lurecheck") {
          await chmod(this.cacheDir, 448).catch(() => {
          });
        }
        await chmod(dir, 448).catch(() => {
        });
      }
      const file = join(dir, `${cacheKey}.json`);
      tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      await writeFile(tmp, JSON.stringify(entry), { mode: 384 });
      await rename(tmp, file);
      tmp = null;
    } catch {
      if (tmp) {
        try {
          await unlink(tmp);
        } catch {
        }
      }
    }
  }
};

// src/util.ts
function levenshtein(a, b) {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  if (s === t) return 0;
  const prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= t.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (s[i - 1] === t[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[t.length];
}
var AGENT_WORDS = /\b(mcp|skills?|claude|codex|cursor rules|copilot|gemini cli|openclaw|ai agents?|coding agents?|agent skills?)\b/i;
function looksLikeAgentArtifact(meta) {
  const text = `${meta.name.replace(/[-_]/g, " ")} ${meta.description} ${meta.topics.join(" ").replace(/-/g, " ")}`;
  return AGENT_WORDS.test(text);
}
function daysBetween(a, b) {
  return (new Date(b).getTime() - new Date(a).getTime()) / 864e5;
}
async function mapLimited(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const concurrency = Math.min(Math.max(1, limit), items.length);
  const workers = Array.from({ length: concurrency }, async () => {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}
function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
var STRUCTURED_ESCAPE_RE = (
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
  /(?:\x1b[\]PX^_]|[\x90\x98\x9d-\x9f])[^\x07\x1b\x80-\x9f]*(?:\x07|\x1b\\|\x9c)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g
);
var SIMPLE_ESCAPE_RE = /\x1b[ -/]*[@-~]/g;
var INVISIBLE_RE = /[\p{Default_Ignorable_Code_Point}\ufff9-\ufffb]/gu;
var LINE_BREAK_OR_TAB_RE = /[\r\n\t\u0085\u2028\u2029]/g;
var CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f]/g;
var MAX_ESCAPE_PASSES = 4;
function sanitizeInlineText(input, maxLen = 160) {
  if (!input) return "";
  let out = input;
  for (let pass = 0; pass < MAX_ESCAPE_PASSES; pass++) {
    const next = out.replace(STRUCTURED_ESCAPE_RE, "");
    if (next === out) break;
    out = next;
  }
  out = out.replace(SIMPLE_ESCAPE_RE, "").replace(INVISIBLE_RE, "").replace(LINE_BREAK_OR_TAB_RE, " ").replace(CONTROL_CHAR_RE, "").replace(/\s+/g, " ").trim();
  if (Number.isFinite(maxLen) && maxLen > 0) {
    const chars = Array.from(out);
    if (chars.length > maxLen) {
      return maxLen <= 1 ? "\u2026" : `${chars.slice(0, maxLen - 1).join("").trimEnd()}\u2026`;
    }
  }
  return out;
}

// src/i18n.ts
var SUPPORTED_LANGS = ["en", "zh"];
function parseLang(raw) {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === "en" || v.startsWith("en-") || v.startsWith("en_")) return "en";
  if (v === "zh" || v.startsWith("zh-") || v.startsWith("zh_")) return "zh";
  return null;
}
var COLLECTOR_LABELS = {
  meta: { en: "repository metadata", zh: "\u4ED3\u5E93\u5143\u6570\u636E" },
  readme: { en: "README", zh: "README \u6587\u6863" },
  commits: { en: "commit history", zh: "\u63D0\u4EA4\u5386\u53F2" },
  tree: { en: "file tree", zh: "\u6587\u4EF6\u76EE\u5F55\u6811" },
  releases: { en: "releases", zh: "\u53D1\u5E03\u7248\u672C" },
  starHistory: { en: "star history", zh: "\u661F\u6807\u5386\u53F2" },
  owner: { en: "owner profile", zh: "\u4F5C\u8005\u8D44\u6599" },
  impersonation: { en: "impersonation check", zh: "\u4EFF\u5192\u68C0\u6D4B" },
  mcpRegistry: { en: "MCP Registry", zh: "\u5B98\u65B9 MCP Registry" },
  npm: { en: "npm registry", zh: "npm \u4ED3\u5E93" },
  npmLinkFiles: { en: "package files in the repository", zh: "\u4ED3\u5E93\u5185\u7684\u5305\u63CF\u8FF0\u6587\u4EF6" },
  pypi: { en: "PyPI registry", zh: "PyPI \u4ED3\u5E93" },
  pypiLinkFiles: { en: "Python package files in the repository", zh: "\u4ED3\u5E93\u5185\u7684 Python \u5305\u63CF\u8FF0\u6587\u4EF6" },
  ioc: { en: "known-malicious list", zh: "\u5DF2\u77E5\u6076\u610F\u4ED3\u5E93\u5217\u8868" },
  repository: { en: "linked GitHub repository", zh: "\u5173\u8054\u7684 GitHub \u4ED3\u5E93" },
  timeout: { en: "timed-out checks", zh: "\u8D85\u65F6\u672A\u5B8C\u6210\u7684\u68C0\u67E5" }
};
function formatCollectorName(key, lang) {
  return COLLECTOR_LABELS[key]?.[lang] ?? key;
}
var OBFUSCATED_INSTALL_LABELS = {
  "base64-pipe-shell": {
    en: "a base64-encoded command piped into a shell",
    zh: "\u5C06 base64 \u89E3\u7801\u540E\u901A\u8FC7\u7BA1\u9053\u4EA4\u7ED9 shell \u6267\u884C\u7684\u547D\u4EE4"
  },
  "base64-herestring-shell": {
    en: "a base64-encoded here-string piped into a shell",
    zh: "\u5C06 base64 \u89E3\u7801\u540E\u7684 here-string \u4EA4\u7ED9 shell \u6267\u884C\u7684\u547D\u4EE4"
  },
  "download-base64-shell": {
    en: "a downloaded base64 payload piped into a shell",
    zh: "\u4E0B\u8F7D base64 \u7F16\u7801\u5185\u5BB9\u5E76\u89E3\u7801\u540E\u4EA4\u7ED9 shell \u6267\u884C\u7684\u547D\u4EE4"
  },
  "powershell-encoded": {
    en: "an encoded PowerShell command",
    zh: "\u7ECF\u8FC7\u7F16\u7801\u7684 PowerShell \u547D\u4EE4"
  }
};
var RUN_ANYWAY_LABELS = {
  "run-anyway": {
    en: 'clicking "More info" / "Run anyway"',
    zh: '\u70B9\u51FB"\u66F4\u591A\u4FE1\u606F"/"\u4ECD\u8981\u8FD0\u884C"'
  },
  smartscreen: {
    en: "ignoring Windows SmartScreen warnings",
    zh: "\u5FFD\u7565 Windows SmartScreen \u5B89\u5168\u63D0\u793A"
  },
  "disable-av": {
    en: "disabling antivirus or firewall protection",
    zh: "\u5173\u95ED\u6740\u6BD2\u8F6F\u4EF6\u6216\u9632\u706B\u5899"
  },
  "av-exclusion": {
    en: "adding an antivirus exclusion or allowlist entry",
    zh: "\u5C06\u6587\u4EF6\u6216\u76EE\u5F55\u52A0\u5165\u6740\u6BD2\u8F6F\u4EF6\u767D\u540D\u5355/\u6392\u9664\u9879"
  },
  "no-tech-skill": {
    en: 'claiming "no technical knowledge needed"',
    zh: '\u5BA3\u79F0"\u4E0D\u9700\u8981\u4EFB\u4F55\u6280\u672F\u77E5\u8BC6"'
  },
  "archive-password": {
    en: "providing a password to unlock a downloaded archive",
    zh: "\u63D0\u4F9B\u5BC6\u7801\u6765\u89E3\u538B\u4E0B\u8F7D\u7684\u538B\u7F29\u5305"
  },
  "double-click-exe": {
    en: "double-clicking a downloaded executable or script",
    zh: "\u53CC\u51FB\u8FD0\u884C\u4E0B\u8F7D\u7684\u53EF\u6267\u884C\u6587\u4EF6\u6216\u811A\u672C"
  }
};
function formatPatternList(ids, labels, lang) {
  const sep2 = lang === "zh" ? "\u3001" : ", ";
  return ids.map((id) => labels[id]?.[lang] ?? id).join(sep2);
}
var TARGET_EXAMPLES_EN = "Expected e.g. owner/repo, https://github.com/owner/repo, gh:owner/repo, npm:<package>, or pypi:<package>. Run `lurecheck --help` for all formats.";
var TARGET_EXAMPLES_ZH = "\u652F\u6301\u683C\u5F0F\u5982 owner/repo\u3001https://github.com/owner/repo\u3001gh:owner/repo\u3001npm:<\u5305\u540D> \u6216 pypi:<\u5305\u540D>\u3002\u8FD0\u884C `lurecheck --help` \u67E5\u770B\u5168\u90E8\u683C\u5F0F\u3002";
function localizedInvalidTargetError(raw, diagnostic) {
  if (diagnostic?.reason === "reserved-github-path" && diagnostic.reservedOwner) {
    return {
      en: `"${diagnostic.reservedOwner}" is a GitHub page, not a repository: ${raw}. ${TARGET_EXAMPLES_EN}`,
      zh: `"${diagnostic.reservedOwner}" \u662F GitHub \u9875\u9762\u8DEF\u5F84\u800C\u975E\u4ED3\u5E93\uFF1A${raw}\u3002${TARGET_EXAMPLES_ZH}`
    };
  }
  return {
    en: `Not a GitHub repository, npm package or PyPI package: ${raw}. ${TARGET_EXAMPLES_EN}`,
    zh: `\u4E0D\u662F\u6709\u6548\u7684 GitHub \u4ED3\u5E93\u3001npm \u5305\u6216 PyPI \u5305\uFF1A${raw}\u3002${TARGET_EXAMPLES_ZH}`
  };
}
function localizedLookupError(ecosystem, name, reason, status) {
  switch (reason) {
    case "timeout":
      return {
        en: `Timed out while looking up ${ecosystem} package "${name}". Check your network connection and retry.`,
        zh: `\u67E5\u8BE2 ${ecosystem} \u5305 "${name}" \u8D85\u65F6\u3002\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5\u540E\u91CD\u8BD5\u3002`
      };
    case "server-error":
      return {
        en: `${ecosystem} registry returned HTTP ${status ?? "5xx"} while looking up "${name}". Wait a moment and retry.`,
        zh: `\u67E5\u8BE2 ${ecosystem} \u5305 "${name}" \u65F6\uFF0C${ecosystem} \u670D\u52A1\u5668\u8FD4\u56DE\u4E86 HTTP ${status ?? "5xx"} \u9519\u8BEF\u3002\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002`
      };
    case "rate-limit":
      return {
        en: `${ecosystem} registry rate-limited the lookup for "${name}". Wait a moment and retry.`,
        zh: `\u67E5\u8BE2 ${ecosystem} \u5305 "${name}" \u65F6\u89E6\u53D1\u4E86\u9650\u6D41\u3002\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002`
      };
    default:
      return {
        en: `Network error while looking up ${ecosystem} package "${name}". Check your internet connection or proxy settings and retry.`,
        zh: `\u67E5\u8BE2 ${ecosystem} \u5305 "${name}" \u65F6\u53D1\u751F\u7F51\u7EDC\u9519\u8BEF\u3002\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5\u6216\u4EE3\u7406\u8BBE\u7F6E\u540E\u91CD\u8BD5\u3002`
      };
  }
}
function localizedPackageNotFound(ecosystem) {
  return { en: `${ecosystem} package not found`, zh: `\u672A\u627E\u5230\u8BE5 ${ecosystem} \u5305` };
}
function localizedNpmWithoutRepo(opts) {
  const latest = opts.latest ? sanitizeInlineText(opts.latest, 80) : "";
  const latestEn = latest || "unknown";
  const latestZh = latest || "\u672A\u77E5";
  const provEn = opts.hasProvenance ? "yes" : "no";
  const provZh = opts.hasProvenance ? "\u6709" : "\u65E0";
  if (opts.host) {
    const host = sanitizeInlineText(opts.host, 120);
    return {
      en: `The npm package points to a non-GitHub repository on ${host} (latest: ${latestEn}, provenance: ${provEn}), so its source cannot be checked.`,
      zh: `\u8BE5 npm \u5305\u6307\u5411\u975E GitHub \u4ED3\u5E93\uFF08\u4E3B\u673A\uFF1A${host}\uFF0C\u6700\u65B0\u7248\u672C\uFF1A${latestZh}\uFF0Cnpm provenance\uFF1A${provZh}\uFF09\uFF0C\u56E0\u6B64\u65E0\u6CD5\u68C0\u67E5\u5176\u6765\u6E90\u3002`
    };
  }
  return {
    en: `The npm package is missing repository metadata (latest: ${latestEn}, provenance: ${provEn}), so its source cannot be checked.`,
    zh: `\u8BE5 npm \u5305\u7F3A\u5C11\u4ED3\u5E93\u5143\u6570\u636E\uFF08\u6700\u65B0\u7248\u672C\uFF1A${latestZh}\uFF0Cnpm provenance\uFF1A${provZh}\uFF09\uFF0C\u56E0\u6B64\u65E0\u6CD5\u68C0\u67E5\u5176\u6765\u6E90\u3002`
  };
}
function localizedPypiWithoutRepo(opts) {
  const latest = opts.latest ? sanitizeInlineText(opts.latest, 80) : "";
  const latestEn = latest || "unknown";
  const latestZh = latest || "\u672A\u77E5";
  if (opts.host) {
    const host = sanitizeInlineText(opts.host, 120);
    return {
      en: `The PyPI package points to a non-GitHub repository on ${host} (latest: ${latestEn}), so its source cannot be checked.`,
      zh: `\u8BE5 PyPI \u5305\u6307\u5411\u975E GitHub \u4ED3\u5E93\uFF08\u4E3B\u673A\uFF1A${host}\uFF0C\u6700\u65B0\u7248\u672C\uFF1A${latestZh}\uFF09\uFF0C\u56E0\u6B64\u65E0\u6CD5\u68C0\u67E5\u5176\u6765\u6E90\u3002`
    };
  }
  return {
    en: `The PyPI package is missing repository metadata (latest: ${latestEn}), so its source cannot be checked.`,
    zh: `\u8BE5 PyPI \u5305\u7F3A\u5C11\u4ED3\u5E93\u5143\u6570\u636E\uFF08\u6700\u65B0\u7248\u672C\uFF1A${latestZh}\uFF09\uFF0C\u56E0\u6B64\u65E0\u6CD5\u68C0\u67E5\u5176\u6765\u6E90\u3002`
  };
}
function localizeCheckError(r, lang) {
  return r.errorLocalized?.[lang] ?? r.error;
}
var SCAN_SCOPE_LABELS = {
  all: { en: "all", zh: "\u5168\u90E8" },
  user: { en: "user", zh: "\u7528\u6237\u7EA7" },
  project: { en: "project", zh: "\u9879\u76EE\u7EA7" },
  explicit: { en: "explicit paths", zh: "\u6307\u5B9A\u8DEF\u5F84" }
};
function formatScanScope(scope, lang) {
  return SCAN_SCOPE_LABELS[scope][lang];
}
function localizedConfigSyntaxError(line) {
  return line === null ? { en: "syntax error", zh: "\u8BED\u6CD5\u9519\u8BEF" } : { en: `syntax error at line ${line}`, zh: `\u7B2C ${line} \u884C\u8BED\u6CD5\u9519\u8BEF` };
}
function localizedScanPathNotFound(rawPath) {
  return {
    en: `Path does not exist or cannot be accessed: ${rawPath}`,
    zh: `\u8DEF\u5F84\u4E0D\u5B58\u5728\u6216\u65E0\u6CD5\u8BBF\u95EE\uFF1A${rawPath}`
  };
}
function localizedScanUnsupportedPathType(rawPath) {
  return {
    en: `Unsupported path type (not a file or directory): ${rawPath}`,
    zh: `\u4E0D\u652F\u6301\u7684\u8DEF\u5F84\u7C7B\u578B\uFF08\u65E2\u4E0D\u662F\u6587\u4EF6\u4E5F\u4E0D\u662F\u76EE\u5F55\uFF09\uFF1A${rawPath}`
  };
}
function localizedConfigTopLevelObjectError() {
  return {
    en: "expected an object at the top level",
    zh: "\u914D\u7F6E\u6587\u4EF6\u9876\u5C42\u5E94\u4E3A\u5BF9\u8C61"
  };
}
function localizedUnexpectedContentError() {
  return {
    en: "unexpected content",
    zh: "\u5185\u5BB9\u683C\u5F0F\u5F02\u5E38"
  };
}
function localizedScanCwdEmpty() {
  return { en: "Project directory (cwd) must not be empty.", zh: "\u9879\u76EE\u76EE\u5F55\uFF08cwd\uFF09\u4E0D\u80FD\u4E3A\u7A7A\u3002" };
}
function localizedScanCwdNotFound(rawCwd) {
  return {
    en: `Project directory (cwd) does not exist or cannot be accessed: ${rawCwd}`,
    zh: `\u9879\u76EE\u76EE\u5F55\uFF08cwd\uFF09\u4E0D\u5B58\u5728\u6216\u65E0\u6CD5\u8BBF\u95EE\uFF1A${rawCwd}`
  };
}
function localizedScanCwdNotDirectory(rawCwd) {
  return {
    en: `Project directory (cwd) is not a directory: ${rawCwd}`,
    zh: `\u9879\u76EE\u76EE\u5F55\uFF08cwd\uFF09\u4E0D\u662F\u76EE\u5F55\uFF1A${rawCwd}`
  };
}
function localizeUnreadableError(u, lang) {
  return u.errorLocalized?.[lang] ?? u.error;
}
function formatUpdateIocSummary(size, loaded, stale, lang) {
  const count = size.toLocaleString("en");
  if (lang === "zh") {
    const sources2 = [...loaded, ...stale.map((id) => `${id}\uFF08\u5DF2\u8FC7\u671F\uFF09`)];
    return `IOC \u6761\u76EE\uFF1A${count} \u6761\uFF08\u6765\u6E90\uFF1A${sources2.join("\u3001") || "\u65E0"}\uFF09`;
  }
  const sources = [...loaded, ...stale.map((id) => `${id} (stale)`)];
  return `IOC entries: ${count} from ${sources.join(", ") || "none"}`;
}
function hookExpectedJsonObjectError(lang) {
  return lang === "zh" ? "\u6807\u51C6\u8F93\u5165\u5E94\u4E3A JSON \u5BF9\u8C61" : "expected a JSON object on stdin";
}
function cliHelpText(version, lang) {
  if (lang === "zh") {
    return `lurecheck ${version} \u2014\u2014 \u68C0\u67E5 GitHub \u4ED3\u5E93\u3001skill \u6216 MCP server \u662F\u5426\u540D\u526F\u5176\u5B9E

\u7528\u6CD5
  lurecheck check <\u76EE\u6807...> [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <\u5C0F\u65F6>] [--config <\u8DEF\u5F84>] [--no-repo-config] [--ignore-rule <\u89C4\u5219>]
  lurecheck <\u76EE\u6807...> [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <\u5C0F\u65F6>] [--config <\u8DEF\u5F84>] [--no-repo-config] [--ignore-rule <\u89C4\u5219>]
      \u663E\u5F0F\u76EE\u6807\u5FEB\u6377\u65B9\u5F0F\uFF1Aowner/repo\u3001GitHub URL\u3001github:owner/repo\u3001gh:owner/repo\u3001
      npmjs.com / pypi.org URL\u3001npm:<\u5305\u540D>\u3001pypi:<\u5305\u540D> \u6216 @scope/package
      \uFF08\u4E0D\u5E26\u524D\u7F00\u7684 npm \u5305\u540D\u8BF7\u4F7F\u7528 \`lurecheck check <\u5305\u540D>\`\uFF09
  lurecheck scan [\u8DEF\u5F84...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <\u5C0F\u65F6>] [--config <\u8DEF\u5F84>] [--no-repo-config] [--ignore-rule <\u89C4\u5219>]
      \u5BA1\u8BA1\u672C\u5730 MCP \u914D\u7F6E\u6587\u4EF6\u4E0E skill \u76EE\u5F55\uFF08\u4E0D\u4F20\u8DEF\u5F84\u65F6\u81EA\u52A8\u53D1\u73B0\uFF09
  lurecheck parse [--hook|--all] "<shell \u547D\u4EE4>"
      \u9884\u89C8 hook \u4F1A\u68C0\u67E5\u7684\u4ED3\u5E93/\u5305\uFF08\u9ED8\u8BA4 --hook\uFF1B\u4F20 --all \u67E5\u770B\u5168\u90E8\u76EE\u6807\uFF09
  lurecheck hook [--agent claude|codex|cursor|copilot] [--config <\u8DEF\u5F84>] [--no-repo-config] [--ignore-rule <\u89C4\u5219>]
      Agent \u94A9\u5B50\uFF1A\u4ECE\u6807\u51C6\u8F93\u5165\u8BFB\u53D6 hook JSON
  lurecheck mcp                         \u542F\u52A8 MCP \u670D\u52A1\uFF08stdio\uFF09
  lurecheck update-ioc [--lang en|zh]   \u5237\u65B0\u516C\u5F00\u7684\u5DF2\u77E5\u6076\u610F\u4ED3\u5E93\u5217\u8868
  lurecheck -v, --version               \u663E\u793A CLI \u7248\u672C\u53F7
  lurecheck -h, --help                  \u663E\u793A\u6B64\u5E2E\u52A9\u4FE1\u606F

\u9000\u51FA\u7801\uFF1A0 \u672A\u53D1\u73B0\u8BF1\u9975\u4FE1\u53F7 \xB7 1 \u51FA\u9519/\u672A\u627E\u5230 \xB7 2 \u9700\u8981\u6838\u5B9E \xB7 3 \u9AD8\u98CE\u9669 \xB7 4 \u6570\u636E\u4E0D\u5168
GitHub Token\uFF1A\u8BBE\u7F6E GITHUB_TOKEN\u3001GH_TOKEN \u6216\u8FD0\u884C \`gh auth login\`\uFF08\u6BCF\u5C0F\u65F6 60 \u2192 5,000 \u6B21\u8BF7\u6C42\uFF09\u3002`;
  }
  return `lurecheck ${version} \u2014 is this repo, skill or MCP server what it claims to be?

Usage
  lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <hours>] [--config <path>] [--no-repo-config] [--ignore-rule <ruleId>]
  lurecheck <target...> [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <hours>] [--config <path>] [--no-repo-config] [--ignore-rule <ruleId>]
      shortcut for explicit targets: owner/repo, GitHub URLs, github:owner/repo, gh:owner/repo,
      npmjs.com / pypi.org URLs, npm:<package>, pypi:<package>, or @scope/package
      (use \`lurecheck check <package>\` for bare npm package names)
  lurecheck scan [path...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <hours>] [--config <path>] [--no-repo-config] [--ignore-rule <ruleId>]
      audit local MCP configs and skill directories (auto-discovers when no paths are given)
  lurecheck parse [--hook|--all] "<shell command>"
      preview what the hook would inspect (default --hook; pass --all for all targets)
  lurecheck hook [--agent claude|codex|cursor|copilot] [--config <path>] [--no-repo-config] [--ignore-rule <ruleId>]
      agent hook: reads the hook JSON on stdin
  lurecheck mcp                         run the MCP server (stdio)
  lurecheck update-ioc [--lang en|zh]   refresh the public malicious-repo lists
  lurecheck -v, --version               print the CLI version
  lurecheck -h, --help                  show this help message

Exit codes: 0 no lure signals \xB7 1 error/not found \xB7 2 review \xB7 3 high risk \xB7 4 incomplete
GitHub token: GITHUB_TOKEN, GH_TOKEN or \`gh auth login\` (60 \u2192 5,000 requests/hour).`;
}
function hookHelpText(lang) {
  if (lang === "zh") {
    return `\u7528\u6CD5
  lurecheck hook [--agent claude|codex|cursor|copilot] [--plugin] [--config <\u8DEF\u5F84>] [--no-repo-config] [--ignore-rule <\u89C4\u5219>]

\u8BF4\u660E
  \u4ECE\u6807\u51C6\u8F93\u5165\u8BFB\u53D6 Agent \u7684 PreToolUse / beforeShellExecution / preToolUse hook JSON\uFF0C\u68C0\u67E5\u547D\u4EE4\u6216 URL \u4E2D\u7684\u76EE\u6807\u6765\u6E90\u3002
  \u68C0\u67E5\u51FA\u9519\u3001\u8D85\u65F6\u6216\u6570\u636E\u4E0D\u5168\u65F6\u4FDD\u6301 fail-open\uFF08\u4E0D\u963B\u585E\u547D\u4EE4\uFF09\u3002

\u9009\u9879
  --agent <name>          \u6307\u5B9A Agent \u534F\u8BAE\uFF1Aclaude\u3001codex\u3001cursor \u6216 copilot\uFF08\u9ED8\u8BA4\u81EA\u52A8\u8BC6\u522B\uFF09
  --plugin                \u4EE5 Claude Code \u63D2\u4EF6\u6A21\u5F0F\u8F93\u51FA\u6392\u67E5\u5EFA\u8BAE
  --config <path>         \u6307\u5B9A\u7528\u6237\u914D\u7F6E\u6587\u4EF6\u8DEF\u5F84\uFF08\u8986\u76D6 LURECHECK_CONFIG \u4E0E\u9ED8\u8BA4\u8DEF\u5F84\uFF09
  --no-repo-config        \u5FFD\u7565\u4ED3\u5E93\u5185\u7684 .lurecheck.json \u914D\u7F6E
  --ignore-rule <ruleId>  \u5FFD\u7565\u6307\u5B9A\u7684\u975E\u5173\u952E\u542F\u53D1\u5F0F\u89C4\u5219\uFF08\u53EF\u91CD\u590D\u4F20\u5165\uFF09
  -h, --help              \u663E\u793A\u6B64\u5E2E\u52A9\u4FE1\u606F

\u73AF\u5883\u53D8\u91CF
  GITHUB_TOKEN / GH_TOKEN     \u63D0\u9AD8 GitHub API \u989D\u5EA6\uFF0860 \u2192 5,000 \u6B21/\u5C0F\u65F6\uFF09
  LURECHECK_CONFIG            \u7528\u6237\u914D\u7F6E\u6587\u4EF6\u8DEF\u5F84
  LURECHECK_HOOK_TIMEOUT_MS   \u94A9\u5B50\u8D85\u65F6\u6BEB\u79D2\u6570\uFF08\u9ED8\u8BA4 15000\uFF09
  LURECHECK_HIGH_ACTION       \u9AD8\u98CE\u9669\u5904\u7406\u65B9\u5F0F\uFF1Adeny\uFF08\u9ED8\u8BA4\uFF09\u6216 ask
  LURECHECK_ALLOW             \u9017\u53F7\u5206\u9694\u7684\u653E\u884C\u76EE\u6807\u5217\u8868\uFF08\u4EC5\u5BF9\u542F\u53D1\u5F0F\u9AD8\u98CE\u9669\u751F\u6548\uFF09`;
  }
  return `Usage
  lurecheck hook [--agent claude|codex|cursor|copilot] [--plugin] [--config <path>] [--no-repo-config] [--ignore-rule <ruleId>]

Description
  Reads agent PreToolUse / beforeShellExecution / preToolUse hook JSON from stdin and checks target provenance.
  Stays fail-open on runtime errors, timeouts, or incomplete checks.

Options
  --agent <name>          Agent protocol: claude, codex, cursor, or copilot (auto-detected by default)
  --plugin                Format inspection hints for Claude Code plugin mode
  --config <path>         Path to user config file (overrides LURECHECK_CONFIG and default path)
  --no-repo-config        Disable repository .lurecheck.json discovery
  --ignore-rule <ruleId>  Suppress a non-critical heuristic rule (repeatable)
  -h, --help              Show this help message

Environment
  GITHUB_TOKEN / GH_TOKEN     Raise GitHub API quota (60 \u2192 5,000 requests/hour)
  LURECHECK_CONFIG            Path to user config file
  LURECHECK_HOOK_TIMEOUT_MS   Hook timeout in milliseconds (default: 15000)
  LURECHECK_HIGH_ACTION       Action on heuristic high risk: deny (default) or ask
  LURECHECK_ALLOW             Comma-separated allowlist for heuristic high-risk targets`;
}
function cliInvalidAgentError(value, validAgents, lang) {
  if (value === null) {
    return lang === "zh" ? `lurecheck hook: --agent \u9700\u8981\u6307\u5B9A Agent \u540D\u79F0\uFF08\u53EF\u9009\uFF1A${validAgents.join("\u3001")}\uFF09\u3002` : `lurecheck hook: --agent requires a value (valid agents: ${validAgents.join(", ")}).`;
  }
  return lang === "zh" ? `lurecheck hook: \u4E0D\u652F\u6301\u7684 --agent "${value}"\uFF08\u53EF\u9009\uFF1A${validAgents.join("\u3001")}\uFF09\u3002` : `lurecheck hook: invalid --agent "${value}" (valid agents: ${validAgents.join(", ")}).`;
}
function cliUnknownOptionsError(command, unknown, lang) {
  return lang === "zh" ? `lurecheck ${command}: \u672A\u77E5\u9009\u9879\uFF1A${unknown.join(", ")}` : `lurecheck ${command}: unknown option(s): ${unknown.join(", ")}`;
}
function cliMissingTargetError(lang) {
  return lang === "zh" ? "lurecheck check: \u8BF7\u81F3\u5C11\u63D0\u4F9B\u4E00\u4E2A\u68C0\u67E5\u76EE\u6807\uFF0C\u4F8B\u5982 lurecheck check owner/repo" : "lurecheck check: give at least one target, e.g. lurecheck check owner/repo";
}
function cliMissingParseCommandError(lang) {
  return lang === "zh" ? 'lurecheck parse: \u8BF7\u63D0\u4F9B\u8981\u89E3\u6790\u7684 shell \u547D\u4EE4\uFF0C\u4F8B\u5982 lurecheck parse "npx -y some-mcp-server"' : 'lurecheck parse: provide a shell command to inspect, e.g. lurecheck parse "npx -y some-mcp-server"';
}
function cliUnknownCommandError(cmd, suggestion, lang) {
  const safeCmd = sanitizeInlineText(cmd, 80);
  if (lang === "zh") {
    const headline2 = suggestion ? `lurecheck: \u672A\u77E5\u547D\u4EE4 "${safeCmd}"\u3002\u4F60\u662F\u4E0D\u662F\u60F3\u8FD0\u884C \`lurecheck ${suggestion}\`\uFF1F` : `lurecheck: \u672A\u77E5\u547D\u4EE4 "${safeCmd}"\u3002`;
    return `${headline2}
\u5982\u679C\u8981\u68C0\u67E5\u4E0D\u5E26\u524D\u7F00\u7684 npm \u5305\u540D\uFF0C\u8BF7\u8FD0\u884C \`lurecheck check <package>\`\u3002
\u8FD0\u884C \`lurecheck --help\` \u67E5\u770B\u7528\u6CD5\u3002`;
  }
  const headline = suggestion ? `lurecheck: unknown command "${safeCmd}". Did you mean \`lurecheck ${suggestion}\`?` : `lurecheck: unknown command "${safeCmd}".`;
  return `${headline}
To check a bare npm package name, run \`lurecheck check <package>\`.
Run \`lurecheck --help\` for usage.`;
}
function cliInvalidScopeError(value, lang) {
  return lang === "zh" ? `lurecheck scan: --scope \u7684\u503C "${value}" \u65E0\u6548\uFF08\u5E94\u4E3A user\u3001project \u6216 all\uFF09` : `lurecheck scan: invalid --scope "${value}" (expected user, project, or all)`;
}
function cliMinPackageAgeError(command, value, lang) {
  if (value === null) {
    return lang === "zh" ? `lurecheck ${command}: --min-package-age-hours \u9700\u8981\u6307\u5B9A\u975E\u8D1F\u5C0F\u65F6\u6570\uFF08\u9ED8\u8BA4 48\uFF0C0 \u8868\u793A\u7981\u7528\uFF09\u3002` : `lurecheck ${command}: --min-package-age-hours requires a non-negative number of hours (default 48, 0 disables).`;
  }
  return lang === "zh" ? `lurecheck ${command}: --min-package-age-hours \u7684\u503C "${value}" \u65E0\u6548\uFF08\u5E94\u4E3A\u975E\u8D1F\u5C0F\u65F6\u6570\uFF0C0 \u8868\u793A\u7981\u7528\uFF09\u3002` : `lurecheck ${command}: invalid --min-package-age-hours "${value}" (expected a non-negative number of hours, 0 disables).`;
}
function cliLangError(command, value, lang) {
  if (value === null) {
    return lang === "zh" ? `lurecheck ${command}: --lang \u9700\u8981\u6307\u5B9A\u8BED\u8A00\uFF08\u652F\u6301\uFF1A${SUPPORTED_LANGS.join("\u3001")}\uFF09\u3002` : `lurecheck ${command}: --lang requires a language value (supported: ${SUPPORTED_LANGS.join(", ")}).`;
  }
  return lang === "zh" ? `lurecheck ${command}: \u4E0D\u652F\u6301\u7684\u8BED\u8A00 "${value}"\uFF08\u652F\u6301\uFF1A${SUPPORTED_LANGS.join("\u3001")}\uFF09\u3002` : `lurecheck ${command}: unsupported language "${value}" (supported: ${SUPPORTED_LANGS.join(", ")}).`;
}
function cliMissingFlagValueError(command, flag, lang) {
  return lang === "zh" ? `lurecheck ${command}: ${flag} \u9700\u8981\u6307\u5B9A\u53C2\u6570\u503C\u3002` : `lurecheck ${command}: ${flag} requires a value.`;
}

// src/target.ts
var OWNER = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})";
var REPO = "[A-Za-z0-9._-]{1,100}";
var OWNER_RE = new RegExp(`^${OWNER}$`);
var REPO_RE = new RegExp(`^${REPO}$`);
var EMBEDDED_URL = /(?:git\+)?(?:https?|ssh|git):\/\/[^\s"'<>`|;(){}]+/gi;
var SCP_COLON = /^([a-z]+:\/\/(?:[^/\s@]+@)?(?:www\.)?github\.com\.?):(?!\d{1,5}\/+[^/]+\/+[^/])/i;
var PROXIED_URL = /https?:\/\/(?:www\.|codeload\.)?github\.com[.:/].*|https?:\/\/raw\.githubusercontent\.com[.:/].*/i;
var HTTP_PROTOCOLS = /* @__PURE__ */ new Set(["http:", "https:"]);
var GITHUB_PAGE_HOSTS = /* @__PURE__ */ new Set(["github.com", "www.github.com"]);
var GITHUB_ALL_HOSTS = /* @__PURE__ */ new Set([...GITHUB_PAGE_HOSTS, "raw.githubusercontent.com", "codeload.github.com"]);
var GITHUB_BARE_URL = new RegExp(String.raw`(?<![\w./:@-])(?:www\.)?github\.com\.?/+(${OWNER})/+(${REPO})`, "i");
var CODELOAD_BARE_URL = new RegExp(String.raw`(?<![\w./:@-])codeload\.github\.com\.?/+(${OWNER})/+(${REPO})/`, "i");
var RAW_BARE_URL = new RegExp(String.raw`(?<![\w./:@-])raw\.githubusercontent\.com\.?/+(${OWNER})/+(${REPO})/`, "i");
var SSH_URL = new RegExp(String.raw`(?<![\w.-])git@github\.com\.?:/*(${OWNER})/+(${REPO})`, "i");
var RESERVED_OWNERS = /* @__PURE__ */ new Set([
  "orgs",
  "organizations",
  "settings",
  "marketplace",
  "topics",
  "collections",
  "trending",
  "search",
  "sponsors",
  "features",
  "about",
  "login",
  "join",
  "signup",
  "explore",
  "notifications",
  "apps",
  "site",
  "pricing",
  "enterprise",
  "security",
  "advisories",
  "readme",
  "codespaces",
  "issues",
  "pulls",
  "new",
  "repos",
  "users",
  "account",
  "dashboard",
  "customer-stories",
  "resources",
  "solutions",
  "team",
  "events",
  "contact"
]);
function normalizeHost(hostname) {
  return hostname.toLowerCase().replace(/\.+$/, "");
}
function cleanRepoName(name) {
  return name.replace(/\.git$/i, "").replace(/[.,;:)\]'"]+$/, "");
}
function refFromMatch(owner, repo) {
  if (!owner || !repo) return null;
  if (RESERVED_OWNERS.has(owner.toLowerCase())) return null;
  const r = cleanRepoName(repo);
  if (!r || r === "." || r === "..") return null;
  return { owner, repo: r };
}
function parseUrl(raw) {
  try {
    return new URL(raw.replace(/^git\+/i, "").replace(SCP_COLON, "$1/"));
  } catch {
    return null;
  }
}
function refFromUrl(url, hosts) {
  if (!hosts.has(normalizeHost(url.hostname))) return null;
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  let owner;
  let rawRepo;
  try {
    owner = decodeURIComponent(segments[0]);
    rawRepo = decodeURIComponent(segments[1]);
  } catch {
    return null;
  }
  const repo = cleanRepoName(rawRepo.replace(/[@,:&=+$!*~)\]].*$/s, ""));
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo)) return null;
  return refFromMatch(owner, repo);
}
function refFromSchemeUrl(raw) {
  const url = parseUrl(raw);
  if (!url) return null;
  const direct = refFromUrl(url, GITHUB_ALL_HOSTS);
  if (direct || GITHUB_ALL_HOSTS.has(normalizeHost(url.hostname))) return direct;
  const proxied = url.pathname.match(PROXIED_URL);
  const inner = proxied ? parseUrl(proxied[0]) : null;
  return inner ? refFromUrl(inner, GITHUB_ALL_HOSTS) : null;
}
function githubWebUrlRef(s) {
  const trimmed = s.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  const url = parseUrl(trimmed);
  return url && HTTP_PROTOCOLS.has(url.protocol) ? refFromUrl(url, GITHUB_PAGE_HOSTS) : null;
}
var SSH_URL_ALL = new RegExp(SSH_URL.source, "gi");
var RAW_BARE_URL_ALL = new RegExp(RAW_BARE_URL.source, "gi");
var CODELOAD_BARE_URL_ALL = new RegExp(CODELOAD_BARE_URL.source, "gi");
var GITHUB_BARE_URL_ALL = new RegExp(GITHUB_BARE_URL.source, "gi");
function githubRefsFromString(s) {
  const found = [];
  for (const m of s.matchAll(EMBEDDED_URL)) {
    const ref = refFromSchemeUrl(m[0]);
    if (ref) found.push({ index: m.index ?? 0, ref });
  }
  const rest = s.replace(EMBEDDED_URL, (m) => " ".repeat(m.length));
  for (const re of [SSH_URL_ALL, RAW_BARE_URL_ALL, CODELOAD_BARE_URL_ALL, GITHUB_BARE_URL_ALL]) {
    for (const m of rest.matchAll(re)) {
      const ref = refFromMatch(m[1], m[2]);
      if (ref) found.push({ index: m.index ?? 0, ref });
    }
  }
  found.sort((a, b) => a.index - b.index);
  return found.map((f) => f.ref);
}
function githubRefFromString(s) {
  for (const m of s.matchAll(EMBEDDED_URL)) {
    const ref = refFromSchemeUrl(m[0]);
    if (ref) return ref;
  }
  const rest = s.replace(EMBEDDED_URL, " ");
  for (const re of [SSH_URL, RAW_BARE_URL, CODELOAD_BARE_URL, GITHUB_BARE_URL]) {
    const m = rest.match(re);
    if (m) {
      const ref = refFromMatch(m[1], m[2]);
      if (ref) return ref;
    }
  }
  return null;
}
function reservedOwnerFromUrl(url, hosts) {
  if (!hosts.has(normalizeHost(url.hostname))) return null;
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length < 1) return null;
  let owner;
  try {
    owner = decodeURIComponent(segments[0]);
  } catch {
    return null;
  }
  const lower = owner.toLowerCase();
  return RESERVED_OWNERS.has(lower) ? lower : null;
}
function reservedGithubOwnerFromString(s) {
  for (const m of s.matchAll(EMBEDDED_URL)) {
    const url = parseUrl(m[0]);
    if (!url) continue;
    const direct = reservedOwnerFromUrl(url, GITHUB_ALL_HOSTS);
    if (direct) return direct;
    if (GITHUB_ALL_HOSTS.has(normalizeHost(url.hostname))) continue;
    const proxied = url.pathname.match(PROXIED_URL);
    const inner = proxied ? parseUrl(proxied[0]) : null;
    const proxiedOwner = inner ? reservedOwnerFromUrl(inner, GITHUB_ALL_HOSTS) : null;
    if (proxiedOwner) return proxiedOwner;
  }
  const rest = s.replace(EMBEDDED_URL, " ");
  for (const re of [SSH_URL, RAW_BARE_URL, CODELOAD_BARE_URL, GITHUB_BARE_URL]) {
    const m = rest.match(re);
    if (m?.[1] && RESERVED_OWNERS.has(m[1].toLowerCase())) {
      return m[1].toLowerCase();
    }
  }
  return null;
}
var SHORT_REF = new RegExp(
  `^(?:(?:github|gh):)?(${OWNER})/(${REPO})(?:/(?:(?:tree/[^?#\\s]+|blob/[^/?#\\s]+/[^?#\\s]+)?))?(?:#.*)?$`,
  "i"
);
var NPM_URL = /^https?:\/\/(?:www\.)?npmjs\.com\/package\/((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)(?:\/|$|\?|#)/i;
var NPM_NAME = /^(?:npm:)?((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)(?:@[^/]+)?$/i;
var PYPI_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
var PYPI_URL = /^https?:\/\/(?:www\.)?pypi\.org\/project\/([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)(?:\/|$|\?|#)/i;
var PYPI_PREFIX_NAME = /^pypi:([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)(?:\[[^\]]*\])?(?:(?:===?|!=|~=|<=?|>=?|@)[^/]*)?$/i;
function normalizePypiName(name) {
  return name.replace(/[-_.]+/g, "-").toLowerCase();
}
function githubShortRefFromString(s) {
  const m = s.trim().match(SHORT_REF);
  return m ? refFromMatch(m[1], m[2]) : null;
}
function parseTargetDiagnostic(input, opts) {
  const raw = input.trim();
  if (!raw) return { ok: false, reason: "empty", raw };
  const npmUrl = raw.match(NPM_URL);
  if (npmUrl?.[1]) return { ok: true, target: { kind: "npm", name: npmUrl[1].toLowerCase(), raw } };
  const pypiUrl = raw.match(PYPI_URL);
  if (pypiUrl?.[1]) return { ok: true, target: { kind: "pypi", name: normalizePypiName(pypiUrl[1]), raw } };
  if (/github\.com|githubusercontent\.com/i.test(raw)) {
    const ref = githubRefFromString(raw);
    if (ref) return { ok: true, target: { kind: "github", ref, raw } };
    const reservedOwner = reservedGithubOwnerFromString(raw);
    if (reservedOwner) return { ok: false, reason: "reserved-github-path", raw, reservedOwner };
    return { ok: false, reason: "invalid-syntax", raw };
  }
  if (/^pypi:/i.test(raw)) {
    const m = raw.match(PYPI_PREFIX_NAME);
    return m?.[1] ? { ok: true, target: { kind: "pypi", name: normalizePypiName(m[1]), raw } } : { ok: false, reason: "invalid-syntax", raw };
  }
  if (/^npm:/i.test(raw) || raw.startsWith("@")) {
    const m = raw.match(NPM_NAME);
    return m?.[1] ? { ok: true, target: { kind: "npm", name: m[1].toLowerCase(), raw } } : { ok: false, reason: "invalid-syntax", raw };
  }
  const shortMatch = raw.match(SHORT_REF);
  if (shortMatch) {
    const owner = shortMatch[1];
    const repo = shortMatch[2];
    if (RESERVED_OWNERS.has(owner.toLowerCase())) {
      return { ok: false, reason: "reserved-github-path", raw, reservedOwner: owner.toLowerCase() };
    }
    const short2 = refFromMatch(owner, repo);
    if (short2) return { ok: true, target: { kind: "github", ref: short2, raw } };
    return { ok: false, reason: "invalid-syntax", raw };
  }
  if (opts?.allowBareNpm !== false) {
    const npm = raw.match(NPM_NAME);
    if (npm?.[1]) return { ok: true, target: { kind: "npm", name: npm[1].toLowerCase(), raw } };
  }
  return { ok: false, reason: "invalid-syntax", raw };
}
function isTopLevelTargetShortcut(input) {
  const res = parseTargetDiagnostic(input, { allowBareNpm: false });
  return res.ok || res.reason === "reserved-github-path";
}
function parseTarget(input) {
  const res = parseTargetDiagnostic(input);
  return res.ok ? res.target : null;
}
function formatTargetLabel(t) {
  return t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : `${t.kind}:${t.name}`;
}
function refKey(ref) {
  return `${ref.owner}/${ref.repo}`.toLowerCase();
}

// src/parse-command.ts
var COMMON_NPM = /* @__PURE__ */ new Set([
  "typescript",
  "tsc",
  "tsx",
  "ts-node",
  "vite",
  "vitest",
  "jest",
  "eslint",
  "prettier",
  "biome",
  "@biomejs/biome",
  "create-vite",
  "create-next-app",
  "create-react-app",
  "create-t3-app",
  "next",
  "nuxi",
  "astro",
  "nodemon",
  "serve",
  "http-server",
  "npm-check-updates",
  "playwright",
  "@playwright/test",
  "wrangler",
  "vercel",
  "netlify-cli",
  "turbo",
  "nx",
  "prisma",
  "drizzle-kit",
  "shadcn",
  "shadcn-ui",
  "@anthropic-ai/claude-code",
  "@openai/codex",
  "@google/gemini-cli",
  "@modelcontextprotocol/inspector",
  "pnpm",
  "yarn",
  "npm",
  "corepack",
  "rimraf",
  "concurrently",
  "cross-env",
  "tailwindcss",
  "@tailwindcss/cli",
  "esbuild",
  "tsup",
  "rollup",
  "webpack",
  "webpack-cli",
  "storybook",
  "lerna",
  "changeset",
  "@changesets/cli",
  "semantic-release",
  "husky",
  "lint-staged",
  "degit",
  "giget",
  "skills",
  "lurecheck"
]);
var COMMON_PYPI = /* @__PURE__ */ new Set([
  "pytest",
  "ruff",
  "black",
  "mypy",
  "flake8",
  "pylint",
  "isort",
  "pyright",
  "basedpyright",
  "bandit",
  "pre-commit",
  "tox",
  "nox",
  "coverage",
  "pip",
  "setuptools",
  "wheel",
  "build",
  "twine",
  "virtualenv",
  "pipenv",
  "poetry",
  "pdm",
  "hatch",
  "flit",
  "uv",
  "pipx",
  "ipython",
  "jupyter",
  "jupyterlab",
  "notebook",
  "httpie",
  "cookiecutter",
  "mkdocs",
  "sphinx",
  "ansible",
  "awscli",
  "alembic",
  "uvicorn",
  "gunicorn",
  "celery",
  "flask",
  "django",
  "fastapi",
  "requests",
  "httpx",
  "numpy",
  "pandas",
  "scipy",
  "pydantic",
  "rich",
  "click",
  "typer",
  "pyyaml",
  "cryptography",
  "boto3",
  "sqlalchemy",
  "psycopg2",
  "psycopg2-binary",
  "redis"
]);
var INSTALL_VERBS = /* @__PURE__ */ new Set([
  "git",
  "gh",
  "curl",
  "wget",
  "iwr",
  "irm",
  "invoke-webrequest",
  "invoke-restmethod",
  "pip",
  "pipx",
  "poetry",
  "uv",
  "uvx",
  "npx",
  "npm",
  "pnpm",
  "pnpx",
  "yarn",
  "bun",
  "bunx",
  "deno",
  "go",
  "cargo",
  "claude",
  "codex",
  "gemini",
  "brew",
  "degit",
  "giget",
  "aria2c",
  "powershell",
  "pwsh"
]);
var WRAPPERS = /* @__PURE__ */ new Set([
  "sudo",
  "env",
  "time",
  "nohup",
  "command",
  "exec",
  "nice",
  "doas",
  "timeout",
  "stdbuf",
  "caffeinate"
]);
var SHELLS = /* @__PURE__ */ new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "powershell", "pwsh", "cmd"]);
var SHELL_VALUE_FLAGS = /* @__PURE__ */ new Set(["-o", "+o", "-O", "+O", "--rcfile", "--init-file"]);
var PS_VALUE_FLAG = /^-(?:ex[a-z]*|ep|w[a-z]*|o[a-z]*|inp[a-z]*|if|config[a-z]*|cus[a-z]*|settings[a-z]*|psc[a-z]*|v[a-z]*)$/i;
var WRAPPER_VALUE_FLAGS = {
  sudo: /* @__PURE__ */ new Set(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-T", "-U"]),
  env: /* @__PURE__ */ new Set(["-u", "-C", "--unset", "--chdir"]),
  nice: /* @__PURE__ */ new Set(["-n", "--adjustment"]),
  doas: /* @__PURE__ */ new Set(["-u", "-C"]),
  timeout: /* @__PURE__ */ new Set(["-k", "-s", "--kill-after", "--signal"]),
  stdbuf: /* @__PURE__ */ new Set(["-i", "-o", "-e"])
};
var RUNNER_VALUE_FLAGS = /* @__PURE__ */ new Set([
  "--registry",
  "--cache",
  "--prefix",
  "--userconfig",
  "--globalconfig",
  "--workspace",
  "-w",
  "-C",
  "--cwd",
  "--dir",
  "--config",
  "--node-options",
  "--shell",
  "--location",
  "--filter",
  "-F",
  "--loglevel",
  "-L",
  "--tag",
  "--fetch-retries",
  "--fetch-retry-factor",
  "--fetch-retry-mintimeout",
  "--fetch-retry-maxtimeout",
  "--fetch-timeout",
  "--cafile",
  "--proxy",
  "--https-proxy",
  "--noproxy",
  "--store-dir",
  "--modules-dir",
  "--virtual-store-dir",
  "--reporter",
  "--omit",
  "--include",
  "--os",
  "--cpu",
  "--libc",
  "--env-file"
]);
var RUNNER_BOOLEAN_FLAGS = /* @__PURE__ */ new Set([
  "-y",
  "--yes",
  "--no",
  "-n",
  "-q",
  "--quiet",
  "-s",
  "--silent",
  "-d",
  "--verbose",
  "--dd",
  "--ddd",
  "--silly",
  "--timing",
  "-g",
  "--global",
  "-D",
  "--save-dev",
  "-S",
  "--save",
  "-P",
  "--save-prod",
  "-O",
  "--save-optional",
  "-E",
  "--save-exact",
  "-B",
  "--save-bundle",
  "--save-peer",
  "--no-save",
  "-f",
  "--force",
  "--no-install",
  "--prefer-offline",
  "--prefer-online",
  "--offline",
  "--online",
  "--ignore-scripts",
  "--audit",
  "--fund",
  "--dry-run",
  "--json",
  "--parseable",
  "-l",
  "--long",
  "-a",
  "--all",
  "--workspaces",
  "--ws",
  "--include-workspace-root",
  "--legacy-peer-deps",
  "--strict-peer-deps",
  "--frozen-lockfile",
  "--shamefully-hoist",
  "--production",
  "--prod",
  "--dev",
  "--exact",
  "--tilde",
  "--prefer-frozen-lockfile",
  "--bun",
  "--color"
]);
var RUNNER_SHORT_BOOLEAN_RE = /^-[yqsgDSPOEBfladn]+$/;
function isKnownBooleanFlag(arg, booleanFlags) {
  if (!booleanFlags) return false;
  if (booleanFlags.has(arg) || arg.startsWith("--no-")) return true;
  return booleanFlags === RUNNER_BOOLEAN_FLAGS && RUNNER_SHORT_BOOLEAN_RE.test(arg);
}
var words = (s) => new Set(s.trim().split(/\s+/));
var phrases = (group, subs) => [...words(subs)].map((w) => `${group} ${w}`);
var SKILLS_VALUE_FLAGS = words(
  "-s --skill --skills -a --agent --agents -t --target -d --dir --directory --cwd -o --output -b --branch --ref --tag --path --subpath --registry --source -c --config --scope --provider"
);
var DEGIT_VALUE_FLAGS = words("-m --mode --dir --cwd --registry --auth --subdir --provider");
var GIGET_VALUE_FLAGS = words("--dir --cwd --registry --auth --provider --subdir");
var SKILLS_BOOLEAN_FLAGS = words("-y --yes -g --global -l --list --all --copy --full-depth");
var DEGIT_BOOLEAN_FLAGS = words("-c --cache -f --force -v --verbose");
var GIGET_BOOLEAN_FLAGS = words(
  "--force --force-clean --offline --prefer-offline --install --shell --verbose --silent"
);
var RUNNER_TOOL_DESCRIPTORS = {
  skills: { valueFlags: SKILLS_VALUE_FLAGS, booleanFlags: SKILLS_BOOLEAN_FLAGS, subcommands: words("add") },
  "add-skill": { valueFlags: SKILLS_VALUE_FLAGS, booleanFlags: SKILLS_BOOLEAN_FLAGS, subcommands: words("add") },
  degit: { valueFlags: DEGIT_VALUE_FLAGS, booleanFlags: DEGIT_BOOLEAN_FLAGS },
  giget: { valueFlags: GIGET_VALUE_FLAGS, booleanFlags: GIGET_BOOLEAN_FLAGS }
};
var PM_INSTALL_SUBS = words("install i add a isntall global");
var RUNNER_PRE_SUBCOMMAND_VALUE_FLAGS = /* @__PURE__ */ new Set([...RUNNER_VALUE_FLAGS, "--package"]);
var RUNNER_PRE_SUBCOMMAND_SHORT_VALUE_FLAGS = /* @__PURE__ */ new Set([...RUNNER_PRE_SUBCOMMAND_VALUE_FLAGS, "-p"]);
var NPM_CREATE_VALUE_FLAGS = /* @__PURE__ */ new Set([
  ...RUNNER_VALUE_FLAGS,
  ...words(
    "--scope --init-author-name --init-author-email --init-author-url --init-license --init-module --init-type --init-version"
  )
]);
var PACKAGE_MANAGER_DESCRIPTORS = {
  npm: {
    runnerSubcommands: words("exec x"),
    // Bare `-p` is npm's boolean `--parseable` flag, so only `--package` consumes the next token before `exec`/`x`.
    runnerPreValueFlags: RUNNER_PRE_SUBCOMMAND_VALUE_FLAGS,
    allowPreShortPackageFlag: false,
    installSubcommands: PM_INSTALL_SUBS,
    createSubcommands: words("create init innit"),
    createValueFlags: NPM_CREATE_VALUE_FLAGS
  },
  pnpm: {
    runnerSubcommands: words("dlx"),
    runnerPreValueFlags: RUNNER_PRE_SUBCOMMAND_SHORT_VALUE_FLAGS,
    allowPreShortPackageFlag: true,
    installSubcommands: PM_INSTALL_SUBS,
    createSubcommands: words("create"),
    createValueFlags: RUNNER_VALUE_FLAGS
  },
  yarn: {
    runnerSubcommands: words("dlx"),
    runnerPreValueFlags: RUNNER_PRE_SUBCOMMAND_SHORT_VALUE_FLAGS,
    allowPreShortPackageFlag: true,
    installSubcommands: PM_INSTALL_SUBS,
    createSubcommands: words("create"),
    createValueFlags: RUNNER_VALUE_FLAGS
  },
  bun: {
    runnerSubcommands: words("x"),
    runnerPreValueFlags: RUNNER_PRE_SUBCOMMAND_SHORT_VALUE_FLAGS,
    allowPreShortPackageFlag: true,
    installSubcommands: PM_INSTALL_SUBS,
    createSubcommands: words("create"),
    createValueFlags: RUNNER_VALUE_FLAGS
  }
};
var GH_GLOBAL_VALUE_FLAGS = words("-R --repo --hostname");
var GH_REPO_VALUE_FLAGS = /* @__PURE__ */ new Set([
  ...GH_GLOBAL_VALUE_FLAGS,
  ...words("-u --upstream-remote-name --remote-name --org --fork-name")
]);
var GH_BOOLEAN_FLAGS = words("--clone --remote --default-branch-only --force");
var GH_EXT_VALUE_FLAGS = /* @__PURE__ */ new Set([...GH_GLOBAL_VALUE_FLAGS, "--pin"]);
var GH_DOWNLOAD_VALUE_FLAGS = /* @__PURE__ */ new Set([
  ...GH_GLOBAL_VALUE_FLAGS,
  ...words("-D --dir -O --output -p --pattern -A --archive -n --name -b --branch")
]);
var GH_SUBCOMMAND_RULES = [
  {
    match: (sub0, sub1) => sub0 === "repo" && (sub1 === "clone" || sub1 === "fork"),
    valueFlags: GH_REPO_VALUE_FLAGS,
    extract: "positional"
  },
  {
    match: (sub0, sub1) => /^ext(ensions?)?$/.test(sub0 ?? "") && sub1 === "install",
    valueFlags: GH_EXT_VALUE_FLAGS,
    extract: "positional"
  },
  {
    match: (sub0, sub1) => sub0 === "release" && sub1 === "download" || sub0 === "run" && sub1 === "download" || sub0 === "pr" && sub1 === "checkout",
    valueFlags: GH_DOWNLOAD_VALUE_FLAGS,
    extract: "repo-flag"
  }
];
var NPM_NON_FETCH = words(
  "test t tst run run-script start stop restart publish unpublish info view show list ls ll la why explain outdated version whoami login logout config search docs repo bugs help"
);
var NON_FETCH_SUBCOMMANDS = {
  git: words(
    "commit log push status diff show tag branch grep blame annotate notes stash rebase merge cherry-pick revert reset add rm mv describe shortlog rev-parse rev-list reflog bisect switch checkout restore clean gc help version format-patch request-pull send-email cat-file ls-files ls-tree"
  ),
  gh: /* @__PURE__ */ new Set([
    ...words(
      "issue api search browse auth label status project secret variable alias config completion help workflow cache ruleset org ssh-key gpg-key"
    ),
    ...phrases("pr", "create comment edit view list review close merge diff ready reopen status checks lock unlock"),
    ...phrases("repo", "view list edit delete archive unarchive rename set-default"),
    ...phrases("release", "create view list edit delete upload delete-asset"),
    ...phrases("run", "view list watch rerun cancel delete")
  ]),
  npm: NPM_NON_FETCH,
  pnpm: NPM_NON_FETCH,
  yarn: NPM_NON_FETCH,
  bun: NPM_NON_FETCH,
  pip: words("list show freeze check config search index cache inspect hash debug help uninstall"),
  pipx: words("list uninstall environment help"),
  // Not `run`: like `uv run`, it starts any command, such as `poetry run pip install git+https://…`.
  poetry: words("show check about version config env export search remove publish build shell cache debug help list"),
  uv: /* @__PURE__ */ new Set([...words("tree version cache help self"), ...phrases("pip", "list show freeze check tree uninstall")]),
  go: words("test vet fmt doc list version env clean help"),
  cargo: words("test publish build run check clippy doc fmt bench login search info tree update clean version help"),
  brew: words("info search list ls home desc uninstall remove rm untap log cat doctor config deps uses outdated help"),
  deno: words("fmt lint doc info task help")
};
var GLOBAL_VALUE_FLAGS = {
  git: words("-C -c --git-dir --work-tree --namespace --super-prefix --config-env --attr-source"),
  gh: GH_GLOBAL_VALUE_FLAGS,
  go: words("-C"),
  cargo: words("-C --config --color --manifest-path"),
  poetry: words("-C --directory -P --project")
};
var GLOBAL_BOOLEAN_FLAGS = {
  git: words(
    "--no-pager -p --paginate --bare --no-replace-objects --literal-pathspecs --glob-pathspecs --noglob-pathspecs --icase-pathspecs --no-optional-locks"
  )
};
var AGENT_CLIS = /* @__PURE__ */ new Set(["claude", "codex", "gemini"]);
var AGENT_INSTALL_SUBCOMMANDS = words("mcp plugin plugins extension extensions skill skills marketplace");
var AGENT_NON_FETCH_ACTIONS = words("remove rm uninstall list ls show info get status");
var AGENT_VALUE_FLAGS = words("-s --scope -t --transport -e --env -H --header --ref");
var CURL_DATA_FLAGS = words(
  "-d --data --data-raw --data-ascii --data-binary --data-urlencode --json --url-query -H --header --proxy-header -F --form --form-string -b --cookie -A --user-agent -e --referer -w --write-out"
);
var CURL_SHORT_VALUE = words("A b c C d D e E F h H K m o P Q r t T u U w x X y Y z");
var WGET_SHORT_VALUE = words("a A B D e i I l o O P Q R t T U w W X");
var ARIA2C_SHORT_VALUE = words("d i j k l m M o O s t T u U x");
var STDIN_URL_FLAGS = {
  curl: { long: "--config", short: "K", shortValues: CURL_SHORT_VALUE },
  wget: { long: "--input-file", short: "i", shortValues: WGET_SHORT_VALUE },
  aria2c: { long: "--input-file", short: "i", shortValues: ARIA2C_SHORT_VALUE }
};
var WGET_DATA_FLAGS = words("--header -U --user-agent --referer --post-data --body-data");
var PS_WEB_DATA_FLAGS = words("-body -headers -useragent -form");
var DATA_FLAGS = {
  curl: CURL_DATA_FLAGS,
  wget: WGET_DATA_FLAGS,
  aria2c: WGET_DATA_FLAGS,
  iwr: PS_WEB_DATA_FLAGS,
  irm: PS_WEB_DATA_FLAGS,
  "invoke-webrequest": PS_WEB_DATA_FLAGS,
  "invoke-restmethod": PS_WEB_DATA_FLAGS
};
var PYTHON = /^(?:python|pypy|py)[\d.]*[tw]?$/;
var PYTHON_INSTALL_MODULES = /* @__PURE__ */ new Set(["pip", "pipx", "uv"]);
var WEBCLIENT_DOWNLOAD = /\.(?:download(?:string|data|file)|openread)(?:(?:task)?async)?$/i;
var SEGMENT_BREAK = /* @__PURE__ */ new Set(["\n", "\r", ";", "|", "&", "(", ")", "`"]);
var MAX_SUBST_DEPTH = 6;
function scanBacktick(command, start, inDoubleQuote) {
  let inner = "";
  for (let j = start + 1; j < command.length; j++) {
    const ch = command[j];
    if (ch === "`") return { commands: inner, raw: inner, end: j };
    if (ch === "\\" && j + 1 < command.length) {
      const next = command[++j];
      const escapes = next === "\\" || next === "$" || next === "`" || inDoubleQuote && next === '"';
      inner += escapes ? next : ch + next;
    } else {
      inner += ch;
    }
  }
  return null;
}
var HEREDOC = /<<(-?)[ \t]*((?:'[^'\n]*'|"(?:\\[^\n]|[^"\\\n])*"|\\[^\n]|[^\s;|&()<>'"\\])+)/y;
function parseHeredocOperator(input, index) {
  HEREDOC.lastIndex = index;
  const m = HEREDOC.exec(input);
  if (!m) return null;
  const rawDelim = m[2];
  let delimiter = "";
  let quoted = false;
  for (let k = 0; k < rawDelim.length; k++) {
    const c = rawDelim[k];
    if (c === "'") {
      quoted = true;
      const close = rawDelim.indexOf("'", k + 1);
      delimiter += rawDelim.slice(k + 1, close);
      k = close;
    } else if (c === '"') {
      quoted = true;
      k++;
      while (k < rawDelim.length && rawDelim[k] !== '"') {
        if (rawDelim[k] === "\\" && k + 1 < rawDelim.length) {
          const next = rawDelim[++k];
          delimiter += next === '"' || next === "\\" || next === "$" || next === "`" ? next : `\\${next}`;
        } else {
          delimiter += rawDelim[k];
        }
        k++;
      }
    } else if (c === "\\") {
      quoted = true;
      if (k + 1 < rawDelim.length) delimiter += rawDelim[++k];
    } else {
      delimiter += c;
    }
  }
  if (!delimiter) return null;
  return { delimiter, stripTabs: m[1] === "-", quoted, length: m[0].length };
}
function isInertCatHeredocHeader(header) {
  const line = header.endsWith("\r") ? header.slice(0, -1) : header;
  const tokens = [];
  let tok = "";
  let inTok = false;
  let quote = null;
  const flush = () => {
    if (inTok) tokens.push(tok);
    tok = "";
    inTok = false;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote === "'") {
      if (c === "'") {
        quote = null;
      } else {
        tok += c;
      }
      continue;
    }
    if (quote === '"') {
      if (c === '"') {
        quote = null;
      } else if (c === "\\") {
        if (i + 1 >= line.length) return false;
        const next = line[++i];
        tok += next === '"' || next === "\\" || next === "$" || next === "`" ? next : `\\${next}`;
      } else if (c === "$" && line[i + 1] === "(" || c === "`") {
        return false;
      } else {
        tok += c;
      }
      continue;
    }
    if (c === " " || c === "	") {
      flush();
    } else if (c === "#" && !inTok) {
      break;
    } else if (c === "'" || c === '"') {
      quote = c;
      inTok = true;
    } else if (c === "\\") {
      if (i + 1 >= line.length) return false;
      tok += line[++i];
      inTok = true;
    } else if (c === "|" || c === ";" || c === "&" || c === "(" || c === ")" || c === "`" || c === ">") {
      return false;
    } else if (c === "$" && line[i + 1] === "(") {
      return false;
    } else if (c === "<") {
      if (inTok && /^\d+$/.test(tok)) {
        tok = "";
        inTok = false;
      } else {
        flush();
      }
      if (line[i + 1] !== "<" || line[i + 2] === "<") return false;
      const spec = parseHeredocOperator(line, i);
      if (!spec) return false;
      i += spec.length - 1;
    } else {
      tok += c;
      inTok = true;
    }
  }
  if (quote !== null) return false;
  flush();
  return tokens.length > 0 && basename2(tokens[0]) === "cat";
}
function extractHeredocSubstitutions(body, depth) {
  if (depth >= MAX_SUBST_DEPTH) return [];
  const extracted = [];
  let unclosedDollar = false;
  let unclosedBacktick = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "\\" && i + 1 < body.length) {
      i++;
      continue;
    }
    if (!unclosedDollar && ch === "$" && body[i + 1] === "(") {
      const sub = scanDollarParen(body, i, depth + 1);
      if (sub) {
        if (sub.commands.trim()) extracted.push(sub.commands);
        i = sub.end;
      } else {
        unclosedDollar = true;
      }
    } else if (!unclosedBacktick && ch === "`") {
      const sub = scanBacktick(body, i, false);
      if (sub) {
        if (sub.commands.trim()) extracted.push(sub.commands);
        i = sub.end;
      } else {
        unclosedBacktick = true;
      }
    }
  }
  return extracted;
}
var CASE_CMD_PREFIX = /* @__PURE__ */ new Set(["if", "then", "else", "elif", "while", "until", "do", "!", "{", "time"]);
function heredocEnd(command, from, delimiter, stripTabs) {
  for (let at = from; at !== -1; at = command.indexOf("\n", at + 1)) {
    const eol = command.indexOf("\n", at + 1);
    const line = command.slice(at + 1, eol === -1 ? command.length : eol).replace(/\r$/, "");
    if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) return at;
  }
  return -1;
}
function scanDollarParen(command, start, depth) {
  let parenDepth = 1;
  let innerQuote = null;
  let commands = "";
  let copied = start + 2;
  let lineStart = start + 2;
  const heredocs = [];
  const caseStack = [];
  let cmdPos = true;
  let inWord = false;
  let wordPlain = true;
  let word = "";
  const topCaseAtDepth = () => {
    const top = caseStack[caseStack.length - 1];
    return top && top.parenDepth === parenDepth ? top : void 0;
  };
  const finishWord = () => {
    if (!inWord) return;
    const w = wordPlain ? word : "";
    inWord = false;
    wordPlain = true;
    word = "";
    const top = topCaseAtDepth();
    if (top) {
      if (top.state === "word") {
        top.state = "in";
        cmdPos = false;
        return;
      }
      if (top.state === "in") {
        if (w === "in") {
          top.state = "pattern";
          top.patternStart = true;
        } else {
          caseStack.pop();
        }
        cmdPos = false;
        return;
      }
      if (top.state === "pattern") {
        if (top.patternStart && w === "esac") {
          caseStack.pop();
          cmdPos = false;
        } else {
          top.patternStart = false;
        }
        return;
      }
    }
    if (cmdPos) {
      if (w === "case") {
        caseStack.push({ parenDepth, state: "word", patternStart: false });
        cmdPos = false;
      } else if (w === "esac" && top?.state === "body") {
        caseStack.pop();
        cmdPos = false;
      } else {
        cmdPos = CASE_CMD_PREFIX.has(w);
      }
    }
  };
  for (let j = start + 2; j < command.length; j++) {
    const ch = command[j];
    if (innerQuote === "'") {
      if (ch === "'") innerQuote = null;
      continue;
    }
    if (ch === "\\") {
      if (!innerQuote) {
        const next = command[j + 1];
        if (next === "\n") {
          j++;
          continue;
        }
        if (next === "\r" && command[j + 2] === "\n") {
          j += 2;
          continue;
        }
        inWord = true;
        wordPlain = false;
      }
      j++;
      continue;
    }
    if (ch === "`") {
      const sub = scanBacktick(command, j, innerQuote !== null);
      if (!sub) return null;
      if (!innerQuote) {
        inWord = true;
        wordPlain = false;
      }
      j = sub.end;
      continue;
    }
    if (innerQuote) {
      if (ch === '"') {
        innerQuote = null;
      } else if (ch === "$" && command[j + 1] === "(" && depth < MAX_SUBST_DEPTH) {
        const sub = scanDollarParen(command, j, depth + 1);
        if (!sub) return null;
        j = sub.end;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      innerQuote = ch;
      inWord = true;
      wordPlain = false;
    } else if (ch === "$" && command[j + 1] === "(" && depth < MAX_SUBST_DEPTH) {
      const sub = scanDollarParen(command, j, depth + 1);
      if (!sub) return null;
      commands += command.slice(copied, j + 2) + sub.commands;
      copied = sub.end;
      const lastNl = sub.raw.lastIndexOf("\n");
      if (lastNl !== -1) lineStart = j + 2 + lastNl + 1;
      j = sub.end;
      inWord = true;
      wordPlain = false;
    } else if (ch === "#" && !inWord) {
      const eol = command.indexOf("\n", j);
      if (eol === -1) return null;
      j = eol - 1;
    } else if (ch === " " || ch === "	" || ch === "\r") {
      finishWord();
    } else if (ch === "<" && command[j + 1] === "<") {
      finishWord();
      if (command[j + 2] === "<") {
        j += 2;
        continue;
      }
      const spec = parseHeredocOperator(command, j);
      if (spec) heredocs.push({ delimiter: spec.delimiter, stripTabs: spec.stripTabs, quoted: spec.quoted });
      j += spec ? spec.length - 1 : 1;
    } else if (ch === "<" || ch === ">") {
      finishWord();
      const next = command[j + 1];
      if (ch === ">" && (next === "&" || next === "|") || ch === "<" && next === "&") {
        j++;
      }
    } else if (ch === "\n") {
      finishWord();
      const isData = heredocs.length > 0 && isInertCatHeredocHeader(command.slice(lineStart, j));
      const bodyStart = j;
      const extractedSubsts = [];
      for (const { delimiter, stripTabs, quoted } of heredocs.splice(0)) {
        const docBodyStart = j + 1;
        const end = heredocEnd(command, j, delimiter, stripTabs);
        if (end === -1) return null;
        if (isData && !quoted && end > docBodyStart) {
          extractedSubsts.push(...extractHeredocSubstitutions(command.slice(docBodyStart, end), depth));
        }
        const eol = command.indexOf("\n", end + 1);
        if (eol === -1) return null;
        j = eol;
      }
      if (isData) {
        commands += command.slice(copied, bodyStart);
        if (extractedSubsts.length > 0) commands += `
${extractedSubsts.join("\n")}`;
        copied = j;
      }
      lineStart = j + 1;
      const top = topCaseAtDepth();
      if (!top || top.state === "body") cmdPos = true;
    } else if (ch === ";") {
      finishWord();
      const top = topCaseAtDepth();
      const next = command[j + 1];
      if (top?.state === "body" && (next === ";" || next === "&")) {
        if (next === ";" && command[j + 2] === "&") j += 2;
        else j++;
        top.state = "pattern";
        top.patternStart = true;
        cmdPos = false;
      } else {
        if (top && (top.state === "word" || top.state === "in")) caseStack.pop();
        if (top?.state !== "pattern") cmdPos = true;
      }
    } else if (ch === "|" || ch === "&") {
      finishWord();
      const top = topCaseAtDepth();
      if (top?.state === "pattern") {
        top.patternStart = false;
      } else {
        if (top && (top.state === "word" || top.state === "in")) caseStack.pop();
        cmdPos = true;
      }
    } else if (ch === "(") {
      finishWord();
      const top = topCaseAtDepth();
      if (top?.state === "pattern" && top.patternStart) {
        top.patternStart = false;
      } else {
        parenDepth++;
        if (top?.state !== "pattern") cmdPos = true;
      }
    } else if (ch === ")") {
      finishWord();
      const top = topCaseAtDepth();
      if (top?.state === "pattern") {
        top.state = "body";
        cmdPos = true;
      } else if (--parenDepth === 0) {
        return { commands: commands + command.slice(copied, j), raw: command.slice(start + 2, j), end: j };
      } else {
        cmdPos = false;
      }
    } else {
      inWord = true;
      if (wordPlain) {
        if (word.length < 6) word += ch;
        else wordPlain = false;
      }
    }
  }
  return null;
}
function tokenize(command) {
  return tokenizeInternal(command, 0);
}
function tokenizeInternal(command, depth) {
  const segments = [];
  let pendingSegments = [];
  let cur = [];
  let tok = "";
  let inTok = false;
  let quote = null;
  const push = () => {
    if (inTok) cur.push(tok);
    tok = "";
    inTok = false;
  };
  const endSegment = () => {
    push();
    if (cur.length) segments.push(cur);
    cur = [];
    if (pendingSegments.length) {
      segments.push(...pendingSegments);
      pendingSegments = [];
    }
  };
  let unclosed = false;
  const substitution = (at, inDoubleQuote) => {
    const isBacktick = command[at] === "`";
    if (unclosed || depth >= MAX_SUBST_DEPTH || !(isBacktick || command[at] === "$" && command[at + 1] === "(")) {
      return null;
    }
    const sub = isBacktick ? scanBacktick(command, at, inDoubleQuote) : scanDollarParen(command, at, depth);
    if (!sub) {
      unclosed = true;
      return null;
    }
    const script = inDoubleQuote ? sub.commands : sub.raw;
    if (script.trim()) pendingSegments.push(...tokenizeInternal(script, depth + 1));
    return sub.end;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) {
        quote = null;
      } else if (c === "\\" && quote === '"' && i + 1 < command.length) {
        tok += command[++i];
      } else {
        const end = quote === '"' ? substitution(i, true) : null;
        tok += end === null ? c : command.slice(i, end + 1);
        i = end ?? i;
      }
      continue;
    }
    if (c === "#" && !inTok) {
      while (i < command.length && command[i] !== "\n") i++;
      endSegment();
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      inTok = true;
    } else if (c === "\\" && i + 1 < command.length) {
      const next = command[++i];
      if (next === "\r" && command[i + 1] === "\n") {
        i++;
      } else if (next !== "\n" && next !== "\r") {
        tok += next;
        inTok = true;
      }
    } else if (c === " " || c === "	") {
      push();
    } else if (SEGMENT_BREAK.has(c)) {
      endSegment();
    } else if (c === ">" || c === "<") {
      if (inTok && /^\d+$/.test(tok)) {
        tok = "";
        inTok = false;
      } else {
        push();
      }
      if (c === "<" && command.slice(i, i + 3) === "<<<") {
        cur.push("<<<");
        i += 2;
        continue;
      }
      if (c === "<" && command[i + 1] === "<") {
        i++;
        continue;
      }
      while (i + 1 < command.length && (command[i + 1] === ">" || command[i + 1] === "<" || command[i + 1] === "&"))
        i++;
      while (i + 1 < command.length && (command[i + 1] === " " || command[i + 1] === "	")) i++;
      let rq = null;
      while (i + 1 < command.length) {
        const nc = command[i + 1];
        if (rq) {
          i++;
          if (nc === rq) {
            rq = null;
          } else if (nc === "\\" && rq === '"' && i + 1 < command.length) {
            i++;
          } else if (rq === '"') {
            i = substitution(i, true) ?? i;
          }
        } else if (nc === "'" || nc === '"') {
          rq = nc;
          i++;
        } else if (nc === "\\") {
          i++;
          if (i + 1 < command.length) i++;
        } else if (nc === "$" || nc === "`") {
          const end = substitution(i + 1, false);
          if (end === null && nc === "`") break;
          i = end ?? i + 1;
        } else if (nc === " " || nc === "	" || SEGMENT_BREAK.has(nc) || nc === ">" || nc === "<") {
          break;
        } else {
          i++;
        }
      }
    } else if (c === "$" && command[i + 1] === "(") {
      endSegment();
      i++;
    } else {
      tok += c;
      inTok = true;
    }
  }
  endSegment();
  return segments;
}
function basename2(p) {
  const name = (p.split(/[\\/]/).pop() ?? p).toLowerCase().replace(/\.(?:exe|cmd|bat)$/, "");
  return /^pip-?\d[\d.]*$/.test(name) ? "pip" : name;
}
function stripVersion(spec) {
  const aliasMatch = /^.+@npm:(.+)$/i.exec(spec);
  const effective = aliasMatch ? aliasMatch[1] : spec;
  if (effective.startsWith("@")) {
    const at2 = effective.indexOf("@", 1);
    return at2 === -1 ? effective : effective.slice(0, at2);
  }
  const at = effective.indexOf("@");
  return at === -1 ? effective : effective.slice(0, at);
}
function unwrapAliasTarget(spec) {
  const at = spec.startsWith("@") ? spec.indexOf("@", 1) : spec.indexOf("@");
  if (at <= 0 || at === spec.length - 1) return null;
  return spec.slice(at + 1);
}
function githubRefFromPackageSpec(spec) {
  const direct = githubShortRefFromString(spec) ?? githubRefFromString(spec);
  if (direct) return direct;
  const aliasTarget = unwrapAliasTarget(spec);
  if (!aliasTarget) return null;
  return githubShortRefFromString(aliasTarget) ?? githubRefFromString(aliasTarget);
}
function isLocalPath(s) {
  return /^(\.{1,2}(\/|$)|\/|~|[A-Za-z]:\\|file:)/.test(s) || /\.(tgz|tar\.gz)$/.test(s);
}
function isExplicitGithubSpec(spec) {
  if (!spec || spec.startsWith("-") || isLocalPath(spec)) return false;
  return githubRefFromPackageSpec(spec) !== null;
}
function packageTarget(spec, out, opts) {
  if (!spec || spec.startsWith("-") || isLocalPath(spec)) return;
  const ref = githubRefFromPackageSpec(spec);
  if (ref) {
    out.push({ kind: "github", ref, raw: spec });
    return;
  }
  const name = stripVersion(spec).toLowerCase();
  if (!/^(@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*$/.test(name)) return;
  if (opts.skipCommon && (COMMON_NPM.has(name) || opts.extraCommonNpm?.has(name) || name.startsWith("@modelcontextprotocol/server-") || name.startsWith("@types/")))
    return;
  out.push({ kind: "npm", name, raw: spec });
}
function createPackageTarget(spec, out, opts) {
  if (!spec || spec.startsWith("-") || isLocalPath(spec)) return;
  const shortRef = githubShortRefFromString(spec);
  if (shortRef) {
    out.push({ kind: "github", ref: shortRef, raw: spec });
    return;
  }
  const ref = githubRefFromString(spec);
  if (ref) {
    out.push({ kind: "github", ref, raw: spec });
    return;
  }
  const stripped = stripVersion(spec).toLowerCase();
  let normalized;
  if (stripped.startsWith("@")) {
    const slash = stripped.indexOf("/");
    if (slash === -1) {
      normalized = `${stripped}/create`;
    } else {
      const scope = stripped.slice(0, slash);
      const pkg = stripped.slice(slash + 1);
      if (!pkg) return;
      normalized = pkg === "create" || pkg.startsWith("create-") ? `${scope}/${pkg}` : `${scope}/create-${pkg}`;
    }
  } else {
    normalized = stripped.startsWith("create-") ? stripped : `create-${stripped}`;
  }
  if (!/^(@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*$/.test(normalized)) return;
  if (opts.skipCommon && (COMMON_NPM.has(normalized) || opts.extraCommonNpm?.has(normalized) || normalized.startsWith("@modelcontextprotocol/server-") || normalized.startsWith("@types/"))) {
    return;
  }
  out.push({ kind: "npm", name: normalized, raw: spec });
}
function extractRunnerToolTarget(toolName, args, out) {
  const desc = RUNNER_TOOL_DESCRIPTORS[toolName];
  if (!desc) return;
  let rest = args;
  if (desc.subcommands) {
    const sub = findFirstPositional(args, desc.valueFlags, desc.subcommands, desc.booleanFlags);
    if (!sub) return;
    rest = args.slice(sub.index + 1);
  }
  for (const { value } of findPositionalCandidates(rest, desc.valueFlags, desc.booleanFlags)) {
    packageTarget(value, out, { skipCommon: false });
  }
}
var PIP_VALUE_FLAGS = words(
  "-r --requirement -c --constraint -e --editable -t --target -i --index-url --extra-index-url -f --find-links --prefix --root --src --platform --python-version --implementation --abi --cache-dir --log --proxy --retries --timeout --exists-action --trusted-host --cert --client-cert -C --config-settings --config-setting --global-option --install-option --build-option --report -p --python --python-platform --overrides --exclude-newer --directory --project --config-file --index --default-index --keyring-provider --link-mode --resolution --prerelease --index-strategy --exclude --group --only-group --no-binary --only-binary --upgrade-strategy --progress-bar --root-user-action --env-file"
);
var UV_TOOL_VALUE_FLAGS = words(
  "-p --python --python-platform -i --index-url --extra-index-url --default-index --index -f --find-links --cache-dir --config-file --directory --project -c --constraints --overrides --exclude-newer --resolution --prerelease --index-strategy --keyring-provider --link-mode --with-requirements --with-editable -C --config-setting --env-file --bin-dir --tool-dir"
);
var UV_RUN_VALUE_FLAGS = /* @__PURE__ */ new Set([
  ...UV_TOOL_VALUE_FLAGS,
  ...words(
    "--extra --no-extra --group --no-group --only-group --package --no-editable-package -P --upgrade-package --refresh-package --reinstall-package --no-build-package --no-binary-package --python-preference --color --allow-insecure-host"
  )
]);
var PIPX_VALUE_FLAGS = words("--python -i --index-url --pip-args --suffix");
function parsePypiSpec(spec) {
  const trimmed = spec.trim();
  if (!trimmed || trimmed.startsWith("-") || isLocalPath(trimmed)) return null;
  if (/:\/\//.test(trimmed) || /^git\+/i.test(trimmed)) return null;
  if (/\.(whl|zip|egg|tar\.gz|tar\.bz2|tgz)$/i.test(trimmed) || /[\\/]/.test(trimmed)) return null;
  const head = trimmed.split(";")[0].trim().replace(/\[[^\]]*\]$/, "").replace(/(?:\[[^\]]*\])?\s*(?:===?|!=|~=|<=?|>=?|@).*$/, "").trim();
  if (!PYPI_NAME_RE.test(head)) return null;
  return normalizePypiName(head);
}
function pypiTarget(spec, out, opts) {
  if (!spec || spec.startsWith("-") || isLocalPath(spec)) return;
  const ref = githubRefFromString(spec);
  if (ref) {
    out.push({ kind: "github", ref, raw: spec });
    return;
  }
  const name = parsePypiSpec(spec);
  if (!name) return;
  if (opts.skipCommon && (COMMON_PYPI.has(name) || opts.extraCommonPypi?.has(name))) return;
  out.push({ kind: "pypi", name, raw: spec });
}
function splitWithSpecs(val) {
  return val.split(/,(?![<>=!~])/).map((s) => s.trim()).filter(Boolean);
}
function consumeUvWith(args, i, out, opts) {
  const a = args[i];
  let spec = null;
  let next = i;
  if (a === "--with" || a === "-w" || a === "--with-executables-from") {
    if (args[i + 1]) spec = args[++next];
    else return i;
  } else if (a.startsWith("--with=")) {
    spec = a.slice(7);
  } else if (a.startsWith("--with-executables-from=")) {
    spec = a.slice("--with-executables-from=".length);
  } else if (a.startsWith("-w=")) {
    spec = a.slice(3);
  } else if (a.startsWith("-w") && a.length > 2) {
    spec = a.slice(2);
  } else {
    return null;
  }
  if (spec) {
    for (const s of splitWithSpecs(spec)) pypiTarget(s, out, opts);
  }
  return next;
}
function extractUvTool(args, out, opts) {
  let hasFrom = false;
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i];
    if (a === "--from") {
      hasFrom = true;
      if (args[i + 1]) pypiTarget(args[++i], out, opts);
    } else if (a.startsWith("--from=")) {
      hasFrom = true;
      pypiTarget(a.slice(7), out, opts);
    } else {
      const consumed = consumeUvWith(args, i, out, opts);
      if (consumed !== null) {
        i = consumed;
      } else if (a === "<<<" || UV_TOOL_VALUE_FLAGS.has(a)) {
        i++;
      } else if (a === "--") {
        i++;
        break;
      } else if (!a.startsWith("-")) {
        break;
      }
    }
  }
  if (!hasFrom && args[i]) pypiTarget(args[i], out, opts);
}
function extractUvRun(args, out, opts) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const consumed = consumeUvWith(args, i, out, opts);
    if (consumed !== null) {
      i = consumed;
    } else if (a === "<<<" || UV_RUN_VALUE_FLAGS.has(a)) {
      i++;
    } else if (a === "--" || !a.startsWith("-")) {
      break;
    }
  }
}
function extractPipInstall(args, out, opts) {
  for (const a of positionalArgs(args, PIP_VALUE_FLAGS)) {
    pypiTarget(a, out, opts);
  }
}
function extractPipx(subcmd, args, out, opts) {
  let hasSpec = false;
  let editable = false;
  const names = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (subcmd === "run" && a === "--spec") {
      hasSpec = true;
      if (args[i + 1]) pypiTarget(args[++i], out, opts);
    } else if (subcmd === "run" && a.startsWith("--spec=")) {
      hasSpec = true;
      pypiTarget(a.slice(7), out, opts);
    } else if (subcmd === "install" && a === "--preinstall") {
      if (args[i + 1]) pypiTarget(args[++i], out, opts);
    } else if (subcmd === "install" && a.startsWith("--preinstall=")) {
      const val = a.slice("--preinstall=".length);
      if (val) pypiTarget(val, out, opts);
    } else if (subcmd === "install" && (a === "-e" || a === "--editable")) {
      editable = true;
    } else if (a === "<<<" || PIPX_VALUE_FLAGS.has(a)) {
      i++;
    } else if (!a.startsWith("-")) {
      names.push(a);
      if (subcmd === "run") break;
    }
  }
  if (!hasSpec && !editable) for (const name of names) pypiTarget(name, out, opts);
}
function preSubcommandPackages(args, valueFlags, allowShortValue) {
  const explicit = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") break;
    if (a === "--package" || allowShortValue && a === "-p") {
      if (args[i + 1]) explicit.push(args[++i]);
    } else if (a.startsWith("--package=")) {
      const val = a.slice(10);
      if (val) explicit.push(val);
    } else if (a.startsWith("-p=")) {
      const val = a.slice(3);
      if (val) explicit.push(val);
    } else if (a.startsWith("-p") && a.length > 2) {
      explicit.push(a.slice(2));
    } else if (a === "<<<" || valueFlags.has(a)) {
      i++;
    }
  }
  return explicit;
}
function runnerPackage(args) {
  const explicit = [];
  const candidates = [];
  let prevUnknownFlag = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-p" || a === "--package") {
      if (args[i + 1]) explicit.push(args[++i]);
      prevUnknownFlag = false;
    } else if (a.startsWith("--package=")) {
      explicit.push(a.slice(10));
      prevUnknownFlag = false;
    } else if (a.startsWith("-p=")) {
      explicit.push(a.slice(3));
      prevUnknownFlag = false;
    } else if (a.startsWith("-p") && a.length > 2) {
      explicit.push(a.slice(2));
      prevUnknownFlag = false;
    } else if (a === "<<<" || RUNNER_VALUE_FLAGS.has(a)) {
      i++;
      prevUnknownFlag = false;
    } else if (a === "--") {
      if (args[i + 1]) candidates.push({ pkg: args[i + 1], index: i + 1 });
      break;
    } else if (a.startsWith("-")) {
      prevUnknownFlag = !a.includes("=") && !isKnownBooleanFlag(a, RUNNER_BOOLEAN_FLAGS);
    } else {
      candidates.push({ pkg: a, index: i });
      if (!prevUnknownFlag) break;
      prevUnknownFlag = false;
    }
  }
  return { candidates, explicit };
}
function splitEnvString(input) {
  const tokens = [];
  let tok = "";
  let inTok = false;
  let quote = null;
  const push = () => {
    if (inTok) tokens.push(tok);
    tok = "";
    inTok = false;
  };
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quote === "'") {
      if (c === "'") {
        quote = null;
      } else if (c === "\\" && i + 1 < input.length && (input[i + 1] === "'" || input[i + 1] === "\\")) {
        tok += input[++i];
      } else {
        tok += c;
      }
      continue;
    }
    if (quote === '"') {
      if (c === '"') {
        quote = null;
      } else if (c === "\\" && i + 1 < input.length) {
        const next = input[++i];
        if (next === "_") tok += " ";
        else if (next === "t") tok += "	";
        else if (next === "n") tok += "\n";
        else if (next === "r") tok += "\r";
        else if (next === "f") tok += "\f";
        else if (next === "v") tok += "\v";
        else if (next === "c") break;
        else tok += next;
      } else {
        tok += c;
      }
      continue;
    }
    if (c === "#" && !inTok) break;
    if (c === "'" || c === '"') {
      quote = c;
      inTok = true;
    } else if (c === " " || c === "	" || c === "\n" || c === "\r" || c === "\f" || c === "\v") {
      push();
    } else if (c === "\\" && i + 1 < input.length) {
      const next = input[++i];
      if (next === "_") {
        push();
      } else if (next === "c") {
        break;
      } else if (next === "t") {
        tok += "	";
        inTok = true;
      } else if (next === "n") {
        tok += "\n";
        inTok = true;
      } else if (next === "r") {
        tok += "\r";
        inTok = true;
      } else if (next === "f") {
        tok += "\f";
        inTok = true;
      } else if (next === "v") {
        tok += "\v";
        inTok = true;
      } else {
        tok += next;
        inTok = true;
      }
    } else {
      tok += c;
      inTok = true;
    }
  }
  push();
  return tokens;
}
function stripWrappers(tokens, state, depth) {
  let i = 0;
  while (i < tokens.length) {
    const cur = tokens[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(cur)) {
      i++;
      continue;
    }
    const w = basename2(cur);
    if (!WRAPPERS.has(w)) break;
    i++;
    const valFlags = WRAPPER_VALUE_FLAGS[w];
    while (i < tokens.length && tokens[i].startsWith("-")) {
      const f = tokens[i];
      i++;
      if (f === "--") break;
      if (w === "env") {
        let splitStr = null;
        if (f === "--split-string") {
          splitStr = i < tokens.length ? tokens[i++] : "";
        } else if (f.startsWith("--split-string=")) {
          splitStr = f.slice("--split-string=".length);
        } else if (f.startsWith("--")) {
          if (valFlags?.has(f) && i < tokens.length) i++;
        } else if (f.length > 1) {
          for (let j = 1; j < f.length; j++) {
            const ch = f[j];
            if (ch === "S") {
              const inline = f.slice(j + 1);
              splitStr = inline || (i < tokens.length ? tokens[i++] : "");
              break;
            }
            if (ch === "u" || ch === "C") {
              if (j === f.length - 1 && i < tokens.length) i++;
              break;
            }
          }
        }
        if (splitStr !== null) {
          if (depth >= 3) {
            state.depthExceeded = true;
            return { tokens: [], depth };
          }
          const expanded = splitEnvString(splitStr);
          return stripWrappers(["env", ...expanded, ...tokens.slice(i)], state, depth + 1);
        }
        continue;
      }
      if (valFlags?.has(f) && i < tokens.length) i++;
    }
    if (w === "timeout" && i < tokens.length && /^\d+(\.\d+)?[smhd]?$/i.test(tokens[i])) i++;
  }
  return { tokens: tokens.slice(i), depth };
}
function scanPositionals(args, valueFlags = RUNNER_VALUE_FLAGS) {
  const out = [];
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (afterDoubleDash) {
      out.push({ value: a, index: i });
      continue;
    }
    if (a === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (a === "<<<" || valueFlags.has(a)) {
      i++;
      continue;
    }
    if (!a.startsWith("-")) out.push({ value: a, index: i });
  }
  return out;
}
function findPositionalCandidates(args, valueFlags = RUNNER_VALUE_FLAGS, booleanFlags) {
  const candidates = [];
  let prevUnknownFlag = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      if (args[i + 1]) candidates.push({ value: args[i + 1], index: i + 1 });
      break;
    }
    if (a === "<<<" || valueFlags.has(a)) {
      i++;
      prevUnknownFlag = false;
      continue;
    }
    if (a.startsWith("-")) {
      prevUnknownFlag = !a.includes("=") && !isKnownBooleanFlag(a, booleanFlags);
      continue;
    }
    candidates.push({ value: a, index: i });
    if (!prevUnknownFlag) break;
    prevUnknownFlag = false;
  }
  return candidates;
}
function positionalArgs(args, valueFlags = RUNNER_VALUE_FLAGS) {
  return scanPositionals(args, valueFlags).map((p) => p.value);
}
function findFirstPositional(args, valueFlags = RUNNER_VALUE_FLAGS, expected, booleanFlags) {
  const candidates = findPositionalCandidates(args, valueFlags, booleanFlags);
  if (!expected) return candidates[0] ?? null;
  return candidates.find((c) => expected.has(c.value)) ?? null;
}
function mayFetch(verb, args) {
  if (AGENT_CLIS.has(verb)) {
    const dd = args.indexOf("--");
    const head = dd === -1 ? args : args.slice(0, dd);
    const idx = head.findIndex((a) => AGENT_INSTALL_SUBCOMMANDS.has(a));
    if (idx === -1) return false;
    for (let i = idx + 1; i < head.length; i++) {
      const a = head[i];
      if (AGENT_VALUE_FLAGS.has(a)) {
        i++;
      } else if (a.startsWith("-")) {
        if (!a.includes("=")) return true;
      } else if (!AGENT_INSTALL_SUBCOMMANDS.has(a)) {
        return !AGENT_NON_FETCH_ACTIONS.has(a);
      }
    }
    return true;
  }
  const nonFetch = NON_FETCH_SUBCOMMANDS[verb];
  if (!nonFetch) return true;
  const valueFlags = GLOBAL_VALUE_FLAGS[verb] ?? RUNNER_VALUE_FLAGS;
  const booleanFlags = GLOBAL_BOOLEAN_FLAGS[verb];
  let path = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (valueFlags.has(a)) {
      i++;
    } else if (booleanFlags?.has(a)) {
    } else if (a.startsWith("-")) {
      if (!a.includes("=")) return true;
    } else if (!(verb === "cargo" && a.startsWith("+"))) {
      if (nonFetch.has(path ? `${path} ${a}` : a)) return false;
      if (path) return true;
      path = a;
    }
  }
  return true;
}
function dataFlagValue(verb, arg) {
  const flags = DATA_FLAGS[verb];
  if (!flags || !arg.startsWith("-")) return null;
  const name = flags === PS_WEB_DATA_FLAGS ? arg.toLowerCase() : arg;
  if (flags.has(name)) return "next";
  const cut = name.search(/[=:]/);
  if (cut > 0 && flags.has(name.slice(0, cut))) return "inline";
  if (verb === "curl" && /^-[A-Za-z]{2}/.test(arg)) {
    const at = [...arg].findIndex((c, i) => i > 0 && CURL_SHORT_VALUE.has(c));
    if (at > 0 && flags.has(`-${arg[at]}`)) return at === arg.length - 1 ? "next" : "inline";
  }
  return null;
}
function isStdinPath(val) {
  return val === "-" || val === "/dev/stdin";
}
function readsUrlsFromStdin(verb, args) {
  const spec = STDIN_URL_FLAGS[verb];
  if (!spec) return false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") break;
    if (a === "<<<") {
      i++;
      continue;
    }
    if (a === spec.long) {
      if (isStdinPath(args[i + 1])) return true;
      i++;
      continue;
    }
    if (a.startsWith(`${spec.long}=`)) {
      if (isStdinPath(a.slice(spec.long.length + 1))) return true;
      continue;
    }
    const data = dataFlagValue(verb, a);
    if (data === "next") i++;
    if (data) continue;
    if (a.startsWith("-") && !a.startsWith("--") && a.length >= 2) {
      const at = [...a].findIndex((c, idx) => idx > 0 && spec.shortValues.has(c));
      if (at > 0 && a[at] === spec.short) {
        const inline = a.slice(at + 1);
        if (inline ? isStdinPath(inline) : isStdinPath(args[i + 1])) return true;
        if (!inline) i++;
      }
    }
  }
  return false;
}
function pushGithubUrls(verb, args, out) {
  const stdinUrls = readsUrlsFromStdin(verb, args);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "<<<") {
      const payload = args[++i];
      if (payload && (!DATA_FLAGS[verb] || stdinUrls)) {
        for (const ref2 of githubRefsFromString(payload)) {
          out.push({ kind: "github", ref: ref2, raw: `${ref2.owner}/${ref2.repo}` });
        }
      }
      continue;
    }
    const data = dataFlagValue(verb, a);
    if (data === "next") i++;
    if (data) continue;
    const ref = githubRefFromString(a);
    if (ref) out.push({ kind: "github", ref, raw: a });
  }
}
function pythonModule(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--check-hash-based-pycs") {
      i++;
      continue;
    }
    if (!a.startsWith("-") || a === "-" || a === "--") return null;
    if (/^-(?:-|\d|V:)/.test(a)) continue;
    const at = a.search(/[cmWX]/);
    if (at === -1) continue;
    const inline = a.slice(at + 1);
    if (a[at] === "c") return null;
    if (a[at] === "m") return inline ? [inline, ...args.slice(i + 1)] : args.slice(i + 1);
    if (!inline) i++;
  }
  return null;
}
function analyzeScript(script, out, opts, state, depth = 0) {
  const segments = tokenize(script);
  segments.forEach((seg, i) => {
    analyzeSegment(seg, out, opts, state, depth);
    if (!WEBCLIENT_DOWNLOAD.test(seg[seg.length - 1])) return;
    const url = segments[i + 1]?.[0];
    const ref = url ? githubRefFromString(url) : null;
    if (ref) out.push({ kind: "github", ref, raw: url });
  });
}
function analyzeSegment(tokens, out, opts, state, depth = 0) {
  const { tokens: t, depth: nextDepth } = stripWrappers(tokens, state, depth);
  if (!t.length) return;
  const verb = basename2(t[0]);
  const args = t.slice(1);
  if (verb === "eval") {
    const scriptArgs = args[0] === "--" ? args.slice(1) : args;
    const script = scriptArgs.join(" ").trim();
    if (script) {
      if (nextDepth < 3) analyzeScript(script, out, opts, state, nextDepth + 1);
      else state.depthExceeded = true;
    }
    return;
  }
  if (verb === "cmd") {
    const at = args.findIndex((a) => /^\/{1,2}[ck]$/i.test(a));
    if (at !== -1 && args[at + 1]) {
      if (nextDepth < 3) analyzeScript(args.slice(at + 1).join(" "), out, opts, state, nextDepth + 1);
      else state.depthExceeded = true;
    }
    return;
  }
  if (SHELLS.has(verb)) {
    if (verb === "powershell" || verb === "pwsh") {
      let psValueFlag = false;
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "<<<") {
          if (args[i + 1]) {
            if (nextDepth < 3) analyzeScript(args[i + 1], out, opts, state, nextDepth + 1);
            else state.depthExceeded = true;
          }
          return;
        }
        if (a === "--") break;
        if (/^-(c|command)$/i.test(a)) {
          const next = i + 1;
          if (args[next]) {
            if (nextDepth < 3) {
              analyzeScript(args.slice(next).join(" "), out, opts, state, nextDepth + 1);
            } else {
              state.depthExceeded = true;
            }
          }
          if (psValueFlag || nextDepth >= 3) break;
          return;
        }
        if (PS_VALUE_FLAG.test(a) && !args[i + 1]?.startsWith("-")) {
          psValueFlag = true;
          i++;
          continue;
        }
        if (!a.startsWith("-")) break;
      }
    } else {
      let hasCmdFlag = false;
      let cmdIndex = -1;
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "<<<") {
          if (args[i + 1]) {
            if (nextDepth < 3) analyzeScript(args[i + 1], out, opts, state, nextDepth + 1);
            else state.depthExceeded = true;
          }
          return;
        }
        if (a === "--" || a === "-") {
          cmdIndex = i + 1;
          break;
        }
        if (!a.startsWith("-") && !a.startsWith("+")) {
          cmdIndex = i;
          break;
        }
        if (/^-[a-z]*c[a-z]*$/i.test(a)) {
          hasCmdFlag = true;
        }
        if (SHELL_VALUE_FLAGS.has(a) || /^[+-][a-z]*o$/i.test(a)) {
          i++;
        }
      }
      if (hasCmdFlag && cmdIndex !== -1 && args[cmdIndex]) {
        if (nextDepth < 3) analyzeScript(args[cmdIndex], out, opts, state, nextDepth + 1);
        else state.depthExceeded = true;
        return;
      }
    }
    const hsIdx = args.indexOf("<<<");
    if (hsIdx !== -1 && args[hsIdx + 1]) {
      if (nextDepth < 3) analyzeScript(args[hsIdx + 1], out, opts, state, nextDepth + 1);
      else state.depthExceeded = true;
      return;
    }
  }
  if (PYTHON.test(verb)) {
    const module = pythonModule(args);
    if (module && PYTHON_INSTALL_MODULES.has(module[0])) analyzeSegment(module, out, opts, state, nextDepth);
    return;
  }
  if (!INSTALL_VERBS.has(verb)) return;
  if (!mayFetch(verb, args)) return;
  pushGithubUrls(verb, args, out);
  const sub = positionalArgs(args);
  if (verb === "gh") {
    const ghSub = scanPositionals(args, GH_GLOBAL_VALUE_FLAGS);
    const specs = [];
    for (const rule of GH_SUBCOMMAND_RULES) {
      if (!rule.match(ghSub[0]?.value, ghSub[1]?.value)) continue;
      if (rule.extract === "positional") {
        const rest = args.slice(ghSub[1].index + 1);
        specs.push(...findPositionalCandidates(rest, rule.valueFlags, GH_BOOLEAN_FLAGS).map((c) => c.value));
      } else {
        args.forEach((a, i) => {
          if (a === "-R" || a === "--repo") specs.push(args[i + 1]);
          else if (/^(-R|--repo)=/.test(a)) specs.push(a.slice(a.indexOf("=") + 1));
        });
      }
    }
    for (const spec of specs) {
      const tg = spec ? parseTarget(spec) : null;
      if (tg?.kind === "github") out.push(tg);
    }
  }
  if (verb === "brew" && (sub[0] === "tap" || sub[0] === "install" || sub[0] === "reinstall")) {
    for (const s of sub.slice(1)) {
      const m = s.match(/^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)(\/[^/]+)?$/);
      if (!m || m[1].toLowerCase() === "homebrew") continue;
      if (sub[0] !== "tap" && !m[3]) continue;
      const repo = m[2].startsWith("homebrew-") ? m[2] : `homebrew-${m[2]}`;
      const ref = refFromMatch(m[1], repo);
      if (ref) out.push({ kind: "github", ref, raw: s });
    }
  }
  if (verb === "degit" || verb === "giget") {
    extractRunnerToolTarget(verb, args, out);
  }
  if (verb === "deno" && (sub[0] === "run" || sub[0] === "install" || sub[0] === "add")) {
    for (const a of args) {
      if (/^npm:/i.test(a)) packageTarget(a.slice(4), out, opts);
    }
  }
  if (verb === "uvx") {
    extractUvTool(args, out, opts);
    return;
  }
  if (verb === "uv") {
    const first = findFirstPositional(args, UV_TOOL_VALUE_FLAGS);
    if (first?.value === "tool") {
      const rest = args.slice(first.index + 1);
      const second = findFirstPositional(rest, UV_TOOL_VALUE_FLAGS);
      if (second?.value === "run" || second?.value === "install") {
        extractUvTool(rest.slice(second.index + 1), out, opts);
      }
      return;
    }
    if (first?.value === "run") {
      extractUvRun(args.slice(first.index + 1), out, opts);
      return;
    }
    if (first?.value === "pip") {
      const rest = args.slice(first.index + 1);
      const second = findFirstPositional(rest, PIP_VALUE_FLAGS);
      if (second?.value === "install" && !opts.skipCommon) {
        extractPipInstall(rest.slice(second.index + 1), out, opts);
      }
      return;
    }
  }
  if (verb === "pip") {
    const first = findFirstPositional(args, PIP_VALUE_FLAGS);
    if (first?.value === "install" && !opts.skipCommon) {
      extractPipInstall(args.slice(first.index + 1), out, opts);
      return;
    }
  }
  if (verb === "pipx") {
    const first = findFirstPositional(args, PIPX_VALUE_FLAGS);
    if (first?.value === "run" || first?.value === "install") {
      extractPipx(first.value, args.slice(first.index + 1), out, opts);
      return;
    }
  }
  const pm = PACKAGE_MANAGER_DESCRIPTORS[verb];
  const runnerSub = pm ? findFirstPositional(args, pm.runnerPreValueFlags, pm.runnerSubcommands, RUNNER_BOOLEAN_FLAGS) : null;
  const runner = verb === "npx" || verb === "bunx" || verb === "pnpx" ? args : runnerSub ? args.slice(runnerSub.index + 1) : null;
  if (runner) {
    const preExplicit = pm && runnerSub ? preSubcommandPackages(args.slice(0, runnerSub.index), pm.runnerPreValueFlags, pm.allowPreShortPackageFlag) : [];
    const { candidates, explicit } = runnerPackage(runner);
    const allExplicit = [...preExplicit, ...explicit];
    for (const e of allExplicit) packageTarget(e, out, opts);
    const tools = /* @__PURE__ */ new Set();
    for (const { pkg, index } of candidates) {
      const name = stripVersion(pkg).toLowerCase();
      if (RUNNER_TOOL_DESCRIPTORS[name] && !tools.has(name)) {
        tools.add(name);
        extractRunnerToolTarget(name, runner.slice(index + 1), out);
      }
      if (!allExplicit.length) packageTarget(pkg, out, opts);
    }
    return;
  }
  const createSub = pm ? findFirstPositional(args, RUNNER_VALUE_FLAGS, pm.createSubcommands, RUNNER_BOOLEAN_FLAGS) : null;
  if (pm && createSub) {
    const createTarget = findFirstPositional(
      args.slice(createSub.index + 1),
      pm.createValueFlags,
      void 0,
      RUNNER_BOOLEAN_FLAGS
    );
    if (createTarget) createPackageTarget(createTarget.value, out, opts);
    return;
  }
  const installSub = pm ? findFirstPositional(args, RUNNER_VALUE_FLAGS, pm.installSubcommands, RUNNER_BOOLEAN_FLAGS) : null;
  if (installSub) {
    const ddIdx = args.indexOf("--");
    const flagArgs = ddIdx === -1 ? args : args.slice(0, ddIdx);
    const locIdx = flagArgs.findIndex((a) => a === "--location" || a === "-L");
    const global = installSub.value === "global" || flagArgs.some((a) => /^-[A-Za-z]*g[A-Za-z]*$/.test(a)) || flagArgs.includes("--global") || flagArgs.includes("--location=global") || locIdx !== -1 && flagArgs[locIdx + 1] === "global";
    const afterSub = args.slice(installSub.index + 1);
    let pkgs;
    if (installSub.value === "global") {
      const globalAction = findFirstPositional(afterSub, RUNNER_VALUE_FLAGS, /* @__PURE__ */ new Set(["add"]), RUNNER_BOOLEAN_FLAGS);
      pkgs = globalAction ? positionalArgs(afterSub.slice(globalAction.index + 1)) : positionalArgs(afterSub).slice(1);
    } else {
      pkgs = positionalArgs(afterSub);
    }
    for (const p of pkgs) {
      if (opts.skipCommon && !global && !isExplicitGithubSpec(p)) continue;
      packageTarget(p, out, opts);
    }
    return;
  }
  if (verb === "claude" || verb === "codex" || verb === "gemini") {
    const mcpSub = positionalArgs(args, AGENT_VALUE_FLAGS);
    const dd = args.indexOf("--");
    if (mcpSub[0] === "mcp" && mcpSub[1] === "add") {
      if (dd !== -1) {
        const subTokens = args.slice(dd + 1);
        if (subTokens.length > 0) {
          if (nextDepth < 2) analyzeSegment(subTokens, out, { skipCommon: false }, state, nextDepth + 1);
          else state.depthExceeded = true;
        }
      } else {
        const nameIdx = mcpSub[2] ? args.indexOf(mcpSub[2]) : -1;
        const start = nameIdx !== -1 ? nameIdx + 1 : 2;
        const cmdIdx = args.findIndex(
          (a, idx) => idx >= start && (INSTALL_VERBS.has(basename2(a)) || WRAPPERS.has(basename2(a)) || SHELLS.has(basename2(a)))
        );
        if (cmdIdx !== -1) {
          if (nextDepth < 2) analyzeSegment(args.slice(cmdIdx), out, { skipCommon: false }, state, nextDepth + 1);
          else state.depthExceeded = true;
        }
      }
    }
    if (mcpSub[0] === "mcp" && mcpSub[1] === "add-json") {
      for (const a of args) {
        if (!a.trim().startsWith("{")) continue;
        try {
          const parsed = JSON.parse(a);
          if (typeof parsed.command === "string") {
            if (nextDepth < 2) {
              const cmdArgs = Array.isArray(parsed.args) ? parsed.args.filter((x) => typeof x === "string") : [];
              analyzeSegment([parsed.command, ...cmdArgs], out, { skipCommon: false }, state, nextDepth + 1);
            } else {
              state.depthExceeded = true;
            }
          }
        } catch {
        }
      }
    }
    if (mcpSub[0] === "plugin" && mcpSub[1] === "marketplace" && mcpSub[2] === "add" && mcpSub[3]) {
      packageTarget(mcpSub[3], out, { skipCommon: false });
    }
    if (verb === "gemini" && (mcpSub[0] === "extensions" || mcpSub[0] === "extension") && mcpSub[1] === "install" && mcpSub[2] && !isLocalPath(mcpSub[2])) {
      const ref = githubShortRefFromString(mcpSub[2]);
      if (ref) out.push({ kind: "github", ref, raw: mcpSub[2] });
    }
  }
}
var HOOK_EXTRACT_OPTIONS = { skipCommon: true, limit: 3 };
function dedupeTargetsDetailed(out, limit, depthExceeded) {
  const seen = /* @__PURE__ */ new Set();
  const unique = [];
  for (const t of out) {
    const key = t.kind === "github" ? `gh:${refKey(t.ref)}` : `${t.kind}:${t.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(t);
  }
  const cap = Math.max(0, limit);
  const targets = unique.slice(0, cap);
  const uncheckedTargets = unique.slice(cap);
  return {
    targets,
    truncated: uncheckedTargets.length > 0 || depthExceeded,
    depthExceeded,
    totalCount: unique.length,
    uncheckedTargets
  };
}
function extractTargetsDetailed(command, opts = {}) {
  const out = [];
  const state = { depthExceeded: false };
  analyzeScript(
    command,
    out,
    {
      skipCommon: opts.skipCommon ?? false,
      extraCommonNpm: opts.extraCommonNpm,
      extraCommonPypi: opts.extraCommonPypi
    },
    state
  );
  return dedupeTargetsDetailed(out, opts.limit ?? 5, state.depthExceeded);
}
function extractTargetsFromArgvDetailed(argv, opts = {}) {
  const out = [];
  const state = { depthExceeded: false };
  analyzeSegment(
    argv,
    out,
    {
      skipCommon: opts.skipCommon ?? false,
      extraCommonNpm: opts.extraCommonNpm,
      extraCommonPypi: opts.extraCommonPypi
    },
    state
  );
  return dedupeTargetsDetailed(out, opts.limit ?? 5, state.depthExceeded);
}
function extractTargets(command, opts = {}) {
  return extractTargetsDetailed(command, opts).targets;
}

// src/score.ts
var HIGH_THRESHOLD = 60;
var REVIEW_THRESHOLD = 30;
function resolveThresholds(thresholds) {
  return {
    review: thresholds?.review ?? REVIEW_THRESHOLD,
    high: thresholds?.high ?? HIGH_THRESHOLD
  };
}
function emptyScoreBreakdown(thresholds) {
  const resolved = resolveThresholds(thresholds);
  return {
    riskTotal: 0,
    trustOffset: 0,
    appliedTrustOffset: 0,
    critical: false,
    thresholds: resolved
  };
}
function hasUnverifiedPackageLink(evidence) {
  return evidence.some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH" || e.ruleId === "PYPI_REPOSITORY_MISMATCH");
}
function deriveScoreBreakdown(r, thresholds) {
  const resolved = resolveThresholds(thresholds);
  const riskTotal = r.evidence.filter((e) => e.severity === "signal").reduce((s, e) => s + e.weight, 0);
  const trustIgnored = hasUnverifiedPackageLink(r.evidence);
  const trustOffset = r.trust.reduce((s, e) => s + e.weight, 0);
  const appliedTrustOffset = trustIgnored ? 0 : trustOffset;
  const critical = r.evidence.some((e) => e.severity === "critical");
  return {
    riskTotal,
    trustOffset,
    appliedTrustOffset,
    ...trustIgnored && trustOffset !== 0 ? { trustIgnoredReason: "unverified-package-repository" } : {},
    critical,
    thresholds: resolved
  };
}
var ESSENTIAL = ["meta", "readme", "commits", "tree"];
var REASON_PRIORITY = [
  "rate-limit",
  "forbidden",
  "legal-unavailable",
  "token-invalid",
  "budget",
  "timeout",
  "server-error",
  "network"
];
function primaryReason(data, missing) {
  if (data.rateLimited) return "rate-limit";
  const failures = data.failures ?? [];
  if (failures.length > 0) {
    const metaFailure = failures.find((f) => f.collector === "meta");
    if (metaFailure) return metaFailure.reason;
    for (const r of REASON_PRIORITY) {
      if (failures.some((f) => f.reason === r)) return r;
    }
    return failures[0].reason;
  }
  return missing.length > 0 ? "fetch-errors" : void 0;
}
function coverageOf(data) {
  const missing = [...new Set(data.missing)];
  const reason = primaryReason(data, missing);
  return {
    complete: missing.length === 0,
    missing,
    ...reason ? { reason } : {},
    ...data.failures && data.failures.length > 0 ? { failures: data.failures } : {},
    ...data.resetAt ? { resetAt: data.resetAt } : {},
    ...data.stale ? { stale: true } : {},
    ...data.staleFetchedAt ? { staleFetchedAt: data.staleFetchedAt } : {},
    ...data.iocStale ? { iocStale: true } : {},
    ...data.iocStaleFetchedAt ? { iocStaleFetchedAt: data.iocStaleFetchedAt } : {},
    ...data.tokenInvalid ? { tokenInvalid: true } : {}
  };
}
function decide(data, evidence, opts = {}) {
  const thresholds = resolveThresholds(opts.thresholds);
  const risk = evidence.filter((e) => e.severity !== "trust").sort((a, b) => b.weight - a.weight);
  const trust = evidence.filter((e) => e.severity === "trust");
  const coverage = coverageOf(data);
  const scoreBreakdown = deriveScoreBreakdown({ evidence: risk, trust }, thresholds);
  const score = scoreBreakdown.critical ? 100 : Math.max(0, Math.min(99, scoreBreakdown.riskTotal + scoreBreakdown.appliedTrustOffset));
  let verdict;
  if (data.ioc) verdict = "known-malicious";
  else if (data.notFound) verdict = data.stale ? "incomplete" : "not-found";
  else if (!data.meta) verdict = "incomplete";
  else if (scoreBreakdown.critical || score >= thresholds.high) verdict = "high";
  else if (score >= thresholds.review) verdict = "review";
  else if (data.stale || coverage.missing.some((m) => ESSENTIAL.includes(m))) verdict = "incomplete";
  else verdict = "no-lure-signals";
  return { verdict, score, scoreBreakdown, risk, trust, coverage };
}
function decideLocal(evidence, opts = {}) {
  const thresholds = resolveThresholds(opts.thresholds);
  const risk = evidence.filter((e) => e.severity !== "trust").sort((a, b) => b.weight - a.weight);
  const trust = evidence.filter((e) => e.severity === "trust");
  const coverage = { complete: true, missing: [] };
  const scoreBreakdown = deriveScoreBreakdown({ evidence: risk, trust }, thresholds);
  const score = scoreBreakdown.critical ? 100 : Math.max(0, Math.min(99, scoreBreakdown.riskTotal + scoreBreakdown.appliedTrustOffset));
  let verdict;
  if (scoreBreakdown.critical || score >= thresholds.high) verdict = "high";
  else if (score >= thresholds.review) verdict = "review";
  else verdict = "no-lure-signals";
  return { verdict, score, scoreBreakdown, risk, trust, coverage, apiCalls: 0 };
}
var EXIT_CODES = {
  "no-lure-signals": 0,
  error: 1,
  "not-found": 1,
  review: 2,
  high: 3,
  "known-malicious": 3,
  incomplete: 4
};
var VERDICT_RANK = {
  "known-malicious": 6,
  high: 5,
  review: 4,
  incomplete: 3,
  error: 2,
  "not-found": 1,
  "no-lure-signals": 0
};

// src/config.ts
import { existsSync, readFileSync, realpathSync, statSync } from "fs";
import { homedir as homedir2 } from "os";
import { dirname, isAbsolute, join as join2, resolve, sep } from "path";
var ConfigError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
};
var NON_DISABLEABLE_RULES = /* @__PURE__ */ new Set(["KNOWN_MALICIOUS", "IOC_KNOWN_MALICIOUS"]);
var OWNER_RE2 = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
var NPM_SCOPE_RE = /^@[a-z0-9][\w.~-]*$/;
function defaultConfig() {
  return {
    allow: {
      targets: /* @__PURE__ */ new Set(),
      orgs: /* @__PURE__ */ new Set(),
      scopes: /* @__PURE__ */ new Set()
    },
    rules: {
      disabled: /* @__PURE__ */ new Set()
    },
    thresholds: {
      review: REVIEW_THRESHOLD,
      high: HIGH_THRESHOLD
    },
    skipCommon: {
      npm: /* @__PURE__ */ new Set(),
      pypi: /* @__PURE__ */ new Set()
    },
    hook: {
      highAction: "deny"
    },
    ioc: {
      entries: []
    },
    trustedRepoConfigs: [],
    sources: {
      userConfigPath: null,
      repoConfigPath: null,
      repoConfigTrusted: false
    },
    warnings: []
  };
}
function isAllowPolicyEmpty(allow) {
  if (!allow) return true;
  return allow.targets.size === 0 && allow.orgs.size === 0 && allow.scopes.size === 0;
}
function defaultUserConfigPath(home = homedir2(), platform = process.platform, env = process.env) {
  if (platform === "win32") {
    const base2 = env.APPDATA?.trim() || join2(home, "AppData", "Roaming");
    return join2(base2, "lurecheck", "config.json");
  }
  const base = env.XDG_CONFIG_HOME?.trim() || join2(home, ".config");
  return join2(base, "lurecheck", "config.json");
}
function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}
function canonicalTargetKey(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = parseTarget(trimmed);
  if (!parsed) return null;
  return parsed.kind === "github" ? refKey(parsed.ref) : `${parsed.kind}:${parsed.name}`;
}
function normalizeScope(raw) {
  const trimmed = raw.trim().toLowerCase().replace(/\/\*$/, "").replace(/\/$/, "");
  return NPM_SCOPE_RE.test(trimmed) ? trimmed : null;
}
function normalizeOrg(raw) {
  const trimmed = raw.trim().replace(/^@/, "");
  return OWNER_RE2.test(trimmed) ? trimmed.toLowerCase() : null;
}
function normalizeRuleId(raw) {
  return raw.trim().toUpperCase();
}
function readStringArray(value, field, sourceLabel) {
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
    throw new ConfigError(`${sourceLabel}: "${field}" must be an array of strings.`);
  }
  return value.map((v) => v.trim()).filter(Boolean);
}
function parseThresholdValue(value, field, min, max, sourceLabel) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ConfigError(`${sourceLabel}: "${field}" must be a finite number.`);
  }
  if (value < min || value > max) {
    throw new ConfigError(`${sourceLabel}: "${field}" must be between ${min} and ${max} (got ${value}).`);
  }
  return value;
}
function parseConfigObject(raw, sourceLabel) {
  if (!isPlainObject(raw)) {
    throw new ConfigError(`${sourceLabel}: expected a JSON object at the top level.`);
  }
  const layer = {};
  if (raw.allow !== void 0) {
    if (!isPlainObject(raw.allow)) {
      throw new ConfigError(`${sourceLabel}: "allow" must be an object.`);
    }
    if (raw.allow.targets !== void 0) {
      const items = readStringArray(raw.allow.targets, "allow.targets", sourceLabel);
      const normalized = [];
      for (const item of items) {
        const key = canonicalTargetKey(item);
        if (!key) {
          throw new ConfigError(`${sourceLabel}: invalid target "${item}" in "allow.targets".`);
        }
        normalized.push(key);
      }
      layer.allowTargets = normalized;
    }
    if (raw.allow.orgs !== void 0) {
      const items = readStringArray(raw.allow.orgs, "allow.orgs", sourceLabel);
      const normalized = [];
      for (const item of items) {
        const org = normalizeOrg(item);
        if (!org) {
          throw new ConfigError(`${sourceLabel}: invalid GitHub org "${item}" in "allow.orgs".`);
        }
        normalized.push(org);
      }
      layer.allowOrgs = normalized;
    }
    if (raw.allow.scopes !== void 0) {
      const items = readStringArray(raw.allow.scopes, "allow.scopes", sourceLabel);
      const normalized = [];
      for (const item of items) {
        const scope = normalizeScope(item);
        if (!scope) {
          throw new ConfigError(
            `${sourceLabel}: invalid npm scope "${item}" in "allow.scopes" (expected e.g. "@my-org/*").`
          );
        }
        normalized.push(scope);
      }
      layer.allowScopes = normalized;
    }
  }
  if (raw.rules !== void 0) {
    if (!isPlainObject(raw.rules)) {
      throw new ConfigError(`${sourceLabel}: "rules" must be an object.`);
    }
    if (raw.rules.disabled !== void 0) {
      const items = readStringArray(raw.rules.disabled, "rules.disabled", sourceLabel);
      const normalized = [];
      for (const item of items) {
        const id = normalizeRuleId(item);
        if (NON_DISABLEABLE_RULES.has(id)) {
          throw new ConfigError(
            `${sourceLabel}: cannot disable "${item}" in "rules.disabled" \u2014 known-malicious IOC checks cannot be disabled.`
          );
        }
        normalized.push(id);
      }
      layer.disabledRules = normalized;
    }
  }
  if (raw.thresholds !== void 0) {
    if (!isPlainObject(raw.thresholds)) {
      throw new ConfigError(`${sourceLabel}: "thresholds" must be an object.`);
    }
    if (raw.thresholds.review !== void 0) {
      layer.thresholdReview = parseThresholdValue(raw.thresholds.review, "thresholds.review", 1, 99, sourceLabel);
    }
    if (raw.thresholds.high !== void 0) {
      layer.thresholdHigh = parseThresholdValue(raw.thresholds.high, "thresholds.high", 2, 100, sourceLabel);
    }
    if (layer.thresholdReview !== void 0 && layer.thresholdHigh !== void 0 && layer.thresholdReview >= layer.thresholdHigh) {
      throw new ConfigError(
        `${sourceLabel}: "thresholds.review" (${layer.thresholdReview}) must be less than "thresholds.high" (${layer.thresholdHigh}).`
      );
    }
  }
  if (raw.skipCommon !== void 0) {
    if (!isPlainObject(raw.skipCommon)) {
      throw new ConfigError(`${sourceLabel}: "skipCommon" must be an object.`);
    }
    if (raw.skipCommon.npm !== void 0) {
      layer.skipCommonNpm = readStringArray(raw.skipCommon.npm, "skipCommon.npm", sourceLabel).map(
        (s) => s.toLowerCase()
      );
    }
    if (raw.skipCommon.pypi !== void 0) {
      layer.skipCommonPypi = readStringArray(raw.skipCommon.pypi, "skipCommon.pypi", sourceLabel).map(
        (s) => normalizePypiName(s)
      );
    }
  }
  if (raw.hook !== void 0) {
    if (!isPlainObject(raw.hook)) {
      throw new ConfigError(`${sourceLabel}: "hook" must be an object.`);
    }
    if (raw.hook.highAction !== void 0) {
      if (raw.hook.highAction !== "deny" && raw.hook.highAction !== "ask") {
        throw new ConfigError(
          `${sourceLabel}: "hook.highAction" must be "deny" or "ask" (got ${JSON.stringify(raw.hook.highAction)}).`
        );
      }
      layer.hookHighAction = raw.hook.highAction;
    }
  }
  if (raw.ioc !== void 0) {
    if (!isPlainObject(raw.ioc)) {
      throw new ConfigError(`${sourceLabel}: "ioc" must be an object.`);
    }
    if (raw.ioc.entries !== void 0) {
      layer.iocEntries = readStringArray(raw.ioc.entries, "ioc.entries", sourceLabel);
    }
  }
  if (raw.trustedRepoConfigs !== void 0) {
    layer.trustedRepoConfigs = readStringArray(raw.trustedRepoConfigs, "trustedRepoConfigs", sourceLabel);
  }
  return layer;
}
function readJsonFile(filePath) {
  let text;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (err) {
    const code = err?.code;
    throw new ConfigError(`Could not read config file "${filePath}"${code ? ` (${code})` : ""}.`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ConfigError(`Malformed JSON in config file "${filePath}": ${msg}`);
  }
}
function safeRealpath(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}
function isWithinBoundary(candidateRealPath, rootRealPath) {
  if (candidateRealPath === rootRealPath) return true;
  const prefix = rootRealPath.endsWith(sep) ? rootRealPath : `${rootRealPath}${sep}`;
  return candidateRealPath.startsWith(prefix);
}
function findGitRoot(startDir) {
  let dir = resolve(startDir);
  while (true) {
    if (existsSync(join2(dir, ".git"))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
function discoverRepoConfig(cwd, warnings) {
  const startDir = resolve(cwd);
  if (!existsSync(startDir)) return null;
  const gitRoot = findGitRoot(startDir);
  const boundaryRoot = gitRoot ?? startDir;
  const realBoundaryRoot = safeRealpath(boundaryRoot);
  let dir = startDir;
  while (true) {
    const candidate = join2(dir, ".lurecheck.json");
    if (existsSync(candidate)) {
      let st;
      try {
        st = statSync(candidate);
      } catch {
        st = null;
      }
      if (st?.isFile()) {
        const realCandidate = safeRealpath(candidate);
        if (!isWithinBoundary(realCandidate, realBoundaryRoot)) {
          warnings.push(
            `[lurecheck] Ignoring repository config "${candidate}": symlink resolves outside repository root "${realBoundaryRoot}".`
          );
          return null;
        }
        return {
          configPath: candidate,
          realConfigPath: realCandidate,
          repoRoot: boundaryRoot,
          realRepoRoot: realBoundaryRoot
        };
      }
    }
    if (safeRealpath(dir) === realBoundaryRoot) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
function resolveGitConfigPath(repoRoot) {
  const dotGit = join2(repoRoot, ".git");
  let st;
  try {
    st = statSync(dotGit);
  } catch {
    return null;
  }
  if (st.isDirectory()) {
    const cfg = join2(dotGit, "config");
    return existsSync(cfg) ? cfg : null;
  }
  if (st.isFile()) {
    try {
      const content = readFileSync(dotGit, "utf8");
      const m = content.match(/^gitdir:\s*(.+)$/im);
      if (!m?.[1]) return null;
      const gitDir = resolve(repoRoot, m[1].trim());
      const commondirPath = join2(gitDir, "commondir");
      if (existsSync(commondirPath)) {
        const commonRel = readFileSync(commondirPath, "utf8").trim();
        if (commonRel) {
          const commonCfg = join2(resolve(gitDir, commonRel), "config");
          if (existsSync(commonCfg)) return commonCfg;
        }
      }
      const cfg = join2(gitDir, "config");
      return existsSync(cfg) ? cfg : null;
    } catch {
      return null;
    }
  }
  return null;
}
function normalizeRemoteUrl(raw) {
  return raw.trim().toLowerCase().replace(/\/+$/, "").replace(/\.git$/, "");
}
function readRepoRemotes(repoRoot) {
  const urls = /* @__PURE__ */ new Set();
  const githubRefs = /* @__PURE__ */ new Set();
  const gitConfigPath = resolveGitConfigPath(repoRoot);
  if (!gitConfigPath) return { urls, githubRefs };
  let text;
  try {
    text = readFileSync(gitConfigPath, "utf8");
  } catch {
    return { urls, githubRefs };
  }
  let inRemote = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      inRemote = /^\[remote\s+"[^"]+"\]$/i.test(line);
      continue;
    }
    if (!inRemote) continue;
    const m = line.match(/^url\s*=\s*(.+)$/i);
    if (!m?.[1]) continue;
    const url = m[1].trim();
    if (!url) continue;
    urls.add(normalizeRemoteUrl(url));
    const ref = githubRefFromString(url);
    if (ref) githubRefs.add(refKey(ref));
  }
  return { urls, githubRefs };
}
function expandHomePath(p, homeDir) {
  if (p === "~") return homeDir;
  if (p.startsWith("~/") || p.startsWith("~\\")) return join2(homeDir, p.slice(2));
  return p;
}
function isRepoTrusted(discovered, trustedEntries, homeDir) {
  if (trustedEntries.length === 0) return false;
  const remotes = readRepoRemotes(discovered.repoRoot);
  for (const rawEntry of trustedEntries) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const ref = githubRefFromString(entry) ?? githubShortRefFromString(entry);
    if (ref && remotes.githubRefs.has(refKey(ref))) return true;
    if (remotes.urls.has(normalizeRemoteUrl(entry))) return true;
    const expanded = expandHomePath(entry, homeDir);
    if (isAbsolute(expanded) || entry.startsWith(".") || entry.startsWith("~")) {
      const realEntry = safeRealpath(expanded);
      if (realEntry === discovered.realRepoRoot || realEntry === discovered.realConfigPath) {
        return true;
      }
    }
  }
  return false;
}
function applyUserLayer(config, layer, sourceLabel) {
  if (layer.allowTargets) {
    for (const t of layer.allowTargets) config.allow.targets.add(t);
  }
  if (layer.allowOrgs) {
    for (const o of layer.allowOrgs) config.allow.orgs.add(o);
  }
  if (layer.allowScopes) {
    for (const s of layer.allowScopes) config.allow.scopes.add(s);
  }
  if (layer.disabledRules) {
    for (const r of layer.disabledRules) config.rules.disabled.add(r);
  }
  const nextReview = layer.thresholdReview ?? config.thresholds.review;
  const nextHigh = layer.thresholdHigh ?? config.thresholds.high;
  if (nextReview >= nextHigh) {
    throw new ConfigError(
      `${sourceLabel}: effective "thresholds.review" (${nextReview}) must be less than "thresholds.high" (${nextHigh}).`
    );
  }
  config.thresholds.review = nextReview;
  config.thresholds.high = nextHigh;
  if (layer.skipCommonNpm) {
    for (const p of layer.skipCommonNpm) config.skipCommon.npm.add(p);
  }
  if (layer.skipCommonPypi) {
    for (const p of layer.skipCommonPypi) config.skipCommon.pypi.add(p);
  }
  if (layer.hookHighAction) {
    config.hook.highAction = layer.hookHighAction;
  }
  if (layer.iocEntries) {
    config.ioc.entries.push(...layer.iocEntries);
  }
  if (layer.trustedRepoConfigs) {
    config.trustedRepoConfigs.push(...layer.trustedRepoConfigs);
  }
}
function applyRepoLayer(config, layer, repoConfigPath, trusted, strict) {
  if (trusted) {
    if (layer.allowTargets) {
      for (const t of layer.allowTargets) config.allow.targets.add(t);
    }
    if (layer.allowOrgs) {
      for (const o of layer.allowOrgs) config.allow.orgs.add(o);
    }
    if (layer.allowScopes) {
      for (const s of layer.allowScopes) config.allow.scopes.add(s);
    }
    if (layer.disabledRules) {
      for (const r of layer.disabledRules) config.rules.disabled.add(r);
    }
    const nextReview = layer.thresholdReview ?? config.thresholds.review;
    const nextHigh = layer.thresholdHigh ?? config.thresholds.high;
    if (nextReview >= nextHigh) {
      throw new ConfigError(
        `${repoConfigPath}: effective "thresholds.review" (${nextReview}) must be less than "thresholds.high" (${nextHigh}).`
      );
    }
    config.thresholds.review = nextReview;
    config.thresholds.high = nextHigh;
    if (layer.skipCommonNpm) {
      for (const p of layer.skipCommonNpm) config.skipCommon.npm.add(p);
    }
    if (layer.skipCommonPypi) {
      for (const p of layer.skipCommonPypi) config.skipCommon.pypi.add(p);
    }
    if (layer.hookHighAction) {
      config.hook.highAction = layer.hookHighAction;
    }
    if (layer.iocEntries) {
      config.ioc.entries.push(...layer.iocEntries);
    }
    if (layer.trustedRepoConfigs && layer.trustedRepoConfigs.length > 0) {
      config.warnings.push(
        `[lurecheck] Ignoring "trustedRepoConfigs" in repository config "${repoConfigPath}" (only allowed in user config).`
      );
    }
    return;
  }
  const ignoredFields = [];
  if (layer.allowTargets && layer.allowTargets.length > 0) ignoredFields.push("allow.targets");
  if (layer.allowOrgs && layer.allowOrgs.length > 0) ignoredFields.push("allow.orgs");
  if (layer.allowScopes && layer.allowScopes.length > 0) ignoredFields.push("allow.scopes");
  if (layer.disabledRules && layer.disabledRules.length > 0) ignoredFields.push("rules.disabled");
  if (layer.skipCommonNpm && layer.skipCommonNpm.length > 0) ignoredFields.push("skipCommon.npm");
  if (layer.skipCommonPypi && layer.skipCommonPypi.length > 0) ignoredFields.push("skipCommon.pypi");
  if (layer.trustedRepoConfigs && layer.trustedRepoConfigs.length > 0) ignoredFields.push("trustedRepoConfigs");
  let candidateReview = config.thresholds.review;
  let candidateHigh = config.thresholds.high;
  if (layer.thresholdReview !== void 0) {
    if (layer.thresholdReview < config.thresholds.review) {
      candidateReview = layer.thresholdReview;
    } else if (layer.thresholdReview > config.thresholds.review) {
      ignoredFields.push("thresholds.review");
    }
  }
  if (layer.thresholdHigh !== void 0) {
    if (layer.thresholdHigh < config.thresholds.high) {
      candidateHigh = layer.thresholdHigh;
    } else if (layer.thresholdHigh > config.thresholds.high) {
      ignoredFields.push("thresholds.high");
    }
  }
  if (candidateReview >= candidateHigh) {
    const msg = `${repoConfigPath}: tightened thresholds would produce thresholds.review (${candidateReview}) >= thresholds.high (${candidateHigh}).`;
    if (strict) throw new ConfigError(msg);
    config.warnings.push(`[lurecheck] ${msg} Keeping existing thresholds.`);
  } else {
    config.thresholds.review = candidateReview;
    config.thresholds.high = candidateHigh;
  }
  if (layer.hookHighAction === "deny") {
    config.hook.highAction = "deny";
  } else if (layer.hookHighAction === "ask") {
    if (config.hook.highAction !== "ask") {
      ignoredFields.push("hook.highAction");
    }
  }
  if (layer.iocEntries && layer.iocEntries.length > 0) {
    config.ioc.entries.push(...layer.iocEntries);
  }
  if (ignoredFields.length > 0) {
    config.warnings.push(
      `[lurecheck] Ignoring untrusted repository config fields in "${repoConfigPath}": ${ignoredFields.join(", ")}. Add this repository to "trustedRepoConfigs" in your user config to enable them.`
    );
  }
}
function loadConfig(opts = {}) {
  const cwd = opts.cwd ?? process.cwd();
  const home = opts.homeDir ?? homedir2();
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const strict = opts.strict ?? true;
  const config = defaultConfig();
  const explicitPath = opts.configPath?.trim() || env.LURECHECK_CONFIG?.trim() || null;
  const userPath = explicitPath ? resolve(cwd, explicitPath) : defaultUserConfigPath(home, platform, env);
  const userConfigRequired = explicitPath !== null;
  if (userConfigRequired || existsSync(userPath)) {
    try {
      const raw = readJsonFile(userPath);
      const layer = parseConfigObject(raw, userPath);
      applyUserLayer(config, layer, userPath);
      config.sources.userConfigPath = userPath;
    } catch (err) {
      if (strict) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      config.warnings.push(`[lurecheck] ${msg} Falling back to built-in defaults.`);
    }
  }
  if (!opts.noRepoConfig) {
    const discovered = discoverRepoConfig(cwd, config.warnings);
    if (discovered) {
      const trusted = isRepoTrusted(discovered, config.trustedRepoConfigs, home);
      config.sources.repoConfigPath = discovered.configPath;
      config.sources.repoConfigTrusted = trusted;
      try {
        const raw = readJsonFile(discovered.configPath);
        const layer = parseConfigObject(raw, discovered.configPath);
        applyRepoLayer(config, layer, discovered.configPath, trusted, strict);
      } catch (err) {
        if (strict) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        config.warnings.push(`[lurecheck] ${msg} Ignoring repository config.`);
      }
    }
  }
  if (opts.ignoreRules && opts.ignoreRules.length > 0) {
    for (const rawRule of opts.ignoreRules) {
      const id = normalizeRuleId(rawRule);
      if (!id) continue;
      if (NON_DISABLEABLE_RULES.has(id)) {
        const msg = `Cannot ignore rule "${rawRule}": known-malicious IOC checks cannot be disabled.`;
        if (strict) throw new ConfigError(msg);
        config.warnings.push(`[lurecheck] ${msg}`);
        continue;
      }
      config.rules.disabled.add(id);
    }
  }
  return config;
}
function mergeAllowPolicy(base, extraTargets) {
  return {
    targets: /* @__PURE__ */ new Set([...base?.targets ?? [], ...extraTargets]),
    orgs: new Set(base?.orgs ?? []),
    scopes: new Set(base?.scopes ?? [])
  };
}
function repoOwnerOf(repo) {
  const slash = repo.indexOf("/");
  return (slash === -1 ? repo : repo.slice(0, slash)).toLowerCase();
}
function npmScopeOf(pkg) {
  if (!pkg.startsWith("@")) return null;
  const slash = pkg.indexOf("/");
  return slash === -1 ? null : pkg.slice(0, slash).toLowerCase();
}
function isUnprovenPackage(r, mismatchRuleId) {
  return r.evidence.some((e) => e.ruleId === mismatchRuleId) || ["readme", "tree"].some((part) => r.coverage.missing.includes(part));
}
function matchAllowPolicy(r, allow) {
  if (!allow || isAllowPolicyEmpty(allow)) return null;
  if (r.verdict === "known-malicious") return null;
  if (r.npmPackage) {
    const pkgKey = `npm:${r.npmPackage.toLowerCase()}`;
    if (allow.targets.has(pkgKey)) {
      return { kind: "target", value: pkgKey, display: pkgKey };
    }
    const scope = npmScopeOf(r.npmPackage);
    if (scope && allow.scopes.has(scope)) {
      return { kind: "scope", value: scope, display: `${scope}/*` };
    }
    if (r.repo !== null && !isUnprovenPackage(r, "NPM_REPOSITORY_MISMATCH")) {
      const repoKey = r.repo.toLowerCase();
      if (allow.targets.has(repoKey)) {
        return { kind: "target", value: repoKey, display: repoKey };
      }
      const owner = repoOwnerOf(r.repo);
      if (allow.orgs.has(owner)) {
        return { kind: "org", value: owner, display: `org:${owner}` };
      }
    }
    return null;
  }
  if (r.pypiPackage) {
    const pkgKey = `pypi:${normalizePypiName(r.pypiPackage)}`;
    if (allow.targets.has(pkgKey)) {
      return { kind: "target", value: pkgKey, display: pkgKey };
    }
    if (r.repo !== null && !isUnprovenPackage(r, "PYPI_REPOSITORY_MISMATCH")) {
      const repoKey = r.repo.toLowerCase();
      if (allow.targets.has(repoKey)) {
        return { kind: "target", value: repoKey, display: repoKey };
      }
      const owner = repoOwnerOf(r.repo);
      if (allow.orgs.has(owner)) {
        return { kind: "org", value: owner, display: `org:${owner}` };
      }
    }
    return null;
  }
  if (r.repo) {
    const repoKey = r.repo.toLowerCase();
    if (allow.targets.has(repoKey)) {
      return { kind: "target", value: repoKey, display: repoKey };
    }
    const owner = repoOwnerOf(r.repo);
    if (allow.orgs.has(owner)) {
      return { kind: "org", value: owner, display: `org:${owner}` };
    }
  }
  const asked = parseTarget(r.target);
  if (asked?.kind === "github") {
    const askedKey = refKey(asked.ref);
    if (allow.targets.has(askedKey)) {
      return { kind: "target", value: askedKey, display: askedKey };
    }
    const askedOwner = asked.ref.owner.toLowerCase();
    if (allow.orgs.has(askedOwner)) {
      return { kind: "org", value: askedOwner, display: `org:${askedOwner}` };
    }
  }
  return null;
}
function checkerOptionsFromConfig(config) {
  return {
    ...!isAllowPolicyEmpty(config.allow) ? { allow: config.allow } : {},
    ...config.rules.disabled.size > 0 ? { disabledRules: config.rules.disabled } : {},
    thresholds: { ...config.thresholds },
    ...config.ioc.entries.length > 0 ? { extraIocEntries: [...config.ioc.entries] } : {}
  };
}

// src/github/client.ts
import { execFile, execFileSync } from "child_process";
var API = "https://api.github.com";
var API_TTL_MS = 15 * 60 * 1e3;
var TOKEN_ENV_KEYS = ["LURECHECK_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"];
var GH_TOKEN_TIMEOUT_MS = 1500;
var DEFAULT_TOKEN_RETRY_MS = 60 * 1e3;
var DEFAULT_RATE_LIMIT_FALLBACK_MS = 60 * 1e3;
var SEARCH_RESET_MAX_WAIT_MS = 7e4;
var SEARCH_RESET_BUFFER_MS = 1500;
function discoverEnvToken(env = process.env) {
  for (const key of TOKEN_ENV_KEYS) {
    const v = env[key]?.trim();
    if (v) return { token: v, skipGh: true };
  }
  return { token: null, skipGh: env.LURECHECK_NO_GH === "1" };
}
function discoverToken(env = process.env) {
  const { token, skipGh } = discoverEnvToken(env);
  if (token || skipGh) return token;
  try {
    const out = execFileSync("gh", ["auth", "token"], {
      timeout: GH_TOKEN_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"]
    }).toString().trim();
    return out || null;
  } catch {
    return null;
  }
}
function startTokenDiscovery(env = process.env) {
  const { token, skipGh } = discoverEnvToken(env);
  if (token || skipGh) return { promise: Promise.resolve(token), child: null };
  let child = null;
  let settled = false;
  const promise = new Promise((resolve2) => {
    try {
      child = execFile(
        "gh",
        ["auth", "token"],
        { timeout: GH_TOKEN_TIMEOUT_MS, encoding: "utf8", windowsHide: true },
        (err, stdout) => {
          settled = true;
          if (err) {
            resolve2(null);
            return;
          }
          const trimmed = String(stdout ?? "").trim();
          resolve2(trimmed || null);
        }
      );
    } catch {
      settled = true;
      resolve2(null);
    }
  });
  return { promise, child: settled ? null : child };
}
function resourceFor(path) {
  return /^(https:\/\/api\.github\.com)?\/search\//.test(path) ? "search" : "core";
}
var sleep = (ms, signal) => new Promise((resolve2, reject) => {
  if (signal?.aborted) {
    reject(signal.reason ?? new Error("Aborted"));
    return;
  }
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", onAbort);
    resolve2();
  }, ms);
  const onAbort = () => {
    clearTimeout(timer);
    reject(signal?.reason ?? new Error("Aborted"));
  };
  signal?.addEventListener("abort", onAbort, { once: true });
});
var GitHubClient = class _GitHubClient {
  http;
  budget;
  calls = 0;
  stale = false;
  staleFetchedAt = null;
  signal;
  waitOnSearchLimit;
  state;
  constructor(opts = {}, shared) {
    this.http = shared?.http ?? new Http(opts);
    this.budget = opts.budget ?? 14;
    this.waitOnSearchLimit = opts.waitOnSearchLimit ?? false;
    if (shared) {
      this.state = shared.state;
    } else {
      let token = null;
      let tokenResolved = false;
      let canProbeGh = false;
      if (opts.token !== void 0) {
        token = opts.token;
        tokenResolved = true;
      } else {
        const env = discoverEnvToken();
        token = env.token;
        tokenResolved = env.token !== null || env.skipGh;
        canProbeGh = !tokenResolved;
      }
      this.state = {
        limited: /* @__PURE__ */ new Set(),
        remainingBy: {},
        resetBy: {},
        token,
        tokenResolved,
        tokenPromise: null,
        tokenProcess: null,
        tokenInvalid: false,
        invalidToken: null,
        tokenCheckedAt: 0,
        canProbeGh,
        tokenRetryMs: opts.tokenRetryMs ?? DEFAULT_TOKEN_RETRY_MS,
        rateLimitFallbackMs: opts.rateLimitFallbackMs ?? DEFAULT_RATE_LIMIT_FALLBACK_MS
      };
    }
    this.signal = shared?.signal;
  }
  /** Creates a per-check view with its own call counter and budget, sharing cache, token and rate-limit state. */
  forCheck(budget = this.budget, signal) {
    return new _GitHubClient(
      { budget, waitOnSearchLimit: this.waitOnSearchLimit },
      { http: this.http, state: this.state, signal: signal ?? this.signal }
    );
  }
  /** Cached GitHub token, or null if none is configured or async discovery has not completed yet. */
  get token() {
    return this.state.token;
  }
  /** True once the main (core) quota is used up. */
  get rateLimited() {
    return this.state.limited.has("core");
  }
  /** Remaining main (core) quota, as last reported by GitHub. */
  get remaining() {
    return this.state.remainingBy.core ?? null;
  }
  /** True once the search quota is used up. */
  get searchRateLimited() {
    return this.state.limited.has("search");
  }
  /** Remaining search quota, as last reported by GitHub. */
  get searchRemaining() {
    return this.state.remainingBy.search ?? null;
  }
  /** True when the client is configured to wait for search quota resets (batch runs). */
  get isWaitOnSearchLimit() {
    return this.waitOnSearchLimit;
  }
  /** True once the configured GitHub token was rejected with HTTP 401. */
  get tokenInvalid() {
    return this.state.tokenInvalid;
  }
  /** True when requests currently carry a valid GitHub token. */
  get hasActiveToken() {
    return !this.state.tokenInvalid && this.state.token !== null;
  }
  /** Forgets known limits after a reset (batch runs or fresh auth). */
  resetLimits() {
    this.state.limited.clear();
    this.state.remainingBy = {};
    this.state.resetBy = {};
  }
  /** When the core quota resets (ms since epoch), if known. */
  get coreResetAt() {
    return this.state.resetBy.core ? this.state.resetBy.core * 1e3 : null;
  }
  /** Starts async gh CLI token discovery in the background so it can overlap with registry lookups. */
  prefetchToken() {
    void this.activeToken();
  }
  /** Cancels any in-flight gh token discovery subprocess so a one-shot process can exit. */
  dispose() {
    const child = this.state.tokenProcess;
    this.state.tokenProcess = null;
    try {
      child?.kill?.();
    } catch {
    }
  }
  async activeToken() {
    if (this.http.fixtureDir !== null) return null;
    if (this.state.tokenPromise) {
      await this.state.tokenPromise;
      return this.state.tokenInvalid ? null : this.state.token;
    }
    if (this.state.tokenResolved && !this.state.tokenInvalid && this.state.token !== null) {
      return this.state.token;
    }
    if (!this.state.canProbeGh) {
      return this.state.tokenInvalid ? null : this.state.token;
    }
    const needsInitialProbe = !this.state.tokenResolved;
    const cooldownElapsed = Date.now() - this.state.tokenCheckedAt >= this.state.tokenRetryMs;
    if (!needsInitialProbe && !cooldownElapsed) {
      return null;
    }
    const { promise, child } = startTokenDiscovery();
    this.state.tokenProcess = child;
    this.state.tokenPromise = promise.then((tok) => {
      this.state.tokenResolved = true;
      this.state.tokenCheckedAt = Date.now();
      if (tok && tok !== this.state.invalidToken) {
        const changed = this.state.token !== tok || this.state.tokenInvalid;
        this.state.token = tok;
        this.state.tokenInvalid = false;
        this.state.invalidToken = null;
        if (changed) this.resetLimits();
      } else if (!this.state.tokenInvalid) {
        this.state.token = null;
      }
      this.state.tokenPromise = null;
      this.state.tokenProcess = null;
      return this.state.tokenInvalid ? null : this.state.token;
    });
    await this.state.tokenPromise;
    return this.state.tokenInvalid ? null : this.state.token;
  }
  recordStale(fetchedAt) {
    this.stale = true;
    if (fetchedAt !== void 0 && (this.staleFetchedAt === null || fetchedAt < this.staleFetchedAt)) {
      this.staleFetchedAt = fetchedAt;
    }
  }
  recordResponseHeaders(response, pool, countCall) {
    if (countCall) this.calls++;
    const reported = response.headers["x-ratelimit-resource"];
    const resource = reported === "core" || reported === "search" ? reported : pool;
    const rem = response.headers["x-ratelimit-remaining"];
    if (rem !== void 0) this.state.remainingBy[resource] = Number(rem);
    const reset = response.headers["x-ratelimit-reset"];
    let hasResetHeader = false;
    if (reset !== void 0) {
      const parsed = Number(reset);
      if (Number.isFinite(parsed) && parsed > 0) {
        this.state.resetBy[resource] = parsed;
        hasResetHeader = true;
      }
    }
    const retryAfter = response.headers["retry-after"];
    if (retryAfter !== void 0) {
      const secs = Number(retryAfter);
      if (Number.isFinite(secs) && secs > 0) {
        const until = Math.ceil(Date.now() / 1e3) + secs;
        if (!hasResetHeader || !this.state.resetBy[resource] || until > this.state.resetBy[resource]) {
          this.state.resetBy[resource] = until;
        }
        hasResetHeader = true;
      }
    }
    if (isRateLimitResponse(response)) {
      this.state.limited.add(resource);
      if (!hasResetHeader) {
        this.state.resetBy[resource] = Math.max(1, Math.ceil((Date.now() + this.state.rateLimitFallbackMs) / 1e3));
      }
    }
    return resource;
  }
  async waitForSearchReset(resource, allowRetry) {
    if (resource !== "search" || !this.waitOnSearchLimit || !allowRetry) return false;
    const resetMs = (this.state.resetBy[resource] ?? 0) * 1e3 - Date.now();
    if (resetMs <= 0 || resetMs >= SEARCH_RESET_MAX_WAIT_MS) return false;
    await sleep(resetMs + SEARCH_RESET_BUFFER_MS, this.signal);
    this.state.limited.delete(resource);
    return true;
  }
  headers(accept, token) {
    const h = {
      Accept: accept,
      "X-GitHub-Api-Version": "2022-11-28"
    };
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }
  /**
   * GET an api.github.com path. Checks fresh disk cache before quota/budget gates.
   * Returns null on 404/409. Throws RateLimitError, BudgetError, or HttpStatusError on 401/403/451/5xx.
   */
  async get(path, accept = "application/vnd.github+json", allowRetry = true, maxBodyBytes) {
    return this.getRequest(path, accept, allowRetry, maxBodyBytes, true);
  }
  async getRequest(path, accept, allowRetry, maxBodyBytes, useAuth) {
    const pool = resourceFor(path);
    const url = path.startsWith("http") ? path : `${API}${path}`;
    const token = useAuth ? await this.activeToken() : null;
    const { response, fromNetwork, stale, fetchedAt } = await this.http.get(
      url,
      this.headers(accept, token),
      API_TTL_MS,
      this.signal,
      {
        ...maxBodyBytes !== void 0 ? { maxBodyBytes } : {},
        beforeNetwork: async () => {
          if (this.state.limited.has(pool)) {
            if (!await this.waitForSearchReset(pool, allowRetry)) {
              const resetMs = (this.state.resetBy[pool] ?? 0) * 1e3 - Date.now();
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
        }
      }
    );
    if (stale) this.recordStale(fetchedAt);
    let resource = pool;
    if (fromNetwork) {
      resource = this.recordResponseHeaders(response, pool, true);
    }
    if (response.status === 401) {
      if (token && allowRetry) {
        if (this.state.token === token) {
          this.state.tokenInvalid = true;
          this.state.invalidToken = token;
          this.state.tokenCheckedAt = Date.now();
        }
        return this.getRequest(path, accept, false, maxBodyBytes, false);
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
  async json(path, accept) {
    const res = await this.get(path, accept);
    if (!res) return null;
    return JSON.parse(res.body);
  }
  async text(path, accept, maxBodyBytes) {
    const res = await this.get(path, accept, true, maxBodyBytes);
    return res ? res.body : null;
  }
};

// src/sources/ioc.ts
import { readFileSync as readFileSync2 } from "fs";
var IOC_SOURCES = [
  {
    id: "island-agentbaiting-2026-07",
    url: "https://raw.githubusercontent.com/island-io/island-security-research-artifacts/main/agentbaiting/malicious-repositories-and-zip-hashes-2026-07.csv",
    attribution: "Island Security Research, AgentBaiting / FakeGit (July 2026)"
  }
];
var IOC_TTL_MS = 24 * 60 * 60 * 1e3;
var LOCAL_SOURCE = "local";
var IocStore = class _IocStore {
  entries = /* @__PURE__ */ new Map();
  loaded = [];
  stale = [];
  failed = [];
  staleFetchedAt = null;
  /** Builds a store from known `owner/repo` strings (tests, local lists). */
  static fromList(list, sourceId = "local") {
    const store = new _IocStore();
    store.addLines(list.join("\n"), sourceId);
    store.loaded.push(sourceId);
    return store;
  }
  /** Returns true if any of the given public IOC sources now has a fresh 200 entry on disk. */
  static async hasFreshDiskCache(http, sourceIds, sources = IOC_SOURCES) {
    if (!http.cacheDir || sourceIds.length === 0) return false;
    const targets = sources.filter((s) => sourceIds.includes(s.id));
    if (targets.length === 0) return false;
    const now = Date.now();
    const checks = await Promise.all(
      targets.map(async (src) => {
        const fetchedAt = await http.diskCacheFetchedAt(src.url, { Accept: "text/plain" });
        return fetchedAt !== null && now - fetchedAt < IOC_TTL_MS;
      })
    );
    return checks.some(Boolean);
  }
  /** Loads every public source (cached for 24h, with stale-if-error fallback) plus an optional local file and config entries. */
  static async load(http, opts = {}) {
    const store = new _IocStore();
    const sources = opts.sources ?? IOC_SOURCES;
    await Promise.all(
      sources.map(async (src) => {
        try {
          const { response, stale, fetchedAt } = await http.get(
            src.url,
            { Accept: "text/plain" },
            IOC_TTL_MS,
            opts.signal,
            { staleIfError: true }
          );
          if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
          store.addLines(response.body, src.attribution);
          if (stale) {
            store.stale.push(src.id);
            if (fetchedAt !== void 0 && (store.staleFetchedAt === null || fetchedAt < store.staleFetchedAt)) {
              store.staleFetchedAt = fetchedAt;
            }
          } else {
            store.loaded.push(src.id);
          }
        } catch {
          store.failed.push(src.id);
        }
      })
    );
    const local = opts.localFile ?? process.env.LURECHECK_IOC_FILE;
    if (local) {
      try {
        store.addLines(readFileSync2(local, "utf8"), `local list (${local})`);
        store.loaded.push(LOCAL_SOURCE);
      } catch {
        store.failed.push(LOCAL_SOURCE);
      }
    }
    if (opts.extraEntries && opts.extraEntries.length > 0) {
      store.addEntries(opts.extraEntries, "config");
    }
    return store;
  }
  /** Adds inline `owner/repo` or GitHub URL entries (e.g. from config `ioc.entries`). */
  addEntries(entries, sourceId = "config") {
    if (entries.length === 0) return;
    this.addLines(entries.join("\n"), sourceId);
    if (!this.loaded.includes(sourceId)) this.loaded.push(sourceId);
  }
  /**
   * Accepts CSV or plain text: any line containing a GitHub URL or `owner/repo` is an entry.
   * Hand-written lists carry paths and notes (`owner/repo/`, `owner/repo # why`), so the shorthand is read
   * leniently here: a line dropped for its format is a blocked repository let through.
   */
  addLines(text, source) {
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#") || /^["']?repository["']?\s*,/i.test(t)) continue;
      const first = (t.split(",")[0] ?? "").trim().replace(/^["']|["']$/g, "");
      if (!first) continue;
      const ref = githubRefFromString(first) ?? githubShortRefFromString(first) ?? githubRefFromString(`https://github.com/${first}`);
      if (ref) this.entries.set(refKey(ref), source);
    }
  }
  /** Public sources that could not be loaded, not even from an expired cache. */
  get missingPublic() {
    return this.failed.some((id) => id !== LOCAL_SOURCE);
  }
  /** True when a public source is missing or out of date, so a long-lived process should try again soon. */
  get needsRetry() {
    return this.missingPublic || this.stale.length > 0;
  }
  get size() {
    return this.entries.size;
  }
  lookup(ref) {
    const source = this.entries.get(refKey(ref));
    return source ? { source } : null;
  }
};

// src/readme.ts
var LURE_EXT = /\.(zip|rar|7z|exe|msi|scr|cmd|bat|com|vbs|lnk|hta|wsf)$/i;
var OTHER_BINARY_EXT = /\.(dmg|pkg|apk|iso|jar|appimage|deb|rpm|tar\.gz|tgz|xz)$/i;
var IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico)$/i;
var IMAGE_HOSTS = /(^|\.)(img\.shields\.io|shields\.io|badgen\.net|user-images\.githubusercontent\.com|private-user-images\.githubusercontent\.com|camo\.githubusercontent\.com|forthebadge\.com|readme-typing-svg\.demolab\.com|skillicons\.dev)$/i;
var DIRECT_FILE_HOSTS = /(^|\.)(mediafire\.com|mega\.nz|gofile\.io|anonfiles\.com|pixeldrain\.com|workupload\.com|sendspace\.com)$/i;
var SHORTENER_HOSTS = /(^|\.)(bit\.ly|tinyurl\.com|cutt\.ly|t\.ly|is\.gd|rb\.gy|shorturl\.at|goo\.su|rebrand\.ly|clck\.ru)$/i;
var CLOUD_DRIVE_HOSTS = /(^|\.)(dropbox\.com|drive\.google\.com)$/i;
var NON_RESOURCE_FILEHOST_PATH = /^\/(index\.html?|home|about|pricing|plans?|pro|business|enterprise|features?|login|signin|sign-in|signup|sign-up|register|account|help|support|docs?|developers?|api|blog|news|press|careers?|contact|privacy|terms|legal|security|status|start|sync|desktop|mobile|apps?)(\/|$)/i;
var DRIVE_NON_RESOURCE_PATH = /^\/drive(?:\/u\/\d+)?(?:\/my-drive)?\/?$/i;
var MEGA_NON_RESOURCE_PATH = /^\/download\/?$/i;
var URL_RE = /https?:\/\/[^\s)"'<>\]]+/g;
var REL_REF_DEF_RE = /^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*<?([^\s>"']+)>?/gm;
function trimTrailing(s, chars) {
  let end = s.length;
  while (end > 0 && chars.includes(s[end - 1])) end--;
  return s.slice(0, end);
}
var URL_TRAILING_PUNCTUATION = ".,;:!?*_`";
function forwardFinder(s, re) {
  let at = -1;
  return (from) => {
    if (at < from) {
      re.lastIndex = from;
      at = re.exec(s)?.index ?? s.length;
    }
    return at;
  };
}
var CODE_STRING_PREFIX = /[^$\w.-](?!(?:href|src)\b)[A-Za-z_]\w*[ \t]+=[ \t]+["']$/i;
function markdownLinks(markdown) {
  const out = [];
  const hrefStop = forwardFinder(markdown, /[)\s"']/g);
  const afterLeading = forwardFinder(markdown, /\S/g);
  const afterHref = forwardFinder(markdown, /\S/g);
  const titleStop = forwardFinder(markdown, /["'\n]/g);
  const afterTitle = forwardFinder(markdown, /\S/g);
  const bracket = /[[\]\n]/g;
  let open = [];
  for (let m = bracket.exec(markdown); m; m = bracket.exec(markdown)) {
    if (m[0] === "\n") open = [];
    if (m[0] === "[") open.push(m.index);
    if (m[0] !== "]") continue;
    const start = open.pop();
    if (start === void 0 || markdown[start - 1] === "!" || markdown[m.index + 1] !== "(") continue;
    const hrefStart = afterLeading(m.index + 2);
    const hrefEnd = hrefStop(hrefStart);
    if (hrefEnd === hrefStart) continue;
    let end = afterHref(hrefEnd);
    if (end > hrefEnd && (markdown[end] === '"' || markdown[end] === "'")) {
      const quote = titleStop(end + 1);
      if (quote >= markdown.length || markdown[quote] === "\n") continue;
      end = afterTitle(quote + 1);
    }
    if (markdown[end] !== ")") continue;
    out.push({ start, end: end + 1, href: markdown.slice(hrefStart, hrefEnd) });
    bracket.lastIndex = end + 1;
  }
  return out;
}
function htmlLinks(markdown) {
  const out = [];
  const tag = /<a\b/gi;
  const attr = /\bhref(?=(\s*=\s*["']([^"'\s]+)["']))/gi;
  let m = attr.exec(markdown);
  for (let open = tag.exec(markdown); open; open = tag.exec(markdown)) {
    const gt = markdown.indexOf(">", open.index);
    const tagEnd = gt === -1 ? markdown.length : gt;
    let last = null;
    for (; m && m.index < tagEnd; m = attr.exec(markdown)) {
      if (m.index > open.index) last = { start: open.index, end: m.index + m[0].length + m[1].length, href: m[2] };
    }
    if (last) out.push(last);
    tag.lastIndex = last ? Math.max(last.end, open.index + 2) : tagEnd;
  }
  return out;
}
function hasFilehostResource(u, host, path, opts) {
  const trimmedPath = trimTrailing(path, "/");
  const hasPath = trimmedPath.length > 0;
  const hasQuery = u.search.length > 1;
  const hasPayloadHash = u.hash.length > 2 && /^#[!F]/i.test(u.hash);
  if (opts.requirePath && !hasPath) return false;
  if (!hasPath && !hasQuery && !hasPayloadHash) return false;
  if (opts.checkGenericPages && hasPath && NON_RESOURCE_FILEHOST_PATH.test(path) && !hasQuery && !hasPayloadHash)
    return false;
  if (!hasPayloadHash) {
    if (/(^|\.)drive\.google\.com$/i.test(host) && DRIVE_NON_RESOURCE_PATH.test(path)) return false;
    if (/(^|\.)mega\.nz$/i.test(host) && MEGA_NON_RESOURCE_PATH.test(path)) return false;
  }
  return true;
}
function repoPrefixes(ref, aliases = []) {
  const out = [];
  if (ref) out.push(`/${ref.owner}/${ref.repo}/`.toLowerCase());
  for (const a of aliases) {
    const p = `/${a.owner}/${a.repo}/`.toLowerCase();
    if (!out.includes(p)) out.push(p);
  }
  return out;
}
function repoSelfKeys(ref, aliases = []) {
  const keys = /* @__PURE__ */ new Set();
  if (ref) keys.add(`${ref.owner}/${ref.repo}`.toLowerCase());
  for (const a of aliases) keys.add(`${a.owner}/${a.repo}`.toLowerCase());
  return keys;
}
function classifyLinkWithPrefixes(rawUrl, selfPrefixes) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return { kind: "other" };
  }
  const host = u.hostname.toLowerCase();
  const isGithub = host === "github.com" || host === "www.github.com";
  const path = safeDecodeURIComponent(u.pathname);
  const isSelfPath = (lowerPath) => selfPrefixes.some((p) => lowerPath.startsWith(p));
  const isSelfSubpath = (lowerPath, suffix) => selfPrefixes.some((p) => lowerPath.startsWith(`${p}${suffix}`));
  const firstSegment = path.split("/")[1]?.toLowerCase();
  const linkOwner = isGithub || host === "raw.githubusercontent.com" || host === "nightly.link" || host === "codeload.github.com" ? firstSegment : void 0;
  if (IMAGE_HOSTS.test(host) || IMAGE_EXT.test(path)) return { kind: "image" };
  if (host === "codeload.github.com") {
    const lowerPath = `${path.toLowerCase()}/`;
    const isZip = /\/(legacy\.)?zip\//i.test(path);
    return {
      kind: isZip ? "archive" : "binary",
      location: isSelfPath(lowerPath) ? "repo-release" : "other-github",
      linkOwner
    };
  }
  const isLure = LURE_EXT.test(path);
  const isBinary = OTHER_BINARY_EXT.test(path);
  if (isLure || isBinary) {
    const kind = isLure ? "archive" : "binary";
    const lowerPath = `${path.toLowerCase()}/`;
    if (host === "nightly.link" || isGithub && /^\/[^/]+\/[^/]+\/actions\//i.test(path)) {
      return { kind, location: "ci-artifact", linkOwner };
    }
    if (host === "raw.githubusercontent.com") {
      return { kind, location: isSelfPath(lowerPath) ? "repo-tree" : "other-github", linkOwner };
    }
    if (isGithub) {
      if (isSelfSubpath(lowerPath, "releases/download/") || isSelfSubpath(lowerPath, "releases/latest/download/") || isSelfSubpath(lowerPath, "archive/")) {
        return { kind, location: "repo-release", linkOwner };
      }
      if (isSelfSubpath(lowerPath, "raw/") || isSelfSubpath(lowerPath, "blob/")) {
        return { kind, location: "repo-tree", linkOwner };
      }
      return { kind, location: "other-github", linkOwner };
    }
    return { kind, location: "external" };
  }
  if (isGithub && /\/releases(\/latest|\/tag\/[^/]+)?\/?$/i.test(path)) return { kind: "releases-page" };
  if (host.endsWith(".github.io")) return { kind: "pages" };
  if (DIRECT_FILE_HOSTS.test(host) && hasFilehostResource(u, host, path, { checkGenericPages: true })) {
    return { kind: "filehost", filehostKind: "direct" };
  }
  if (SHORTENER_HOSTS.test(host) && hasFilehostResource(u, host, path, { checkGenericPages: false, requirePath: true })) {
    return { kind: "filehost", filehostKind: "shortener" };
  }
  if (CLOUD_DRIVE_HOSTS.test(host) && hasFilehostResource(u, host, path, { checkGenericPages: true })) {
    return { kind: "filehost", filehostKind: "cloud" };
  }
  return { kind: "other" };
}
function otherRepoOf(rawUrl, selfKeys) {
  const m = rawUrl.match(/^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)/i);
  if (!m) return void 0;
  const key = `${m[1]}/${m[2].replace(/\.git$/i, "")}`.toLowerCase();
  return selfKeys.has(key) ? void 0 : key;
}
function resolveRelativeHref(href, ref, requirePathChar = false) {
  const clean = trimTrailing(href.trim(), URL_TRAILING_PUNCTUATION);
  if (!clean || /^(https?:|mailto:|javascript:|tel:|data:|#)/i.test(clean)) return null;
  if (/[{}$,;<>\\]/.test(clean)) return null;
  if (clean.startsWith("//")) return `https:${clean}`;
  if (clean.startsWith("/")) return `https://github.com${clean}`;
  if (requirePathChar && !/[/.]/.test(clean)) return null;
  const rel = clean.replace(/^(\.\/)+/, "");
  if (!rel || rel.startsWith("../")) return null;
  return `https://github.com/${ref.owner}/${ref.repo}/blob/HEAD/${rel}`;
}
function extractLinks(markdown, ref, aliases = []) {
  const selfPrefixes = repoPrefixes(ref, aliases);
  const selfKeys = repoSelfKeys(ref, aliases);
  const found = [];
  const push = (index, url, contextIndex = index) => {
    const context = markdown.slice(Math.max(0, contextIndex - 80), contextIndex).toLowerCase();
    const otherRepo = otherRepoOf(url, selfKeys);
    const classified = classifyLinkWithPrefixes(url, selfPrefixes);
    const cleanUrl = sanitizeInlineText(url, Infinity);
    const codeString = CODE_STRING_PREFIX.test(contextIndex <= 80 ? `
${context}` : context);
    found.push({
      index,
      link: {
        url: cleanUrl,
        context,
        ...classified,
        ...otherRepo ? { otherRepo } : {},
        ...codeString ? { codeString } : {}
      }
    });
  };
  for (const m of markdown.matchAll(URL_RE)) push(m.index, trimTrailing(m[0], URL_TRAILING_PUNCTUATION));
  if (ref) {
    const pushRelative = ({ start, end, href }, requirePathChar = false) => {
      const resolved = resolveRelativeHref(href, ref, requirePathChar);
      if (resolved) push(start, resolved, end);
    };
    for (const link of markdownLinks(markdown)) pushRelative(link);
    for (const link of htmlLinks(markdown)) pushRelative(link);
    for (const m of markdown.matchAll(REL_REF_DEF_RE)) {
      pushRelative({ start: m.index, end: m.index + m[0].length, href: m[1] }, true);
    }
  }
  found.sort((a, b) => a.index - b.index);
  return found.map((f) => f.link);
}
function dominantOtherRepo(stats) {
  const counts = /* @__PURE__ */ new Map();
  for (const l of stats.clickable) {
    if (!l.otherRepo) continue;
    const c = counts.get(l.otherRepo) ?? { count: 0, releaseLinks: 0 };
    c.count++;
    if (l.kind === "releases-page" || l.location === "other-github") c.releaseLinks++;
    counts.set(l.otherRepo, c);
  }
  let best = null;
  for (const [repo, c] of counts) if (!best || c.count > best.count) best = { repo, ...c };
  return best ? { ...best, share: best.count / Math.max(1, stats.clickable.length) } : null;
}
var LURE_ARCHIVE_NAME = /(?:^|[-_ ])v?\d{1,2}\.\d{1,2}(?:-(?:alpha|beta)\.\d{1,2})?\.(?:zip|rar|7z)$/i;
function maxSameUrlCount(links) {
  const counts = /* @__PURE__ */ new Map();
  for (const l of links) {
    const key = l.url.split(/[?#]/)[0].toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Math.max(0, ...counts.values());
}
function readmeStats(markdown, ref, aliases = []) {
  const links = extractLinks(markdown, ref, aliases);
  const clickable = links.filter((l) => l.kind !== "image");
  const lureArchiveLinks = clickable.filter((l) => l.kind === "archive");
  return {
    clickable,
    lureArchiveLinks
  };
}
var RUN_ANYWAY_PATTERNS = [
  { id: "run-anyway", re: /\b(click|select|press)\s+["“]?(more info|run anyway)/i },
  { id: "smartscreen", re: /windows protected your pc|smartscreen/i },
  {
    id: "disable-av",
    re: /\b(disable|turn off|deactivate|pause)\s+(your\s+)?(antivirus|anti-virus|windows defender|defender|real-time protection|firewall)/i
  },
  { id: "av-exclusion", re: /\badd (an )?exclusion\b|\bwhitelist (it|the file|the folder)\b/i },
  {
    id: "no-tech-skill",
    re: /\b(no|without any|do not need any|don't need any)\s+(technical|programming|coding)\s+(knowledge|skills|experience)/i
  },
  { id: "archive-password", re: /\b(archive|zip|rar)\s+password\b|\bpassword\s*[:：]\s*\S{3,}/i },
  { id: "double-click-exe", re: /double[- ]click\s+(the\s+)?[\w.-]*\.(exe|cmd|bat|msi|scr)\b/i }
];
function runAnywayHits(markdown) {
  return RUN_ANYWAY_PATTERNS.filter((p) => p.re.test(markdown)).map((p) => p.id);
}
var BASE64_RE = /base64/i;
var DOWNLOAD_CMD_RE = /\b(?:curl|wget)\b/i;
var POWERSHELL_RE = /\b(?:powershell(?:\.exe)?|pwsh)\b/i;
var BASE64_SHELL_PIPE_RE = /\|\s*base64\s+(?:-d|--decode)\b[^|\n]*\|\s*(?:ba|z|da|k|a)?sh\b/gi;
var ENCODED_PS_FLAG_RE = /\s-(?:e|ec|enc|encodedcommand)\s+["']?[A-Za-z0-9+/=]{20}/gi;
function downloadsBase64IntoShell(markdown) {
  if (!DOWNLOAD_CMD_RE.test(markdown) || !BASE64_RE.test(markdown)) return false;
  let prevEnd = 0;
  for (const m of markdown.matchAll(BASE64_SHELL_PIPE_RE)) {
    const pipeIdx = m.index;
    const segment = markdown.slice(prevEnd, pipeIdx);
    const sep2 = Math.max(segment.lastIndexOf("\n"), segment.lastIndexOf("|"));
    if (DOWNLOAD_CMD_RE.test(sep2 >= 0 ? segment.slice(sep2 + 1) : segment)) return true;
    prevEnd = pipeIdx + m[0].length;
  }
  return false;
}
function runsEncodedPowershell(markdown) {
  if (!POWERSHELL_RE.test(markdown)) return false;
  let prevIdx = 0;
  for (const m of markdown.matchAll(ENCODED_PS_FLAG_RE)) {
    const idx = m.index;
    const segment = markdown.slice(prevIdx, idx);
    const nl = segment.lastIndexOf("\n");
    if (POWERSHELL_RE.test(nl >= 0 ? segment.slice(nl + 1) : segment)) return true;
    prevIdx = idx;
  }
  return false;
}
var OBFUSCATED_INSTALL_PATTERNS = [
  {
    id: "base64-pipe-shell",
    test: (md) => BASE64_RE.test(md) && /(?:echo|printf)\s+["']?[A-Za-z0-9+/=_-]{16,}["']?\s*\|\s*base64\s+(?:-d|--decode)\b[^|\n]*\|\s*(?:ba|z|da|k|a)?sh\b/i.test(
      md
    )
  },
  {
    id: "base64-herestring-shell",
    test: (md) => /base64\s+(?:-d|--decode)\s*<<<\s*["']?[A-Za-z0-9+/=_-]{16,}["']?\s*\|\s*(?:ba|z|da|k|a)?sh\b/i.test(md)
  },
  { id: "download-base64-shell", test: downloadsBase64IntoShell },
  { id: "powershell-encoded", test: runsEncodedPowershell }
];
function obfuscatedInstallHits(markdown) {
  return OBFUSCATED_INSTALL_PATTERNS.filter((p) => p.test(markdown)).map((p) => p.id);
}
var FAKE_METRIC_LABEL = /^(installs?|downloads?|users?|rating|stars?|active users|reviews?|trusted by)$/;
function fakeMetricBadges(markdown) {
  const out = [];
  for (const m of markdown.matchAll(/img\.shields\.io\/badge\/([^?)\s"']+)/gi)) {
    const spec = sanitizeInlineText(safeDecodeURIComponent(m[1] ?? ""));
    const label = spec.split("-")[0]?.toLowerCase().replace(/_/g, " ") ?? "";
    if (FAKE_METRIC_LABEL.test(label) && spec) out.push(spec);
  }
  for (const m of markdown.matchAll(/img\.shields\.io\/static\/v1\?([^)\s"']+)/gi)) {
    const params = new URLSearchParams(m[1] ?? "");
    const label = sanitizeInlineText(params.get("label") ?? "").toLowerCase().replace(/_/g, " ").trim();
    const message = sanitizeInlineText(params.get("message") ?? "");
    if (FAKE_METRIC_LABEL.test(label) && message) out.push(sanitizeInlineText(`${label}-${message}`));
  }
  for (const m of markdown.matchAll(/badgen\.net\/badge\/([^/)\s"']+)\/([^/)\s"']+)/gi)) {
    const label = sanitizeInlineText(safeDecodeURIComponent(m[1] ?? "")).toLowerCase().replace(/_/g, " ").trim();
    const value = sanitizeInlineText(safeDecodeURIComponent(m[2] ?? ""));
    if (FAKE_METRIC_LABEL.test(label) && value) out.push(sanitizeInlineText(`${label}/${value}`));
  }
  return out;
}

// src/sources/registries.ts
var MCP_REGISTRY = "https://registry.modelcontextprotocol.io/v0/servers";
var DAY = 24 * 60 * 60 * 1e3;
function registryError(registry, { status, ...rest }) {
  const message = `${registry} HTTP ${status}`;
  if (isRateLimitResponse({ status, ...rest })) return new HttpStatusError(status, "rate-limit", message);
  if (status >= 500 && status < 600) return new HttpStatusError(status, "server-error", message);
  return new Error(message);
}
async function lookupMcpRegistry(http, ref, signal, onStale) {
  const url = `${MCP_REGISTRY}?search=${encodeURIComponent(ref.repo)}&limit=50`;
  const { response, stale, fetchedAt } = await http.get(url, { Accept: "application/json" }, DAY, signal);
  if (stale && fetchedAt !== void 0) onStale?.(fetchedAt);
  if (response.status !== 200) throw registryError("MCP registry", response);
  const data = JSON.parse(response.body);
  const want = refKey(ref);
  const names = [];
  for (const entry of data.servers ?? []) {
    const repoUrl = entry.server?.repository?.url ?? entry.repository?.url;
    const name = entry.server?.name ?? entry.name;
    if (!repoUrl || !name) continue;
    const r = githubRefFromString(repoUrl);
    if (r && refKey(r) === want && !names.includes(name)) names.push(name);
  }
  return { listed: names.length > 0, names };
}
function isDomainNamespace(serverName) {
  const ns = serverName.split("/")[0] ?? "";
  return ns.includes(".") && !/^io\.github\./i.test(ns) && !/^ai\.smithery$/i.test(ns);
}
var NON_GITHUB_SHORTHAND_HOSTS = {
  gitlab: "gitlab.com",
  bitbucket: "bitbucket.org",
  sourcehut: "git.sr.ht",
  gist: "gist.github.com"
};
var GITHUB_HOSTS = /* @__PURE__ */ new Set(["github.com", "raw.githubusercontent.com", "codeload.github.com"]);
var REPO_URL_PROTOCOLS = /* @__PURE__ */ new Set(["http:", "https:", "git:", "ssh:"]);
var SCP_GENERIC_COLON = /^([a-z]+:\/\/(?:[^/\s@]+@)?[^/:]+):(?!\d+(?:\/|$))/i;
var SCP_SSH_RE = /^(?:[^/\s@]+@)?([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+):.+$/i;
var SHORTHAND_HOST_RE = /^(gitlab|bitbucket|sourcehut|gist):[^\s]+$/i;
function extractNonGithubRepo(raw) {
  const shorthand = raw.match(SHORTHAND_HOST_RE);
  if (shorthand?.[1]) {
    const host = NON_GITHUB_SHORTHAND_HOSTS[shorthand[1].toLowerCase()];
    return host ? { url: raw, host } : null;
  }
  const normalized = raw.replace(/^git\+/i, "").replace(SCP_GENERIC_COLON, "$1/");
  try {
    const parsed = new URL(normalized);
    if (!REPO_URL_PROTOCOLS.has(parsed.protocol)) return null;
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");
    if (!host || GITHUB_HOSTS.has(host)) return null;
    return { url: raw, host };
  } catch {
  }
  const scp = raw.match(SCP_SSH_RE);
  if (scp?.[1]) {
    const host = scp[1].toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");
    if (!host || GITHUB_HOSTS.has(host)) return null;
    return { url: raw, host };
  }
  return null;
}
function parseRepoField(raw) {
  const repoUrl = (typeof raw === "string" ? raw : raw?.url)?.trim();
  if (!repoUrl) return null;
  const github = githubRefFromString(repoUrl) ?? githubShortRefFromString(repoUrl.replace(/\/$/, ""));
  if (github) return { github };
  const nonGithub = extractNonGithubRepo(repoUrl);
  if (nonGithub) return { github: null, url: nonGithub.url, host: nonGithub.host };
  return null;
}
function extractNpmRepoFields(repoRaw, bugsRaw, homepageRaw) {
  const repo = parseRepoField(repoRaw);
  const bugs = parseRepoField(bugsRaw);
  const homepage = parseRepoField(homepageRaw);
  const github = repo?.github ?? bugs?.github ?? homepage?.github ?? null;
  if (github) return { repository: github };
  const external = repo ?? bugs;
  return {
    repository: null,
    ...external?.url ? { repositoryUrl: external.url } : {},
    ...external?.host ? { repositoryHost: external.host } : {}
  };
}
var MAX_NPM_PACKUMENT_TIMESTAMP_BYTES = 2 * 1024 * 1024;
var MAX_PYPI_HISTORY_BYTES = 256 * 1024;
function parseValidTimestamp(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return Number.isFinite(Date.parse(trimmed)) ? trimmed : null;
}
function extractNpmTimestamps(time, latest) {
  if (!time || typeof time !== "object") return {};
  const createdAt = parseValidTimestamp(time.created);
  const publishedAt = latest ? parseValidTimestamp(time[latest]) : null;
  return {
    ...createdAt ? { createdAt } : {},
    ...publishedAt ? { publishedAt } : {}
  };
}
function projectNpmTimes(body) {
  try {
    const pack = JSON.parse(body);
    const latest = pack["dist-tags"]?.latest;
    return JSON.stringify({
      time: { created: pack.time?.created, ...latest ? { [latest]: pack.time?.[latest] } : {} }
    });
  } catch {
    return "{}";
  }
}
async function lookupNpmTimestamps(http, packumentUrl, latest, signal) {
  try {
    const { response } = await http.get(packumentUrl, { Accept: "application/json" }, DAY / 4, signal, {
      maxBodyBytes: MAX_NPM_PACKUMENT_TIMESTAMP_BYTES,
      cacheVariant: "times",
      transformBody: projectNpmTimes
    });
    return response.status === 200 ? extractNpmTimestamps(JSON.parse(response.body).time, latest) : {};
  } catch {
    return {};
  }
}
var NPM_REGISTRY_ORIGIN = "https://registry.npmjs.org";
var MAX_ATTESTATION_BODY_BYTES = 1024 * 1024;
var IN_TOTO_PAYLOAD_TYPE = "application/vnd.in-toto+json";
var SLSA_PROVENANCE_PREFIX = "https://slsa.dev/provenance/";
function extractProvenance(version) {
  const att = version?.dist?.attestations;
  return Boolean(att && typeof att === "object" && att.provenance);
}
function parseNpmAttestationUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.origin !== NPM_REGISTRY_ORIGIN || parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}
function isDirectGithubRepoUri(raw) {
  try {
    const parsed = new URL(raw.trim().replace(/^git\+/i, ""));
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && (host === "github.com" || host === "www.github.com");
  } catch {
    return false;
  }
}
function extractSlsaRepoUri(statement) {
  if (!statement || typeof statement !== "object") return null;
  const s = statement;
  if (typeof s.predicateType !== "string" || !s.predicateType.startsWith(SLSA_PROVENANCE_PREFIX)) return null;
  const v1Repo = s.predicate?.buildDefinition?.externalParameters?.workflow?.repository;
  if (typeof v1Repo === "string" && v1Repo.trim()) return v1Repo.trim();
  const v02Uri = s.predicate?.invocation?.configSource?.uri;
  if (typeof v02Uri === "string" && v02Uri.trim()) return v02Uri.trim();
  return null;
}
function attestationMatchesRepo(body, claimedRepo) {
  if (Buffer.byteLength(body, "utf8") > MAX_ATTESTATION_BODY_BYTES) return false;
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object") return false;
  const attestations = parsed.attestations;
  if (!Array.isArray(attestations)) return false;
  const want = refKey(claimedRepo);
  for (const entry of attestations) {
    if (!entry || typeof entry !== "object") continue;
    const envelope = entry.bundle?.dsseEnvelope;
    if (!envelope || envelope.payloadType !== IN_TOTO_PAYLOAD_TYPE) continue;
    if (typeof envelope.payload !== "string" || !envelope.payload) continue;
    let statement;
    try {
      const decoded = Buffer.from(envelope.payload, "base64").toString("utf8");
      statement = JSON.parse(decoded);
    } catch {
      continue;
    }
    const repoUri = extractSlsaRepoUri(statement);
    if (!repoUri || !isDirectGithubRepoUri(repoUri)) continue;
    const attestedRef = githubRefFromString(repoUri);
    if (attestedRef && refKey(attestedRef) === want) return true;
  }
  return false;
}
async function verifyProvenanceRepo(http, version, claimedRepo, signal, onStale) {
  if (!claimedRepo || !extractProvenance(version)) return false;
  const attestationUrl = parseNpmAttestationUrl(version?.dist?.attestations?.url);
  if (!attestationUrl) return false;
  try {
    const { response, stale, fetchedAt } = await http.get(
      attestationUrl,
      { Accept: "application/json" },
      DAY / 4,
      signal,
      { maxBodyBytes: MAX_ATTESTATION_BODY_BYTES }
    );
    if (stale && fetchedAt !== void 0) onStale?.(fetchedAt);
    if (response.status !== 200) return false;
    return attestationMatchesRepo(response.body, claimedRepo);
  } catch {
    return false;
  }
}
async function lookupNpm(http, name, signal, onStale, opts) {
  const isScoped = name.startsWith("@");
  const packumentPath = isScoped ? name.replace("/", "%2F") : name;
  const packumentUrl = `https://registry.npmjs.org/${packumentPath}`;
  const fetchUrl = async (url) => {
    const { response: response2, stale, fetchedAt } = await http.get(url, { Accept: "application/json" }, DAY / 4, signal);
    if (stale && fetchedAt !== void 0) onStale?.(fetchedAt);
    return response2;
  };
  const latestRes = await fetchUrl(`https://registry.npmjs.org/${name}/latest`);
  if (latestRes.status === 200) {
    let version2 = null;
    try {
      version2 = JSON.parse(latestRes.body);
    } catch {
      version2 = null;
    }
    if (version2) {
      const repoFields2 = extractNpmRepoFields(version2.repository, version2.bugs, version2.homepage);
      if (repoFields2.repository || repoFields2.repositoryHost) {
        const latest2 = version2.version ?? null;
        const hasProvenance2 = extractProvenance(version2);
        const [provenanceMatchesRepo2, timestamps2] = await Promise.all([
          verifyProvenanceRepo(http, version2, repoFields2.repository, signal, onStale),
          opts?.includeTimestamps ? lookupNpmTimestamps(http, packumentUrl, latest2, signal) : {}
        ]);
        return {
          name,
          ...repoFields2,
          hasProvenance: hasProvenance2,
          provenanceMatchesRepo: provenanceMatchesRepo2,
          latest: latest2,
          ...timestamps2
        };
      }
    }
  }
  const response = await fetchUrl(packumentUrl);
  if (response.status === 404) return null;
  if (response.status !== 200) throw registryError("npm registry", response);
  const data = JSON.parse(response.body);
  const latest = data["dist-tags"]?.latest ?? null;
  const version = latest ? data.versions?.[latest] : void 0;
  const repoFields = extractNpmRepoFields(
    version?.repository ?? data.repository,
    version?.bugs ?? data.bugs,
    version?.homepage ?? data.homepage
  );
  const hasProvenance = extractProvenance(version);
  const provenanceMatchesRepo = await verifyProvenanceRepo(http, version, repoFields.repository, signal, onStale);
  const timestamps = extractNpmTimestamps(data.time, latest);
  return { name, ...repoFields, hasProvenance, provenanceMatchesRepo, latest, ...timestamps };
}
var PYPI_URL_PRIORITY = [
  "source",
  "source code",
  "repository",
  "code",
  "github",
  "homepage",
  "home",
  "bug tracker",
  "issues",
  "tracker"
];
var PYPI_EXTERNAL_URL_PRIORITY = [
  "source",
  "source code",
  "repository",
  "code",
  "github",
  "gitlab",
  "bitbucket",
  "sourcehut",
  "codeberg",
  "bug tracker",
  "issues",
  "tracker"
];
var KNOWN_GIT_HOSTS = /* @__PURE__ */ new Set(["gitlab.com", "bitbucket.org", "git.sr.ht", "codeberg.org", "gist.github.com"]);
var EXPLICIT_GIT_SCHEME_RE = /^(?:git\+|git:\/\/|ssh:\/\/|(?:gitlab|bitbucket|sourcehut|gist):|[^/\s@]+@[^/\s:]+:)/i;
function extractPypiTimestamps(data) {
  let publishedAt = null;
  let publishedMs = Number.NEGATIVE_INFINITY;
  if (Array.isArray(data.urls)) {
    for (const file of data.urls) {
      const ts = parseValidTimestamp(file?.upload_time_iso_8601);
      if (!ts) continue;
      const ms = Date.parse(ts);
      if (ms > publishedMs) {
        publishedMs = ms;
        publishedAt = ts;
      }
    }
  }
  let createdAt = null;
  let createdMs = Number.POSITIVE_INFINITY;
  if (data.releases && typeof data.releases === "object") {
    for (const files of Object.values(data.releases)) {
      if (!Array.isArray(files)) continue;
      for (const file of files) {
        const ts = parseValidTimestamp(file?.upload_time_iso_8601);
        if (!ts) continue;
        const ms = Date.parse(ts);
        if (ms < createdMs) {
          createdMs = ms;
          createdAt = ts;
        }
      }
    }
  }
  return {
    ...createdAt ? { createdAt } : {},
    ...publishedAt ? { publishedAt } : {}
  };
}
function isKnownExternalRepo(parsed) {
  return Boolean(
    parsed?.host && parsed.url && (KNOWN_GIT_HOSTS.has(parsed.host) || EXPLICIT_GIT_SCHEME_RE.test(parsed.url))
  );
}
function extractPypiRepo(info) {
  if (!info) return { repository: null };
  const urls = info.project_urls;
  const entries = [];
  if (urls && typeof urls === "object") {
    for (const [k, v] of Object.entries(urls)) {
      if (typeof v === "string" && v.trim()) entries.push([k.trim().toLowerCase(), v.trim()]);
    }
  }
  for (const key of PYPI_URL_PRIORITY) {
    for (const [k, v] of entries) {
      if (k === key) {
        const parsed = parseRepoField(v);
        if (parsed?.github) return { repository: parsed.github };
      }
    }
  }
  for (const [, v] of entries) {
    const parsed = parseRepoField(v);
    if (parsed?.github) return { repository: parsed.github };
  }
  const homeParsed = typeof info.home_page === "string" ? parseRepoField(info.home_page) : null;
  if (homeParsed?.github) return { repository: homeParsed.github };
  for (const key of PYPI_EXTERNAL_URL_PRIORITY) {
    for (const [k, v] of entries) {
      if (k === key) {
        const parsed = parseRepoField(v);
        if (parsed?.host && parsed.url) {
          return { repository: null, repositoryUrl: parsed.url, repositoryHost: parsed.host };
        }
      }
    }
  }
  for (const key of ["homepage", "home"]) {
    for (const [k, v] of entries) {
      if (k === key) {
        const parsed = parseRepoField(v);
        if (isKnownExternalRepo(parsed)) {
          return { repository: null, repositoryUrl: parsed.url, repositoryHost: parsed.host };
        }
      }
    }
  }
  if (isKnownExternalRepo(homeParsed)) {
    return { repository: null, repositoryUrl: homeParsed.url, repositoryHost: homeParsed.host };
  }
  return { repository: null };
}
function projectPypiBody(body) {
  const data = JSON.parse(body);
  const info = data?.info;
  if (!info || typeof info !== "object") {
    return "{}";
  }
  const projected = {};
  if ("version" in info) projected.version = info.version;
  if ("home_page" in info) projected.home_page = info.home_page;
  if ("project_urls" in info) projected.project_urls = info.project_urls;
  return JSON.stringify({ info: projected, times: extractPypiTimestamps(data) });
}
async function lookupPypi(http, name, signal, onStale) {
  const normalized = normalizePypiName(name);
  const url = `https://pypi.org/pypi/${encodeURIComponent(normalized)}/json`;
  const { response, stale, fetchedAt } = await http.get(url, { Accept: "application/json" }, DAY / 4, signal, {
    jsonPrefixKey: "info",
    jsonPrefixExtraBytes: MAX_PYPI_HISTORY_BYTES,
    transformBody: projectPypiBody
  });
  if (stale && fetchedAt !== void 0) onStale?.(fetchedAt);
  if (response.status === 404) return null;
  if (response.status !== 200) throw registryError("PyPI registry", response);
  const data = JSON.parse(response.body);
  return {
    name: normalized,
    ...extractPypiRepo(data.info),
    latest: data.info?.version ?? null,
    ...data.times
  };
}

// src/rules.ts
var DEFAULT_MIN_PACKAGE_AGE_HOURS = 48;
function ev(ruleId, severity, weight, title, detail, data) {
  return { ruleId, severity, weight, title, detail, data };
}
var short = (urls, n = 3) => urls.slice(0, n).map((u) => sanitizeInlineText(u)).join(", ");
var MANIFESTS = /(^|\/)(SKILL\.md|package\.json|manifest\.json|pyproject\.toml|setup\.py|setup\.cfg|requirements\.txt|Cargo\.toml|go\.mod|server\.json|plugin\.json|marketplace\.json|deno\.json|pom\.xml|build\.gradle(\.kts)?|Gemfile|composer\.json|.*\.csproj|Package\.swift|CMakeLists\.txt|Makefile)$/i;
var IGNORED_TREE_DIRS = /(^|\/)(test|tests|__tests__|fixtures?|testdata|spec|examples?|samples?|node_modules|vendor|third_party)\//i;
function treeArchives(ctx) {
  if (ctx._treeArchives !== void 0) return ctx._treeArchives;
  ctx._treeArchives = (ctx.data.tree?.files ?? []).filter(
    (f) => LURE_EXT.test(f.path) && f.size >= 50 * 1024 && !IGNORED_TREE_DIRS.test(f.path)
  );
  return ctx._treeArchives;
}
function hasManifest(ctx) {
  return (ctx.data.tree?.files ?? []).some((f) => MANIFESTS.test(f.path));
}
var CHECKSUM_OR_SIG_ASSET = /(\.sha(256|512)(sum)?|\.b2sum|\.sig|\.asc|\.intoto\.jsonl|(^|[_.-])(sha(256|512)sums?|shasums?\d*|checksums?)(\.txt)?)$/i;
function isBotUploader(uploader) {
  return uploader !== null && /\[bot\]$/.test(uploader);
}
function isCiBuiltRelease(rel) {
  if (rel.draft || rel.assets.length === 0) return false;
  let hasChecksum = false;
  let hasPayload = false;
  for (const a of rel.assets) {
    if (!isBotUploader(a.uploader)) return false;
    if (CHECKSUM_OR_SIG_ASSET.test(a.name)) hasChecksum = true;
    else hasPayload = true;
  }
  return hasChecksum && hasPayload;
}
function ciBuiltReleases(ctx) {
  if (ctx._ciBuiltReleases === void 0) ctx._ciBuiltReleases = computeCiBuiltReleases(ctx);
  return ctx._ciBuiltReleases;
}
function computeCiBuiltReleases(ctx) {
  const published = (ctx.data.releases ?? []).filter((r) => !r.draft && r.assets.length > 0);
  if (published.length === 0) return { ci: false, checksums: false };
  const ci = published.every(
    (r) => r.assets.every((a) => isBotUploader(a.uploader)) && r.assets.some((a) => !CHECKSUM_OR_SIG_ASSET.test(a.name))
  );
  const checksums = ci && published.every((r) => isCiBuiltRelease(r));
  return { ci, checksums };
}
function isVerifiedCiReleaseLink(ctx, link) {
  if (link.location !== "repo-release") return false;
  let u;
  try {
    u = new URL(link.url);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") return false;
  const segments = u.pathname.split("/");
  if (segments.length < 7 || segments[3]?.toLowerCase() !== "releases") return false;
  const fourth = segments[4]?.toLowerCase();
  let rel;
  let assetName;
  try {
    if (fourth === "download") {
      const rawTagParts = segments.slice(5, -1);
      const rawAsset = segments[segments.length - 1] ?? "";
      if (rawTagParts.length === 0 || !rawAsset) return false;
      const tag = rawTagParts.map((part) => decodeURIComponent(part)).join("/");
      assetName = decodeURIComponent(rawAsset);
      if (!tag || !assetName) return false;
      rel = ctx.data.releases?.find((r) => !r.draft && r.tagName === tag);
    } else if (fourth === "latest" && segments[5]?.toLowerCase() === "download" && segments.length === 7) {
      const rawAsset = segments[6] ?? "";
      if (!rawAsset) return false;
      assetName = decodeURIComponent(rawAsset);
      if (!assetName) return false;
      rel = ctx.data.releases?.find((r) => !r.draft && !r.prerelease);
    } else {
      return false;
    }
  } catch {
    return false;
  }
  if (!rel || !isCiBuiltRelease(rel)) return false;
  return rel.assets.some((a) => a.name === assetName && isBotUploader(a.uploader));
}
function ownerCommits(ctx) {
  const owner = ctx.meta.owner.toLowerCase();
  return (ctx.data.commits ?? []).filter((c) => (c.authorLogin ?? c.authorName ?? "").toLowerCase() === owner);
}
var README_ONLY_MSG = /^(update|create|edit|add)\s+readme(\.md)?\s*$/i;
function isEstablished(ctx) {
  if (ctx._isEstablished === void 0) ctx._isEstablished = computeEstablished(ctx);
  return ctx._isEstablished;
}
function computeEstablished(ctx) {
  const o = ctx.data.owner;
  if (!o) return false;
  if (o.type === "Organization" && o.isVerified) return true;
  if (!o.createdAt || o.followers === null) return false;
  return daysBetween(o.createdAt, ctx.now) / 365 >= 3 && o.followers >= 100;
}
function hasOrganicEngagement(meta) {
  return meta.stars >= 20 && meta.forks / meta.stars >= 0.02 && (meta.watchers ?? 0) >= 3 && meta.hasIssues && meta.openIssues >= 1;
}
function isSelfBlobTextScript(l) {
  if (l.location !== "repo-tree") return false;
  let u;
  try {
    u = new URL(l.url);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") return false;
  const pathname = safeDecodeURIComponent(u.pathname);
  if (!/\.(bat|cmd)$/i.test(pathname)) return false;
  if (!/^\/[^/]+\/[^/]+\/blob\//i.test(pathname)) return false;
  const raw = u.searchParams.get("raw") ?? "";
  return !/^(true|1)$/i.test(raw);
}
function cachedRunAnywayHits(ctx) {
  if (ctx._runAnywayHits === void 0) ctx._runAnywayHits = runAnywayHits(ctx.data.readme ?? "");
  return ctx._runAnywayHits;
}
function suspiciousArchiveLinks(ctx) {
  if (ctx._suspiciousArchiveLinks !== void 0) return ctx._suspiciousArchiveLinks;
  const selfOwners = ctx.selfOwners ?? [ctx.meta.owner.toLowerCase()];
  const established = isEstablished(ctx);
  const strongTrust = established && hasOrganicEngagement(ctx.meta);
  ctx._suspiciousArchiveLinks = (ctx.readme?.lureArchiveLinks ?? []).filter((l) => {
    if (l.location === "repo-release" && isVerifiedCiReleaseLink(ctx, l)) return false;
    if (l.location === "ci-artifact" && l.linkOwner !== void 0 && selfOwners.includes(l.linkOwner)) return false;
    if (l.location === "other-github" && l.linkOwner !== void 0 && selfOwners.includes(l.linkOwner) && established && /\/releases\/(latest\/)?download\//i.test(l.url))
      return false;
    if (strongTrust && isSelfBlobTextScript(l)) return false;
    return true;
  });
  return ctx._suspiciousArchiveLinks;
}
var knownMalicious = ({ data }) => {
  if (!data.ioc) return null;
  const source = sanitizeInlineText(data.ioc.source);
  return ev(
    "IOC_KNOWN_MALICIOUS",
    "critical",
    100,
    { en: "Listed as malicious by a public threat report", zh: "\u88AB\u516C\u5F00\u7684\u5A01\u80C1\u60C5\u62A5\u5217\u4E3A\u6076\u610F\u4ED3\u5E93" },
    { en: `Source: ${source}.`, zh: `\u6765\u6E90\uFF1A${source}\u3002` },
    { source }
  );
};
var MILD_BINARY_FAQ_COACHING = /* @__PURE__ */ new Set(["av-exclusion", "smartscreen"]);
function evaluateArchiveLure(stats, links, coaching, strongTrust, docName) {
  const clickable = stats.clickable.length || 1;
  const share = links.length / clickable;
  const inTreeLinks = links.filter((l) => l.location === "repo-tree");
  const nonReleaseLinks = links.filter((l) => l.location !== "repo-release");
  const isSample = (l) => l.codeString === true && l.location === "external";
  const maxSameSuspicious = maxSameUrlCount(links.filter((l) => !isSample(l)));
  const maxSameNonRelease = maxSameUrlCount(nonReleaseLinks.filter((l) => !isSample(l)));
  const funnelShare = links.length >= 2 && share >= 0.5;
  const repeatedUrl = links.length >= 2 && (maxSameNonRelease >= 3 || maxSameSuspicious >= 3 && !(strongTrust && share < 0.25));
  const hardCoaching = coaching.some((c) => !MILD_BINARY_FAQ_COACHING.has(c));
  const inTreeWithCoaching = inTreeLinks.length >= 1 && coaching.length >= 1 && !(strongTrust && share < 0.25 && !hardCoaching);
  const decisive = funnelShare || repeatedUrl || inTreeWithCoaching;
  if (!decisive) return null;
  const urls = [...new Set(links.map((l) => l.url))];
  return ev(
    "README_ARCHIVE_LURE",
    "critical",
    100,
    {
      en: `${docName} funnels you to a downloadable archive or executable`,
      zh: `${docName} \u628A\u4F60\u5F15\u5BFC\u53BB\u4E0B\u8F7D\u538B\u7F29\u5305\u6216\u53EF\u6267\u884C\u6587\u4EF6`
    },
    {
      en: `${links.length} of ${stats.clickable.length} links point to ${urls.length === 1 ? "the same file" : "archive/executable files"} (${short(urls)}). Real skills, MCP servers and libraries install from source, not from a zip.`,
      zh: `${docName} \u7684 ${stats.clickable.length} \u4E2A\u94FE\u63A5\u91CC\u6709 ${links.length} \u4E2A\u6307\u5411${urls.length === 1 ? "\u540C\u4E00\u4E2A\u6587\u4EF6" : "\u538B\u7F29\u5305/\u53EF\u6267\u884C\u6587\u4EF6"}\uFF08${short(urls)}\uFF09\u3002\u6B63\u5E38\u7684 skill\u3001MCP server \u548C\u5E93\u90FD\u4ECE\u6E90\u7801\u5B89\u88C5\uFF0C\u800C\u4E0D\u662F\u4E0B\u8F7D zip\u3002`
    },
    {
      archiveLinks: links.length,
      clickableLinks: stats.clickable.length,
      share: Number(share.toFixed(2)),
      urls,
      coaching
    }
  );
}
function computeReadmeArchiveLure(ctx) {
  if (!ctx.readme) return null;
  const links = suspiciousArchiveLinks(ctx);
  const coaching = cachedRunAnywayHits(ctx);
  const strongTrust = isEstablished(ctx) && hasOrganicEngagement(ctx.meta);
  return evaluateArchiveLure(ctx.readme, links, coaching, strongTrust, "README");
}
var readmeArchiveLure = (ctx) => {
  if (ctx._readmeArchiveLure === void 0) ctx._readmeArchiveLure = computeReadmeArchiveLure(ctx);
  return ctx._readmeArchiveLure;
};
function evaluateObfuscatedInstall(markdown, docName) {
  const hits = obfuscatedInstallHits(markdown);
  if (hits.length === 0) return null;
  return ev(
    "OBFUSCATED_INSTALL_COMMAND",
    "critical",
    100,
    {
      en: `${docName} tells you to execute an obfuscated command`,
      zh: `${docName} \u5F15\u5BFC\u4F60\u6267\u884C\u7ECF\u8FC7\u6DF7\u6DC6\u7684\u547D\u4EE4`
    },
    {
      en: `Detected ${formatPatternList(hits, OBFUSCATED_INSTALL_LABELS, "en")}. Legitimate ${docName === "SKILL.md" ? "skills" : "projects"} do not hide their install commands behind encoded payloads.`,
      zh: `\u68C0\u6D4B\u5230${formatPatternList(hits, OBFUSCATED_INSTALL_LABELS, "zh")}\u3002\u6B63\u89C4${docName === "SKILL.md" ? "\u6280\u80FD" : "\u9879\u76EE"}\u4E0D\u4F1A\u628A\u5B89\u88C5\u547D\u4EE4\u85CF\u5728\u7F16\u7801\u8F7D\u8377\u91CC\u3002`
    },
    { hits }
  );
}
var obfuscatedInstall = (ctx) => evaluateObfuscatedInstall(ctx.data.readme ?? "", "README");
var clonedHistory = (ctx) => {
  const imp = ctx.data.impersonation;
  if (imp?.method !== "copied-history") return null;
  const owned = ownerCommits(ctx);
  const readmeOnly = owned.length > 0 && owned.every((c) => README_ONLY_MSG.test(c.message.trim()));
  const original = imp.original.toLowerCase();
  const redirectsElsewhere = (ctx.readme?.clickable ?? []).some(
    (l) => l.otherRepo && l.otherRepo !== original && (l.kind === "releases-page" || l.location === "other-github")
  );
  const lure = suspiciousArchiveLinks(ctx).length > 0 || treeArchives(ctx).length > 0 || redirectsElsewhere;
  const decisive = lure || readmeOnly;
  const origDisplay = sanitizeInlineText(imp.original);
  const shaDisplay = sanitizeInlineText(imp.copiedSha?.slice(0, 12) ?? "");
  const ownerDisplay = sanitizeInlineText(ctx.meta.owner);
  return ev(
    decisive ? "CLONED_HISTORY_IMPERSONATION" : "COPIED_HISTORY",
    decisive ? "critical" : "signal",
    decisive ? 100 : 20,
    decisive ? {
      en: `Copy of ${origDisplay} re-published under another account`,
      zh: `${origDisplay} \u7684\u590D\u5236\u54C1\uFF0C\u88AB\u6362\u4E86\u4E2A\u8D26\u53F7\u91CD\u65B0\u53D1\u5E03`
    } : { en: `History copied from ${origDisplay}`, zh: `\u63D0\u4EA4\u5386\u53F2\u590D\u5236\u81EA ${origDisplay}` },
    {
      en: `Commit ${shaDisplay} also exists in ${origDisplay} (${imp.originalStars.toLocaleString("en")} stars), but this repo is not a GitHub fork.${readmeOnly ? ` Every commit by ${ownerDisplay} only edits the README.` : ""}${lure ? " It also ships or links an archive." : ""} Use the original instead.`,
      zh: `\u63D0\u4EA4 ${shaDisplay} \u540C\u6837\u5B58\u5728\u4E8E ${origDisplay}\uFF08${imp.originalStars.toLocaleString("en")} \u661F\uFF09\uFF0C\u4F46\u672C\u4ED3\u5E93\u5E76\u4E0D\u662F GitHub fork\u3002${readmeOnly ? `${ownerDisplay} \u7684\u6240\u6709\u63D0\u4EA4\u90FD\u53EA\u6539\u4E86 README\u3002` : ""}${lure ? "\u5B83\u8FD8\u9644\u5E26\u6216\u94FE\u63A5\u4E86\u538B\u7F29\u5305\u3002" : ""}\u8BF7\u6539\u7528\u539F\u4ED3\u5E93\u3002`
    },
    {
      original: imp.original,
      originalStars: imp.originalStars,
      copiedSha: imp.copiedSha,
      readmeOnlyOwnerCommits: readmeOnly
    }
  );
};
function evaluateArchiveDownloadLink(links, docName) {
  if (links.length === 0) return null;
  return ev(
    "ARCHIVE_DOWNLOAD_LINK",
    "signal",
    20,
    {
      en: `${docName} links straight to an archive or executable`,
      zh: `${docName} \u76F4\u63A5\u94FE\u63A5\u5230\u538B\u7F29\u5305\u6216\u53EF\u6267\u884C\u6587\u4EF6`
    },
    {
      en: `Linked file: ${short(
        links.map((l) => l.url),
        2
      )}.`,
      zh: `\u94FE\u63A5\u7684\u6587\u4EF6\uFF1A${short(
        links.map((l) => l.url),
        2
      )}\u3002`
    },
    { urls: links.map((l) => l.url) }
  );
}
var archiveCta = (ctx) => {
  if (!ctx.readme) return null;
  const links = suspiciousArchiveLinks(ctx);
  if (links.length === 0) return null;
  if (readmeArchiveLure(ctx)) return null;
  return evaluateArchiveDownloadLink(links, "README");
};
var archiveInTree = (ctx) => {
  const files = treeArchives(ctx);
  if (files.length === 0) return null;
  return ev(
    "ARCHIVE_IN_REPO",
    "signal",
    15,
    { en: "Archives or executables are committed to the repository", zh: "\u4ED3\u5E93\u91CC\u76F4\u63A5\u63D0\u4EA4\u4E86\u538B\u7F29\u5305\u6216\u53EF\u6267\u884C\u6587\u4EF6" },
    {
      en: `${files.length} file(s), e.g. ${short(files.map((f) => f.path))}. Nobody can review what is inside.`,
      zh: `\u5171 ${files.length} \u4E2A\uFF0C\u4F8B\u5982 ${short(files.map((f) => f.path))}\u3002\u91CC\u9762\u662F\u4EC0\u4E48\u6CA1\u4EBA\u80FD\u5BA1\u67E5\u3002`
    },
    { files: files.slice(0, 10) }
  );
};
var redirectsToOtherRepo = (ctx) => {
  if (!ctx.readme) return null;
  const top = dominantOtherRepo(ctx.readme);
  if (!top) return null;
  if (ctx.meta.parent && top.repo === ctx.meta.parent.toLowerCase()) return null;
  const funnel = top.releaseLinks >= 2 || top.count >= 3 && top.share >= 0.5;
  if (!funnel) return null;
  const selfOwners = ctx.selfOwners ?? [ctx.meta.owner.toLowerCase()];
  const sibling = selfOwners.includes(top.repo.split("/")[0] ?? "");
  const weight = sibling && isEstablished(ctx) ? 10 : 25;
  const repoDisplay = sanitizeInlineText(top.repo);
  return ev(
    "README_REDIRECTS_TO_OTHER_REPO",
    "signal",
    weight,
    {
      en: `README sends you to another repository (${repoDisplay}) to download`,
      zh: `README \u628A\u4F60\u5F15\u5230\u53E6\u4E00\u4E2A\u4ED3\u5E93\uFF08${repoDisplay}\uFF09\u53BB\u4E0B\u8F7D`
    },
    {
      en: `${top.count} of ${ctx.readme.clickable.length} links go to ${repoDisplay}${top.releaseLinks ? `, ${top.releaseLinks} of them to its releases or files` : ""}. Lures keep the payload in a second repo so this one looks clean.`,
      zh: `${ctx.readme.clickable.length} \u4E2A\u94FE\u63A5\u91CC\u6709 ${top.count} \u4E2A\u6307\u5411 ${repoDisplay}${top.releaseLinks ? `\uFF0C\u5176\u4E2D ${top.releaseLinks} \u4E2A\u6307\u5411\u5B83\u7684 Releases \u6216\u6587\u4EF6` : ""}\u3002\u8BF1\u9975\u4F1A\u628A\u8F7D\u8377\u653E\u5728\u53E6\u4E00\u4E2A\u4ED3\u5E93\uFF0C\u8BA9\u8FD9\u4E2A\u4ED3\u5E93\u770B\u8D77\u6765\u5E72\u51C0\u3002`
    },
    { repo: top.repo, count: top.count, releaseLinks: top.releaseLinks, share: Number(top.share.toFixed(2)) }
  );
};
var lureStyleArchiveName = (ctx) => {
  const files = treeArchives(ctx).filter((f) => LURE_ARCHIVE_NAME.test(f.path.split("/").pop() ?? ""));
  if (files.length === 0) return null;
  return ev(
    "LURE_STYLE_ARCHIVE_NAME",
    "signal",
    20,
    { en: "Committed archive is named like known malware packages", zh: "\u4ED3\u5E93\u91CC\u7684\u538B\u7F29\u5305\u547D\u540D\u65B9\u5F0F\u548C\u5DF2\u77E5\u6076\u610F\u5305\u4E00\u81F4" },
    {
      en: `${short(files.map((f) => f.path))}. Known lure campaigns commonly package payloads as "<name>_<version>.zip" with a two-part or alpha/beta version.`,
      zh: `${short(files.map((f) => f.path))}\u3002\u5E38\u89C1\u7684\u6076\u610F\u8BF1\u9975\u4ED3\u5E93\u901A\u5E38\u4F1A\u628A\u8F7D\u8377\u547D\u540D\u4E3A"<\u540D\u79F0>_<\u7248\u672C>.zip"\uFF08\u4F7F\u7528\u4E24\u6BB5\u5F0F\u6216\u5E26 alpha/beta \u7684\u7248\u672C\u53F7\uFF09\u3002`
    },
    { files: files.slice(0, 5).map((f) => f.path) }
  );
};
var agentArtifactAsBinary = (ctx) => {
  if (!looksLikeAgentArtifact(ctx.meta)) return null;
  const delivers = suspiciousArchiveLinks(ctx).length > 0 || treeArchives(ctx).length > 0;
  if (!delivers || hasManifest(ctx)) return null;
  return ev(
    "AGENT_ARTIFACT_AS_BINARY",
    "signal",
    30,
    {
      en: "Presents itself as a skill / MCP server / agent plugin but installs from an archive",
      zh: "\u81EA\u79F0\u662F skill / MCP server / agent \u63D2\u4EF6\uFF0C\u5B89\u88C5\u65B9\u5F0F\u5374\u662F\u4E0B\u8F7D\u538B\u7F29\u5305"
    },
    {
      en: "There is no SKILL.md, package manifest or server.json; the only install path is a downloaded file.",
      zh: "\u4ED3\u5E93\u91CC\u6CA1\u6709 SKILL.md\u3001\u5305\u6E05\u5355\u6216 server.json\uFF0C\u552F\u4E00\u7684\u5B89\u88C5\u65B9\u5F0F\u662F\u4E0B\u8F7D\u6587\u4EF6\u3002"
    }
  );
};
var starBurst = (ctx) => {
  const series = ctx.data.starHistory;
  if (!series || !ctx.data.starHistoryComplete) return null;
  const total = series.reduce((s, d) => s + d.count, 0);
  if (total < 100) return null;
  let best = 0;
  let bestEnd = 0;
  for (let i = 0; i < series.length; i++) {
    let sum = 0;
    for (let j = i; j < Math.min(series.length, i + 7); j++) sum += series[j].count;
    if (sum > best) {
      best = sum;
      bestEnd = Math.min(series.length, i + 7);
    }
  }
  const after = series.slice(bestEnd);
  const afterSum = after.reduce((s, d) => s + d.count, 0);
  const lastDay = series[series.length - 1]?.date;
  const quietDays = lastDay ? daysBetween(series[bestEnd - 1].date, lastDay) : 0;
  if (best / total < 0.8 || quietDays < 7 || afterSum > total * 0.02) return null;
  const lowForks = ctx.meta.forks / Math.max(1, ctx.meta.stars) < 0.01;
  return ev(
    "STAR_BURST_THEN_FLAT",
    "signal",
    lowForks ? 35 : 15,
    { en: "Stars arrived in one burst, then stopped dead", zh: "\u661F\u6807\u96C6\u4E2D\u5728\u4E00\u6B21\u7206\u53D1\u91CC\u6DA8\u6EE1\uFF0C\u4E4B\u540E\u5B8C\u5168\u505C\u6B62" },
    {
      en: `${best} of ${total} stars came within 7 days, then ${afterSum} in the following ${Math.round(quietDays)} days. Organic launches decay gradually; bought stars stop when the order is filled.`,
      zh: `${total} \u4E2A\u661F\u6807\u91CC\u6709 ${best} \u4E2A\u96C6\u4E2D\u5728 7 \u5929\u5185\uFF0C\u4E4B\u540E ${Math.round(quietDays)} \u5929\u53EA\u589E\u52A0\u4E86 ${afterSum} \u4E2A\u3002\u81EA\u7136\u8D70\u7EA2\u662F\u9010\u6B65\u8870\u51CF\u7684\uFF0C\u4E70\u6765\u7684\u661F\u6807\u5728\u8BA2\u5355\u5B8C\u6210\u540E\u5C31\u621B\u7136\u800C\u6B62\u3002`
    },
    { burst: best, total, afterBurst: afterSum, quietDays: Math.round(quietDays) }
  );
};
var popularityWithoutEngagement = ({ meta }) => {
  if (meta.stars < 300 || meta.forks > 0) return null;
  return ev(
    "STARS_WITHOUT_ENGAGEMENT",
    "signal",
    25,
    { en: "Many stars, but nobody has forked it", zh: "\u661F\u6807\u5F88\u591A\uFF0C\u5374\u6CA1\u6709\u4E00\u4E2A\u4EBA fork" },
    {
      en: `${meta.stars} stars and 0 forks. Real projects with this many stars are almost always forked.`,
      zh: `${meta.stars} \u661F\uFF0C0 \u4E2A fork\u3002\u6709\u8FD9\u4E48\u591A\u661F\u7684\u771F\u5B9E\u9879\u76EE\u51E0\u4E4E\u90FD\u4F1A\u6709\u4EBA fork\u3002`
    },
    { stars: meta.stars, forks: meta.forks, watchers: meta.watchers }
  );
};
var STRONG_PIRACY = /\b(crack(ed|s)?|keygen|activator|kms[- ]?pico|serial[- ]?keys?|license[- ]?keys?[- ]free|pre[- ]?activated|full[- ]version[- ]free|free[- ]download|warez|nulled|patch(ed)?[- ]crack)\b/i;
var WEAK_PIRACY = /\b(installer|setup|desktop[- ](edition|installer|setup)|pre[- ]?configured|portable)\b.*\b20(2[5-9])\b|\b(pro|premier|premium|ultimate|studio|suite)\s*20(2[5-9])\b/i;
var piracyTerms = ({ meta }) => {
  const text = `${meta.name.replace(/[-_]/g, " ")} ${meta.description} ${meta.topics.join(" ").replace(/-/g, " ")}`;
  const strong = text.match(STRONG_PIRACY);
  const weak = strong ? null : text.match(WEAK_PIRACY);
  if (!strong && !weak) return null;
  const matched = sanitizeInlineText((strong ?? weak)[0]);
  return ev(
    "PIRACY_BAIT",
    "signal",
    strong ? 35 : 15,
    {
      en: "Name, description or topics advertise cracked or free paid software",
      zh: "\u540D\u79F0\u3001\u63CF\u8FF0\u6216\u8BDD\u9898\u6807\u7B7E\u5728\u5BA3\u4F20\u7834\u89E3\u7248\u6216\u514D\u8D39\u7684\u4ED8\u8D39\u8F6F\u4EF6"
    },
    {
      en: `Matched "${matched}". Fake installers for paid software are the most common GitHub malware lure.`,
      zh: `\u547D\u4E2D"${matched}"\u3002\u4ED8\u8D39\u8F6F\u4EF6\u7684"\u514D\u8D39\u5B89\u88C5\u5305"\u662F GitHub \u4E0A\u6700\u5E38\u89C1\u7684\u6076\u610F\u8BF1\u9975\u3002`
    },
    { match: matched }
  );
};
function evaluateFakeBadges(markdown, docName) {
  const badges = fakeMetricBadges(markdown);
  if (badges.length === 0) return null;
  return ev(
    "FAKE_METRIC_BADGES",
    "signal",
    badges.length >= 2 ? 15 : 8,
    {
      en: `${docName} shows hand-typed install / rating badges`,
      zh: `${docName} \u6302\u7740\u624B\u5199\u7684\u5B89\u88C5\u91CF/\u8BC4\u5206\u5FBD\u7AE0`
    },
    {
      en: `Static badges such as ${short(badges, 2)} display whatever the author typed; no service measures them.`,
      zh: `\u50CF ${short(badges, 2)} \u8FD9\u6837\u7684\u9759\u6001\u5FBD\u7AE0\u53EA\u663E\u793A\u4F5C\u8005\u81EA\u5DF1\u5199\u7684\u5185\u5BB9\uFF0C\u6CA1\u6709\u4EFB\u4F55\u670D\u52A1\u5728\u7EDF\u8BA1\u3002`
    },
    { badges }
  );
}
var fakeBadges = (ctx) => evaluateFakeBadges(ctx.data.readme ?? "", "README");
var DOWNLOAD_CTA_CONTEXT = /download|install|setup|get it|release|installer|binary|zip|exe|crack|下载/i;
function evaluateFilehostDownload(stats, docName) {
  const allFilehosts = stats.clickable.filter((l) => l.kind === "filehost");
  if (allFilehosts.length === 0) return null;
  const clickable = stats.clickable.length || 1;
  const allFunnel = allFilehosts.length >= 2 && allFilehosts.length / clickable >= 0.5;
  const qualifying = allFilehosts.filter(
    (l) => l.filehostKind === "direct" || DOWNLOAD_CTA_CONTEXT.test(l.context) || allFunnel
  );
  if (qualifying.length === 0) return null;
  const share = qualifying.length / clickable;
  const directCount = qualifying.filter((l) => l.filehostKind === "direct").length;
  const strong = qualifying.length >= 2 && share >= 0.5 || directCount >= 2 && share >= 0.25;
  const urls = [...new Set(qualifying.map((l) => l.url))];
  return ev(
    "FILEHOST_DOWNLOAD_LINK",
    "signal",
    strong ? 35 : 20,
    {
      en: `${docName} links to an external file host or URL shortener`,
      zh: `${docName} \u94FE\u63A5\u5230\u5916\u90E8\u7F51\u76D8\u6216\u77ED\u94FE\u63A5`
    },
    {
      en: `Found ${qualifying.length} link(s) (${short(urls, 2)}). Lures use third-party file hosts and shorteners to hide binaries outside GitHub.`,
      zh: `\u53D1\u73B0 ${qualifying.length} \u4E2A\u94FE\u63A5\uFF08${short(urls, 2)}\uFF09\u3002\u8BF1\u9975\u5E38\u7528\u7B2C\u4E09\u65B9\u7F51\u76D8\u548C\u77ED\u94FE\u63A5\u628A\u6076\u610F\u8F7D\u8377\u85CF\u5728 GitHub \u4E4B\u5916\u3002`
    },
    { urls, count: qualifying.length, share: Number(share.toFixed(2)) }
  );
}
var filehostDownload = (ctx) => ctx.readme ? evaluateFilehostDownload(ctx.readme, "README") : null;
var GENERIC_TREE_NAMES = /* @__PURE__ */ new Set([
  "src",
  "dist",
  "lib",
  "test",
  "tests",
  "docs",
  "doc",
  "build",
  "bin",
  "scripts",
  "node_modules"
]);
var PACKAGE_ROOT_DIRS = /* @__PURE__ */ new Set([
  "packages",
  "apps",
  "libs",
  "modules",
  "plugins",
  "servers",
  "workspaces",
  "sdks",
  "tools",
  "src"
]);
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}
function readmeHasToken(readmeL, token, rejectScopedPrefix = false) {
  if (!token) return false;
  const prefix = rejectScopedPrefix ? "(?<![a-z0-9_.-]|@[a-z0-9._-]+\\/)" : "(?<![a-z0-9_.-])";
  return new RegExp(`${prefix}${escapeRegExp(token)}(?![a-z0-9_-]|\\.[a-z0-9_-])`).test(readmeL);
}
function readmeHasScopedVariant(readmeL, unscoped) {
  if (!unscoped) return false;
  return new RegExp(`(?<![a-z0-9_.-])@[a-z0-9._-]+\\/${escapeRegExp(unscoped)}(?![a-z0-9_-]|\\.[a-z0-9_-])`).test(
    readmeL
  );
}
var SAMPLE_DIRS = /(^|\/)(templates?|demos?|playgrounds?|sandbox(es)?|e2e|bench(marks?)?|__mocks__|[\w-]+-tests)\//i;
var isSamplePath = (path) => IGNORED_TREE_DIRS.test(path) || SAMPLE_DIRS.test(path);
var isManifestPath = (path) => /(^|\/)package\.json$/i.test(path);
var MAX_NPM_LINK_FILES = 3;
function splitNpmName(name) {
  const pkg = name.toLowerCase();
  const slash = pkg.indexOf("/");
  const scope = pkg.startsWith("@") && slash > 1 ? pkg.slice(1, slash) : null;
  return { pkg, scope, unscoped: slash !== -1 ? pkg.slice(slash + 1) : pkg };
}
function readmeInstallsNpm(readme, wanted) {
  const isScope = wanted.endsWith("/");
  const end = isScope ? "" : "(?![a-z0-9_-]|\\.(?!svg|png)[a-z0-9_-])";
  const link = new RegExp(`(npmjs\\.com/package|img\\.shields\\.io/npm/[a-z]+)/${escapeRegExp(wanted)}${end}`, "i");
  return readme.split("\n").some((line) => {
    if (!line.toLowerCase().includes(wanted)) return false;
    if (link.test(line)) return true;
    const command = line.replace(/^\s*[$>]\s+/, "");
    return extractTargets(command, { skipCommon: false }).some((t) => {
      const name = t.kind === "npm" ? t.name.toLowerCase() : "";
      return isScope ? name.startsWith(wanted) : name === wanted;
    });
  });
}
function readmeUsesOwnerScope(readme, owner) {
  return !/npm\.pkg\.github\.com/i.test(readme) && readmeInstallsNpm(readme, `@${owner.toLowerCase()}/`);
}
function readmeImports(readme, name) {
  const quoted = escapeRegExp(name);
  const example = `(\\brequire\\(\\s*|\\bfrom\\s+|\\bimport\\s+)["']${quoted}["'/]|"${quoted}"\\s*:\\s*"[\\^~]?[\\dx*]`;
  return new RegExp(example, "i").test(readme);
}
function readmeOrPathsNameNpm(npm, meta, readme, tree) {
  const { pkg, scope, unscoped } = splitNpmName(npm.name);
  const owner = meta.owner.toLowerCase();
  const repoName = meta.name.toLowerCase();
  const readmeL = readme.toLowerCase();
  const scopeMatchesOwner = scope === null || scope === owner;
  const matchesReadme = readmeHasToken(readmeL, pkg, scope === null);
  const readmeIndicatesScopedOnly = scope === null && !matchesReadme && (readmeHasScopedVariant(readmeL, unscoped) || readmeHasToken(readmeL, `@${owner}/${repoName}`));
  const allowRepoOrTreeMatch = scopeMatchesOwner && !readmeIndicatesScopedOnly;
  const matchesName = allowRepoOrTreeMatch && repoName === unscoped;
  const matchesTree = allowRepoOrTreeMatch && unscoped.length >= 2 && !GENERIC_TREE_NAMES.has(unscoped) && tree.files.some((f) => {
    const parts = f.path.toLowerCase().split("/");
    if (parts[parts.length - 1] !== "package.json") return false;
    if (parts.length === 2) return parts[0] === unscoped;
    if (parts.length === 3) return PACKAGE_ROOT_DIRS.has(parts[0]) && parts[1] === unscoped;
    return false;
  });
  if (matchesName || matchesReadme || matchesTree) {
    const named = scope !== null || readmeInstallsNpm(readme, unscoped) || readmeImports(readme, unscoped);
    return named ? "named" : "word";
  }
  return scope === owner && readmeUsesOwnerScope(readme, owner) ? "named" : "none";
}
var wordsOf = (value) => value.toLowerCase().match(/[a-z0-9]+/g) ?? [];
function npmLinkFiles(data) {
  const { npm, meta, readme, tree } = data;
  if (!npm || npm.provenanceMatchesRepo === true || !meta || readme === void 0 || !tree) return [];
  const mention = readmeOrPathsNameNpm(npm, meta, readme, tree);
  if (mention === "named") return [];
  const { scope, unscoped } = splitNpmName(npm.name);
  const nameWords = /* @__PURE__ */ new Set([...wordsOf(scope ?? ""), ...wordsOf(unscoped)]);
  const lastWord = wordsOf(unscoped).at(-1);
  const likeness = (dir) => {
    const words2 = new Set(wordsOf(dir));
    const shared = [...words2].filter((w) => nameWords.has(w)).length;
    return 2 * shared + (lastWord !== void 0 && words2.has(lastWord) ? 1 : 0);
  };
  const byDir = /* @__PURE__ */ new Map();
  let root = null;
  for (const { path } of tree.files) {
    const parts = path.split("/");
    const file = parts.at(-1).toLowerCase();
    const isManifest = file === "package.json";
    if (!isManifest && !(scope !== null && file === "readme.md")) continue;
    if (parts.length === 1) {
      if (isManifest) root = path;
      continue;
    }
    if (isSamplePath(path)) continue;
    const score = Math.max(likeness(parts.at(-2)), likeness(parts.at(-3) ?? "") - 1);
    if (score <= 0) continue;
    const dir = parts.slice(0, -1).join("/");
    if (isManifest || !byDir.has(dir)) byDir.set(dir, { path, score });
  }
  const nested = [...byDir.values()].sort((a, b) => b.score - a.score || a.path.length - b.path.length);
  const files = [...root ? [root] : [], ...nested.map((f) => f.path)];
  if (mention === "none") return files.slice(0, MAX_NPM_LINK_FILES);
  const own = files.find((path) => path.toLowerCase().split("/").at(-2) === unscoped);
  if (!own) return files.slice(0, 2);
  return root ? [own, root] : [own];
}
var NPM_REGISTRY = /^https?:\/\/registry\.(npmjs\.org|yarnpkg\.com)\/?$/i;
var NPM_NAME2 = /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;
function publishedName(manifestText) {
  let manifest;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    return null;
  }
  if (typeof manifest?.name !== "string") return null;
  const registry = manifest.publishConfig?.registry;
  if (manifest.private === true || typeof registry === "string" && !NPM_REGISTRY.test(registry)) return null;
  return manifest.name.toLowerCase();
}
function fileVouchesForNpm(npm, owner, file) {
  const { pkg, scope } = splitNpmName(npm.name);
  if (!isManifestPath(file.path)) return scope !== null && readmeHasToken(file.text.toLowerCase(), pkg);
  const name = publishedName(file.text);
  return name !== null && (name === pkg || scope === owner && name.startsWith(`@${owner}/`));
}
function otherNameInRepo(foo, tree, files) {
  const packages = tree.files.filter((f) => isManifestPath(f.path) && !isSamplePath(f.path));
  const isOnlyPackage = packages.length === 1 && !tree.truncated;
  for (const file of files) {
    const name = isManifestPath(file.path) ? publishedName(file.text) : null;
    if (!name || !NPM_NAME2.test(name)) continue;
    if (name.endsWith(`/${foo}`) || isOnlyPackage && packages[0].path === file.path) return name;
  }
  return null;
}
var npmRepositoryMismatch = (ctx) => {
  const npm = ctx.data.npm;
  if (!npm || npm.provenanceMatchesRepo === true) return null;
  if (ctx.data.readme === void 0 || ctx.data.tree === void 0) return null;
  const mention = readmeOrPathsNameNpm(npm, ctx.meta, ctx.data.readme, ctx.data.tree);
  if (mention === "named") return null;
  const owner = ctx.meta.owner.toLowerCase();
  const files = ctx.data.npmLinkFiles ?? [];
  if (files.some((f) => fileVouchesForNpm(npm, owner, f))) return null;
  const pkgDisplay = sanitizeInlineText(npm.name);
  const fullNameDisplay = sanitizeInlineText(ctx.meta.fullName);
  const provPhraseEn = npm.hasProvenance ? "has no matching provenance" : "has no provenance";
  const provPhraseZh = npm.hasProvenance ? "\u6CA1\u6709\u5339\u914D\u7684\u6765\u6E90\u8BC1\u660E" : "\u6CA1\u6709\u6765\u6E90\u8BC1\u660E";
  if (mention === "word") {
    const otherName = otherNameInRepo(npm.name.toLowerCase(), ctx.data.tree, files);
    if (!otherName) return null;
    const otherDisplay = sanitizeInlineText(otherName);
    return ev(
      "NPM_REPOSITORY_MISMATCH",
      "signal",
      40,
      {
        en: `npm package "${pkgDisplay}" ${provPhraseEn}, and ${fullNameDisplay} names its package "${otherDisplay}"`,
        zh: `npm \u5305 "${pkgDisplay}" ${provPhraseZh}\uFF0C\u800C ${fullNameDisplay} \u91CC\u7684\u5305\u540D\u662F "${otherDisplay}"`
      },
      {
        en: `"${pkgDisplay}" may be an older name of the same package, or somebody else may have taken the name, so that repository's reputation does not verify it. If you want the package that ${fullNameDisplay} publishes now, check "${otherDisplay}" instead.`,
        zh: `"${pkgDisplay}" \u53EF\u80FD\u662F\u540C\u4E00\u4E2A\u5305\u7684\u65E7\u540D\u5B57\uFF0C\u4E5F\u53EF\u80FD\u662F\u522B\u4EBA\u62A2\u5148\u5360\u7528\u7684\u540D\u5B57\uFF0C\u56E0\u6B64\u8BE5\u4ED3\u5E93\u7684\u4FE1\u8A89\u65E0\u6CD5\u8BC1\u660E\u6B64\u5305\u53EF\u4FE1\u3002\u5982\u679C\u60F3\u8981\u7684\u662F ${fullNameDisplay} \u73B0\u5728\u53D1\u5E03\u7684\u5305\uFF0C\u8BF7\u6539\u4E3A\u68C0\u67E5 "${otherDisplay}"\u3002`
      },
      { npmPackage: npm.name, claimedRepo: ctx.meta.fullName, repositoryPackage: otherName }
    );
  }
  return ev(
    "NPM_REPOSITORY_MISMATCH",
    "signal",
    40,
    {
      en: `npm package "${pkgDisplay}" ${provPhraseEn} and ${fullNameDisplay} does not mention it`,
      zh: `npm \u5305 "${pkgDisplay}" ${provPhraseZh}\uFF0C\u4E14 ${fullNameDisplay} \u672A\u63D0\u53CA\u8BE5\u5305`
    },
    {
      en: npm.hasProvenance ? `Any npm package can put any GitHub URL in package.json. Without npm provenance matching ${fullNameDisplay} or a reference from that repository, its reputation does not verify this package.` : `Any npm package can put any GitHub URL in package.json. Without npm provenance or a reference from ${fullNameDisplay}, that repository's reputation does not verify this package.`,
      zh: npm.hasProvenance ? `\u4EFB\u610F npm \u5305\u90FD\u53EF\u4EE5\u5728 package.json \u4E2D\u586B\u5199\u4EFB\u610F GitHub \u4ED3\u5E93\u5730\u5740\u3002\u5728\u7F3A\u5C11\u4E0E ${fullNameDisplay} \u5339\u914D\u7684 npm \u6765\u6E90\u8BC1\u660E\u4E14\u8BE5\u4ED3\u5E93\u672A\u5F15\u7528\u8BE5\u5305\u7684\u60C5\u51B5\u4E0B\uFF0C\u8BE5\u4ED3\u5E93\u7684\u4FE1\u8A89\u65E0\u6CD5\u8BC1\u660E\u6B64\u5305\u53EF\u4FE1\u3002` : `\u4EFB\u610F npm \u5305\u90FD\u53EF\u4EE5\u5728 package.json \u4E2D\u586B\u5199\u4EFB\u610F GitHub \u4ED3\u5E93\u5730\u5740\u3002\u5728\u7F3A\u5C11 npm \u6765\u6E90\u8BC1\u660E\u4E14 ${fullNameDisplay} \u672A\u5F15\u7528\u8BE5\u5305\u7684\u60C5\u51B5\u4E0B\uFF0C\u8BE5\u4ED3\u5E93\u7684\u4FE1\u8A89\u65E0\u6CD5\u8BC1\u660E\u6B64\u5305\u53EF\u4FE1\u3002`
    },
    { npmPackage: npm.name, claimedRepo: ctx.meta.fullName }
  );
};
var PYPI_PROJECT_FILES = /* @__PURE__ */ new Set(["pyproject.toml", "setup.py", "setup.cfg"]);
var MAX_PYPI_LINK_FILES = 3;
var PYPI_MANIFEST_PRIORITY = {
  "pyproject.toml": 0,
  "setup.cfg": 1,
  "setup.py": 2
};
function readmeOrPathsNamePypi(pypi, meta, readme, tree) {
  const pkgNorm = normalizePypiName(pypi.name);
  const pkgUnder = pkgNorm.replace(/-/g, "_");
  const pkgRaw = pypi.name.toLowerCase();
  const repoNorm = normalizePypiName(meta.name);
  const ownerNorm = normalizePypiName(meta.owner);
  const readmeL = readme.toLowerCase();
  const matchesName = repoNorm === pkgNorm || normalizePypiName(pypi.repository?.repo ?? "") === pkgNorm;
  const isPackageDir = (dir) => {
    const name = normalizePypiName(dir);
    return name === pkgNorm || `${repoNorm}-${name}` === pkgNorm || `${ownerNorm}-${name}` === pkgNorm;
  };
  const matchesReadme = [.../* @__PURE__ */ new Set([pkgNorm, pkgUnder, pkgRaw])].some((name) => readmeHasToken(readmeL, name));
  const matchesTree = pkgNorm.length >= 2 && !GENERIC_TREE_NAMES.has(pkgNorm) && !GENERIC_TREE_NAMES.has(pkgUnder) && tree.files.some((f) => {
    const parts = f.path.toLowerCase().split("/");
    const file = parts[parts.length - 1] ?? "";
    if (PYPI_PROJECT_FILES.has(file)) {
      return !isSamplePath(f.path) && parts.length >= 2 && isPackageDir(parts[parts.length - 2]);
    }
    if (file !== "__init__.py") return false;
    if (parts.length === 2) return normalizePypiName(parts[0]) === pkgNorm;
    if (parts.length === 3) return PACKAGE_ROOT_DIRS.has(parts[0]) && normalizePypiName(parts[1]) === pkgNorm;
    return false;
  });
  return matchesName || matchesReadme || matchesTree;
}
function pypiLinkFiles(data) {
  const { pypi, meta, readme, tree } = data;
  if (!pypi || !meta || readme === void 0 || !tree) return [];
  if (readmeOrPathsNamePypi(pypi, meta, readme, tree)) return [];
  const pkgNorm = normalizePypiName(pypi.name);
  const nameWords = new Set(wordsOf(pkgNorm));
  const lastWord = wordsOf(pkgNorm).at(-1);
  const likeness = (dir) => {
    const words2 = new Set(wordsOf(dir));
    const shared = [...words2].filter((w) => nameWords.has(w)).length;
    return 2 * shared + (lastWord !== void 0 && words2.has(lastWord) ? 1 : 0);
  };
  const rootFiles = [];
  const byDir = /* @__PURE__ */ new Map();
  for (const { path } of tree.files) {
    const parts = path.split("/");
    const file = parts.at(-1).toLowerCase();
    const priority = PYPI_MANIFEST_PRIORITY[file];
    if (priority === void 0) continue;
    if (parts.length === 1) {
      rootFiles.push({ path, priority });
      continue;
    }
    if (isSamplePath(path)) continue;
    const score = Math.max(likeness(parts.at(-2)), likeness(parts.at(-3) ?? "") - 1);
    if (score <= 0) continue;
    const dir = parts.slice(0, -1).join("/");
    const existing = byDir.get(dir);
    if (!existing || priority < existing.priority) {
      byDir.set(dir, { path, score, priority });
    }
  }
  rootFiles.sort((a, b) => a.priority - b.priority);
  const [primaryRoot, ...extraRoots] = rootFiles.map((f) => f.path);
  const nested = [...byDir.values()].sort(
    (a, b) => b.score - a.score || a.priority - b.priority || a.path.length - b.path.length
  );
  const files = [...primaryRoot ? [primaryRoot] : [], ...nested.map((f) => f.path), ...extraRoots];
  return files.slice(0, MAX_PYPI_LINK_FILES);
}
var MAX_SETUP_CALLS = 20;
var PYPROJECT_NAME_SECTIONS = /* @__PURE__ */ new Set(["project", "tool.poetry", "tool.flit.metadata"]);
function parsePyprojectNames(text) {
  const names = [];
  let section = "";
  let inMultilineString = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (inMultilineString) {
      if (line.includes(inMultilineString)) inMultilineString = null;
      continue;
    }
    if (!line || line.startsWith("#")) continue;
    const triple = line.match(/("""|''')/);
    if (triple?.[1]) {
      const delim = triple[1];
      const first = line.indexOf(delim);
      const second = line.indexOf(delim, first + 3);
      if (second === -1) inMultilineString = delim;
      continue;
    }
    if (line.startsWith("[")) {
      const end = line.indexOf("]");
      if (end === -1 || !/^\]?\s*(?:#|$)/.test(line.slice(end + 1))) continue;
      section = line[1] === "[" ? "" : line.slice(1, end).replace(/\s+/g, "").toLowerCase();
      continue;
    }
    if (!PYPROJECT_NAME_SECTIONS.has(section)) continue;
    const keyPattern = section === "tool.flit.metadata" ? /^(?:dist-name|module)\s*=\s*(.+)$/ : /^name\s*=\s*(.+)$/;
    const kv = line.match(keyPattern);
    if (!kv?.[1]) continue;
    const val = kv[1].match(/^"([^"\\]+)"(?:\s*#.*)?$/)?.[1] ?? kv[1].match(/^'([^']+)'(?:\s*#.*)?$/)?.[1];
    if (val) names.push(val.trim());
  }
  return names;
}
function parseSetupCfgNames(text) {
  const names = [];
  let inMetadata = false;
  for (const rawLine of text.split(/\r?\n/)) {
    if (/^\s/.test(rawLine)) continue;
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const header = line.match(/^\[([^\]]+)\](?:\s*[#;].*)?$/);
    if (header?.[1]) {
      inMetadata = header[1].trim().toLowerCase() === "metadata";
      continue;
    }
    if (!inMetadata) continue;
    const kv = line.match(/^name\s*[:=]\s*(.+)$/);
    if (!kv?.[1]) continue;
    const comment = kv[1].search(/\s[#;]/);
    const rawVal = (comment === -1 ? kv[1] : kv[1].slice(0, comment)).trim();
    const unquoted = rawVal.match(/^"([^"]+)"$/)?.[1] ?? rawVal.match(/^'([^']+)'$/)?.[1] ?? rawVal;
    if (unquoted && /^[a-z0-9][a-z0-9._-]*$/i.test(unquoted)) {
      names.push(unquoted);
    }
  }
  return names;
}
function extractSetupCallTopLevel(text, openParenIdx) {
  let depth = 1;
  let i = openParenIdx + 1;
  let out = "";
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "#") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const triple = text.slice(i, i + 3) === ch.repeat(3);
      const quoteLen = triple ? 3 : 1;
      const start = i;
      i += quoteLen;
      while (i < text.length) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (triple ? text.slice(i, i + 3) === ch.repeat(3) : text[i] === ch) {
          i += quoteLen;
          break;
        }
        i++;
      }
      if (depth === 1) out += text.slice(start, i);
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      depth++;
      i++;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
      if (depth === 1) out += " ";
      i++;
      continue;
    }
    if (depth === 1) out += ch;
    i++;
  }
  return out;
}
function parseSetupPyNames(text) {
  const names = [];
  const callRe = /(?:^|[^\w.])(?:(?:setuptools|distutils\.core)\.)?setup\s*\(/gm;
  let calls = 0;
  for (const match of text.matchAll(callRe)) {
    if (++calls > MAX_SETUP_CALLS) break;
    const idx = match.index ?? 0;
    const lineStart = text.lastIndexOf("\n", idx) + 1;
    if (text.slice(lineStart, idx).includes("#")) continue;
    const openParenIdx = idx + match[0].length - 1;
    const topLevel = extractSetupCallTopLevel(text, openParenIdx);
    const nameMatch = topLevel.match(
      /(?:^|[,;\s])name\s*=\s*(?:"([^"\\]+)"|'([^'\\]+)'|([A-Za-z_][A-Za-z0-9_]*)(?=\s*(?:,|$)))/
    );
    if (!nameMatch) continue;
    const literal = nameMatch[1] ?? nameMatch[2];
    if (literal) {
      names.push(literal.trim());
      continue;
    }
    const ident = nameMatch[3];
    if (ident) {
      const assignRe = new RegExp(`^${escapeRegExp(ident)}\\s*=\\s*(?:"([^"\\\\]+)"|'([^'\\\\]+)')`, "m");
      const assigned = text.match(assignRe);
      const val = assigned?.[1] ?? assigned?.[2];
      if (val) names.push(val.trim());
    }
  }
  return names;
}
function fileVouchesForPypi(pypi, file) {
  const pkgNorm = normalizePypiName(pypi.name);
  const base = file.path.split("/").at(-1)?.toLowerCase();
  let declared;
  if (base === "pyproject.toml") declared = parsePyprojectNames(file.text);
  else if (base === "setup.cfg") declared = parseSetupCfgNames(file.text);
  else if (base === "setup.py") declared = parseSetupPyNames(file.text);
  else return false;
  return declared.some((name) => normalizePypiName(name) === pkgNorm);
}
var pypiRepositoryMismatch = (ctx) => {
  const pypi = ctx.data.pypi;
  if (!pypi) return null;
  if (ctx.data.readme === void 0 || ctx.data.tree === void 0) return null;
  if (readmeOrPathsNamePypi(pypi, ctx.meta, ctx.data.readme, ctx.data.tree)) return null;
  const files = ctx.data.pypiLinkFiles ?? [];
  if (files.some((f) => fileVouchesForPypi(pypi, f))) return null;
  const pkgDisplay = sanitizeInlineText(pypi.name);
  const fullNameDisplay = sanitizeInlineText(ctx.meta.fullName);
  return ev(
    "PYPI_REPOSITORY_MISMATCH",
    "signal",
    40,
    {
      en: `PyPI package "${pkgDisplay}" is not mentioned by ${fullNameDisplay}`,
      zh: `PyPI \u5305 "${pkgDisplay}" \u672A\u88AB ${fullNameDisplay} \u63D0\u53CA`
    },
    {
      en: `Any PyPI package can put any GitHub URL in project_urls. Without a reference from ${fullNameDisplay}, that repository's reputation does not verify this package.`,
      zh: `\u4EFB\u610F PyPI \u5305\u90FD\u53EF\u4EE5\u5728 project_urls \u4E2D\u586B\u5199\u4EFB\u610F GitHub \u4ED3\u5E93\u5730\u5740\u3002\u5728 ${fullNameDisplay} \u672A\u5F15\u7528\u8BE5\u5305\u7684\u60C5\u51B5\u4E0B\uFF0C\u8BE5\u4ED3\u5E93\u7684\u4FE1\u8A89\u65E0\u6CD5\u8BC1\u660E\u6B64\u5305\u53EF\u4FE1\u3002`
    },
    { pypiPackage: pypi.name, claimedRepo: ctx.meta.fullName }
  );
};
var pagesRedirect = (ctx) => {
  const owner = ctx.meta.owner.toLowerCase();
  const hit = ctx.readme?.clickable.find(
    (l) => l.kind === "pages" && l.url.toLowerCase().includes(`${owner}.github.io`) && /download|get it|install|setup|下载/.test(l.context)
  );
  if (!hit) return null;
  const urlDisplay = sanitizeInlineText(hit.url);
  return ev(
    "PAGES_DOWNLOAD_REDIRECT",
    "signal",
    15,
    { en: "Download button leads to a GitHub Pages site", zh: "\u4E0B\u8F7D\u6309\u94AE\u8DF3\u5230 GitHub Pages \u9875\u9762" },
    {
      en: `${urlDisplay}. Lures use Pages sites as redirectors that keep working after the repo is reported.`,
      zh: `${urlDisplay}\u3002\u8BF1\u9975\u5E38\u7528 Pages \u7AD9\u70B9\u505A\u8DF3\u8F6C\uFF0C\u4ED3\u5E93\u88AB\u4E3E\u62A5\u540E\u8DF3\u8F6C\u9875\u4ECD\u7136\u6709\u6548\u3002`
    },
    { url: hit.url }
  );
};
function evaluateBypassWarnings(hits, docName) {
  if (hits.length === 0) return null;
  return ev(
    "BYPASS_WARNINGS_COACHING",
    "signal",
    Math.min(25, hits.length * 12),
    {
      en: `${docName} coaches you past security warnings`,
      zh: `${docName} \u6559\u4F60\u7ED5\u8FC7\u5B89\u5168\u8B66\u544A`
    },
    {
      en: `Found instructions for ${formatPatternList(hits, RUN_ANYWAY_LABELS, "en")}. Legitimate ${docName === "SKILL.md" ? "skills" : "projects"} rarely tell users to ignore OS security prompts, disable antivirus, or skip technical checks.`,
      zh: `\u53D1\u73B0\u4EE5\u4E0B\u5F15\u5BFC\uFF1A${formatPatternList(hits, RUN_ANYWAY_LABELS, "zh")}\u3002\u6B63\u89C4${docName === "SKILL.md" ? "\u6280\u80FD" : "\u9879\u76EE"}\u5F88\u5C11\u4F1A\u8BA9\u7528\u6237\u5FFD\u7565\u7CFB\u7EDF\u5B89\u5168\u8B66\u544A\u3001\u5173\u95ED\u6740\u6BD2\u8F6F\u4EF6\u6216\u8DF3\u8FC7\u68C0\u67E5\u3002`
    },
    { hits }
  );
}
var runAnyway = (ctx) => evaluateBypassWarnings(cachedRunAnywayHits(ctx), "README");
var keepalive = (ctx) => {
  const recent = (ctx.data.commits ?? []).slice(0, 5);
  if (recent.length < 3) return null;
  const owner = ctx.meta.owner.toLowerCase();
  const readmeOnly = recent.filter(
    (c) => (c.authorLogin ?? c.authorName ?? "").toLowerCase() === owner && README_ONLY_MSG.test(c.message.trim())
  );
  if (readmeOnly.length < 3) return null;
  return ev(
    "README_ONLY_ACTIVITY",
    "signal",
    10,
    { en: "Recent activity is only README edits", zh: "\u6700\u8FD1\u7684\u63D0\u4EA4\u5168\u662F\u6539 README" },
    {
      en: `${readmeOnly.length} of the last ${recent.length} commits are "Update README.md". Lure operators bump the README to look maintained and to rotate download links.`,
      zh: `\u6700\u8FD1 ${recent.length} \u6B21\u63D0\u4EA4\u91CC\u6709 ${readmeOnly.length} \u6B21\u662F"Update README.md"\u3002\u8BF1\u9975\u8FD0\u8425\u8005\u9760\u6539 README \u88C5\u4F5C\u6709\u4EBA\u7EF4\u62A4\uFF0C\u5E76\u8F6E\u6362\u4E0B\u8F7D\u94FE\u63A5\u3002`
    }
  );
};
var lookalikeOwner = (ctx) => {
  const imp = ctx.data.impersonation;
  if (!imp || imp.ownerDistance === void 0 || imp.ownerDistance < 1 || imp.ownerDistance > 2) return null;
  const origDisplay = sanitizeInlineText(imp.original);
  const origOwner = sanitizeInlineText(imp.original.split("/")[0] ?? "");
  return ev(
    "LOOKALIKE_OWNER",
    "signal",
    40,
    { en: `Owner name is one or two characters away from ${origOwner}`, zh: `\u4F5C\u8005\u540D\u548C ${origOwner} \u53EA\u5DEE\u4E00\u4E24\u4E2A\u5B57\u7B26` },
    {
      en: `${origDisplay} has ${imp.originalStars.toLocaleString("en")} stars and the same repository name. Check you have the right one.`,
      zh: `${origDisplay} \u6709 ${imp.originalStars.toLocaleString("en")} \u661F\uFF0C\u4ED3\u5E93\u540D\u5B8C\u5168\u76F8\u540C\u3002\u786E\u8BA4\u4F60\u627E\u7684\u662F\u54EA\u4E00\u4E2A\u3002`
    },
    { original: imp.original, distance: imp.ownerDistance }
  );
};
var sameNameAsPopular = (ctx) => {
  const imp = ctx.data.impersonation;
  if (imp?.method !== "same-name") return null;
  if (imp.ownerDistance !== void 0 && imp.ownerDistance >= 1 && imp.ownerDistance <= 2) return null;
  const origDisplay = sanitizeInlineText(imp.original);
  return ev(
    "SAME_NAME_AS_POPULAR",
    "signal",
    5,
    {
      en: `A much more popular repository has the same name: ${origDisplay}`,
      zh: `\u6709\u4E00\u4E2A\u70ED\u95E8\u5F97\u591A\u7684\u540C\u540D\u4ED3\u5E93\uFF1A${origDisplay}`
    },
    {
      en: `${origDisplay} has ${imp.originalStars.toLocaleString("en")} stars. If you were looking for that project, this is not it.`,
      zh: `${origDisplay} \u6709 ${imp.originalStars.toLocaleString("en")} \u661F\u3002\u5982\u679C\u4F60\u8981\u627E\u7684\u662F\u90A3\u4E2A\u9879\u76EE\uFF0C\u8FD9\u4E2A\u4E0D\u662F\u3002`
    },
    { original: imp.original, originalStars: imp.originalStars }
  );
};
var issuesDisabled = ({ meta }) => {
  if (meta.hasIssues || meta.archived || meta.fork) return null;
  return ev(
    "ISSUES_DISABLED",
    "signal",
    8,
    { en: "Issues are turned off", zh: "Issues \u88AB\u5173\u95ED\u4E86" },
    { en: "Nobody can report a problem on this repository.", zh: "\u522B\u4EBA\u6CA1\u6CD5\u5728\u8FD9\u4E2A\u4ED3\u5E93\u91CC\u62A5\u544A\u95EE\u9898\u3002" }
  );
};
var newOwner = (ctx) => {
  const o = ctx.data.owner;
  if (!o?.createdAt) return null;
  const age = daysBetween(o.createdAt, ctx.now);
  if (age >= 30) return null;
  return ev(
    "NEW_ACCOUNT",
    "signal",
    10,
    { en: "Owner account is less than a month old", zh: "\u4F5C\u8005\u8D26\u53F7\u6CE8\u518C\u4E0D\u5230\u4E00\u4E2A\u6708" },
    { en: `Created ${Math.max(0, Math.round(age))} days ago.`, zh: `${Math.max(0, Math.round(age))} \u5929\u524D\u6CE8\u518C\u3002` },
    { ageDays: Math.round(age) }
  );
};
var throwawayOwner = (ctx) => {
  const o = ctx.data.owner;
  if (!o || o.type === "Organization" || o.followers === null || o.publicRepos === null) return null;
  if (o.followers > 0 || o.publicRepos > 3) return null;
  return ev(
    "THROWAWAY_ACCOUNT",
    "signal",
    5,
    { en: "Owner has no followers and almost no repositories", zh: "\u4F5C\u8005\u6CA1\u6709\u5173\u6CE8\u8005\uFF0C\u51E0\u4E4E\u6CA1\u6709\u522B\u7684\u4ED3\u5E93" },
    {
      en: `${o.followers} followers, ${o.publicRepos} public repos.`,
      zh: `${o.followers} \u4E2A\u5173\u6CE8\u8005\uFF0C${o.publicRepos} \u4E2A\u516C\u5F00\u4ED3\u5E93\u3002`
    }
  );
};
var generatedUsername = ({ meta }) => {
  if (!/^(?:[A-Za-z]{12,}|[A-Za-z]{4,}-[A-Za-z]{4,})\d{3}$/.test(meta.owner)) return null;
  const ownerDisplay = sanitizeInlineText(meta.owner);
  return ev(
    "GENERATED_USERNAME",
    "signal",
    8,
    { en: "Username looks machine-generated", zh: "\u7528\u6237\u540D\u50CF\u662F\u6279\u91CF\u751F\u6210\u7684" },
    {
      en: `"${ownerDisplay}" follows the concatenated-words-plus-three-digits pattern commonly seen across bulk-created lure accounts.`,
      zh: `"${ownerDisplay}"\u7B26\u5408"\u62FC\u63A5\u5355\u8BCD + \u4E09\u4F4D\u6570\u5B57"\u7684\u547D\u540D\u6A21\u5F0F\uFF0C\u5E38\u89C1\u4E8E\u6279\u91CF\u6CE8\u518C\u7684\u4EFF\u5192\u8BF1\u9975\u8D26\u53F7\u3002`
    }
  );
};
function packageAgeHours(ts, now) {
  if (typeof ts !== "string" || !ts.trim()) return null;
  const ms = Date.parse(ts);
  if (!Number.isFinite(ms)) return null;
  const hours = (now.getTime() - ms) / 36e5;
  if (hours < 0) return null;
  return hours;
}
function formatAgeDuration(hours, lang) {
  if (hours < 1) {
    const mins = Math.max(0, Math.round(hours * 60));
    return lang === "zh" ? `${mins} \u5206\u949F` : `${mins} minute${mins === 1 ? "" : "s"}`;
  }
  const rounded = Math.round(hours);
  return lang === "zh" ? `${rounded} \u5C0F\u65F6` : `${rounded} hour${rounded === 1 ? "" : "s"}`;
}
function newlyPublishedPackageEvidence(data, now, minPackageAgeHours = DEFAULT_MIN_PACKAGE_AGE_HOURS) {
  const threshold = typeof minPackageAgeHours === "number" && Number.isFinite(minPackageAgeHours) ? minPackageAgeHours : DEFAULT_MIN_PACKAGE_AGE_HOURS;
  if (threshold <= 0) return null;
  const pkg = data.npm ? { ecosystem: "npm", ...data.npm } : data.pypi ? { ecosystem: "PyPI", ...data.pypi } : null;
  if (!pkg) return null;
  const pkgDisplay = sanitizeInlineText(pkg.name, 120);
  const verDisplay = pkg.latest ? sanitizeInlineText(pkg.latest, 80) : "";
  const thresholdEn = `${threshold} hour${threshold === 1 ? "" : "s"}`;
  const createdAgeHours = packageAgeHours(pkg.createdAt, now);
  if (createdAgeHours !== null && createdAgeHours < threshold) {
    return ev(
      "NEWLY_PUBLISHED_PACKAGE",
      "signal",
      30,
      {
        en: `${pkg.ecosystem} package is less than ${thresholdEn} old`,
        zh: `${pkg.ecosystem} \u5305\u9996\u6B21\u53D1\u5E03\u4E0D\u5230 ${threshold} \u5C0F\u65F6`
      },
      {
        en: `${pkgDisplay} was first published ${formatAgeDuration(createdAgeHours, "en")} ago (minimum age threshold: ${threshold}h).`,
        zh: `${pkgDisplay} \u9996\u6B21\u53D1\u5E03\u4E8E ${formatAgeDuration(createdAgeHours, "zh")} \u524D\uFF08\u6700\u4F4E\u5305\u9F84\u9608\u503C\uFF1A${threshold} \u5C0F\u65F6\uFF09\u3002`
      },
      {
        ecosystem: pkg.ecosystem.toLowerCase(),
        package: pkg.name,
        ...pkg.latest ? { version: pkg.latest } : {},
        kind: "package-created",
        createdAt: pkg.createdAt,
        ...pkg.publishedAt ? { publishedAt: pkg.publishedAt } : {},
        ageHours: Math.round(createdAgeHours * 10) / 10,
        minPackageAgeHours: threshold
      }
    );
  }
  const publishedAgeHours = packageAgeHours(pkg.publishedAt, now);
  if (publishedAgeHours !== null && publishedAgeHours < threshold) {
    const versionSuffix = verDisplay ? `@${verDisplay}` : "";
    return ev(
      "NEWLY_PUBLISHED_PACKAGE",
      "signal",
      15,
      {
        en: `Latest ${pkg.ecosystem} release is less than ${thresholdEn} old`,
        zh: `\u6700\u65B0 ${pkg.ecosystem} \u7248\u672C\u53D1\u5E03\u4E0D\u5230 ${threshold} \u5C0F\u65F6`
      },
      {
        en: `${pkgDisplay}${versionSuffix} was published ${formatAgeDuration(publishedAgeHours, "en")} ago (minimum age threshold: ${threshold}h).`,
        zh: `${pkgDisplay}${versionSuffix} \u53D1\u5E03\u4E8E ${formatAgeDuration(publishedAgeHours, "zh")} \u524D\uFF08\u6700\u4F4E\u5305\u9F84\u9608\u503C\uFF1A${threshold} \u5C0F\u65F6\uFF09\u3002`
      },
      {
        ecosystem: pkg.ecosystem.toLowerCase(),
        package: pkg.name,
        ...pkg.latest ? { version: pkg.latest } : {},
        kind: "latest-release",
        ...pkg.createdAt ? { createdAt: pkg.createdAt } : {},
        publishedAt: pkg.publishedAt,
        ageHours: Math.round(publishedAgeHours * 10) / 10,
        minPackageAgeHours: threshold
      }
    );
  }
  return null;
}
var newlyPublishedPackage = (ctx) => newlyPublishedPackageEvidence(ctx.data, ctx.now, ctx.minPackageAgeHours);
var verifiedOrg = ({ data }) => {
  if (!(data.owner?.type === "Organization" && data.owner.isVerified)) return null;
  const login = sanitizeInlineText(data.owner.login);
  const blog = data.owner.blog ? sanitizeInlineText(data.owner.blog) : "";
  return ev(
    "VERIFIED_ORGANIZATION",
    "trust",
    -40,
    { en: "Published by a GitHub organization with a verified domain", zh: "\u7531\u5DF2\u9A8C\u8BC1\u57DF\u540D\u7684 GitHub \u7EC4\u7EC7\u53D1\u5E03" },
    { en: `${login}${blog ? ` (${blog})` : ""}.`, zh: `${login}${blog ? `\uFF08${blog}\uFF09` : ""}\u3002` }
  );
};
var mcpRegistry = ({ data }) => {
  const reg = data.mcpRegistry;
  if (!reg?.listed) return null;
  const domain = reg.names.find(isDomainNamespace);
  const displayName = sanitizeInlineText(domain ?? reg.names[0] ?? "");
  return ev(
    "OFFICIAL_MCP_REGISTRY",
    "trust",
    domain ? -25 : -5,
    { en: "Listed in the official MCP Registry", zh: "\u5DF2\u767B\u8BB0\u5728\u5B98\u65B9 MCP Registry" },
    domain ? {
      en: `As ${displayName}, a namespace that requires proving control of the domain.`,
      zh: `\u767B\u8BB0\u540D\u4E3A ${displayName}\uFF0C\u8FD9\u4E2A\u547D\u540D\u7A7A\u95F4\u9700\u8981\u8BC1\u660E\u5BF9\u57DF\u540D\u7684\u63A7\u5236\u6743\u3002`
    } : {
      en: `As ${displayName}. This only proves control of the GitHub account.`,
      zh: `\u767B\u8BB0\u540D\u4E3A ${displayName}\uFF0C\u53EA\u80FD\u8BC1\u660E\u63A7\u5236\u4E86\u8BE5 GitHub \u8D26\u53F7\u3002`
    },
    { names: reg.names }
  );
};
var ciReleases = (ctx) => {
  const { ci, checksums } = ciBuiltReleases(ctx);
  if (!ci) return null;
  return ev(
    "CI_BUILT_RELEASES",
    "trust",
    checksums ? -15 : -10,
    { en: "Release files are built by CI", zh: "\u53D1\u5E03\u6587\u4EF6\u7531 CI \u81EA\u52A8\u6784\u5EFA" },
    {
      en: `Uploaded by a bot account${checksums ? ", with checksum or signature files" : ""}.`,
      zh: `\u7531\u673A\u5668\u4EBA\u8D26\u53F7\u4E0A\u4F20${checksums ? "\uFF0C\u5E76\u9644\u5E26\u6821\u9A8C\u548C\u6216\u7B7E\u540D\u6587\u4EF6" : ""}\u3002`
    }
  );
};
var establishedOwner = (ctx) => {
  const o = ctx.data.owner;
  if (!o?.createdAt || o.followers === null) return null;
  const years = daysBetween(o.createdAt, ctx.now) / 365;
  if (years < 3 || o.followers < 100) return null;
  return ev(
    "ESTABLISHED_OWNER",
    "trust",
    -15,
    { en: "Owner is an established account", zh: "\u4F5C\u8005\u662F\u957F\u671F\u6D3B\u8DC3\u7684\u8D26\u53F7" },
    {
      en: `${Math.floor(years)} years old, ${o.followers.toLocaleString("en")} followers.`,
      zh: `\u6CE8\u518C ${Math.floor(years)} \u5E74\uFF0C${o.followers.toLocaleString("en")} \u4E2A\u5173\u6CE8\u8005\u3002`
    }
  );
};
var organicEngagement = ({ meta }) => {
  if (!hasOrganicEngagement(meta)) return null;
  return ev(
    "ORGANIC_ENGAGEMENT",
    "trust",
    -10,
    { en: "People fork, watch and file issues", zh: "\u6709\u4EBA fork\u3001\u5173\u6CE8\u5E76\u63D0\u4EA4 issue" },
    {
      en: `${meta.forks} forks, ${meta.watchers} watchers, ${meta.openIssues} open issues/PRs.`,
      zh: `${meta.forks} \u4E2A fork\u3001${meta.watchers} \u4E2A\u5173\u6CE8\u8005\u3001${meta.openIssues} \u4E2A\u672A\u5173\u95ED\u7684 issue/PR\u3002`
    }
  );
};
var npmProvenance = ({ data }) => {
  if (!(data.npm?.hasProvenance && data.npm.provenanceMatchesRepo === true && data.npm.repository)) return null;
  const pkg = sanitizeInlineText(data.npm.name);
  const ver = sanitizeInlineText(data.npm.latest ?? "");
  return ev(
    "NPM_PROVENANCE",
    "trust",
    -15,
    { en: "npm package was published with provenance", zh: "npm \u5305\u5E26\u6709\u6765\u6E90\u8BC1\u660E\uFF08provenance\uFF09" },
    {
      en: `${pkg}@${ver} carries a provenance attestation matching this repository (repository checked, signature not verified).`,
      zh: `${pkg}@${ver} \u9644\u5E26\u4E0E\u8BE5\u4ED3\u5E93\u5339\u914D\u7684\u6765\u6E90\u8BC1\u660E\uFF08\u5DF2\u6838\u5BF9\u4ED3\u5E93\uFF0C\u672A\u9A8C\u8BC1\u7B7E\u540D\uFF09\u3002`
    }
  );
};
var RULES = [
  knownMalicious,
  readmeArchiveLure,
  obfuscatedInstall,
  clonedHistory,
  archiveCta,
  archiveInTree,
  lureStyleArchiveName,
  redirectsToOtherRepo,
  filehostDownload,
  npmRepositoryMismatch,
  pypiRepositoryMismatch,
  agentArtifactAsBinary,
  starBurst,
  popularityWithoutEngagement,
  piracyTerms,
  fakeBadges,
  pagesRedirect,
  runAnyway,
  keepalive,
  lookalikeOwner,
  sameNameAsPopular,
  issuesDisabled,
  newOwner,
  throwawayOwner,
  generatedUsername,
  newlyPublishedPackage,
  verifiedOrg,
  mcpRegistry,
  ciReleases,
  establishedOwner,
  organicEngagement,
  npmProvenance
];
function isRuleSuppressed(e, disabledRules) {
  if (!disabledRules || disabledRules.size === 0) return false;
  if (e.severity === "critical") return false;
  return disabledRules.has(e.ruleId.toUpperCase());
}
function runRules(data, now = /* @__PURE__ */ new Date(), opts = {}) {
  const minPackageAgeHours = opts.minPackageAgeHours ?? DEFAULT_MIN_PACKAGE_AGE_HOURS;
  const disabledRules = opts.disabledRules;
  if (!data.meta) return data.ioc ? [knownMalicious({ data, meta: void 0, readme: null, now })] : [];
  const canonicalRef = { owner: data.meta.owner, repo: data.meta.name };
  const sameAsCanonical = data.ref.owner.toLowerCase() === canonicalRef.owner.toLowerCase() && data.ref.repo.toLowerCase() === canonicalRef.repo.toLowerCase();
  const aliases = sameAsCanonical ? [] : [data.ref];
  const selfOwners = [.../* @__PURE__ */ new Set([canonicalRef.owner.toLowerCase(), ...aliases.map((a) => a.owner.toLowerCase())])];
  const ctx = {
    data,
    meta: data.meta,
    readme: data.readme !== void 0 ? readmeStats(data.readme, canonicalRef, aliases) : null,
    now,
    minPackageAgeHours,
    selfOwners
  };
  const out = [];
  for (const rule of RULES) {
    const e = rule(ctx);
    if (e && !isRuleSuppressed(e, disabledRules)) out.push(e);
  }
  return out;
}
function runLocalMarkdownRules(markdown, ref, opts = {}) {
  const stats = readmeStats(markdown, ref);
  const coaching = runAnywayHits(markdown);
  const disabledRules = opts.disabledRules;
  const out = [];
  const push = (e) => {
    if (e && !isRuleSuppressed(e, disabledRules)) out.push(e);
  };
  const archiveLure = evaluateArchiveLure(stats, stats.lureArchiveLinks, coaching, false, "SKILL.md");
  push(archiveLure);
  push(evaluateObfuscatedInstall(markdown, "SKILL.md"));
  if (!archiveLure) {
    push(evaluateArchiveDownloadLink(stats.lureArchiveLinks, "SKILL.md"));
  }
  push(evaluateFilehostDownload(stats, "SKILL.md"));
  push(evaluateFakeBadges(markdown, "SKILL.md"));
  push(evaluateBypassWarnings(coaching, "SKILL.md"));
  return out;
}

// src/collect.ts
var MAX_README_BYTES = 512 * 1024;
var SPECULATIVE_SEARCH_MIN_REMAINING = 5;
function sameNameSearchPath(repoName) {
  const q = encodeURIComponent(`${repoName} in:name fork:false`);
  return `/search/repositories?q=${q}&sort=stars&order=desc&per_page=5`;
}
function startSpeculativeSearch(gh, repoName) {
  return gh.json(sameNameSearchPath(repoName)).then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error })
  );
}
var IMPERSONATION_MAX_STARS = 5e4;
function skipsImpersonation(meta) {
  return meta.fork || meta.stars >= IMPERSONATION_MAX_STARS;
}
function parseMeta(j) {
  return {
    fullName: j.full_name,
    owner: j.owner?.login ?? String(j.full_name).split("/")[0],
    ownerType: j.owner?.type ?? "User",
    name: j.name,
    description: j.description ?? "",
    fork: Boolean(j.fork),
    parent: j.parent?.full_name ?? null,
    archived: Boolean(j.archived),
    stars: j.stargazers_count ?? 0,
    forks: j.forks_count ?? 0,
    watchers: typeof j.subscribers_count === "number" ? j.subscribers_count : null,
    openIssues: j.open_issues_count ?? 0,
    hasIssues: j.has_issues !== false,
    topics: Array.isArray(j.topics) ? j.topics : [],
    createdAt: j.created_at,
    defaultBranch: j.default_branch ?? "HEAD"
  };
}
function parseOwner(j) {
  return {
    login: j.login,
    type: j.type ?? "User",
    createdAt: j.created_at ?? null,
    followers: typeof j.followers === "number" ? j.followers : null,
    publicRepos: typeof j.public_repos === "number" ? j.public_repos : null,
    isVerified: typeof j.is_verified === "boolean" ? j.is_verified : null,
    blog: j.blog || null
  };
}
function parseStarHistory(weeks) {
  const out = [];
  for (const w of weeks) {
    const start = Number(w.week);
    const days = Array.isArray(w.days) ? w.days : [];
    days.forEach((count, i) => {
      out.push({ date: new Date((start + i * 86400) * 1e3).toISOString().slice(0, 10), count: Number(count) || 0 });
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
function parseCommits(list) {
  return list.map((c) => ({
    sha: c.sha,
    authorLogin: c.author?.login ?? null,
    authorName: c.commit?.author?.name ?? null,
    message: String(c.commit?.message ?? "").split("\n")[0] ?? ""
  }));
}
function parseReleases(list) {
  return list.map((r) => ({
    tagName: typeof r.tag_name === "string" ? r.tag_name : "",
    draft: Boolean(r.draft),
    prerelease: Boolean(r.prerelease),
    assets: (r.assets ?? []).map((a) => ({
      name: a.name,
      uploader: a.uploader?.login ?? null
    }))
  }));
}
function parseTree(j) {
  return {
    truncated: Boolean(j.truncated),
    files: (j.tree ?? []).filter((t) => t.type === "blob").map((t) => ({ path: t.path, size: t.size ?? 0 }))
  };
}
function isBot(login) {
  return /\[bot\]$/i.test(login) || ["web-flow", "github-actions", "dependabot"].includes(login.toLowerCase());
}
async function nullIfBlocked(probe) {
  try {
    return await probe;
  } catch (err) {
    if (err instanceof HttpStatusError && (err.reason === "forbidden" || err.reason === "legal-unavailable"))
      return null;
    throw err;
  }
}
async function findImpersonation(gh, meta, commits, speculativeSearch) {
  if (skipsImpersonation(meta)) return null;
  const self = meta.fullName.toLowerCase();
  const ownerL = meta.owner.toLowerCase();
  const foreign = commits?.find(
    (c) => c.authorLogin && c.authorLogin.toLowerCase() !== ownerL && !isBot(c.authorLogin)
  );
  if (foreign?.authorLogin) {
    const orig = await nullIfBlocked(gh.json(`/repos/${foreign.authorLogin}/${meta.name}`));
    if (orig && String(orig.full_name).toLowerCase() !== self && (orig.stargazers_count ?? 0) >= Math.max(50, meta.stars * 10)) {
      const commit = await nullIfBlocked(
        gh.get(`/repos/${orig.full_name}/commits/${foreign.sha}`, "application/vnd.github.sha")
      );
      if (commit) {
        return {
          original: orig.full_name,
          originalStars: orig.stargazers_count,
          method: "copied-history",
          copiedSha: foreign.sha,
          ownerDistance: levenshtein(String(orig.owner?.login ?? ""), meta.owner)
        };
      }
    }
  }
  if (meta.stars < 2e3 && meta.name.length >= 4) {
    let s;
    if (speculativeSearch) {
      const result = await speculativeSearch;
      if (!result.ok) throw result.error;
      s = result.value;
    } else {
      s = await gh.json(sameNameSearchPath(meta.name));
    }
    const hit = (s?.items ?? []).find(
      (i) => String(i.name).toLowerCase() === meta.name.toLowerCase() && String(i.full_name).toLowerCase() !== self && (i.stargazers_count ?? 0) >= Math.max(200, meta.stars * 20)
    );
    if (hit) {
      if (foreign) {
        try {
          const commit = await gh.get(`/repos/${hit.full_name}/commits/${foreign.sha}`, "application/vnd.github.sha");
          if (commit) {
            return {
              original: hit.full_name,
              originalStars: hit.stargazers_count,
              method: "copied-history",
              copiedSha: foreign.sha,
              ownerDistance: levenshtein(String(hit.owner?.login ?? ""), meta.owner)
            };
          }
        } catch {
        }
      }
      return {
        original: hit.full_name,
        originalStars: hit.stargazers_count,
        method: "same-name",
        ownerDistance: levenshtein(String(hit.owner?.login ?? ""), meta.owner)
      };
    }
  }
  return null;
}
async function collectRepo(ref, deps) {
  const { gh } = deps;
  const data = {
    ref,
    ...deps.npm ? { npm: deps.npm } : {},
    ...deps.pypi ? { pypi: deps.pypi } : {},
    missing: [],
    rateLimited: false,
    notFound: false
  };
  const failures = [];
  let extraStale = false;
  let extraStaleFetchedAt = null;
  const iocDisabled = deps.iocDisabled ?? deps.ioc === null;
  const iocPromise = Promise.resolve(deps.ioc).catch(() => null);
  const applyIoc = (store, ...refs) => {
    data.ioc = null;
    for (const r of refs) {
      const hit = store?.lookup(r);
      if (hit) {
        data.ioc = hit;
        break;
      }
    }
    if (iocDisabled) return;
    if (!store || store.missingPublic || store.loaded.length + store.stale.length === 0) {
      data.missing.push("ioc");
    } else if (store.stale.length > 0) {
      data.iocStale = true;
      if (store.staleFetchedAt) {
        data.iocStaleFetchedAt = new Date(store.staleFetchedAt).toISOString();
      }
    }
  };
  const recordExtraStale = (fetchedAt) => {
    extraStale = true;
    if (extraStaleFetchedAt === null || fetchedAt < extraStaleFetchedAt) {
      extraStaleFetchedAt = fetchedAt;
    }
  };
  const finalize = () => {
    if (failures.length > 0) data.failures = failures;
    if (gh.tokenInvalid) data.tokenInvalid = true;
    if ((data.rateLimited || gh.rateLimited) && gh.coreResetAt) {
      data.resetAt = new Date(gh.coreResetAt).toISOString();
    }
    const stale = gh.stale || extraStale;
    if (stale) {
      data.stale = true;
      const oldest = gh.staleFetchedAt !== null && extraStaleFetchedAt !== null ? Math.min(gh.staleFetchedAt, extraStaleFetchedAt) : gh.staleFetchedAt ?? extraStaleFetchedAt;
      if (oldest !== null) data.staleFetchedAt = new Date(oldest).toISOString();
    }
    if (!gh.hasActiveToken) data.unauthenticated = true;
    return data;
  };
  const note = (name, err) => {
    data.missing.push(name);
    const classified = classifyError(err);
    failures.push({
      collector: name,
      reason: classified.reason,
      ...classified.status !== void 0 ? { status: classified.status } : {}
    });
    if (err instanceof RateLimitError || classified.reason === "rate-limit") data.rateLimited = true;
  };
  let metaJson;
  try {
    metaJson = await gh.json(`/repos/${ref.owner}/${ref.repo}`);
  } catch (err) {
    note("meta", err);
    applyIoc(await iocPromise, ref);
    return finalize();
  }
  if (!metaJson) {
    data.notFound = true;
    applyIoc(await iocPromise, ref);
    return finalize();
  }
  const meta = parseMeta(metaJson);
  data.meta = meta;
  const canonicalRef = { owner: meta.owner, repo: meta.name };
  const base = `/repos/${meta.fullName}`;
  const ownerPath = meta.ownerType === "Organization" ? `/orgs/${meta.owner}` : `/users/${meta.owner}`;
  const createdMs = Date.parse(meta.createdAt);
  const ageDays = Number.isFinite(createdMs) ? ((deps.now ?? /* @__PURE__ */ new Date()).getTime() - createdMs) / 864e5 : Number.NaN;
  const needsStarHistory = meta.stars >= 100 && Number.isFinite(ageDays) && ageDays <= 30 * 7 - 7;
  const needsMcpRegistry = !deps.skipRegistry && /mcp/i.test(`${meta.name} ${meta.description} ${meta.topics.join(" ")}`) && looksLikeAgentArtifact(meta);
  const canSpeculateSearch = !meta.fork && meta.stars < 2e3 && meta.name.length >= 4 && gh.hasActiveToken && !gh.isWaitOnSearchLimit && !gh.searchRateLimited && (gh.searchRemaining === null || gh.searchRemaining >= SPECULATIVE_SEARCH_MIN_REMAINING) && !gh.signal?.aborted;
  const runTask = async (name, fn) => {
    try {
      await fn();
    } catch (err) {
      note(name, err);
    }
  };
  const readmeTask = runTask("readme", async () => {
    const raw = await gh.text(`${base}/readme`, "application/vnd.github.raw", MAX_README_BYTES) ?? "";
    data.readme = raw.length > MAX_README_BYTES ? raw.slice(0, MAX_README_BYTES) : raw;
  });
  const treeTask = runTask("tree", async () => {
    const branch = meta.defaultBranch.split("/").map(encodeURIComponent).join("/");
    const t = await gh.json(`${base}/git/trees/${branch}?recursive=1`);
    data.tree = t ? parseTree(t) : { truncated: false, files: [] };
  });
  const commitsPerPage = skipsImpersonation(meta) ? 5 : 100;
  const readLinkFiles = async (name, pick, assign) => {
    await Promise.all([readmeTask, treeTask]);
    const paths = pick(data);
    if (paths.length === 0) return;
    if (gh.signal?.aborted) {
      note(name, gh.signal.reason ?? new Error("Aborted"));
      return;
    }
    await runTask(name, async () => {
      const reads = await Promise.allSettled(
        paths.map(async (path) => {
          const encoded = path.split("/").map(encodeURIComponent).join("/");
          return gh.text(`${base}/contents/${encoded}`, "application/vnd.github.raw", MAX_README_BYTES);
        })
      );
      assign(
        reads.flatMap(
          (read, i) => read.status === "fulfilled" && read.value ? [{ path: paths[i], text: read.value }] : []
        )
      );
      const failed = reads.find((read) => read.status === "rejected");
      if (failed) throw failed.reason;
      if (reads.some((read) => read.status === "fulfilled" && read.value === null)) data.missing.push(name);
    });
  };
  const parallelTasks = [
    iocPromise.then((store) => {
      applyIoc(store, ref, canonicalRef);
    }),
    readmeTask,
    (() => {
      const commitsTask = runTask("commits", async () => {
        const list = await gh.json(`${base}/commits?per_page=${commitsPerPage}`);
        data.commits = list ? parseCommits(list) : [];
      });
      const speculativeSearch = canSpeculateSearch ? startSpeculativeSearch(gh, meta.name) : void 0;
      return commitsTask.then(() => {
        if (gh.signal?.aborted) {
          note("impersonation", gh.signal.reason ?? new Error("Aborted"));
          return;
        }
        return runTask("impersonation", async () => {
          data.impersonation = await findImpersonation(gh, meta, data.commits, speculativeSearch);
        });
      });
    })(),
    treeTask,
    ...deps.npm && deps.npm.provenanceMatchesRepo !== true ? [
      readLinkFiles("npmLinkFiles", npmLinkFiles, (files) => {
        data.npmLinkFiles = files;
      })
    ] : [],
    ...deps.pypi ? [
      readLinkFiles("pypiLinkFiles", pypiLinkFiles, (files) => {
        data.pypiLinkFiles = files;
      })
    ] : [],
    runTask("releases", async () => {
      const list = await gh.json(`${base}/releases?per_page=5`);
      data.releases = list ? parseReleases(list) : [];
    }),
    ...needsStarHistory ? [
      runTask("starHistory", async () => {
        const weeks = await gh.json(`${base}/stargazers/history?per_page=30`);
        if (!weeks) throw new Error("star history unavailable");
        data.starHistory = parseStarHistory(weeks);
        data.starHistoryComplete = true;
      })
    ] : [],
    runTask("owner", async () => {
      const o = await gh.json(ownerPath);
      if (o) data.owner = parseOwner(o);
      else throw new Error("owner unavailable");
    }),
    ...needsMcpRegistry ? [
      runTask("mcpRegistry", async () => {
        data.mcpRegistry = await lookupMcpRegistry(gh.http, canonicalRef, gh.signal, recordExtraStale);
      })
    ] : []
  ];
  await Promise.all(parallelTasks);
  return finalize();
}

// src/check.ts
function parseMinPackageAgeHours(raw) {
  if (raw === void 0) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
function checkerOptionsFromEnv(env = process.env) {
  const record = env.LURECHECK_RECORD_DIR || null;
  const minPackageAgeHours = parseMinPackageAgeHours(env.LURECHECK_MIN_PACKAGE_AGE_HOURS);
  return {
    ...record ? { recordDir: record, cacheDir: null } : {},
    ...env.LURECHECK_FIXTURE_DIR ? { fixtureDir: env.LURECHECK_FIXTURE_DIR, token: null } : {},
    ...env.LURECHECK_NO_IOC === "1" ? { ioc: null } : {},
    ...minPackageAgeHours !== null ? { minPackageAgeHours } : {}
  };
}
var IOC_REFRESH_MS = 24 * 60 * 60 * 1e3;
var IOC_RETRY_MS = 60 * 1e3;
async function resolveRegistryTarget(opts) {
  const { lookup, ecosystem, collector, packageField, http, name, base, signal, withoutRepo, ageEvidence, thresholds } = opts;
  const packageMeta = { [packageField]: name };
  let staleFetchedAt = null;
  let info;
  try {
    info = await lookup(http, name, signal, (ts) => {
      staleFetchedAt = ts;
    });
  } catch (err) {
    const { reason, status } = classifyError(err);
    const errLoc = localizedLookupError(ecosystem, name, reason, status);
    return {
      ok: false,
      result: {
        ...base,
        repo: null,
        ...packageMeta,
        verdict: "incomplete",
        failureReason: reason,
        coverage: {
          complete: false,
          missing: [collector],
          reason: "fetch-errors",
          failures: [{ collector, reason, ...status !== void 0 ? { status } : {} }]
        },
        error: errLoc.en,
        errorLocalized: errLoc
      }
    };
  }
  const staleIso = staleFetchedAt !== null ? new Date(staleFetchedAt).toISOString() : void 0;
  if (!info) {
    const errLoc = localizedPackageNotFound(ecosystem);
    return {
      ok: false,
      result: {
        ...base,
        repo: null,
        ...packageMeta,
        verdict: staleIso ? "incomplete" : "not-found",
        ...staleIso ? { stale: true } : {},
        coverage: {
          complete: true,
          missing: [],
          ...staleIso ? { stale: true, staleFetchedAt: staleIso } : {}
        },
        error: errLoc.en,
        errorLocalized: errLoc
      }
    };
  }
  if (!info.repository) {
    const { errorLocalized: errLoc, extra } = withoutRepo(info);
    const ageEv = ageEvidence(info);
    const evidence = ageEv ? [ageEv] : [];
    const scoreBreakdown = deriveScoreBreakdown({ evidence, trust: [] }, thresholds);
    const score = Math.max(0, Math.min(99, scoreBreakdown.riskTotal + scoreBreakdown.appliedTrustOffset));
    return {
      ok: false,
      result: {
        ...base,
        evidence,
        score,
        scoreBreakdown,
        repo: null,
        ...packageMeta,
        verdict: "incomplete",
        ...staleIso ? { stale: true } : {},
        ...extra,
        coverage: {
          complete: false,
          missing: ["repository"],
          ...staleIso ? { stale: true, staleFetchedAt: staleIso } : {}
        },
        error: errLoc.en,
        errorLocalized: errLoc
      }
    };
  }
  return { ok: true, info, ref: info.repository, staleFetchedAt };
}
function raceWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve2) => {
    const onAbort = () => {
      resolve2(null);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve2(value);
      },
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve2(null);
      }
    );
  });
}
var Checker = class {
  gh;
  iocPromise;
  iocLoadedAt = 0;
  iocNeedsRetry = false;
  iocRetrySources = [];
  iocDiskCheckPromise = null;
  fixedIoc;
  iocDisabled;
  extraIoc;
  /** Shared loads outlive any single caller; only `dispose` cancels them. */
  iocAbort = new AbortController();
  opts;
  constructor(opts = {}) {
    this.opts = opts;
    this.gh = new GitHubClient(opts);
    this.fixedIoc = opts.ioc !== void 0;
    this.iocDisabled = opts.ioc === null;
    this.extraIoc = !this.iocDisabled && opts.extraIocEntries && opts.extraIocEntries.length > 0 ? IocStore.fromList([...opts.extraIocEntries], "config") : null;
    this.iocPromise = this.fixedIoc ? Promise.resolve(opts.ioc ?? null) : null;
  }
  get disabledRules() {
    return this.opts.disabledRules;
  }
  get thresholds() {
    return resolveThresholds(this.opts.thresholds);
  }
  startIocLoad() {
    this.iocLoadedAt = Date.now();
    this.iocNeedsRetry = false;
    this.iocRetrySources = [];
    const p = IocStore.load(this.gh.http, {
      signal: this.iocAbort.signal,
      extraEntries: this.opts.extraIocEntries
    }).then((store) => {
      this.iocNeedsRetry = store.needsRetry;
      if (this.iocNeedsRetry) {
        this.iocLoadedAt = Date.now();
        this.iocRetrySources = [...store.failed, ...store.stale];
      }
      return store;
    }).catch(() => {
      this.iocNeedsRetry = true;
      this.iocLoadedAt = Date.now();
      this.iocRetrySources = IOC_SOURCES.map((s) => s.id);
      return null;
    });
    this.iocPromise = p;
    return p;
  }
  ioc(signal) {
    if (this.fixedIoc) return this.iocPromise;
    if (signal?.aborted) return Promise.resolve(null);
    const age = Date.now() - this.iocLoadedAt;
    const stale = this.iocPromise && (age > IOC_REFRESH_MS || this.iocNeedsRetry && age > IOC_RETRY_MS);
    if (!this.iocPromise || stale) {
      this.iocDiskCheckPromise = null;
      return raceWithSignal(this.startIocLoad(), signal);
    }
    if (this.iocNeedsRetry && this.gh.http.cacheDir) {
      if (!this.iocDiskCheckPromise) {
        const currentPromise = this.iocPromise;
        const retryIds = this.iocRetrySources;
        this.iocDiskCheckPromise = IocStore.hasFreshDiskCache(this.gh.http, retryIds).then((refreshed) => {
          if (refreshed && this.iocPromise === currentPromise) {
            return this.startIocLoad();
          }
          return this.iocPromise;
        }).finally(() => {
          this.iocDiskCheckPromise = null;
        });
      }
      return raceWithSignal(this.iocDiskCheckPromise, signal);
    }
    return raceWithSignal(this.iocPromise, signal);
  }
  /** Cancels in-flight background loads (IOC list, gh token lookup), so a one-shot process can exit. The checker must not be used afterwards. */
  dispose() {
    this.iocAbort.abort();
    this.gh.dispose();
  }
  now() {
    return this.opts.now ? this.opts.now() : /* @__PURE__ */ new Date();
  }
  minPackageAgeHours() {
    const v = this.opts.minPackageAgeHours;
    return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : DEFAULT_MIN_PACKAGE_AGE_HOURS;
  }
  async check(input, opts = {}) {
    const parsed = typeof input === "string" ? parseTargetDiagnostic(input) : { ok: true, target: input };
    const raw = typeof input === "string" ? input : input.raw;
    const checkNow = this.now();
    const checkedAt = checkNow.toISOString();
    const minPackageAgeHours = this.minPackageAgeHours();
    const thresholds = this.thresholds;
    const disabledRules = this.opts.disabledRules;
    const suppressedRules = disabledRules && disabledRules.size > 0 ? [...disabledRules].sort() : void 0;
    const base = {
      target: raw,
      evidence: [],
      trust: [],
      score: 0,
      scoreBreakdown: emptyScoreBreakdown(thresholds),
      apiCalls: 0,
      checkedAt
    };
    if (!parsed.ok) {
      const errLoc = localizedInvalidTargetError(raw, parsed);
      return {
        ...base,
        repo: null,
        verdict: "error",
        coverage: { complete: false, missing: [] },
        error: errLoc.en,
        errorLocalized: errLoc
      };
    }
    const target = parsed.target;
    const iocPromise = this.ioc(opts.signal);
    const gh = this.gh.forCheck(void 0, opts.signal);
    let npmInfo;
    let pypiInfo;
    let registryStaleFetchedAt = null;
    let ref;
    if (target.kind === "npm") {
      gh.prefetchToken();
      const resolved = await resolveRegistryTarget({
        lookup: (http, name, signal, onStale) => lookupNpm(http, name, signal, onStale, { includeTimestamps: minPackageAgeHours > 0 }),
        ecosystem: "npm",
        collector: "npm",
        packageField: "npmPackage",
        http: gh.http,
        name: target.name,
        base,
        signal: opts.signal,
        withoutRepo: (info) => ({
          errorLocalized: localizedNpmWithoutRepo({
            host: info.repositoryHost,
            latest: info.latest,
            hasProvenance: info.hasProvenance
          }),
          extra: {
            ...info.repositoryHost ? { repositoryHost: info.repositoryHost } : {},
            ...info.repositoryUrl ? { repositoryUrl: info.repositoryUrl } : {},
            latestVersion: info.latest,
            hasProvenance: info.hasProvenance
          }
        }),
        ageEvidence: (info) => disabledRules?.has("NEWLY_PUBLISHED_PACKAGE") ? null : newlyPublishedPackageEvidence({ npm: info }, checkNow, minPackageAgeHours),
        thresholds
      });
      if (!resolved.ok) return resolved.result;
      npmInfo = resolved.info;
      ref = resolved.ref;
      registryStaleFetchedAt = resolved.staleFetchedAt;
    } else if (target.kind === "pypi") {
      gh.prefetchToken();
      const resolved = await resolveRegistryTarget({
        lookup: lookupPypi,
        ecosystem: "PyPI",
        collector: "pypi",
        packageField: "pypiPackage",
        http: gh.http,
        name: target.name,
        base,
        signal: opts.signal,
        withoutRepo: (info) => ({
          errorLocalized: localizedPypiWithoutRepo({ host: info.repositoryHost, latest: info.latest }),
          extra: {
            ...info.repositoryHost ? { repositoryHost: info.repositoryHost } : {},
            ...info.repositoryUrl ? { repositoryUrl: info.repositoryUrl } : {},
            latestVersion: info.latest
          }
        }),
        ageEvidence: (info) => disabledRules?.has("NEWLY_PUBLISHED_PACKAGE") ? null : newlyPublishedPackageEvidence({ pypi: info }, checkNow, minPackageAgeHours),
        thresholds
      });
      if (!resolved.ok) return resolved.result;
      pypiInfo = resolved.info;
      ref = resolved.ref;
      registryStaleFetchedAt = resolved.staleFetchedAt;
    } else {
      ref = target.ref;
    }
    const data = await collectRepo(ref, {
      gh,
      ioc: iocPromise,
      iocDisabled: this.iocDisabled,
      skipRegistry: this.opts.skipRegistry,
      now: checkNow,
      npm: npmInfo,
      pypi: pypiInfo
    });
    if (registryStaleFetchedAt !== null) {
      data.stale = true;
      const existing = data.staleFetchedAt ? Date.parse(data.staleFetchedAt) : Number.NaN;
      const oldest = Number.isFinite(existing) ? Math.min(existing, registryStaleFetchedAt) : registryStaleFetchedAt;
      data.staleFetchedAt = new Date(oldest).toISOString();
    }
    if (!data.ioc && !this.iocDisabled && this.extraIoc) {
      data.ioc = this.extraIoc.lookup(ref) ?? (data.meta ? this.extraIoc.lookup({ owner: data.meta.owner, repo: data.meta.name }) : null);
    }
    const evidence = runRules(data, checkNow, { minPackageAgeHours, disabledRules });
    const d = decide(data, evidence, { thresholds });
    const primaryFailureReason = d.coverage.reason && d.coverage.reason !== "fetch-errors" ? d.coverage.reason : void 0;
    const result = {
      target: raw,
      repo: data.meta?.fullName ?? `${ref.owner}/${ref.repo}`,
      ...npmInfo ? { npmPackage: npmInfo.name } : {},
      ...pypiInfo ? { pypiPackage: pypiInfo.name } : {},
      verdict: d.verdict,
      score: d.score,
      scoreBreakdown: d.scoreBreakdown,
      evidence: d.risk,
      trust: d.trust,
      coverage: d.coverage,
      apiCalls: gh.calls,
      checkedAt,
      ...primaryFailureReason ? { failureReason: primaryFailureReason } : {},
      ...d.coverage.resetAt ? { resetAt: d.coverage.resetAt } : {},
      ...d.coverage.stale ? { stale: true } : {},
      ...d.coverage.tokenInvalid ? { tokenInvalid: true } : {},
      ...d.verdict === "not-found" && data.unauthenticated ? { unauthenticated: true } : {},
      ...suppressedRules ? { suppressedRules } : {}
    };
    if ((result.verdict === "high" || result.verdict === "review") && this.opts.allow) {
      const allowMatch = matchAllowPolicy(result, this.opts.allow);
      if (allowMatch) {
        result.verdict = "no-lure-signals";
        result.score = 0;
        result.allowlistedBy = allowMatch.display;
      }
    }
    return result;
  }
};

export {
  __commonJS,
  __export,
  __toESM,
  defaultCacheDir,
  Http,
  levenshtein,
  mapLimited,
  sanitizeInlineText,
  parseLang,
  formatCollectorName,
  localizeCheckError,
  formatScanScope,
  localizedConfigSyntaxError,
  localizedScanPathNotFound,
  localizedScanUnsupportedPathType,
  localizedConfigTopLevelObjectError,
  localizedUnexpectedContentError,
  localizedScanCwdEmpty,
  localizedScanCwdNotFound,
  localizedScanCwdNotDirectory,
  localizeUnreadableError,
  formatUpdateIocSummary,
  hookExpectedJsonObjectError,
  cliHelpText,
  hookHelpText,
  cliInvalidAgentError,
  cliUnknownOptionsError,
  cliMissingTargetError,
  cliMissingParseCommandError,
  cliUnknownCommandError,
  cliInvalidScopeError,
  cliMinPackageAgeError,
  cliLangError,
  cliMissingFlagValueError,
  githubWebUrlRef,
  githubRefFromString,
  isTopLevelTargetShortcut,
  parseTarget,
  formatTargetLabel,
  refKey,
  HOOK_EXTRACT_OPTIONS,
  extractTargetsDetailed,
  extractTargetsFromArgvDetailed,
  extractTargets,
  runLocalMarkdownRules,
  emptyScoreBreakdown,
  deriveScoreBreakdown,
  decideLocal,
  EXIT_CODES,
  VERDICT_RANK,
  ConfigError,
  isAllowPolicyEmpty,
  loadConfig,
  mergeAllowPolicy,
  matchAllowPolicy,
  checkerOptionsFromConfig,
  discoverToken,
  IOC_SOURCES,
  IocStore,
  parseMinPackageAgeHours,
  checkerOptionsFromEnv,
  Checker
};

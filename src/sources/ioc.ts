import { readFileSync } from "node:fs";
import type { Http } from "../github/http.js";
import {
  githubRefFromString,
  githubShortRefFromString,
  isReservedOwnerLower,
  refFromMatch,
  refKey,
} from "../target.js";
import type { RepoRef } from "../types.js";

export interface IocSource {
  id: string;
  url: string;
  attribution: string;
}

/**
 * Public indicator lists. They are downloaded at runtime and cached; nothing is bundled,
 * because the publishers have not attached a license to the data.
 */
export const IOC_SOURCES: IocSource[] = [
  {
    id: "island-agentbaiting-2026-07",
    url: "https://raw.githubusercontent.com/island-io/island-security-research-artifacts/main/agentbaiting/malicious-repositories-and-zip-hashes-2026-07.csv",
    attribution: "Island Security Research, AgentBaiting / FakeGit (July 2026)",
  },
];

const IOC_TTL_MS = 24 * 60 * 60 * 1000;
const LOCAL_SOURCE = "local";

/** Canonical ASCII GitHub URLs (`http(s)://(www.)github.com/owner/repo` with optional `/`, `?`, or `#` tail). */
const FAST_GITHUB_URL =
  /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})(?:([/?#])([^\s"'<>`|;(){}]*))?$/i;

/**
 * Clean shorthand entries (`owner/repo`, `github:owner/repo`, `gh:owner/repo`).
 * Fragments containing `:` or `.` are excluded so embedded URLs still take precedence in `githubRefFromString()`.
 */
const FAST_SHORT_REF = /^(?:(?:github|gh):)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})(?:#[^:.]*)?$/i;

function isAsciiSpace(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13);
}

function stripOuterQuotes(s: string): string {
  let lo = 0;
  let hi = s.length;
  if (lo < hi) {
    const c0 = s.charCodeAt(lo);
    if (c0 === 34 || c0 === 39) lo++;
  }
  if (lo < hi) {
    const c1 = s.charCodeAt(hi - 1);
    if (c1 === 34 || c1 === 39) hi--;
  }
  return lo === 0 && hi === s.length ? s : s.slice(lo, hi);
}

/**
 * Zero-allocation ASCII fast path for canonical `http(s)://github.com/owner/repo` and clean shorthand
 * (`owner/repo`, `github:owner/repo`, `gh:owner/repo`, optional `#` fragment without `:` or `.`).
 * Returns the normalized lowercased `owner/repo` key, or `null` to defer to the regex/legacy parsers.
 */
function scanFastKey(text: string, lo: number, colEnd: number): string | null {
  let p = lo;
  const c0 = text.charCodeAt(p);
  let isUrl = false;
  if (c0 === 104 && p + 19 < colEnd) {
    if (text.startsWith("https://github.com/", p)) {
      p += 19;
      isUrl = true;
    } else if (text.startsWith("http://github.com/", p)) {
      p += 18;
      isUrl = true;
    }
  } else if (c0 === 103) {
    if (text.startsWith("github:", p)) p += 7;
    else if (text.startsWith("gh:", p)) p += 3;
  }

  const slash = text.indexOf("/", p);
  if (slash <= p || slash >= colEnd) return null;

  const ownerLen = slash - p;
  if (ownerLen > 39) return null;

  let hasUpper = false;
  let hasDigit = false;
  const o0 = text.charCodeAt(p);
  if (o0 >= 97 && o0 <= 122) {
    // lowercase ASCII letter
  } else if (o0 >= 65 && o0 <= 90) {
    hasUpper = true;
  } else if (o0 >= 48 && o0 <= 57) {
    hasDigit = true;
  } else {
    return null;
  }

  for (let i = p + 1; i < slash; i++) {
    const c = text.charCodeAt(i);
    if ((c >= 97 && c <= 122) || c === 45) continue;
    if (c >= 48 && c <= 57) {
      hasDigit = true;
      continue;
    }
    if (c >= 65 && c <= 90) {
      hasUpper = true;
      continue;
    }
    return null;
  }

  let rEnd = slash + 1;
  while (rEnd < colEnd) {
    const c = text.charCodeAt(rEnd);
    if ((c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45 || c === 95 || c === 46) {
      rEnd++;
      continue;
    }
    if (c >= 65 && c <= 90) {
      hasUpper = true;
      rEnd++;
      continue;
    }
    break;
  }

  const repoLen = rEnd - (slash + 1);
  if (repoLen < 1 || repoLen > 100) return null;

  if (rEnd < colEnd) {
    // URLs with tails or shorthand with non-# tails defer to the regex/legacy parsers.
    if (isUrl || text.charCodeAt(rEnd) !== 35) return null;
    for (let i = rEnd + 1; i < colEnd; i++) {
      const c = text.charCodeAt(i);
      if (c === 58 || c === 46) return null;
    }
  }

  const lastChar = text.charCodeAt(rEnd - 1);
  // Defer trailing `.` or `.git` to `refFromMatch` / `cleanRepoName`.
  if (lastChar === 46 || ((lastChar === 116 || lastChar === 84) && repoLen >= 4 && text.charCodeAt(rEnd - 4) === 46)) {
    return null;
  }

  let pair = text.slice(p, rEnd);
  if (hasUpper) pair = pair.toLowerCase();
  if (!hasDigit && ownerLen <= 16 && isReservedOwnerLower(pair.slice(0, ownerLen))) {
    return null;
  }
  return pair;
}

function parseIocEntry(first: string): RepoRef | null {
  const urlMatch = FAST_GITHUB_URL.exec(first);
  if (urlMatch) {
    const sep = urlMatch[3];
    const tail = urlMatch[4];
    if (sep !== "/" || !tail || (!tail.includes("..") && !tail.includes("\\") && !tail.includes("%"))) {
      const ref = refFromMatch(urlMatch[1], urlMatch[2]);
      if (ref) return ref;
    }
  } else {
    const shortMatch = FAST_SHORT_REF.exec(first);
    if (shortMatch) {
      const ref = refFromMatch(shortMatch[1], shortMatch[2]);
      if (ref) return ref;
    }
  }
  return (
    githubRefFromString(first) ?? githubShortRefFromString(first) ?? githubRefFromString(`https://github.com/${first}`)
  );
}

export class IocStore {
  private readonly entries = new Map<string, string>();
  readonly loaded: string[] = [];
  readonly stale: string[] = [];
  readonly failed: string[] = [];
  staleFetchedAt: number | null = null;

  /** Builds a store from known `owner/repo` strings (tests, local lists). */
  static fromList(list: string[], sourceId = "local"): IocStore {
    const store = new IocStore();
    store.addLines(list.join("\n"), sourceId);
    store.loaded.push(sourceId);
    return store;
  }

  /** Returns true if any of the given public IOC sources now has a fresh 200 entry on disk. */
  static async hasFreshDiskCache(
    http: Http,
    sourceIds: string[],
    sources: IocSource[] = IOC_SOURCES,
  ): Promise<boolean> {
    if (!http.cacheDir || sourceIds.length === 0) return false;
    const targets = sources.filter((s) => sourceIds.includes(s.id));
    if (targets.length === 0) return false;
    const now = Date.now();
    const checks = await Promise.all(
      targets.map(async (src) => {
        const fetchedAt = await http.diskCacheFetchedAt(src.url, { Accept: "text/plain" });
        return fetchedAt !== null && now - fetchedAt < IOC_TTL_MS;
      }),
    );
    return checks.some(Boolean);
  }

  /** Loads every public source (cached for 24h, with stale-if-error fallback) plus an optional local file. */
  static async load(
    http: Http,
    opts: { localFile?: string | null; sources?: IocSource[]; signal?: AbortSignal } = {},
  ): Promise<IocStore> {
    const store = new IocStore();
    const sources = opts.sources ?? IOC_SOURCES;
    await Promise.all(
      sources.map(async (src) => {
        try {
          const { response, stale, fetchedAt } = await http.get(
            src.url,
            { Accept: "text/plain" },
            IOC_TTL_MS,
            opts.signal,
            { staleIfError: true },
          );
          if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
          store.addLines(response.body, src.attribution);
          if (stale) {
            store.stale.push(src.id);
            if (fetchedAt !== undefined && (store.staleFetchedAt === null || fetchedAt < store.staleFetchedAt)) {
              store.staleFetchedAt = fetchedAt;
            }
          } else {
            store.loaded.push(src.id);
          }
        } catch {
          store.failed.push(src.id);
        }
      }),
    );
    const local = opts.localFile ?? process.env.LURECHECK_IOC_FILE;
    if (local) {
      try {
        store.addLines(readFileSync(local, "utf8"), `local list (${local})`);
        store.loaded.push(LOCAL_SOURCE);
      } catch {
        store.failed.push(LOCAL_SOURCE);
      }
    }
    return store;
  }

  /**
   * Accepts CSV or plain text: any line containing a GitHub URL or `owner/repo` is an entry.
   * Hand-written lists carry paths and notes (`owner/repo/`, `owner/repo # why`), so the shorthand is read
   * leniently here: a line dropped for its format is a blocked repository let through.
   */
  private addLines(text: string, source: string): void {
    const len = text.length;
    let start = 0;
    while (start < len) {
      const nl = text.indexOf("\n", start);
      const lineEnd = nl === -1 ? len : nl;
      let lo = start;
      start = nl === -1 ? len : nl + 1;

      while (lo < lineEnd && isAsciiSpace(text.charCodeAt(lo))) lo++;
      if (lo >= lineEnd) continue;

      let first: string;
      let hasComma: boolean;
      if (text.charCodeAt(lo) > 127) {
        const trimmed = text.slice(lo, lineEnd).trim();
        if (!trimmed || trimmed.charCodeAt(0) === 35) continue;
        const comma = trimmed.indexOf(",");
        hasComma = comma !== -1;
        const rawCol = hasComma ? trimmed.slice(0, comma).trim() : trimmed;
        first = stripOuterQuotes(rawCol);
      } else {
        if (text.charCodeAt(lo) === 35) continue;
        const comma = text.indexOf(",", lo);
        hasComma = comma !== -1 && comma < lineEnd;
        let colEnd = hasComma ? comma : lineEnd;
        while (colEnd > lo && isAsciiSpace(text.charCodeAt(colEnd - 1))) colEnd--;
        if (colEnd > lo && text.charCodeAt(colEnd - 1) > 127) {
          first = stripOuterQuotes(text.slice(lo, colEnd).trim());
        } else {
          if (lo < colEnd) {
            const c0 = text.charCodeAt(lo);
            if (c0 === 34 || c0 === 39) lo++;
          }
          if (lo < colEnd) {
            const c1 = text.charCodeAt(colEnd - 1);
            if (c1 === 34 || c1 === 39) colEnd--;
          }
          if (lo >= colEnd) continue;
          if (
            hasComma &&
            colEnd - lo === 10 &&
            (text.charCodeAt(lo) === 114 || text.charCodeAt(lo) === 82) &&
            text.slice(lo, colEnd).toLowerCase() === "repository"
          ) {
            continue;
          }
          const fastKey = scanFastKey(text, lo, colEnd);
          if (fastKey !== null) {
            this.entries.set(fastKey, source);
            continue;
          }
          first = text.slice(lo, colEnd);
        }
      }

      if (!first) continue;
      if (hasComma && first.length === 10 && first.toLowerCase() === "repository") continue;

      const ref = parseIocEntry(first);
      if (ref) this.entries.set(refKey(ref), source);
    }
  }

  /** Public sources that could not be loaded, not even from an expired cache. */
  get missingPublic(): boolean {
    return this.failed.some((id) => id !== LOCAL_SOURCE);
  }

  /** True when a public source is missing or out of date, so a long-lived process should try again soon. */
  get needsRetry(): boolean {
    return this.missingPublic || this.stale.length > 0;
  }

  get size(): number {
    return this.entries.size;
  }

  lookup(ref: RepoRef): { source: string } | null {
    const source = this.entries.get(refKey(ref));
    return source ? { source } : null;
  }
}

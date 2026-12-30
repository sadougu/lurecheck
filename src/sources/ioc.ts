import { readFileSync } from "node:fs";
import type { Http } from "../github/http.js";
import { githubRefFromString, githubShortRefFromString, refKey } from "../target.js";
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

  /** Loads every public source (cached for 24h, with stale-if-error fallback) plus an optional local file and config entries. */
  static async load(
    http: Http,
    opts: {
      localFile?: string | null;
      extraEntries?: readonly string[];
      sources?: IocSource[];
      signal?: AbortSignal;
    } = {},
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
    if (opts.extraEntries && opts.extraEntries.length > 0) {
      store.addEntries(opts.extraEntries, "config");
    }
    return store;
  }

  /** Adds inline `owner/repo` or GitHub URL entries (e.g. from config `ioc.entries`). */
  addEntries(entries: readonly string[], sourceId = "config"): void {
    if (entries.length === 0) return;
    this.addLines(entries.join("\n"), sourceId);
    if (!this.loaded.includes(sourceId)) this.loaded.push(sourceId);
  }

  /**
   * Accepts CSV or plain text: any line containing a GitHub URL or `owner/repo` is an entry.
   * Hand-written lists carry paths and notes (`owner/repo/`, `owner/repo # why`), so the shorthand is read
   * leniently here: a line dropped for its format is a blocked repository let through.
   */
  private addLines(text: string, source: string): void {
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#") || /^["']?repository["']?\s*,/i.test(t)) continue;
      const first = (t.split(",")[0] ?? "").trim().replace(/^["']|["']$/g, "");
      if (!first) continue;
      const ref =
        githubRefFromString(first) ??
        githubShortRefFromString(first) ??
        githubRefFromString(`https://github.com/${first}`);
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

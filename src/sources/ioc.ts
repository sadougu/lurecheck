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

export interface IocSourceResult {
  source: IocSource;
  ok: boolean;
  stale?: boolean;
  error?: string;
}

export interface IocLoadOptions {
  localFile?: string | null;
  sources?: IocSource[];
  signal?: AbortSignal;
  ttlMs?: number;
  onSourceResult?: (result: IocSourceResult) => void;
}

/**
 * Parses CSV or plain-text IOC lines into GitHub `RepoRef` entries.
 * Hand-written lists carry paths and notes (`owner/repo/`, `owner/repo # why`), so the shorthand is read
 * leniently here: a line dropped for its format is a blocked repository let through.
 */
export function parseIocCsvLines(text: string): RepoRef[] {
  const refs: RepoRef[] = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#") || /^["']?repository["']?\s*,/i.test(t)) continue;
    const first = (t.split(",")[0] ?? "").trim().replace(/^["']|["']$/g, "");
    if (!first) continue;
    const ref =
      githubRefFromString(first) ??
      githubShortRefFromString(first) ??
      githubRefFromString(`https://github.com/${first}`);
    if (ref) refs.push(ref);
  }
  return refs;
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

  /** Loads every public source (cached for 24h by default, with stale-if-error fallback) plus an optional local file. */
  static async load(http: Http, opts: IocLoadOptions = {}): Promise<IocStore> {
    const store = new IocStore();
    const sources = opts.sources ?? IOC_SOURCES;
    const ttlMs = opts.ttlMs ?? IOC_TTL_MS;
    await Promise.all(
      sources.map(async (src) => {
        let result: IocSourceResult;
        try {
          const { response, stale, fetchedAt } = await http.get(src.url, { Accept: "text/plain" }, ttlMs, opts.signal, {
            staleIfError: true,
          });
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
          result = { source: src, ok: true, stale: Boolean(stale) };
        } catch (err) {
          store.failed.push(src.id);
          result = {
            source: src,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
        opts.onSourceResult?.(result);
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

  private addLines(text: string, source: string): void {
    for (const ref of parseIocCsvLines(text)) {
      this.entries.set(refKey(ref), source);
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

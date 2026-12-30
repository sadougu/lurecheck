import type { GitHubClient } from "./github/client.js";
import { classifyError, HttpStatusError, RateLimitError } from "./github/http.js";
import { npmLinkFiles, pypiLinkFiles } from "./rules.js";
import type { IocStore } from "./sources/ioc.js";
import { lookupMcpRegistry } from "./sources/registries.js";
import type {
  CommitInfo,
  DailyStars,
  FailureDetail,
  ImpersonationInfo,
  NpmInfo,
  OwnerInfo,
  PypiInfo,
  ReleaseInfo,
  RepoData,
  RepoMeta,
  RepoRef,
  TreeInfo,
} from "./types.js";
import { levenshtein, looksLikeAgentArtifact } from "./util.js";

// biome-ignore lint/suspicious/noExplicitAny: raw API responses, narrowed by the parse functions below
type Json = any;

/** Maximum README size (bytes/characters) retained for rule evaluation. */
export const MAX_README_BYTES = 512 * 1024;

/** Minimum remaining GitHub Search API quota required to overlap same-name search with commits. */
const SPECULATIVE_SEARCH_MIN_REMAINING = 5;

export type SpeculativeSearchResult = { ok: true; value: Json | null } | { ok: false; error: unknown };

function sameNameSearchPath(repoName: string): string {
  const q = encodeURIComponent(`${repoName} in:name fork:false`);
  return `/search/repositories?q=${q}&sort=stars&order=desc&per_page=5`;
}

function startSpeculativeSearch(gh: GitHubClient, repoName: string): Promise<SpeculativeSearchResult> {
  return gh.json<Json>(sameNameSearchPath(repoName)).then(
    (value): SpeculativeSearchResult => ({ ok: true, value }),
    (error): SpeculativeSearchResult => ({ ok: false, error }),
  );
}

/** Star count at or above which impersonation probes are skipped. */
export const IMPERSONATION_MAX_STARS = 50_000;

/**
 * Same-name search only runs below 2,000 stars and copied-history requires an original with >= 10x stars
 * (>= 500k for a 50k+ repo), so skipping forks and >= 50k repos avoids 1–2 futile probes; revisit if either threshold changes.
 */
export function skipsImpersonation(meta: RepoMeta): boolean {
  return meta.fork || meta.stars >= IMPERSONATION_MAX_STARS;
}

export function parseMeta(j: Json): RepoMeta {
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
    defaultBranch: j.default_branch ?? "HEAD",
  };
}

export function parseOwner(j: Json): OwnerInfo {
  return {
    login: j.login,
    type: j.type ?? "User",
    createdAt: j.created_at ?? null,
    followers: typeof j.followers === "number" ? j.followers : null,
    publicRepos: typeof j.public_repos === "number" ? j.public_repos : null,
    isVerified: typeof j.is_verified === "boolean" ? j.is_verified : null,
    blog: j.blog || null,
  };
}

/** Flattens the weekly `stargazers/history` payload into an ascending daily series. */
export function parseStarHistory(weeks: Json[]): DailyStars[] {
  const out: DailyStars[] = [];
  for (const w of weeks) {
    const start = Number(w.week);
    const days: number[] = Array.isArray(w.days) ? w.days : [];
    days.forEach((count, i) => {
      out.push({ date: new Date((start + i * 86400) * 1000).toISOString().slice(0, 10), count: Number(count) || 0 });
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export function parseCommits(list: Json[]): CommitInfo[] {
  return list.map((c) => ({
    sha: c.sha,
    authorLogin: c.author?.login ?? null,
    authorName: c.commit?.author?.name ?? null,
    message: String(c.commit?.message ?? "").split("\n")[0] ?? "",
  }));
}

export function parseReleases(list: Json[]): ReleaseInfo[] {
  return list.map((r) => ({
    tagName: typeof r.tag_name === "string" ? r.tag_name : "",
    draft: Boolean(r.draft),
    prerelease: Boolean(r.prerelease),
    assets: (r.assets ?? []).map((a: Json) => ({
      name: a.name,
      uploader: a.uploader?.login ?? null,
    })),
  }));
}

export function parseTree(j: Json): TreeInfo {
  return {
    truncated: Boolean(j.truncated),
    files: (j.tree ?? [])
      .filter((t: Json) => t.type === "blob")
      .map((t: Json) => ({ path: t.path, size: t.size ?? 0 })),
  };
}

function isBot(login: string): boolean {
  return /\[bot\]$/i.test(login) || ["web-flow", "github-actions", "dependabot"].includes(login.toLowerCase());
}

/** A blocked (403) or taken-down (451) candidate cannot be compared: treat it as absent so the remaining probes still run. */
async function nullIfBlocked<T>(probe: Promise<T | null>): Promise<T | null> {
  try {
    return await probe;
  } catch (err) {
    if (err instanceof HttpStatusError && (err.reason === "forbidden" || err.reason === "legal-unavailable"))
      return null;
    throw err;
  }
}

/** Probes whether `candidate` contains `foreignSha` and builds a `copied-history` match when found. */
async function probeCopiedHistory(
  gh: GitHubClient,
  candidate: Json,
  foreignSha: string,
  targetOwner: string,
  onError: "null-if-blocked" | "swallow-all",
): Promise<ImpersonationInfo | null> {
  const probe = gh.get(`/repos/${candidate.full_name}/commits/${foreignSha}`, "application/vnd.github.sha");
  const commit = onError === "null-if-blocked" ? await nullIfBlocked(probe) : await probe.catch(() => null);
  if (!commit) return null;
  return {
    original: candidate.full_name,
    originalStars: candidate.stargazers_count,
    method: "copied-history",
    copiedSha: foreignSha,
    ownerDistance: levenshtein(String(candidate.owner?.login ?? ""), targetOwner),
  };
}

/**
 * Finds the repository this one copies or mimics.
 * 1. copied history: the newest commit by someone other than the owner names an original
 *    `<author>/<same name>`; the commit SHA must exist there.
 * 2. same name: a far more popular, non-fork repository with the exact same name.
 */
export async function findImpersonation(
  gh: GitHubClient,
  meta: RepoMeta,
  commits: CommitInfo[] | undefined,
  speculativeSearch?: Promise<SpeculativeSearchResult>,
): Promise<ImpersonationInfo | null> {
  if (skipsImpersonation(meta)) return null;
  const self = meta.fullName.toLowerCase();
  const ownerL = meta.owner.toLowerCase();

  const foreign = commits?.find(
    (c) => c.authorLogin && c.authorLogin.toLowerCase() !== ownerL && !isBot(c.authorLogin),
  );
  if (foreign?.authorLogin) {
    const orig = await nullIfBlocked(gh.json<Json>(`/repos/${foreign.authorLogin}/${meta.name}`));
    if (
      orig &&
      String(orig.full_name).toLowerCase() !== self &&
      (orig.stargazers_count ?? 0) >= Math.max(50, meta.stars * 10)
    ) {
      const copied = await probeCopiedHistory(gh, orig, foreign.sha, meta.owner, "null-if-blocked");
      if (copied) return copied;
    }
  }

  if (meta.stars < 2000 && meta.name.length >= 4) {
    let s: Json | null;
    if (speculativeSearch) {
      const result = await speculativeSearch;
      if (!result.ok) throw result.error;
      s = result.value;
    } else {
      s = await gh.json<Json>(sameNameSearchPath(meta.name));
    }
    const hit = (s?.items ?? []).find(
      (i: Json) =>
        String(i.name).toLowerCase() === meta.name.toLowerCase() &&
        String(i.full_name).toLowerCase() !== self &&
        (i.stargazers_count ?? 0) >= Math.max(200, meta.stars * 20),
    );
    if (hit) {
      // Organization-owned originals have human commit authors, so step 1 misses them; verify the foreign commit SHA here.
      if (foreign) {
        // Keep the same-name match if the SHA verification probe runs out of budget or errors.
        const copied = await probeCopiedHistory(gh, hit, foreign.sha, meta.owner, "swallow-all");
        if (copied) return copied;
      }
      return {
        original: hit.full_name,
        originalStars: hit.stargazers_count,
        method: "same-name",
        ownerDistance: levenshtein(String(hit.owner?.login ?? ""), meta.owner),
      };
    }
  }
  return null;
}

export interface CollectDeps {
  gh: GitHubClient;
  ioc: IocStore | null | Promise<IocStore | null>;
  /** True when IOC checking was explicitly disabled (--no-ioc / LURECHECK_NO_IOC=1 / ioc: null). */
  iocDisabled?: boolean;
  /** Skip the MCP Registry lookup (tests, offline). */
  skipRegistry?: boolean;
  /** The npm package that claims this repository. */
  npm?: NpmInfo;
  /** The PyPI package that claims this repository. */
  pypi?: PypiInfo;
  now?: Date;
}

/** Gathers everything the rules need. Each collector may fail on its own; failures are recorded in `missing`. */
export async function collectRepo(ref: RepoRef, deps: CollectDeps): Promise<RepoData> {
  const { gh } = deps;
  const data: RepoData = {
    ref,
    ...(deps.npm ? { npm: deps.npm } : {}),
    ...(deps.pypi ? { pypi: deps.pypi } : {}),
    missing: [],
    rateLimited: false,
    notFound: false,
  };
  const failures: FailureDetail[] = [];
  let extraStale = false;
  let extraStaleFetchedAt: number | null = null;
  const iocDisabled = deps.iocDisabled ?? deps.ioc === null;
  const iocPromise = Promise.resolve(deps.ioc).catch(() => null);

  const applyIoc = (store: IocStore | null, ...refs: RepoRef[]) => {
    data.ioc = null;
    for (const r of refs) {
      const hit = store?.lookup(r);
      if (hit) {
        data.ioc = hit;
        break;
      }
    }
    if (iocDisabled) return;
    // A local list does not stand in for a public one that failed to load.
    if (!store || store.missingPublic || store.loaded.length + store.stale.length === 0) {
      data.missing.push("ioc");
    } else if (store.stale.length > 0) {
      data.iocStale = true;
      if (store.staleFetchedAt) {
        data.iocStaleFetchedAt = new Date(store.staleFetchedAt).toISOString();
      }
    }
  };

  const recordExtraStale = (fetchedAt: number) => {
    extraStale = true;
    if (extraStaleFetchedAt === null || fetchedAt < extraStaleFetchedAt) {
      extraStaleFetchedAt = fetchedAt;
    }
  };

  const finalize = (): RepoData => {
    if (failures.length > 0) data.failures = failures;
    if (gh.tokenInvalid) data.tokenInvalid = true;
    if ((data.rateLimited || gh.rateLimited) && gh.coreResetAt) {
      data.resetAt = new Date(gh.coreResetAt).toISOString();
    }
    const stale = gh.stale || extraStale;
    if (stale) {
      data.stale = true;
      const oldest =
        gh.staleFetchedAt !== null && extraStaleFetchedAt !== null
          ? Math.min(gh.staleFetchedAt, extraStaleFetchedAt)
          : (gh.staleFetchedAt ?? extraStaleFetchedAt);
      if (oldest !== null) data.staleFetchedAt = new Date(oldest).toISOString();
    }
    if (!gh.hasActiveToken) data.unauthenticated = true;
    return data;
  };

  const note = (name: string, err: unknown) => {
    data.missing.push(name);
    const classified = classifyError(err);
    failures.push({
      collector: name,
      reason: classified.reason,
      ...(classified.status !== undefined ? { status: classified.status } : {}),
    });
    if (err instanceof RateLimitError || classified.reason === "rate-limit") data.rateLimited = true;
  };

  let metaJson: Json | null;
  try {
    metaJson = await gh.json<Json>(`/repos/${ref.owner}/${ref.repo}`);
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
  const canonicalRef: RepoRef = { owner: meta.owner, repo: meta.name };
  const base = `/repos/${meta.fullName}`;
  const ownerPath = meta.ownerType === "Organization" ? `/orgs/${meta.owner}` : `/users/${meta.owner}`;

  const createdMs = Date.parse(meta.createdAt);
  const ageDays = Number.isFinite(createdMs)
    ? ((deps.now ?? new Date()).getTime() - createdMs) / 86_400_000
    : Number.NaN;
  // starBurst only fires when total stars >= 100 and the 30-week history covers repo creation (<= 203 days).
  const needsStarHistory = meta.stars >= 100 && Number.isFinite(ageDays) && ageDays <= 30 * 7 - 7;
  const needsMcpRegistry =
    !deps.skipRegistry &&
    /mcp/i.test(`${meta.name} ${meta.description} ${meta.topics.join(" ")}`) &&
    looksLikeAgentArtifact(meta);
  const canSpeculateSearch =
    !meta.fork &&
    meta.stars < 2000 &&
    meta.name.length >= 4 &&
    gh.hasActiveToken &&
    !gh.isWaitOnSearchLimit &&
    !gh.searchRateLimited &&
    (gh.searchRemaining === null || gh.searchRemaining >= SPECULATIVE_SEARCH_MIN_REMAINING) &&
    !gh.signal?.aborted;

  const runTask = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      note(name, err);
    }
  };

  const readmeTask = runTask("readme", async () => {
    const raw = (await gh.text(`${base}/readme`, "application/vnd.github.raw", MAX_README_BYTES)) ?? "";
    data.readme = raw.length > MAX_README_BYTES ? raw.slice(0, MAX_README_BYTES) : raw;
  });

  const treeTask = runTask("tree", async () => {
    const branch = meta.defaultBranch.split("/").map(encodeURIComponent).join("/");
    const t = await gh.json<Json>(`${base}/git/trees/${branch}?recursive=1`);
    data.tree = t ? parseTree(t) : { truncated: false, files: [] };
  });

  const commitsPerPage = skipsImpersonation(meta) ? 5 : 100;

  /** Reads the package files that `pick` selects once the README and the file list are in, next to the slower probes. */
  const readLinkFiles = async (
    name: "npmLinkFiles" | "pypiLinkFiles",
    pick: (data: RepoData) => string[],
    assign: (files: { path: string; text: string }[]) => void,
  ) => {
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
        }),
      );
      assign(
        reads.flatMap((read, i) =>
          read.status === "fulfilled" && read.value ? [{ path: paths[i]!, text: read.value }] : [],
        ),
      );
      const failed = reads.find((read) => read.status === "rejected");
      if (failed) throw failed.reason;
      // Listed a moment ago and gone now: the repository changed in between, so this check saw only part of it.
      if (reads.some((read) => read.status === "fulfilled" && read.value === null)) data.missing.push(name);
    });
  };

  const parallelTasks: Promise<void>[] = [
    iocPromise.then((store) => {
      applyIoc(store, ref, canonicalRef);
    }),
    readmeTask,
    (() => {
      const commitsTask = runTask("commits", async () => {
        // Keep the full page when impersonation probes run: lure operators bump the README dozens of times,
        // pushing copied commits past the first 30 entries. When impersonation skips, keepalive only reads 5 commits.
        const list = await gh.json<Json[]>(`${base}/commits?per_page=${commitsPerPage}`);
        data.commits = list ? parseCommits(list) : [];
      });
      const speculativeSearch = canSpeculateSearch ? startSpeculativeSearch(gh, meta.name) : undefined;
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
    ...(deps.npm && deps.npm.provenanceMatchesRepo !== true
      ? [
          readLinkFiles("npmLinkFiles", npmLinkFiles, (files) => {
            data.npmLinkFiles = files;
          }),
        ]
      : []),
    ...(deps.pypi
      ? [
          readLinkFiles("pypiLinkFiles", pypiLinkFiles, (files) => {
            data.pypiLinkFiles = files;
          }),
        ]
      : []),
    runTask("releases", async () => {
      const list = await gh.json<Json[]>(`${base}/releases?per_page=5`);
      data.releases = list ? parseReleases(list) : [];
    }),
    ...(needsStarHistory
      ? [
          runTask("starHistory", async () => {
            const weeks = await gh.json<Json[]>(`${base}/stargazers/history?per_page=30`);
            if (!weeks) throw new Error("star history unavailable");
            data.starHistory = parseStarHistory(weeks);
            data.starHistoryComplete = true;
          }),
        ]
      : []),
    runTask("owner", async () => {
      const o = await gh.json<Json>(ownerPath);
      if (o) data.owner = parseOwner(o);
      else throw new Error("owner unavailable");
    }),
    ...(needsMcpRegistry
      ? [
          runTask("mcpRegistry", async () => {
            data.mcpRegistry = await lookupMcpRegistry(gh.http, canonicalRef, gh.signal, recordExtraStale);
          }),
        ]
      : []),
  ];

  await Promise.all(parallelTasks);
  return finalize();
}

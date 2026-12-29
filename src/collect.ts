import type { GitHubClient } from "./github/client.js";
import { classifyError, type Http, HttpStatusError, RateLimitError } from "./github/http.js";
import { encodeProjectPath, type GitLabClient } from "./gitlab/client.js";
import { npmLinkFiles } from "./rules.js";
import type { IocStore } from "./sources/ioc.js";
import { lookupMcpRegistry } from "./sources/registries.js";
import type {
  CommitInfo,
  DailyStars,
  FailureDetail,
  Forge,
  ImpersonationInfo,
  NpmInfo,
  OwnerInfo,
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

// ---- GitLab REST API v4 parsers -------------------------------------------

export function parseGitLabMeta(j: Json): RepoMeta {
  const fullName = String(j.path_with_namespace ?? "");
  const owner = String(j.namespace?.full_path ?? fullName.split("/").slice(0, -1).join("/"));
  const name = String(j.path ?? j.name ?? "");
  return {
    fullName,
    owner,
    ownerType: j.namespace?.kind === "group" ? "Organization" : "User",
    name,
    description: j.description ?? "",
    fork: Boolean(j.forked_from_project),
    parent: j.forked_from_project?.path_with_namespace ?? null,
    archived: Boolean(j.archived),
    stars: Number(j.star_count ?? 0),
    forks: Number(j.forks_count ?? 0),
    watchers: null,
    openIssues: Number(j.open_issues_count ?? 0),
    hasIssues: j.issues_enabled !== false,
    topics: Array.isArray(j.topics) ? j.topics : Array.isArray(j.tag_list) ? j.tag_list : [],
    createdAt: j.created_at,
    defaultBranch: j.default_branch ?? "HEAD",
  };
}

export function parseGitLabGroupOwner(j: Json, fallbackLogin: string): OwnerInfo {
  return {
    login: j.full_path ?? j.path ?? fallbackLogin,
    type: "Organization",
    createdAt: j.created_at ?? null,
    followers: null,
    publicRepos: Array.isArray(j.projects) ? j.projects.length : null,
    isVerified: null,
    blog: j.web_url || null,
  };
}

export function parseGitLabUserOwner(j: Json, fallbackLogin: string): OwnerInfo {
  return {
    login: j.username ?? fallbackLogin,
    type: "User",
    createdAt: j.created_at ?? null,
    followers: typeof j.followers === "number" ? j.followers : null,
    publicRepos: null,
    isVerified: null,
    blog: j.website_url || null,
  };
}

export function parseGitLabCommits(list: Json[]): CommitInfo[] {
  return list.map((c) => ({
    sha: String(c.id ?? ""),
    authorLogin: c.author_username ?? null,
    authorName: c.author_name ?? null,
    message: String(c.title ?? c.message ?? "").split("\n")[0] ?? "",
  }));
}

export function parseGitLabReleases(list: Json[]): ReleaseInfo[] {
  return list.map((r) => ({
    tagName: typeof r.tag_name === "string" ? r.tag_name : "",
    draft: Boolean(r.upcoming_release),
    assets: (r.assets?.links ?? []).map((a: Json) => ({
      name: String(a.name ?? ""),
      uploader: r.author?.username ?? null,
    })),
  }));
}

export function parseGitLabTree(list: Json[]): TreeInfo {
  return {
    truncated: list.length >= 100,
    files: list
      .filter((t: Json) => t.type === "blob")
      .map((t: Json) => ({ path: String(t.path ?? ""), size: typeof t.size === "number" ? t.size : 0 })),
  };
}

function extractGitLabReadmePath(readmeUrl: unknown): string | null {
  if (readmeUrl === null) return null;
  if (typeof readmeUrl === "string" && readmeUrl.trim()) {
    const m = /\/-\/blob\/[^/]+\/(.+)$/.exec(readmeUrl.trim());
    if (m?.[1]) {
      try {
        return decodeURIComponent(m[1]);
      } catch {
        return m[1];
      }
    }
  }
  return "README.md";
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
      const commit = await nullIfBlocked(
        gh.get(`/repos/${orig.full_name}/commits/${foreign.sha}`, "application/vnd.github.sha"),
      );
      if (commit) {
        return {
          original: orig.full_name,
          originalStars: orig.stargazers_count,
          method: "copied-history",
          copiedSha: foreign.sha,
          ownerDistance: levenshtein(String(orig.owner?.login ?? ""), meta.owner),
        };
      }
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
        try {
          const commit = await gh.get(`/repos/${hit.full_name}/commits/${foreign.sha}`, "application/vnd.github.sha");
          if (commit) {
            return {
              original: hit.full_name,
              originalStars: hit.stargazers_count,
              method: "copied-history",
              copiedSha: foreign.sha,
              ownerDistance: levenshtein(String(hit.owner?.login ?? ""), meta.owner),
            };
          }
        } catch {
          // Keep the same-name match if the SHA verification probe runs out of budget or errors.
        }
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

async function findGitLabImpersonation(
  gl: GitLabClient,
  meta: RepoMeta,
  commits: CommitInfo[] | undefined,
): Promise<ImpersonationInfo | null> {
  if (skipsImpersonation(meta)) return null;
  if (meta.stars >= 2000 || meta.name.length < 4) return null;
  const self = meta.fullName.toLowerCase();
  const ownerL = meta.owner.toLowerCase();

  let list: Json[] | null;
  try {
    list = await gl.json<Json[]>(
      `/projects?search=${encodeURIComponent(meta.name)}&order_by=star_count&sort=desc&per_page=5`,
    );
  } catch (err) {
    // Self-hosted GitLab instances frequently restrict anonymous project search (401/403); degrade cleanly.
    if (err instanceof HttpStatusError && (err.reason === "token-invalid" || err.reason === "forbidden")) {
      return null;
    }
    throw err;
  }

  const hit = (list ?? []).find(
    (i: Json) =>
      !i.forked_from_project &&
      String(i.path ?? i.name ?? "").toLowerCase() === meta.name.toLowerCase() &&
      String(i.path_with_namespace ?? "").toLowerCase() !== self &&
      Number(i.star_count ?? 0) >= Math.max(200, meta.stars * 20),
  );
  if (!hit) return null;

  const hitFullName = String(hit.path_with_namespace);
  const hitOwner = String(hit.namespace?.full_path ?? hitFullName.split("/").slice(0, -1).join("/"));
  const hitStars = Number(hit.star_count ?? 0);
  const foreign = commits?.find(
    (c) => c.authorLogin && c.authorLogin.toLowerCase() !== ownerL && !isBot(c.authorLogin),
  );
  if (foreign) {
    try {
      const commit = await gl.json<Json>(
        `/projects/${encodeURIComponent(hitFullName)}/repository/commits/${encodeURIComponent(foreign.sha)}`,
      );
      if (commit) {
        return {
          original: hitFullName,
          originalStars: hitStars,
          method: "copied-history",
          copiedSha: foreign.sha,
          ownerDistance: levenshtein(hitOwner, meta.owner),
        };
      }
    } catch {
      // Keep the same-name match if SHA verification runs out of budget or errors.
    }
  }
  return {
    original: hitFullName,
    originalStars: hitStars,
    method: "same-name",
    ownerDistance: levenshtein(hitOwner, meta.owner),
  };
}

// ---- Forge collector adapter interface ------------------------------------

export interface ForgeAdapter {
  readonly forge: Forge;
  readonly host: string;
  readonly http: Http;
  readonly signal?: AbortSignal;
  readonly calls: number;
  readonly stale: boolean;
  readonly staleFetchedAt: number | null;
  readonly tokenInvalid: boolean;
  readonly rateLimited: boolean;
  readonly coreResetAt: number | null;
  readonly hasActiveToken: boolean;
  readonly supportsStarHistory: boolean;

  fetchMeta(ref: RepoRef): Promise<RepoMeta | null>;
  fetchReadme(ref: RepoRef, meta: RepoMeta): Promise<string>;
  fetchCommits(ref: RepoRef, meta: RepoMeta, perPage?: number): Promise<CommitInfo[]>;
  fetchTree(ref: RepoRef, meta: RepoMeta): Promise<TreeInfo>;
  fetchReleases(ref: RepoRef, meta: RepoMeta): Promise<ReleaseInfo[]>;
  fetchOwner(ref: RepoRef, meta: RepoMeta): Promise<OwnerInfo | null>;
  fetchStarHistory?(ref: RepoRef, meta: RepoMeta): Promise<DailyStars[] | null>;
  startSpeculativeSearch?(ref: RepoRef, meta: RepoMeta): Promise<SpeculativeSearchResult> | undefined;
  findImpersonation(
    ref: RepoRef,
    meta: RepoMeta,
    commits: CommitInfo[] | undefined,
    speculativeSearch?: Promise<SpeculativeSearchResult>,
  ): Promise<ImpersonationInfo | null>;
  fetchFileText(ref: RepoRef, meta: RepoMeta, path: string): Promise<string | null>;
}

/** Wraps a GitHubClient (public github.com or GHES) as a ForgeAdapter. */
export function githubAdapter(gh: GitHubClient): ForgeAdapter {
  return {
    forge: "github",
    get host() {
      return gh.host;
    },
    get http() {
      return gh.http;
    },
    get signal() {
      return gh.signal;
    },
    get calls() {
      return gh.calls;
    },
    get stale() {
      return gh.stale;
    },
    get staleFetchedAt() {
      return gh.staleFetchedAt;
    },
    get tokenInvalid() {
      return gh.tokenInvalid;
    },
    get rateLimited() {
      return gh.rateLimited;
    },
    get coreResetAt() {
      return gh.coreResetAt;
    },
    get hasActiveToken() {
      return gh.hasActiveToken;
    },
    supportsStarHistory: true,

    async fetchMeta(ref) {
      const metaJson = await gh.json<Json>(`/repos/${ref.owner}/${ref.repo}`);
      return metaJson ? parseMeta(metaJson) : null;
    },

    async fetchReadme(_ref, meta) {
      const raw =
        (await gh.text(`/repos/${meta.fullName}/readme`, "application/vnd.github.raw", MAX_README_BYTES)) ?? "";
      return raw.length > MAX_README_BYTES ? raw.slice(0, MAX_README_BYTES) : raw;
    },

    async fetchCommits(_ref, meta, perPage = skipsImpersonation(meta) ? 5 : 100) {
      // Keep the full page when impersonation probes run: lure operators bump the README dozens of times,
      // pushing copied commits past the first 30 entries. When impersonation skips, keepalive only reads 5 commits.
      const list = await gh.json<Json[]>(`/repos/${meta.fullName}/commits?per_page=${perPage}`);
      return list ? parseCommits(list) : [];
    },

    async fetchTree(_ref, meta) {
      const branch = meta.defaultBranch.split("/").map(encodeURIComponent).join("/");
      const t = await gh.json<Json>(`/repos/${meta.fullName}/git/trees/${branch}?recursive=1`);
      return t ? parseTree(t) : { truncated: false, files: [] };
    },

    async fetchReleases(_ref, meta) {
      const list = await gh.json<Json[]>(`/repos/${meta.fullName}/releases?per_page=5`);
      return list ? parseReleases(list) : [];
    },

    async fetchOwner(_ref, meta) {
      const ownerPath = meta.ownerType === "Organization" ? `/orgs/${meta.owner}` : `/users/${meta.owner}`;
      const o = await gh.json<Json>(ownerPath);
      return o ? parseOwner(o) : null;
    },

    async fetchStarHistory(_ref, meta) {
      const weeks = await gh.json<Json[]>(`/repos/${meta.fullName}/stargazers/history?per_page=30`);
      return weeks ? parseStarHistory(weeks) : null;
    },

    startSpeculativeSearch(_ref, meta) {
      const canSpeculate =
        !meta.fork &&
        meta.stars < 2000 &&
        meta.name.length >= 4 &&
        gh.hasActiveToken &&
        !gh.isWaitOnSearchLimit &&
        !gh.searchRateLimited &&
        (gh.searchRemaining === null || gh.searchRemaining >= SPECULATIVE_SEARCH_MIN_REMAINING) &&
        !gh.signal?.aborted;
      return canSpeculate ? startSpeculativeSearch(gh, meta.name) : undefined;
    },

    async findImpersonation(_ref, meta, commits, speculativeSearch) {
      return findImpersonation(gh, meta, commits, speculativeSearch);
    },

    async fetchFileText(_ref, meta, path) {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      return gh.text(`/repos/${meta.fullName}/contents/${encoded}`, "application/vnd.github.raw", MAX_README_BYTES);
    },
  };
}

/** Wraps a GitLabClient (gitlab.com or self-hosted GitLab) as a ForgeAdapter. */
export function gitlabAdapter(gl: GitLabClient): ForgeAdapter {
  let readmePath: string | null = "README.md";

  const projectId = (meta: RepoMeta) => encodeURIComponent(meta.fullName);

  return {
    forge: "gitlab",
    get host() {
      return gl.host;
    },
    get http() {
      return gl.http;
    },
    get signal() {
      return gl.signal;
    },
    get calls() {
      return gl.calls;
    },
    get stale() {
      return gl.stale;
    },
    get staleFetchedAt() {
      return gl.staleFetchedAt;
    },
    get tokenInvalid() {
      return gl.tokenInvalid;
    },
    get rateLimited() {
      return gl.rateLimited;
    },
    get coreResetAt() {
      return gl.coreResetAt;
    },
    get hasActiveToken() {
      return gl.hasActiveToken;
    },
    supportsStarHistory: false,

    async fetchMeta(ref) {
      const metaJson = await gl.json<Json>(`/projects/${encodeProjectPath(ref)}`);
      if (!metaJson) return null;
      readmePath = extractGitLabReadmePath(metaJson.readme_url);
      return parseGitLabMeta(metaJson);
    },

    async fetchReadme(_ref, meta) {
      if (!readmePath) return "";
      const raw =
        (await gl.text(
          `/projects/${projectId(meta)}/repository/files/${encodeURIComponent(readmePath)}/raw?ref=${encodeURIComponent(meta.defaultBranch)}`,
          "text/plain",
          MAX_README_BYTES,
        )) ?? "";
      return raw.length > MAX_README_BYTES ? raw.slice(0, MAX_README_BYTES) : raw;
    },

    async fetchCommits(_ref, meta, perPage = skipsImpersonation(meta) ? 5 : 100) {
      const list = await gl.json<Json[]>(`/projects/${projectId(meta)}/repository/commits?per_page=${perPage}`);
      return list ? parseGitLabCommits(list) : [];
    },

    async fetchTree(_ref, meta) {
      const list = await gl.json<Json[]>(
        `/projects/${projectId(meta)}/repository/tree?recursive=true&per_page=100&ref=${encodeURIComponent(meta.defaultBranch)}`,
      );
      return list ? parseGitLabTree(list) : { truncated: false, files: [] };
    },

    async fetchReleases(_ref, meta) {
      const list = await gl.json<Json[]>(`/projects/${projectId(meta)}/releases?per_page=5`);
      return list ? parseGitLabReleases(list) : [];
    },

    async fetchOwner(_ref, meta) {
      if (meta.ownerType === "Organization") {
        const g = await gl.json<Json>(`/groups/${encodeURIComponent(meta.owner)}`);
        return g ? parseGitLabGroupOwner(g, meta.owner) : null;
      }
      const users = await gl.json<Json[]>(`/users?username=${encodeURIComponent(meta.owner)}`);
      const user = Array.isArray(users) ? users[0] : null;
      return user ? parseGitLabUserOwner(user, meta.owner) : null;
    },

    async findImpersonation(_ref, meta, commits) {
      return findGitLabImpersonation(gl, meta, commits);
    },

    async fetchFileText(_ref, meta, path) {
      return gl.text(
        `/projects/${projectId(meta)}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(meta.defaultBranch)}`,
        "text/plain",
        MAX_README_BYTES,
      );
    },
  };
}

export interface CollectDeps {
  /** Forge collector adapter; when omitted, `gh` is wrapped with `githubAdapter(gh)`. */
  forge?: ForgeAdapter;
  /** Legacy GitHub client parameter (backward-compatible). */
  gh?: GitHubClient;
  ioc: IocStore | null | Promise<IocStore | null>;
  /** True when IOC checking was explicitly disabled (--no-ioc / LURECHECK_NO_IOC=1 / ioc: null). */
  iocDisabled?: boolean;
  /** Skip the MCP Registry lookup (tests, offline). */
  skipRegistry?: boolean;
  /** The npm package that claims this repository. */
  npm?: NpmInfo;
  now?: Date;
}

/** Gathers everything the rules need. Each collector may fail on its own; failures are recorded in `missing`. */
export async function collectRepo(ref: RepoRef, deps: CollectDeps): Promise<RepoData> {
  const adapter = deps.forge ?? (deps.gh ? githubAdapter(deps.gh) : null);
  if (!adapter) throw new Error("collectRepo requires a forge adapter or GitHubClient");

  const data: RepoData = {
    ref,
    ...(deps.npm ? { npm: deps.npm } : {}),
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
    if (adapter.tokenInvalid) data.tokenInvalid = true;
    if ((data.rateLimited || adapter.rateLimited) && adapter.coreResetAt) {
      data.resetAt = new Date(adapter.coreResetAt).toISOString();
    }
    const stale = adapter.stale || extraStale;
    if (stale) {
      data.stale = true;
      const oldest =
        adapter.staleFetchedAt !== null && extraStaleFetchedAt !== null
          ? Math.min(adapter.staleFetchedAt, extraStaleFetchedAt)
          : (adapter.staleFetchedAt ?? extraStaleFetchedAt);
      if (oldest !== null) data.staleFetchedAt = new Date(oldest).toISOString();
    }
    if (!adapter.hasActiveToken) data.unauthenticated = true;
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

  let meta: RepoMeta | null;
  try {
    meta = await adapter.fetchMeta(ref);
  } catch (err) {
    note("meta", err);
    applyIoc(await iocPromise, ref);
    return finalize();
  }
  if (!meta) {
    data.notFound = true;
    applyIoc(await iocPromise, ref);
    return finalize();
  }
  data.meta = meta;
  const canonicalRef: RepoRef = {
    owner: meta.owner,
    repo: meta.name,
    ...(ref.forge ? { forge: ref.forge } : {}),
    ...(ref.host ? { host: ref.host } : {}),
  };

  const createdMs = Date.parse(meta.createdAt);
  const ageDays = Number.isFinite(createdMs)
    ? ((deps.now ?? new Date()).getTime() - createdMs) / 86_400_000
    : Number.NaN;
  // starBurst only fires when total stars >= 100 and the 30-week history covers repo creation (<= 203 days).
  const needsStarHistory =
    adapter.supportsStarHistory &&
    typeof adapter.fetchStarHistory === "function" &&
    meta.stars >= 100 &&
    Number.isFinite(ageDays) &&
    ageDays <= 30 * 7 - 7;
  const needsMcpRegistry =
    !deps.skipRegistry &&
    /mcp/i.test(`${meta.name} ${meta.description} ${meta.topics.join(" ")}`) &&
    looksLikeAgentArtifact(meta);

  const runTask = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      note(name, err);
    }
  };

  const commitsPerPage = skipsImpersonation(meta) ? 5 : 100;

  const parallelTasks: Promise<void>[] = [
    iocPromise.then((store) => {
      applyIoc(store, ref, canonicalRef);
    }),
    runTask("readme", async () => {
      data.readme = await adapter.fetchReadme(ref, meta);
    }),
    (() => {
      const commitsTask = runTask("commits", async () => {
        data.commits = await adapter.fetchCommits(ref, meta, commitsPerPage);
      });
      const speculativeSearch = adapter.startSpeculativeSearch?.(ref, meta);
      return commitsTask.then(() => {
        if (adapter.signal?.aborted) {
          note("impersonation", adapter.signal.reason ?? new Error("Aborted"));
          return;
        }
        return runTask("impersonation", async () => {
          data.impersonation = await adapter.findImpersonation(ref, meta, data.commits, speculativeSearch);
        });
      });
    })(),
    runTask("tree", async () => {
      data.tree = await adapter.fetchTree(ref, meta);
    }),
    runTask("releases", async () => {
      data.releases = await adapter.fetchReleases(ref, meta);
    }),
    ...(needsStarHistory
      ? [
          runTask("starHistory", async () => {
            const series = await adapter.fetchStarHistory!(ref, meta);
            if (!series) throw new Error("star history unavailable");
            data.starHistory = series;
            data.starHistoryComplete = true;
          }),
        ]
      : []),
    runTask("owner", async () => {
      const o = await adapter.fetchOwner(ref, meta);
      if (o) data.owner = o;
      else throw new Error("owner unavailable");
    }),
    ...(needsMcpRegistry
      ? [
          runTask("mcpRegistry", async () => {
            data.mcpRegistry = await lookupMcpRegistry(adapter.http, canonicalRef, adapter.signal, recordExtraStale);
          }),
        ]
      : []),
  ];

  await Promise.all(parallelTasks);
  const linkFiles = npmLinkFiles(data);
  if (linkFiles.length > 0) {
    await runTask("npmLinkFiles", async () => {
      const reads = await Promise.allSettled(linkFiles.map((path) => adapter.fetchFileText(ref, meta, path)));
      data.npmLinkFiles = reads.flatMap((read, i) =>
        read.status === "fulfilled" && read.value ? [{ path: linkFiles[i]!, text: read.value }] : [],
      );
      const failed = reads.find((read) => read.status === "rejected");
      if (failed) throw failed.reason;
      // Listed a moment ago and gone now: the repository changed in between, so this check saw only part of it.
      if (reads.some((read) => read.status === "fulfilled" && read.value === null)) data.missing.push("npmLinkFiles");
    });
  }
  return finalize();
}

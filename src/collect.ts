import type { GitHubClient } from "./github/client.js";
import { RateLimitError } from "./github/http.js";
import type { IocStore } from "./sources/ioc.js";
import { lookupMcpRegistry } from "./sources/registries.js";
import { levenshtein, looksLikeAgentArtifact } from "./util.js";
import type {
  CommitInfo,
  DailyStars,
  ImpersonationInfo,
  OwnerInfo,
  ReleaseInfo,
  RepoData,
  RepoMeta,
  RepoRef,
  TreeInfo,
} from "./types.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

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
    language: j.language ?? null,
    createdAt: j.created_at,
    pushedAt: j.pushed_at,
    homepage: j.homepage || null,
    defaultBranch: j.default_branch ?? "HEAD",
    sizeKb: j.size ?? 0,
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
    name: j.name || null,
    bio: j.bio || null,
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
    committerLogin: c.committer?.login ?? null,
    authorName: c.commit?.author?.name ?? null,
    date: c.commit?.author?.date ?? null,
    message: String(c.commit?.message ?? "").split("\n")[0] ?? "",
  }));
}

export function parseReleases(list: Json[]): ReleaseInfo[] {
  return list.map((r) => ({
    tag: r.tag_name,
    author: r.author?.login ?? null,
    draft: Boolean(r.draft),
    prerelease: Boolean(r.prerelease),
    assets: (r.assets ?? []).map((a: Json) => ({
      name: a.name,
      size: a.size ?? 0,
      uploader: a.uploader?.login ?? null,
      downloads: a.download_count ?? 0,
    })),
  }));
}

export function parseTree(j: Json): TreeInfo {
  return {
    truncated: Boolean(j.truncated),
    files: (j.tree ?? []).filter((t: Json) => t.type === "blob").map((t: Json) => ({ path: t.path, size: t.size ?? 0 })),
  };
}

function isBot(login: string): boolean {
  return /\[bot\]$/i.test(login) || ["web-flow", "github-actions", "dependabot"].includes(login.toLowerCase());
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
): Promise<ImpersonationInfo | null> {
  // Same-name search only runs below 2,000 stars and copied-history requires an original with >= 10x stars
  // (>= 500k for a 50k+ repo), so skipping >= 50k repos avoids 1–2 futile probes; revisit if either threshold changes.
  if (meta.fork || meta.stars >= 50_000) return null;
  const self = meta.fullName.toLowerCase();
  const ownerL = meta.owner.toLowerCase();

  const foreign = commits?.find((c) => c.authorLogin && c.authorLogin.toLowerCase() !== ownerL && !isBot(c.authorLogin));
  if (foreign?.authorLogin) {
    const orig = await gh.json<Json>(`/repos/${foreign.authorLogin}/${meta.name}`);
    if (orig && String(orig.full_name).toLowerCase() !== self && (orig.stargazers_count ?? 0) >= Math.max(50, meta.stars * 10)) {
      const commit = await gh.get(`/repos/${orig.full_name}/commits/${foreign.sha}`);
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
    const q = encodeURIComponent(`${meta.name} in:name fork:false`);
    const s = await gh.json<Json>(`/search/repositories?q=${q}&sort=stars&order=desc&per_page=5`);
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
          const commit = await gh.get(`/repos/${hit.full_name}/commits/${foreign.sha}`);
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

export interface CollectDeps {
  gh: GitHubClient;
  ioc: IocStore | null | Promise<IocStore | null>;
  /** Skip the MCP Registry lookup (tests, offline). */
  skipRegistry?: boolean;
  now?: Date;
}

/** Gathers everything the rules need. Each collector may fail on its own; failures are recorded in `missing`. */
export async function collectRepo(ref: RepoRef, deps: CollectDeps): Promise<RepoData> {
  const { gh } = deps;
  const data: RepoData = { ref, missing: [], rateLimited: false, notFound: false };
  const iocPromise = Promise.resolve(deps.ioc).catch(() => null);

  const note = (name: string, err: unknown) => {
    data.missing.push(name);
    if (err instanceof RateLimitError) data.rateLimited = true;
  };

  let metaJson: Json | null;
  try {
    metaJson = await gh.json<Json>(`/repos/${ref.owner}/${ref.repo}`);
  } catch (err) {
    note("meta", err);
    data.ioc = (await iocPromise)?.lookup(ref) ?? null;
    return data;
  }
  if (!metaJson) {
    data.notFound = true;
    data.ioc = (await iocPromise)?.lookup(ref) ?? null;
    return data;
  }
  const meta = parseMeta(metaJson);
  data.meta = meta;
  const canonicalRef: RepoRef = { owner: meta.owner, repo: meta.name };
  const base = `/repos/${meta.fullName}`;
  const ownerPath = meta.ownerType === "Organization" ? `/orgs/${meta.owner}` : `/users/${meta.owner}`;

  const createdMs = Date.parse(meta.createdAt);
  const ageDays = Number.isFinite(createdMs) ? ((deps.now ?? new Date()).getTime() - createdMs) / 86_400_000 : Number.NaN;
  // starBurst only fires when total stars >= 100 and the 30-week history covers repo creation (<= 203 days).
  const needsStarHistory = meta.stars >= 100 && Number.isFinite(ageDays) && ageDays <= 30 * 7 - 7;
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

  const parallelTasks: Promise<void>[] = [
    iocPromise.then((store) => {
      data.ioc = store?.lookup(ref) ?? store?.lookup(canonicalRef) ?? null;
    }),
    runTask("readme", async () => {
      data.readme = (await gh.text(`${base}/readme`, "application/vnd.github.raw")) ?? "";
    }),
    runTask("commits", async () => {
      const list = await gh.json<Json[]>(`${base}/commits?per_page=100`);
      data.commits = list ? parseCommits(list) : [];
    }).then(() => {
      if (gh.signal?.aborted) {
        note("impersonation", gh.signal.reason ?? new Error("Aborted"));
        return;
      }
      return runTask("impersonation", async () => {
        data.impersonation = await findImpersonation(gh, meta, data.commits);
      });
    }),
    runTask("tree", async () => {
      const branch = meta.defaultBranch.split("/").map(encodeURIComponent).join("/");
      const t = await gh.json<Json>(`${base}/git/trees/${branch}?recursive=1`);
      data.tree = t ? parseTree(t) : { truncated: false, files: [] };
    }),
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
            data.mcpRegistry = await lookupMcpRegistry(gh.http, canonicalRef, gh.signal);
          }),
        ]
      : []),
  ];

  await Promise.all(parallelTasks);
  return data;
}

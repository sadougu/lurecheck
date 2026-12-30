import { formatPatternList, OBFUSCATED_INSTALL_LABELS, RUN_ANYWAY_LABELS } from "./i18n.js";
import { extractTargets } from "./parse-command.js";
import {
  dominantOtherRepo,
  fakeMetricBadges,
  LURE_ARCHIVE_NAME,
  LURE_EXT,
  maxSameUrlCount,
  obfuscatedInstallHits,
  type ReadmeLink,
  type ReadmeStats,
  readmeStats,
  runAnywayHits,
} from "./readme.js";
import { isDomainNamespace } from "./sources/registries.js";
import { normalizePypiName } from "./target.js";
import type {
  Evidence,
  Localized,
  NpmInfo,
  PypiInfo,
  ReleaseInfo,
  RepoData,
  RepoMeta,
  RepoRef,
  TreeInfo,
} from "./types.js";
import { daysBetween, looksLikeAgentArtifact, safeDecodeURIComponent, sanitizeInlineText } from "./util.js";

export const DEFAULT_MIN_PACKAGE_AGE_HOURS = 48;

export interface RuleContext {
  data: RepoData;
  meta: RepoMeta;
  readme: ReadmeStats | null;
  now: Date;
  /** Minimum package age in hours before flagging `NEWLY_PUBLISHED_PACKAGE`. Default: 48. Set to 0 to disable. */
  minPackageAgeHours?: number;
  /** Lower-cased canonical owner plus any GitHub-confirmed redirect alias owner (from data.ref). */
  selfOwners?: string[];
  /** Lazy per-context caches for derived helpers (internal). */
  _runAnywayHits?: string[];
  _suspiciousArchiveLinks?: ReadmeLink[];
  _treeArchives?: { path: string; size: number }[];
  _ciBuiltReleases?: { ci: boolean; checksums: boolean };
  _isEstablished?: boolean;
  _readmeArchiveLure?: Evidence | null;
}

type Rule = (ctx: RuleContext) => Evidence | null;

function ev(
  ruleId: string,
  severity: Evidence["severity"],
  weight: number,
  title: Localized,
  detail: Localized,
  data?: Record<string, unknown>,
): Evidence {
  return { ruleId, severity, weight, title, detail, data };
}

const short = (urls: string[], n = 3) =>
  urls
    .slice(0, n)
    .map((u) => sanitizeInlineText(u))
    .join(", ");

// ---------------------------------------------------------------- helpers

const MANIFESTS =
  /(^|\/)(SKILL\.md|package\.json|manifest\.json|pyproject\.toml|setup\.py|setup\.cfg|requirements\.txt|Cargo\.toml|go\.mod|server\.json|plugin\.json|marketplace\.json|deno\.json|pom\.xml|build\.gradle(\.kts)?|Gemfile|composer\.json|.*\.csproj|Package\.swift|CMakeLists\.txt|Makefile)$/i;
const IGNORED_TREE_DIRS =
  /(^|\/)(test|tests|__tests__|fixtures?|testdata|spec|examples?|samples?|node_modules|vendor|third_party)\//i;

function treeArchives(ctx: RuleContext): { path: string; size: number }[] {
  if (ctx._treeArchives !== undefined) return ctx._treeArchives;
  ctx._treeArchives = (ctx.data.tree?.files ?? []).filter(
    (f) => LURE_EXT.test(f.path) && f.size >= 50 * 1024 && !IGNORED_TREE_DIRS.test(f.path),
  );
  return ctx._treeArchives;
}

function hasManifest(ctx: RuleContext): boolean {
  return (ctx.data.tree?.files ?? []).some((f) => MANIFESTS.test(f.path));
}

const CHECKSUM_OR_SIG_ASSET =
  /(\.sha(256|512)(sum)?|\.b2sum|\.sig|\.asc|\.intoto\.jsonl|(^|[_.-])(sha(256|512)sums?|shasums?\d*|checksums?)(\.txt)?)$/i;

function isBotUploader(uploader: string | null): boolean {
  return uploader !== null && /\[bot\]$/.test(uploader);
}

/**
 * True when a single non-draft release has non-empty assets, all uploaded by a `[bot]` account,
 * including both a checksum/signature asset and at least one non-checksum payload asset.
 */
function isCiBuiltRelease(rel: ReleaseInfo): boolean {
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

function ciBuiltReleases(ctx: RuleContext): { ci: boolean; checksums: boolean } {
  if (ctx._ciBuiltReleases === undefined) ctx._ciBuiltReleases = computeCiBuiltReleases(ctx);
  return ctx._ciBuiltReleases;
}

function computeCiBuiltReleases(ctx: RuleContext): { ci: boolean; checksums: boolean } {
  const published = (ctx.data.releases ?? []).filter((r) => !r.draft && r.assets.length > 0);
  if (published.length === 0) return { ci: false, checksums: false };
  const ci = published.every(
    (r) =>
      r.assets.every((a) => isBotUploader(a.uploader)) && r.assets.some((a) => !CHECKSUM_OR_SIG_ASSET.test(a.name)),
  );
  const checksums = ci && published.every((r) => isCiBuiltRelease(r));
  return { ci, checksums };
}

/**
 * Verifies that a `repo-release` link targets a specific release asset on GitHub whose release
 * passes `isCiBuiltRelease` and contains a bot-uploaded asset matching the linked filename.
 * `/archive/` and `codeload.github.com` URLs serve git tree snapshots and are never exempted here.
 */
function isVerifiedCiReleaseLink(ctx: RuleContext, link: ReadmeLink): boolean {
  if (link.location !== "repo-release") return false;
  let u: URL;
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
  let rel: ReleaseInfo | undefined;
  let assetName: string;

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

/** Owner commits made after the copied history, or simply the owner's commits. */
function ownerCommits(ctx: RuleContext) {
  const owner = ctx.meta.owner.toLowerCase();
  return (ctx.data.commits ?? []).filter((c) => (c.authorLogin ?? c.authorName ?? "").toLowerCase() === owner);
}

const README_ONLY_MSG = /^(update|create|edit|add)\s+readme(\.md)?\s*$/i;

/** Verified organization, or an account at least 3 years old with 100+ followers. */
function isEstablished(ctx: RuleContext): boolean {
  if (ctx._isEstablished === undefined) ctx._isEstablished = computeEstablished(ctx);
  return ctx._isEstablished;
}

function computeEstablished(ctx: RuleContext): boolean {
  const o = ctx.data.owner;
  if (!o) return false;
  if (o.type === "Organization" && o.isVerified) return true;
  if (!o.createdAt || o.followers === null) return false;
  return daysBetween(o.createdAt, ctx.now) / 365 >= 3 && o.followers >= 100;
}

/** Real community activity: forks proportional to stars, watchers, and open issues/PRs. */
function hasOrganicEngagement(meta: RepoMeta): boolean {
  return (
    meta.stars >= 20 &&
    meta.forks / meta.stars >= 0.02 &&
    (meta.watchers ?? 0) >= 3 &&
    meta.hasIssues &&
    meta.openIssues >= 1
  );
}

/**
 * Self-repo .bat/.cmd viewed on GitHub's /blob/ page: readable source, not an opaque download.
 * Only trusted for established, organically-engaged repos — a throwaway lure can use the same
 * trick to hide a batch payload behind a code-view link.
 */
function isSelfBlobTextScript(l: ReadmeLink): boolean {
  if (l.location !== "repo-tree") return false;
  let u: URL;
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

function cachedRunAnywayHits(ctx: RuleContext): string[] {
  if (ctx._runAnywayHits === undefined) ctx._runAnywayHits = runAnywayHits(ctx.data.readme ?? "");
  return ctx._runAnywayHits;
}

/**
 * Lure archive links, minus the ordinary ways real projects distribute builds:
 * CI-built release downloads of this repo, CI artifacts of the same owner (nightly.link, Actions),
 * release downloads from a sibling repo of an established owner, and plain-text .bat/.cmd build
 * scripts viewed via /blob/ on established, organically-engaged repositories.
 */
function suspiciousArchiveLinks(ctx: RuleContext): ReadmeLink[] {
  if (ctx._suspiciousArchiveLinks !== undefined) return ctx._suspiciousArchiveLinks;
  const selfOwners = ctx.selfOwners ?? [ctx.meta.owner.toLowerCase()];
  const established = isEstablished(ctx);
  const strongTrust = established && hasOrganicEngagement(ctx.meta);
  ctx._suspiciousArchiveLinks = (ctx.readme?.lureArchiveLinks ?? []).filter((l) => {
    if (l.location === "repo-release" && isVerifiedCiReleaseLink(ctx, l)) return false;
    if (l.location === "ci-artifact" && l.linkOwner !== undefined && selfOwners.includes(l.linkOwner)) return false;
    if (
      l.location === "other-github" &&
      l.linkOwner !== undefined &&
      selfOwners.includes(l.linkOwner) &&
      established &&
      /\/releases\/(latest\/)?download\//i.test(l.url)
    )
      return false;
    if (strongTrust && isSelfBlobTextScript(l)) return false;
    return true;
  });
  return ctx._suspiciousArchiveLinks;
}

// ---------------------------------------------------------------- critical

const knownMalicious: Rule = ({ data }) => {
  if (!data.ioc) return null;
  const source = sanitizeInlineText(data.ioc.source);
  return ev(
    "IOC_KNOWN_MALICIOUS",
    "critical",
    100,
    { en: "Listed as malicious by a public threat report", zh: "被公开的威胁情报列为恶意仓库" },
    { en: `Source: ${source}.`, zh: `来源：${source}。` },
    { source },
  );
};

/** Warning notes that legitimate unsigned desktop/ML apps routinely include in a FAQ. */
const MILD_BINARY_FAQ_COACHING = new Set(["av-exclusion", "smartscreen"]);

type MarkdownDocName = "README" | "SKILL.md";

function evaluateArchiveLure(
  stats: ReadmeStats,
  links: ReadmeLink[],
  coaching: string[],
  strongTrust: boolean,
  docName: MarkdownDocName,
): Evidence | null {
  const clickable = stats.clickable.length || 1;
  const share = links.length / clickable;
  const inTreeLinks = links.filter((l) => l.location === "repo-tree");
  const nonReleaseLinks = links.filter((l) => l.location !== "repo-release");
  // Sample code may name one external file again and again without sending anybody there. A file on GitHub still
  // counts: lures copy a README and point every URL in it, sample code included, at their own archive.
  const isSample = (l: ReadmeLink) => l.codeString === true && l.location === "external";
  const maxSameSuspicious = maxSameUrlCount(links.filter((l) => !isSample(l)));
  const maxSameNonRelease = maxSameUrlCount(nonReleaseLinks.filter((l) => !isSample(l)));

  const funnelShare = links.length >= 2 && share >= 0.5;
  const repeatedUrl =
    links.length >= 2 && (maxSameNonRelease >= 3 || (maxSameSuspicious >= 3 && !(strongTrust && share < 0.25)));
  const hardCoaching = coaching.some((c) => !MILD_BINARY_FAQ_COACHING.has(c));
  const inTreeWithCoaching =
    inTreeLinks.length >= 1 && coaching.length >= 1 && !(strongTrust && share < 0.25 && !hardCoaching);

  const decisive = funnelShare || repeatedUrl || inTreeWithCoaching;
  if (!decisive) return null;
  const urls = [...new Set(links.map((l) => l.url))];
  return ev(
    "README_ARCHIVE_LURE",
    "critical",
    100,
    {
      en: `${docName} funnels you to a downloadable archive or executable`,
      zh: `${docName} 把你引导去下载压缩包或可执行文件`,
    },
    {
      en: `${links.length} of ${stats.clickable.length} links point to ${urls.length === 1 ? "the same file" : "archive/executable files"} (${short(urls)}). Real skills, MCP servers and libraries install from source, not from a zip.`,
      zh: `${docName} 的 ${stats.clickable.length} 个链接里有 ${links.length} 个指向${urls.length === 1 ? "同一个文件" : "压缩包/可执行文件"}（${short(urls)}）。正常的 skill、MCP server 和库都从源码安装，而不是下载 zip。`,
    },
    {
      archiveLinks: links.length,
      clickableLinks: stats.clickable.length,
      share: Number(share.toFixed(2)),
      urls,
      coaching,
    },
  );
}

function computeReadmeArchiveLure(ctx: RuleContext): Evidence | null {
  if (!ctx.readme) return null;
  const links = suspiciousArchiveLinks(ctx);
  const coaching = cachedRunAnywayHits(ctx);
  const strongTrust = isEstablished(ctx) && hasOrganicEngagement(ctx.meta);
  return evaluateArchiveLure(ctx.readme, links, coaching, strongTrust, "README");
}

const readmeArchiveLure: Rule = (ctx) => {
  if (ctx._readmeArchiveLure === undefined) ctx._readmeArchiveLure = computeReadmeArchiveLure(ctx);
  return ctx._readmeArchiveLure;
};

function evaluateObfuscatedInstall(markdown: string, docName: MarkdownDocName): Evidence | null {
  const hits = obfuscatedInstallHits(markdown);
  if (hits.length === 0) return null;
  return ev(
    "OBFUSCATED_INSTALL_COMMAND",
    "critical",
    100,
    {
      en: `${docName} tells you to execute an obfuscated command`,
      zh: `${docName} 引导你执行经过混淆的命令`,
    },
    {
      en: `Detected ${formatPatternList(hits, OBFUSCATED_INSTALL_LABELS, "en")}. Legitimate ${docName === "SKILL.md" ? "skills" : "projects"} do not hide their install commands behind encoded payloads.`,
      zh: `检测到${formatPatternList(hits, OBFUSCATED_INSTALL_LABELS, "zh")}。正规${docName === "SKILL.md" ? "技能" : "项目"}不会把安装命令藏在编码载荷里。`,
    },
    { hits },
  );
}

const obfuscatedInstall: Rule = (ctx) => evaluateObfuscatedInstall(ctx.data.readme ?? "", "README");

const clonedHistory: Rule = (ctx) => {
  const imp = ctx.data.impersonation;
  if (imp?.method !== "copied-history") return null;
  const owned = ownerCommits(ctx);
  const readmeOnly = owned.length > 0 && owned.every((c) => README_ONLY_MSG.test(c.message.trim()));
  const original = imp.original.toLowerCase();
  const redirectsElsewhere = (ctx.readme?.clickable ?? []).some(
    (l) => l.otherRepo && l.otherRepo !== original && (l.kind === "releases-page" || l.location === "other-github"),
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
    decisive
      ? {
          en: `Copy of ${origDisplay} re-published under another account`,
          zh: `${origDisplay} 的复制品，被换了个账号重新发布`,
        }
      : { en: `History copied from ${origDisplay}`, zh: `提交历史复制自 ${origDisplay}` },
    {
      en: `Commit ${shaDisplay} also exists in ${origDisplay} (${imp.originalStars.toLocaleString("en")} stars), but this repo is not a GitHub fork.${readmeOnly ? ` Every commit by ${ownerDisplay} only edits the README.` : ""}${lure ? " It also ships or links an archive." : ""} Use the original instead.`,
      zh: `提交 ${shaDisplay} 同样存在于 ${origDisplay}（${imp.originalStars.toLocaleString("en")} 星），但本仓库并不是 GitHub fork。${readmeOnly ? `${ownerDisplay} 的所有提交都只改了 README。` : ""}${lure ? "它还附带或链接了压缩包。" : ""}请改用原仓库。`,
    },
    {
      original: imp.original,
      originalStars: imp.originalStars,
      copiedSha: imp.copiedSha,
      readmeOnlyOwnerCommits: readmeOnly,
    },
  );
};

// ---------------------------------------------------------------- signals

function evaluateArchiveDownloadLink(links: ReadmeLink[], docName: MarkdownDocName): Evidence | null {
  if (links.length === 0) return null;
  return ev(
    "ARCHIVE_DOWNLOAD_LINK",
    "signal",
    20,
    {
      en: `${docName} links straight to an archive or executable`,
      zh: `${docName} 直接链接到压缩包或可执行文件`,
    },
    {
      en: `Linked file: ${short(
        links.map((l) => l.url),
        2,
      )}.`,
      zh: `链接的文件：${short(
        links.map((l) => l.url),
        2,
      )}。`,
    },
    { urls: links.map((l) => l.url) },
  );
}

const archiveCta: Rule = (ctx) => {
  if (!ctx.readme) return null;
  const links = suspiciousArchiveLinks(ctx);
  if (links.length === 0) return null;
  // The decisive version is reported by readmeArchiveLure.
  if (readmeArchiveLure(ctx)) return null;
  return evaluateArchiveDownloadLink(links, "README");
};

const archiveInTree: Rule = (ctx) => {
  const files = treeArchives(ctx);
  if (files.length === 0) return null;
  return ev(
    "ARCHIVE_IN_REPO",
    "signal",
    15,
    { en: "Archives or executables are committed to the repository", zh: "仓库里直接提交了压缩包或可执行文件" },
    {
      en: `${files.length} file(s), e.g. ${short(files.map((f) => f.path))}. Nobody can review what is inside.`,
      zh: `共 ${files.length} 个，例如 ${short(files.map((f) => f.path))}。里面是什么没人能审查。`,
    },
    { files: files.slice(0, 10) },
  );
};

const redirectsToOtherRepo: Rule = (ctx) => {
  if (!ctx.readme) return null;
  const top = dominantOtherRepo(ctx.readme);
  if (!top) return null;
  if (ctx.meta.parent && top.repo === ctx.meta.parent.toLowerCase()) return null;
  const funnel = top.releaseLinks >= 2 || (top.count >= 3 && top.share >= 0.5);
  if (!funnel) return null;
  // Established projects often ship from a sibling repo (an installer, a desktop build). Lure accounts are throwaways.
  const selfOwners = ctx.selfOwners ?? [ctx.meta.owner.toLowerCase()];
  const sibling = selfOwners.includes(top.repo.split("/")[0] ?? "");
  // 25 on its own stays below the review line: plenty of real apps keep downloads in a separate repo.
  const weight = sibling && isEstablished(ctx) ? 10 : 25;
  const repoDisplay = sanitizeInlineText(top.repo);
  return ev(
    "README_REDIRECTS_TO_OTHER_REPO",
    "signal",
    weight,
    {
      en: `README sends you to another repository (${repoDisplay}) to download`,
      zh: `README 把你引到另一个仓库（${repoDisplay}）去下载`,
    },
    {
      en: `${top.count} of ${ctx.readme.clickable.length} links go to ${repoDisplay}${top.releaseLinks ? `, ${top.releaseLinks} of them to its releases or files` : ""}. Lures keep the payload in a second repo so this one looks clean.`,
      zh: `${ctx.readme.clickable.length} 个链接里有 ${top.count} 个指向 ${repoDisplay}${top.releaseLinks ? `，其中 ${top.releaseLinks} 个指向它的 Releases 或文件` : ""}。诱饵会把载荷放在另一个仓库，让这个仓库看起来干净。`,
    },
    { repo: top.repo, count: top.count, releaseLinks: top.releaseLinks, share: Number(top.share.toFixed(2)) },
  );
};

const lureStyleArchiveName: Rule = (ctx) => {
  const files = treeArchives(ctx).filter((f) => LURE_ARCHIVE_NAME.test(f.path.split("/").pop() ?? ""));
  if (files.length === 0) return null;
  return ev(
    "LURE_STYLE_ARCHIVE_NAME",
    "signal",
    20,
    { en: "Committed archive is named like known malware packages", zh: "仓库里的压缩包命名方式和已知恶意包一致" },
    {
      en: `${short(files.map((f) => f.path))}. Known lure campaigns commonly package payloads as "<name>_<version>.zip" with a two-part or alpha/beta version.`,
      zh: `${short(files.map((f) => f.path))}。常见的恶意诱饵仓库通常会把载荷命名为"<名称>_<版本>.zip"（使用两段式或带 alpha/beta 的版本号）。`,
    },
    { files: files.slice(0, 5).map((f) => f.path) },
  );
};

const agentArtifactAsBinary: Rule = (ctx) => {
  if (!looksLikeAgentArtifact(ctx.meta)) return null;
  const delivers = suspiciousArchiveLinks(ctx).length > 0 || treeArchives(ctx).length > 0;
  if (!delivers || hasManifest(ctx)) return null;
  return ev(
    "AGENT_ARTIFACT_AS_BINARY",
    "signal",
    30,
    {
      en: "Presents itself as a skill / MCP server / agent plugin but installs from an archive",
      zh: "自称是 skill / MCP server / agent 插件，安装方式却是下载压缩包",
    },
    {
      en: "There is no SKILL.md, package manifest or server.json; the only install path is a downloaded file.",
      zh: "仓库里没有 SKILL.md、包清单或 server.json，唯一的安装方式是下载文件。",
    },
  );
};

const starBurst: Rule = (ctx) => {
  const series = ctx.data.starHistory;
  if (!series || !ctx.data.starHistoryComplete) return null;
  const total = series.reduce((s, d) => s + d.count, 0);
  if (total < 100) return null;
  let best = 0;
  let bestEnd = 0;
  for (let i = 0; i < series.length; i++) {
    let sum = 0;
    for (let j = i; j < Math.min(series.length, i + 7); j++) sum += series[j]!.count;
    if (sum > best) {
      best = sum;
      bestEnd = Math.min(series.length, i + 7);
    }
  }
  const after = series.slice(bestEnd);
  const afterSum = after.reduce((s, d) => s + d.count, 0);
  const lastDay = series[series.length - 1]?.date;
  const quietDays = lastDay ? daysBetween(series[bestEnd - 1]!.date, lastDay) : 0;
  if (best / total < 0.8 || quietDays < 7 || afterSum > total * 0.02) return null;
  const lowForks = ctx.meta.forks / Math.max(1, ctx.meta.stars) < 0.01;
  return ev(
    "STAR_BURST_THEN_FLAT",
    "signal",
    lowForks ? 35 : 15,
    { en: "Stars arrived in one burst, then stopped dead", zh: "星标集中在一次爆发里涨满，之后完全停止" },
    {
      en: `${best} of ${total} stars came within 7 days, then ${afterSum} in the following ${Math.round(quietDays)} days. Organic launches decay gradually; bought stars stop when the order is filled.`,
      zh: `${total} 个星标里有 ${best} 个集中在 7 天内，之后 ${Math.round(quietDays)} 天只增加了 ${afterSum} 个。自然走红是逐步衰减的，买来的星标在订单完成后就戛然而止。`,
    },
    { burst: best, total, afterBurst: afterSum, quietDays: Math.round(quietDays) },
  );
};

const popularityWithoutEngagement: Rule = ({ meta }) => {
  // Forks only: since GitHub restricted watcher lists (July 2026) many genuine new repos report 0 watchers.
  if (meta.stars < 300 || meta.forks > 0) return null;
  return ev(
    "STARS_WITHOUT_ENGAGEMENT",
    "signal",
    25,
    { en: "Many stars, but nobody has forked it", zh: "星标很多，却没有一个人 fork" },
    {
      en: `${meta.stars} stars and 0 forks. Real projects with this many stars are almost always forked.`,
      zh: `${meta.stars} 星，0 个 fork。有这么多星的真实项目几乎都会有人 fork。`,
    },
    { stars: meta.stars, forks: meta.forks, watchers: meta.watchers },
  );
};

const STRONG_PIRACY =
  /\b(crack(ed|s)?|keygen|activator|kms[- ]?pico|serial[- ]?keys?|license[- ]?keys?[- ]free|pre[- ]?activated|full[- ]version[- ]free|free[- ]download|warez|nulled|patch(ed)?[- ]crack)\b/i;
const WEAK_PIRACY =
  /\b(installer|setup|desktop[- ](edition|installer|setup)|pre[- ]?configured|portable)\b.*\b20(2[5-9])\b|\b(pro|premier|premium|ultimate|studio|suite)\s*20(2[5-9])\b/i;

const piracyTerms: Rule = ({ meta }) => {
  const text = `${meta.name.replace(/[-_]/g, " ")} ${meta.description} ${meta.topics.join(" ").replace(/-/g, " ")}`;
  const strong = text.match(STRONG_PIRACY);
  const weak = strong ? null : text.match(WEAK_PIRACY);
  if (!strong && !weak) return null;
  const matched = sanitizeInlineText((strong ?? weak)![0]);
  return ev(
    "PIRACY_BAIT",
    "signal",
    strong ? 35 : 15,
    {
      en: "Name, description or topics advertise cracked or free paid software",
      zh: "名称、描述或话题标签在宣传破解版或免费的付费软件",
    },
    {
      en: `Matched "${matched}". Fake installers for paid software are the most common GitHub malware lure.`,
      zh: `命中"${matched}"。付费软件的"免费安装包"是 GitHub 上最常见的恶意诱饵。`,
    },
    { match: matched },
  );
};

function evaluateFakeBadges(markdown: string, docName: MarkdownDocName): Evidence | null {
  const badges = fakeMetricBadges(markdown);
  if (badges.length === 0) return null;
  return ev(
    "FAKE_METRIC_BADGES",
    "signal",
    badges.length >= 2 ? 15 : 8,
    {
      en: `${docName} shows hand-typed install / rating badges`,
      zh: `${docName} 挂着手写的安装量/评分徽章`,
    },
    {
      en: `Static badges such as ${short(badges, 2)} display whatever the author typed; no service measures them.`,
      zh: `像 ${short(badges, 2)} 这样的静态徽章只显示作者自己写的内容，没有任何服务在统计。`,
    },
    { badges },
  );
}

const fakeBadges: Rule = (ctx) => evaluateFakeBadges(ctx.data.readme ?? "", "README");

const DOWNLOAD_CTA_CONTEXT = /download|install|setup|get it|release|installer|binary|zip|exe|crack|下载/i;

function evaluateFilehostDownload(stats: ReadmeStats, docName: MarkdownDocName): Evidence | null {
  const allFilehosts = stats.clickable.filter((l) => l.kind === "filehost");
  if (allFilehosts.length === 0) return null;
  const clickable = stats.clickable.length || 1;
  const allFunnel = allFilehosts.length >= 2 && allFilehosts.length / clickable >= 0.5;
  const qualifying = allFilehosts.filter(
    (l) => l.filehostKind === "direct" || DOWNLOAD_CTA_CONTEXT.test(l.context) || allFunnel,
  );
  if (qualifying.length === 0) return null;
  const share = qualifying.length / clickable;
  const directCount = qualifying.filter((l) => l.filehostKind === "direct").length;
  const strong = (qualifying.length >= 2 && share >= 0.5) || (directCount >= 2 && share >= 0.25);
  const urls = [...new Set(qualifying.map((l) => l.url))];
  return ev(
    "FILEHOST_DOWNLOAD_LINK",
    "signal",
    strong ? 35 : 20,
    {
      en: `${docName} links to an external file host or URL shortener`,
      zh: `${docName} 链接到外部网盘或短链接`,
    },
    {
      en: `Found ${qualifying.length} link(s) (${short(urls, 2)}). Lures use third-party file hosts and shorteners to hide binaries outside GitHub.`,
      zh: `发现 ${qualifying.length} 个链接（${short(urls, 2)}）。诱饵常用第三方网盘和短链接把恶意载荷藏在 GitHub 之外。`,
    },
    { urls, count: qualifying.length, share: Number(share.toFixed(2)) },
  );
}

const filehostDownload: Rule = (ctx) => (ctx.readme ? evaluateFilehostDownload(ctx.readme, "README") : null);

const GENERIC_TREE_NAMES = new Set([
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
  "node_modules",
]);

const PACKAGE_ROOT_DIRS = new Set([
  "packages",
  "apps",
  "libs",
  "modules",
  "plugins",
  "servers",
  "workspaces",
  "sdks",
  "tools",
  "src",
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

function readmeHasToken(readmeL: string, token: string, rejectScopedPrefix = false): boolean {
  if (!token) return false;
  const prefix = rejectScopedPrefix ? "(?<![a-z0-9_.-]|@[a-z0-9._-]+\\/)" : "(?<![a-z0-9_.-])";
  return new RegExp(`${prefix}${escapeRegExp(token)}(?![a-z0-9_-]|\\.[a-z0-9_-])`).test(readmeL);
}

function readmeHasScopedVariant(readmeL: string, unscoped: string): boolean {
  if (!unscoped) return false;
  return new RegExp(`(?<![a-z0-9_.-])@[a-z0-9._-]+\\/${escapeRegExp(unscoped)}(?![a-z0-9_-]|\\.[a-z0-9_-])`).test(
    readmeL,
  );
}

/** Sample apps and test code: the package names there are placeholders that nobody may have taken on npm. */
const SAMPLE_DIRS = /(^|\/)(templates?|demos?|playgrounds?|sandbox(es)?|e2e|bench(marks?)?|__mocks__|[\w-]+-tests)\//i;

const isSamplePath = (path: string) => IGNORED_TREE_DIRS.test(path) || SAMPLE_DIRS.test(path);
const isManifestPath = (path: string) => /(^|\/)package\.json$/i.test(path);

/** Most files read from the claimed repository to look for the npm package. */
const MAX_NPM_LINK_FILES = 3;

function splitNpmName(name: string): { pkg: string; scope: string | null; unscoped: string } {
  const pkg = name.toLowerCase();
  const slash = pkg.indexOf("/");
  const scope = pkg.startsWith("@") && slash > 1 ? pkg.slice(1, slash) : null;
  return { pkg, scope, unscoped: slash !== -1 ? pkg.slice(slash + 1) : pkg };
}

/** Whether the README links to the package, or to some package of the scope `@owner/`, on npm or installs it from there. */
function readmeInstallsNpm(readme: string, wanted: string): boolean {
  const isScope = wanted.endsWith("/");
  const end = isScope ? "" : "(?![a-z0-9_-]|\\.(?!svg|png)[a-z0-9_-])";
  const link = new RegExp(`(npmjs\\.com/package|img\\.shields\\.io/npm/[a-z]+)/${escapeRegExp(wanted)}${end}`, "i");
  // `npx @smithery/cli install @owner/x` and `npx jsr add @owner/x` name a GitHub owner and a JSR scope, so the
  // command has to be parsed: what counts is the package that npm itself fetches.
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

/**
 * Whether the README installs or links to some package of the `@owner` scope on npm. An npm scope named like the GitHub
 * owner proves nothing by itself: scopes are first come, first served, and many owners never took theirs.
 */
function readmeUsesOwnerScope(readme: string, owner: string): boolean {
  // In GitHub Packages the scope is the GitHub owner; the same scope on npm may be free.
  return !/npm\.pkg\.github\.com/i.test(readme) && readmeInstallsNpm(readme, `@${owner.toLowerCase()}/`);
}

/** Whether an example in the README imports the package or lists it as a dependency (`"foo": "^1.2.0"`). */
function readmeImports(readme: string, name: string): boolean {
  const quoted = escapeRegExp(name);
  const example = `(\\brequire\\(\\s*|\\bfrom\\s+|\\bimport\\s+)["']${quoted}["'/]|"${quoted}"\\s*:\\s*"[\\^~]?[\\dx*]`;
  return new RegExp(example, "i").test(readme);
}

/**
 * What the README and the file paths of the claimed repository say about the npm package:
 * - `named`: they point to this package.
 * - `word`: an unscoped name `foo` is the name of the repository or of a directory, or a word in the README. That is
 *   just as true if the repository publishes `@x/foo` and somebody else took `foo`.
 * - `none`: they do not mention it.
 */
function readmeOrPathsNameNpm(npm: NpmInfo, meta: RepoMeta, readme: string, tree: TreeInfo): "named" | "word" | "none" {
  const { pkg, scope, unscoped } = splitNpmName(npm.name);
  const owner = meta.owner.toLowerCase();
  const repoName = meta.name.toLowerCase();
  const readmeL = readme.toLowerCase();
  const scopeMatchesOwner = scope === null || scope === owner;

  const matchesReadme = readmeHasToken(readmeL, pkg, scope === null);
  const readmeIndicatesScopedOnly =
    scope === null &&
    !matchesReadme &&
    (readmeHasScopedVariant(readmeL, unscoped) || readmeHasToken(readmeL, `@${owner}/${repoName}`));
  const allowRepoOrTreeMatch = scopeMatchesOwner && !readmeIndicatesScopedOnly;

  const matchesName = allowRepoOrTreeMatch && repoName === unscoped;
  const matchesTree =
    allowRepoOrTreeMatch &&
    unscoped.length >= 2 &&
    !GENERIC_TREE_NAMES.has(unscoped) &&
    tree.files.some((f) => {
      const parts = f.path.toLowerCase().split("/");
      if (parts[parts.length - 1] !== "package.json") return false;
      if (parts.length === 2) return parts[0] === unscoped;
      if (parts.length === 3) return PACKAGE_ROOT_DIRS.has(parts[0]!) && parts[1] === unscoped;
      return false;
    });
  if (matchesName || matchesReadme || matchesTree) {
    const named = scope !== null || readmeInstallsNpm(readme, unscoped) || readmeImports(readme, unscoped);
    return named ? "named" : "word";
  }
  return scope === owner && readmeUsesOwnerScope(readme, owner) ? "named" : "none";
}

const wordsOf = (value: string) => value.toLowerCase().match(/[a-z0-9]+/g) ?? [];

/**
 * Files to read from the claimed repository when its README and paths do not settle whether it publishes the npm
 * package: the root package.json, then the package.json (or, for a scoped package, the README) of the directories named
 * most like it. If its name does occur as a word, two files are enough: the package.json of the directory with that
 * name and the root one, or else the first two of these. Only the package name picks them; what the package says about
 * itself (`repository.directory`) is not used.
 */
export function npmLinkFiles(data: RepoData): string[] {
  const { npm, meta, readme, tree } = data;
  if (!npm || npm.provenanceMatchesRepo === true || !meta || readme === undefined || !tree) return [];
  const mention = readmeOrPathsNameNpm(npm, meta, readme, tree);
  if (mention === "named") return [];

  const { scope, unscoped } = splitNpmName(npm.name);
  const nameWords = new Set([...wordsOf(scope ?? ""), ...wordsOf(unscoped)]);
  const lastWord = wordsOf(unscoped).at(-1);
  const likeness = (dir: string) => {
    const words = new Set(wordsOf(dir));
    const shared = [...words].filter((w) => nameWords.has(w)).length;
    return 2 * shared + (lastWord !== undefined && words.has(lastWord) ? 1 : 0);
  };
  const byDir = new Map<string, { path: string; score: number }>();
  let root: string | null = null;
  for (const { path } of tree.files) {
    const parts = path.split("/");
    const file = parts.at(-1)!.toLowerCase();
    const isManifest = file === "package.json";
    if (!isManifest && !(scope !== null && file === "readme.md")) continue;
    if (parts.length === 1) {
      if (isManifest) root = path;
      continue;
    }
    if (isSamplePath(path)) continue;
    // Some packages sit one level down: packages/react-toolbar/library/package.json.
    const score = Math.max(likeness(parts.at(-2)!), likeness(parts.at(-3) ?? "") - 1);
    if (score <= 0) continue;
    const dir = parts.slice(0, -1).join("/");
    if (isManifest || !byDir.has(dir)) byDir.set(dir, { path, score });
  }
  const nested = [...byDir.values()].sort((a, b) => b.score - a.score || a.path.length - b.path.length);
  const files = [...(root ? [root] : []), ...nested.map((f) => f.path)];
  if (mention === "none") return files.slice(0, MAX_NPM_LINK_FILES);
  const own = files.find((path) => path.toLowerCase().split("/").at(-2) === unscoped);
  if (!own) return files.slice(0, 2);
  // That directory can be private while the root is what the repository publishes, as `@x/foo`.
  return root ? [own, root] : [own];
}

const NPM_REGISTRY = /^https?:\/\/registry\.(npmjs\.org|yarnpkg\.com)\/?$/i;

const NPM_NAME = /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;

/** The name under which a package.json is published to npm, in lower case, or null if it is not. */
function publishedName(manifestText: string): string | null {
  let manifest: { name?: unknown; private?: unknown; publishConfig?: { registry?: unknown } | null } | null;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    return null;
  }
  if (typeof manifest?.name !== "string") return null;
  // A private name, or one published to another registry, is free for anyone to take on npm.
  const registry = manifest.publishConfig?.registry;
  if (manifest.private === true || (typeof registry === "string" && !NPM_REGISTRY.test(registry))) return null;
  return manifest.name.toLowerCase();
}

/**
 * Whether a file of the claimed repository shows that the repository publishes this npm package: a package.json with
 * exactly its name (or with another name in the owner's own scope), or a package README that names it.
 */
function fileVouchesForNpm(npm: NpmInfo, owner: string, file: { path: string; text: string }): boolean {
  const { pkg, scope } = splitNpmName(npm.name);
  if (!isManifestPath(file.path)) return scope !== null && readmeHasToken(file.text.toLowerCase(), pkg);
  const name = publishedName(file.text);
  return name !== null && (name === pkg || (scope === owner && name.startsWith(`@${owner}/`)));
}

/**
 * The other name under which the claimed repository publishes its package, if that speaks against the unscoped npm
 * package `foo`: `@x/foo`, or any name if the repository has no other package.
 */
function otherNameInRepo(foo: string, tree: TreeInfo, files: { path: string; text: string }[]): string | null {
  const packages = tree.files.filter((f) => isManifestPath(f.path) && !isSamplePath(f.path));
  const isOnlyPackage = packages.length === 1 && !tree.truncated;
  for (const file of files) {
    const name = isManifestPath(file.path) ? publishedName(file.text) : null;
    // The name is shown to the user and to agents, so it has to be a valid one.
    if (!name || !NPM_NAME.test(name)) continue;
    if (name.endsWith(`/${foo}`) || (isOnlyPackage && packages[0]!.path === file.path)) return name;
  }
  return null;
}

const npmRepositoryMismatch: Rule = (ctx) => {
  const npm = ctx.data.npm;
  if (!npm || npm.provenanceMatchesRepo === true) return null;
  if (ctx.data.readme === undefined || ctx.data.tree === undefined) return null;
  const mention = readmeOrPathsNameNpm(npm, ctx.meta, ctx.data.readme, ctx.data.tree);
  if (mention === "named") return null;
  const owner = ctx.meta.owner.toLowerCase();
  const files = ctx.data.npmLinkFiles ?? [];
  if (files.some((f) => fileVouchesForNpm(npm, owner, f))) return null;

  const pkgDisplay = sanitizeInlineText(npm.name);
  const fullNameDisplay = sanitizeInlineText(ctx.meta.fullName);
  const provPhraseEn = npm.hasProvenance ? "has no matching provenance" : "has no provenance";
  const provPhraseZh = npm.hasProvenance ? "没有匹配的来源证明" : "没有来源证明";
  if (mention === "word") {
    // Many genuine packages get no further than this, so it takes a package.json that says otherwise to warn.
    const otherName = otherNameInRepo(npm.name.toLowerCase(), ctx.data.tree, files);
    if (!otherName) return null;
    const otherDisplay = sanitizeInlineText(otherName);
    return ev(
      "NPM_REPOSITORY_MISMATCH",
      "signal",
      40,
      {
        en: `npm package "${pkgDisplay}" ${provPhraseEn}, and ${fullNameDisplay} names its package "${otherDisplay}"`,
        zh: `npm 包 "${pkgDisplay}" ${provPhraseZh}，而 ${fullNameDisplay} 里的包名是 "${otherDisplay}"`,
      },
      {
        en: `"${pkgDisplay}" may be an older name of the same package, or somebody else may have taken the name, so that repository's reputation does not verify it. If you want the package that ${fullNameDisplay} publishes now, check "${otherDisplay}" instead.`,
        zh: `"${pkgDisplay}" 可能是同一个包的旧名字，也可能是别人抢先占用的名字，因此该仓库的信誉无法证明此包可信。如果想要的是 ${fullNameDisplay} 现在发布的包，请改为检查 "${otherDisplay}"。`,
      },
      { npmPackage: npm.name, claimedRepo: ctx.meta.fullName, repositoryPackage: otherName },
    );
  }
  return ev(
    "NPM_REPOSITORY_MISMATCH",
    "signal",
    40,
    {
      en: `npm package "${pkgDisplay}" ${provPhraseEn} and ${fullNameDisplay} does not mention it`,
      zh: `npm 包 "${pkgDisplay}" ${provPhraseZh}，且 ${fullNameDisplay} 未提及该包`,
    },
    {
      en: npm.hasProvenance
        ? `Any npm package can put any GitHub URL in package.json. Without npm provenance matching ${fullNameDisplay} or a reference from that repository, its reputation does not verify this package.`
        : `Any npm package can put any GitHub URL in package.json. Without npm provenance or a reference from ${fullNameDisplay}, that repository's reputation does not verify this package.`,
      zh: npm.hasProvenance
        ? `任意 npm 包都可以在 package.json 中填写任意 GitHub 仓库地址。在缺少与 ${fullNameDisplay} 匹配的 npm 来源证明且该仓库未引用该包的情况下，该仓库的信誉无法证明此包可信。`
        : `任意 npm 包都可以在 package.json 中填写任意 GitHub 仓库地址。在缺少 npm 来源证明且 ${fullNameDisplay} 未引用该包的情况下，该仓库的信誉无法证明此包可信。`,
    },
    { npmPackage: npm.name, claimedRepo: ctx.meta.fullName },
  );
};

const PYPI_PROJECT_FILES = new Set(["pyproject.toml", "setup.py", "setup.cfg"]);
const MAX_PYPI_LINK_FILES = 3;
const PYPI_MANIFEST_PRIORITY: Record<string, number> = {
  "pyproject.toml": 0,
  "setup.cfg": 1,
  "setup.py": 2,
};
const PYPI_VALID_NAME = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i;
const PYPI_LINK_RE =
  /(?:pypi\.org\/project|pypi\.python\.org\/pypi|(img\.shields\.io\/pypi\/[a-z-]+))\/([a-z0-9][a-z0-9._-]*)/gi;

/** Whether the README links to the package on PyPI (or shows a PyPI badge) or installs it via a Python tool. */
function readmeInstallsPypi(readme: string, pkgNorm: string): boolean {
  return readme.split("\n").some((line) => {
    if (
      !line
        .toLowerCase()
        .replace(/[-_.]+/g, "-")
        .includes(pkgNorm)
    )
      return false;
    for (const m of line.matchAll(PYPI_LINK_RE)) {
      const isBadge = m[1] !== undefined;
      const raw = m[2]!;
      const cleaned = (isBadge ? raw.replace(/\.(?:svg|png)$/i, "") : raw).replace(/\.+$/, "");
      if (cleaned && normalizePypiName(cleaned) === pkgNorm) return true;
    }
    const command = line.replace(/^\s*[$>]\s+/, "");
    return extractTargets(command, { skipCommon: false }).some(
      (t) => t.kind === "pypi" && normalizePypiName(t.name) === pkgNorm,
    );
  });
}

/** Whether the README contains a Python import statement for the package (`import <pkg>` or `from <pkg> import`). */
function readmeImportsPypi(readme: string, pkgNorm: string, pkgRaw: string): boolean {
  const candidates = [pkgNorm.replace(/-/g, "_")];
  if (pkgRaw.includes(".")) candidates.push(pkgRaw);
  return candidates.some((mod) => {
    const escaped = escapeRegExp(mod);
    // Keep `import` and `from` lowercase to avoid matching English prose ("Import ...", "From ...").
    // Linear-time: no nested quantifiers on overlapping character classes.
    const re = new RegExp(
      `(?:^|[^a-z0-9_])(?:import[ \\t]+${escaped}(?![a-z0-9_-])|from[ \\t]+${escaped}(?:\\.[a-z0-9_]+)*[ \\t]+import\\b)`,
      "m",
    );
    return re.test(readme);
  });
}

/**
 * What the README and the file paths of the claimed repository say about the PyPI package:
 * - `named`: repo name, non-sample package directory, explicit install command, PyPI link/badge, or Python import.
 * - `word`: the package name appears only as a bare token in README prose, which requires manifest verification.
 * - `none`: they do not mention it.
 */
function readmeOrPathsNamePypi(
  pypi: PypiInfo,
  meta: RepoMeta,
  readme: string,
  tree: TreeInfo,
): "named" | "word" | "none" {
  const pkgNorm = normalizePypiName(pypi.name);
  const pkgUnder = pkgNorm.replace(/-/g, "_");
  const pkgRaw = pypi.name.toLowerCase();
  const repoNorm = normalizePypiName(meta.name);
  const ownerNorm = normalizePypiName(meta.owner);
  const readmeL = readme.toLowerCase();

  // The claimed name counts too: GitHub redirects it here only if this repository used to have it (dbt-core, now dbt).
  const matchesName = repoNorm === pkgNorm || normalizePypiName(pypi.repository?.repo ?? "") === pkgNorm;
  // Monorepos keep each package in its own directory, often without the common prefix:
  // langgraph-cli in langgraph/libs/cli, awslabs.core-mcp-server in awslabs/mcp/src/core-mcp-server.
  const isPackageDir = (dir: string) => {
    const name = normalizePypiName(dir);
    return name === pkgNorm || `${repoNorm}-${name}` === pkgNorm || `${ownerNorm}-${name}` === pkgNorm;
  };
  const matchesTree =
    pkgNorm.length >= 2 &&
    !GENERIC_TREE_NAMES.has(pkgNorm) &&
    !GENERIC_TREE_NAMES.has(pkgUnder) &&
    tree.files.some((f) => {
      const parts = f.path.toLowerCase().split("/");
      const file = parts[parts.length - 1] ?? "";
      if (PYPI_PROJECT_FILES.has(file)) {
        return !isSamplePath(f.path) && parts.length >= 2 && isPackageDir(parts[parts.length - 2]!);
      }
      if (file !== "__init__.py" || isSamplePath(f.path)) return false;
      if (parts.length === 2) return normalizePypiName(parts[0]!) === pkgNorm;
      if (parts.length === 3) return PACKAGE_ROOT_DIRS.has(parts[0]!) && normalizePypiName(parts[1]!) === pkgNorm;
      return false;
    });

  if (matchesName || matchesTree || readmeInstallsPypi(readme, pkgNorm) || readmeImportsPypi(readme, pkgNorm, pkgRaw)) {
    return "named";
  }

  const matchesReadme = [...new Set([pkgNorm, pkgUnder, pkgRaw])].some((name) => readmeHasToken(readmeL, name));
  return matchesReadme ? "word" : "none";
}

/**
 * Python manifest files to read from the claimed repository when its README, repo name, and paths do not already
 * explicitly name the PyPI package: the root manifest first, then manifests in the highest-likeness non-sample
 * directories, then any secondary root manifests, capped at `MAX_PYPI_LINK_FILES`.
 */
export function pypiLinkFiles(data: RepoData): string[] {
  const { pypi, meta, readme, tree } = data;
  if (!pypi || !meta || readme === undefined || !tree) return [];
  if (readmeOrPathsNamePypi(pypi, meta, readme, tree) === "named") return [];

  const pkgNorm = normalizePypiName(pypi.name);
  const nameWords = new Set(wordsOf(pkgNorm));
  const lastWord = wordsOf(pkgNorm).at(-1);
  const likeness = (dir: string) => {
    const words = new Set(wordsOf(dir));
    const shared = [...words].filter((w) => nameWords.has(w)).length;
    return 2 * shared + (lastWord !== undefined && words.has(lastWord) ? 1 : 0);
  };

  const rootFiles: { path: string; priority: number }[] = [];
  const byDir = new Map<string, { path: string; score: number; priority: number }>();
  for (const { path } of tree.files) {
    const parts = path.split("/");
    const file = parts.at(-1)!.toLowerCase();
    const priority = PYPI_MANIFEST_PRIORITY[file];
    if (priority === undefined) continue;
    if (parts.length === 1) {
      rootFiles.push({ path, priority });
      continue;
    }
    if (isSamplePath(path)) continue;
    const score = Math.max(likeness(parts.at(-2)!), likeness(parts.at(-3) ?? "") - 1);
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
    (a, b) => b.score - a.score || a.priority - b.priority || a.path.length - b.path.length,
  );
  const files = [...(primaryRoot ? [primaryRoot] : []), ...nested.map((f) => f.path), ...extraRoots];
  return files.slice(0, MAX_PYPI_LINK_FILES);
}

/*
 * The files below come from the repository being checked, and one slow regex blocks the event loop, so the hook's own
 * timeout cannot fire. Keep every pattern linear: no two unbounded repeats that can match the same characters.
 */
const MAX_SETUP_CALLS = 20;
const PYPROJECT_NAME_SECTIONS = new Set(["project", "tool.poetry", "tool.flit.metadata"]);

function parsePyprojectNames(text: string): string[] {
  const names: string[] = [];
  let section = "";
  let inMultilineString: string | null = null;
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
      // Anything else after the bracket is an element of a multi-line array, not a header.
      if (end === -1 || !/^\]?\s*(?:#|$)/.test(line.slice(end + 1))) continue;
      // Array-of-tables (`[[project.authors]]`) is never a package metadata section.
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

function parseSetupCfgNames(text: string): string[] {
  const names: string[] = [];
  let inMetadata = false;
  for (const rawLine of text.split(/\r?\n/)) {
    // Indented lines are continuation values of a previous key, not new keys.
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

function extractSetupCallTopLevel(text: string, openParenIdx: number): string {
  let depth = 1;
  let i = openParenIdx + 1;
  let out = "";
  while (i < text.length && depth > 0) {
    const ch = text[i]!;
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

function parseSetupPyNames(text: string): string[] {
  const names: string[] = [];
  const callRe = /(?:^|[^\w.])(?:(?:setuptools|distutils\.core)\.)?setup\s*\(/gm;
  let calls = 0;
  for (const match of text.matchAll(callRe)) {
    // Every call left open is read to the end of the file. Real files have one or two.
    if (++calls > MAX_SETUP_CALLS) break;
    const idx = match.index ?? 0;
    const lineStart = text.lastIndexOf("\n", idx) + 1;
    if (text.slice(lineStart, idx).includes("#")) continue;
    const openParenIdx = idx + match[0].length - 1;
    const topLevel = extractSetupCallTopLevel(text, openParenIdx);
    const nameMatch = topLevel.match(
      /(?:^|[,;\s])name\s*=\s*(?:"([^"\\]+)"|'([^'\\]+)'|([A-Za-z_][A-Za-z0-9_]*)(?=\s*(?:,|$)))/,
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

function declaredPypiNames(file: { path: string; text: string }): string[] {
  const base = file.path.split("/").at(-1)?.toLowerCase();
  if (base === "pyproject.toml") return parsePyprojectNames(file.text);
  if (base === "setup.cfg") return parseSetupCfgNames(file.text);
  if (base === "setup.py") return parseSetupPyNames(file.text);
  return [];
}

/** Whether a Python manifest file from the claimed repository declares this PyPI package name. */
export function fileVouchesForPypi(pypi: PypiInfo, file: { path: string; text: string }): boolean {
  const pkgNorm = normalizePypiName(pypi.name);
  return declaredPypiNames(file).some((name) => normalizePypiName(name) === pkgNorm);
}

const pypiRepositoryMismatch: Rule = (ctx) => {
  const pypi = ctx.data.pypi;
  if (!pypi) return null;
  if (ctx.data.readme === undefined || ctx.data.tree === undefined) return null;

  const mention = readmeOrPathsNamePypi(pypi, ctx.meta, ctx.data.readme, ctx.data.tree);
  if (mention === "named") return null;
  const files = ctx.data.pypiLinkFiles ?? [];
  if (files.some((f) => fileVouchesForPypi(pypi, f))) return null;

  const pkgDisplay = sanitizeInlineText(pypi.name);
  const fullNameDisplay = sanitizeInlineText(ctx.meta.fullName);

  if (mention === "word") {
    const hasPythonManifest = ctx.data.tree.files.some((f) => {
      const file = f.path.split("/").at(-1)?.toLowerCase() ?? "";
      return PYPI_PROJECT_FILES.has(file) && !isSamplePath(f.path);
    });
    if (hasPythonManifest) {
      const declared = files.flatMap((f) => declaredPypiNames(f));
      // Dynamic setup.py or build-system-only pyproject.toml has no static name to contradict the README word match.
      if (declared.length === 0) return null;
      const otherName = declared.find((name) => PYPI_VALID_NAME.test(name));
      if (otherName) {
        const otherDisplay = sanitizeInlineText(otherName);
        return ev(
          "PYPI_REPOSITORY_MISMATCH",
          "signal",
          40,
          {
            en: `PyPI package "${pkgDisplay}" claims ${fullNameDisplay}, which names its package "${otherDisplay}"`,
            zh: `PyPI 包 "${pkgDisplay}" 声称来自 ${fullNameDisplay}，但该仓库里的包名是 "${otherDisplay}"`,
          },
          {
            en: `Any PyPI package can put any GitHub URL in project_urls. Although "${pkgDisplay}" appears as a word in the README, ${fullNameDisplay} declares "${otherDisplay}" in its Python manifest, so its reputation does not verify this package.`,
            zh: `任意 PyPI 包都可以在 project_urls 中填写任意 GitHub 仓库地址。虽然 README 中出现了 "${pkgDisplay}" 这个词，但 ${fullNameDisplay} 的 Python 清单中声明的包名是 "${otherDisplay}"，因此该仓库的信誉无法证明此包可信。`,
          },
          { pypiPackage: pypi.name, claimedRepo: ctx.meta.fullName, repositoryPackage: otherName },
        );
      }
    }
  }

  return ev(
    "PYPI_REPOSITORY_MISMATCH",
    "signal",
    40,
    {
      en: `PyPI package "${pkgDisplay}" is not mentioned by ${fullNameDisplay}`,
      zh: `PyPI 包 "${pkgDisplay}" 未被 ${fullNameDisplay} 提及`,
    },
    {
      en: `Any PyPI package can put any GitHub URL in project_urls. Without a reference from ${fullNameDisplay}, that repository's reputation does not verify this package.`,
      zh: `任意 PyPI 包都可以在 project_urls 中填写任意 GitHub 仓库地址。在 ${fullNameDisplay} 未引用该包的情况下，该仓库的信誉无法证明此包可信。`,
    },
    { pypiPackage: pypi.name, claimedRepo: ctx.meta.fullName },
  );
};

const pagesRedirect: Rule = (ctx) => {
  const owner = ctx.meta.owner.toLowerCase();
  const hit = ctx.readme?.clickable.find(
    (l) =>
      l.kind === "pages" &&
      l.url.toLowerCase().includes(`${owner}.github.io`) &&
      /download|get it|install|setup|下载/.test(l.context),
  );
  if (!hit) return null;
  const urlDisplay = sanitizeInlineText(hit.url);
  return ev(
    "PAGES_DOWNLOAD_REDIRECT",
    "signal",
    15,
    { en: "Download button leads to a GitHub Pages site", zh: "下载按钮跳到 GitHub Pages 页面" },
    {
      en: `${urlDisplay}. Lures use Pages sites as redirectors that keep working after the repo is reported.`,
      zh: `${urlDisplay}。诱饵常用 Pages 站点做跳转，仓库被举报后跳转页仍然有效。`,
    },
    { url: hit.url },
  );
};

function evaluateBypassWarnings(hits: string[], docName: MarkdownDocName): Evidence | null {
  if (hits.length === 0) return null;
  return ev(
    "BYPASS_WARNINGS_COACHING",
    "signal",
    Math.min(25, hits.length * 12),
    {
      en: `${docName} coaches you past security warnings`,
      zh: `${docName} 教你绕过安全警告`,
    },
    {
      en: `Found instructions for ${formatPatternList(hits, RUN_ANYWAY_LABELS, "en")}. Legitimate ${docName === "SKILL.md" ? "skills" : "projects"} rarely tell users to ignore OS security prompts, disable antivirus, or skip technical checks.`,
      zh: `发现以下引导：${formatPatternList(hits, RUN_ANYWAY_LABELS, "zh")}。正规${docName === "SKILL.md" ? "技能" : "项目"}很少会让用户忽略系统安全警告、关闭杀毒软件或跳过检查。`,
    },
    { hits },
  );
}

const runAnyway: Rule = (ctx) => evaluateBypassWarnings(cachedRunAnywayHits(ctx), "README");

const keepalive: Rule = (ctx) => {
  const recent = (ctx.data.commits ?? []).slice(0, 5);
  if (recent.length < 3) return null;
  const owner = ctx.meta.owner.toLowerCase();
  const readmeOnly = recent.filter(
    (c) => (c.authorLogin ?? c.authorName ?? "").toLowerCase() === owner && README_ONLY_MSG.test(c.message.trim()),
  );
  if (readmeOnly.length < 3) return null;
  return ev(
    "README_ONLY_ACTIVITY",
    "signal",
    10,
    { en: "Recent activity is only README edits", zh: "最近的提交全是改 README" },
    {
      en: `${readmeOnly.length} of the last ${recent.length} commits are "Update README.md". Lure operators bump the README to look maintained and to rotate download links.`,
      zh: `最近 ${recent.length} 次提交里有 ${readmeOnly.length} 次是"Update README.md"。诱饵运营者靠改 README 装作有人维护，并轮换下载链接。`,
    },
  );
};

const lookalikeOwner: Rule = (ctx) => {
  const imp = ctx.data.impersonation;
  if (!imp || imp.ownerDistance === undefined || imp.ownerDistance < 1 || imp.ownerDistance > 2) return null;
  const origDisplay = sanitizeInlineText(imp.original);
  const origOwner = sanitizeInlineText(imp.original.split("/")[0] ?? "");
  return ev(
    "LOOKALIKE_OWNER",
    "signal",
    40,
    { en: `Owner name is one or two characters away from ${origOwner}`, zh: `作者名和 ${origOwner} 只差一两个字符` },
    {
      en: `${origDisplay} has ${imp.originalStars.toLocaleString("en")} stars and the same repository name. Check you have the right one.`,
      zh: `${origDisplay} 有 ${imp.originalStars.toLocaleString("en")} 星，仓库名完全相同。确认你找的是哪一个。`,
    },
    { original: imp.original, distance: imp.ownerDistance },
  );
};

const sameNameAsPopular: Rule = (ctx) => {
  const imp = ctx.data.impersonation;
  if (imp?.method !== "same-name") return null;
  if (imp.ownerDistance !== undefined && imp.ownerDistance >= 1 && imp.ownerDistance <= 2) return null;
  const origDisplay = sanitizeInlineText(imp.original);
  return ev(
    "SAME_NAME_AS_POPULAR",
    "signal",
    5,
    {
      en: `A much more popular repository has the same name: ${origDisplay}`,
      zh: `有一个热门得多的同名仓库：${origDisplay}`,
    },
    {
      en: `${origDisplay} has ${imp.originalStars.toLocaleString("en")} stars. If you were looking for that project, this is not it.`,
      zh: `${origDisplay} 有 ${imp.originalStars.toLocaleString("en")} 星。如果你要找的是那个项目，这个不是。`,
    },
    { original: imp.original, originalStars: imp.originalStars },
  );
};

const issuesDisabled: Rule = ({ meta }) => {
  if (meta.hasIssues || meta.archived || meta.fork) return null;
  return ev(
    "ISSUES_DISABLED",
    "signal",
    8,
    { en: "Issues are turned off", zh: "Issues 被关闭了" },
    { en: "Nobody can report a problem on this repository.", zh: "别人没法在这个仓库里报告问题。" },
  );
};

const newOwner: Rule = (ctx) => {
  const o = ctx.data.owner;
  if (!o?.createdAt) return null;
  const age = daysBetween(o.createdAt, ctx.now);
  if (age >= 30) return null;
  return ev(
    "NEW_ACCOUNT",
    "signal",
    10,
    { en: "Owner account is less than a month old", zh: "作者账号注册不到一个月" },
    { en: `Created ${Math.max(0, Math.round(age))} days ago.`, zh: `${Math.max(0, Math.round(age))} 天前注册。` },
    { ageDays: Math.round(age) },
  );
};

const throwawayOwner: Rule = (ctx) => {
  const o = ctx.data.owner;
  if (!o || o.type === "Organization" || o.followers === null || o.publicRepos === null) return null;
  if (o.followers > 0 || o.publicRepos > 3) return null;
  return ev(
    "THROWAWAY_ACCOUNT",
    "signal",
    5,
    { en: "Owner has no followers and almost no repositories", zh: "作者没有关注者，几乎没有别的仓库" },
    {
      en: `${o.followers} followers, ${o.publicRepos} public repos.`,
      zh: `${o.followers} 个关注者，${o.publicRepos} 个公开仓库。`,
    },
  );
};

const generatedUsername: Rule = ({ meta }) => {
  if (!/^(?:[A-Za-z]{12,}|[A-Za-z]{4,}-[A-Za-z]{4,})\d{3}$/.test(meta.owner)) return null;
  const ownerDisplay = sanitizeInlineText(meta.owner);
  return ev(
    "GENERATED_USERNAME",
    "signal",
    8,
    { en: "Username looks machine-generated", zh: "用户名像是批量生成的" },
    {
      en: `"${ownerDisplay}" follows the concatenated-words-plus-three-digits pattern commonly seen across bulk-created lure accounts.`,
      zh: `"${ownerDisplay}"符合"拼接单词 + 三位数字"的命名模式，常见于批量注册的仿冒诱饵账号。`,
    },
  );
};

function packageAgeHours(ts: string | null | undefined, now: Date): number | null {
  if (typeof ts !== "string" || !ts.trim()) return null;
  const ms = Date.parse(ts);
  if (!Number.isFinite(ms)) return null;
  const hours = (now.getTime() - ms) / 3_600_000;
  if (hours < 0) return null;
  return hours;
}

function formatAgeDuration(hours: number, lang: "en" | "zh"): string {
  if (hours < 1) {
    const mins = Math.max(0, Math.round(hours * 60));
    return lang === "zh" ? `${mins} 分钟` : `${mins} minute${mins === 1 ? "" : "s"}`;
  }
  const rounded = Math.round(hours);
  return lang === "zh" ? `${rounded} 小时` : `${rounded} hour${rounded === 1 ? "" : "s"}`;
}

/**
 * Evaluates npm/PyPI package creation and latest-release age against `minPackageAgeHours`.
 * Shared between `RULES` and repo-less early-return paths in `Checker.check`.
 */
export function newlyPublishedPackageEvidence(
  data: Pick<RepoData, "npm" | "pypi">,
  now: Date,
  minPackageAgeHours = DEFAULT_MIN_PACKAGE_AGE_HOURS,
): Evidence | null {
  const threshold =
    typeof minPackageAgeHours === "number" && Number.isFinite(minPackageAgeHours)
      ? minPackageAgeHours
      : DEFAULT_MIN_PACKAGE_AGE_HOURS;
  if (threshold <= 0) return null;

  const pkg = data.npm
    ? { ecosystem: "npm" as const, ...data.npm }
    : data.pypi
      ? { ecosystem: "PyPI" as const, ...data.pypi }
      : null;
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
        zh: `${pkg.ecosystem} 包首次发布不到 ${threshold} 小时`,
      },
      {
        en: `${pkgDisplay} was first published ${formatAgeDuration(createdAgeHours, "en")} ago (minimum age threshold: ${threshold}h).`,
        zh: `${pkgDisplay} 首次发布于 ${formatAgeDuration(createdAgeHours, "zh")} 前（最低包龄阈值：${threshold} 小时）。`,
      },
      {
        ecosystem: pkg.ecosystem.toLowerCase(),
        package: pkg.name,
        ...(pkg.latest ? { version: pkg.latest } : {}),
        kind: "package-created",
        createdAt: pkg.createdAt,
        ...(pkg.publishedAt ? { publishedAt: pkg.publishedAt } : {}),
        ageHours: Math.round(createdAgeHours * 10) / 10,
        minPackageAgeHours: threshold,
      },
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
        zh: `最新 ${pkg.ecosystem} 版本发布不到 ${threshold} 小时`,
      },
      {
        en: `${pkgDisplay}${versionSuffix} was published ${formatAgeDuration(publishedAgeHours, "en")} ago (minimum age threshold: ${threshold}h).`,
        zh: `${pkgDisplay}${versionSuffix} 发布于 ${formatAgeDuration(publishedAgeHours, "zh")} 前（最低包龄阈值：${threshold} 小时）。`,
      },
      {
        ecosystem: pkg.ecosystem.toLowerCase(),
        package: pkg.name,
        ...(pkg.latest ? { version: pkg.latest } : {}),
        kind: "latest-release",
        ...(pkg.createdAt ? { createdAt: pkg.createdAt } : {}),
        publishedAt: pkg.publishedAt,
        ageHours: Math.round(publishedAgeHours * 10) / 10,
        minPackageAgeHours: threshold,
      },
    );
  }

  return null;
}

const newlyPublishedPackage: Rule = (ctx) => newlyPublishedPackageEvidence(ctx.data, ctx.now, ctx.minPackageAgeHours);

// ---------------------------------------------------------------- trust

const verifiedOrg: Rule = ({ data }) => {
  if (!(data.owner?.type === "Organization" && data.owner.isVerified)) return null;
  const login = sanitizeInlineText(data.owner.login);
  const blog = data.owner.blog ? sanitizeInlineText(data.owner.blog) : "";
  return ev(
    "VERIFIED_ORGANIZATION",
    "trust",
    -40,
    { en: "Published by a GitHub organization with a verified domain", zh: "由已验证域名的 GitHub 组织发布" },
    { en: `${login}${blog ? ` (${blog})` : ""}.`, zh: `${login}${blog ? `（${blog}）` : ""}。` },
  );
};

const mcpRegistry: Rule = ({ data }) => {
  const reg = data.mcpRegistry;
  if (!reg?.listed) return null;
  const domain = reg.names.find(isDomainNamespace);
  const displayName = sanitizeInlineText(domain ?? reg.names[0] ?? "");
  return ev(
    "OFFICIAL_MCP_REGISTRY",
    "trust",
    domain ? -25 : -5,
    { en: "Listed in the official MCP Registry", zh: "已登记在官方 MCP Registry" },
    domain
      ? {
          en: `As ${displayName}, a namespace that requires proving control of the domain.`,
          zh: `登记名为 ${displayName}，这个命名空间需要证明对域名的控制权。`,
        }
      : {
          en: `As ${displayName}. This only proves control of the GitHub account.`,
          zh: `登记名为 ${displayName}，只能证明控制了该 GitHub 账号。`,
        },
    { names: reg.names },
  );
};

const ciReleases: Rule = (ctx) => {
  const { ci, checksums } = ciBuiltReleases(ctx);
  if (!ci) return null;
  return ev(
    "CI_BUILT_RELEASES",
    "trust",
    checksums ? -15 : -10,
    { en: "Release files are built by CI", zh: "发布文件由 CI 自动构建" },
    {
      en: `Uploaded by a bot account${checksums ? ", with checksum or signature files" : ""}.`,
      zh: `由机器人账号上传${checksums ? "，并附带校验和或签名文件" : ""}。`,
    },
  );
};

const establishedOwner: Rule = (ctx) => {
  const o = ctx.data.owner;
  if (!o?.createdAt || o.followers === null) return null;
  const years = daysBetween(o.createdAt, ctx.now) / 365;
  if (years < 3 || o.followers < 100) return null;
  return ev(
    "ESTABLISHED_OWNER",
    "trust",
    -15,
    { en: "Owner is an established account", zh: "作者是长期活跃的账号" },
    {
      en: `${Math.floor(years)} years old, ${o.followers.toLocaleString("en")} followers.`,
      zh: `注册 ${Math.floor(years)} 年，${o.followers.toLocaleString("en")} 个关注者。`,
    },
  );
};

const organicEngagement: Rule = ({ meta }) => {
  if (!hasOrganicEngagement(meta)) return null;
  return ev(
    "ORGANIC_ENGAGEMENT",
    "trust",
    -10,
    { en: "People fork, watch and file issues", zh: "有人 fork、关注并提交 issue" },
    {
      en: `${meta.forks} forks, ${meta.watchers} watchers, ${meta.openIssues} open issues/PRs.`,
      zh: `${meta.forks} 个 fork、${meta.watchers} 个关注者、${meta.openIssues} 个未关闭的 issue/PR。`,
    },
  );
};

const npmProvenance: Rule = ({ data }) => {
  if (!(data.npm?.hasProvenance && data.npm.provenanceMatchesRepo === true && data.npm.repository)) return null;
  const pkg = sanitizeInlineText(data.npm.name);
  const ver = sanitizeInlineText(data.npm.latest ?? "");
  return ev(
    "NPM_PROVENANCE",
    "trust",
    -15,
    { en: "npm package was published with provenance", zh: "npm 包带有来源证明（provenance）" },
    {
      en: `${pkg}@${ver} carries a provenance attestation matching this repository (repository checked, signature not verified).`,
      zh: `${pkg}@${ver} 附带与该仓库匹配的来源证明（已核对仓库，未验证签名）。`,
    },
  );
};

export const RULES: Rule[] = [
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
  npmProvenance,
];

export interface RunRulesOptions {
  /** Minimum npm/PyPI package age in hours before flagging `NEWLY_PUBLISHED_PACKAGE`. Default: 48. Set to 0 to disable. */
  minPackageAgeHours?: number;
}

export function runRules(data: RepoData, now = new Date(), opts: RunRulesOptions = {}): Evidence[] {
  const minPackageAgeHours = opts.minPackageAgeHours ?? DEFAULT_MIN_PACKAGE_AGE_HOURS;
  if (!data.meta) return data.ioc ? [knownMalicious({ data, meta: undefined as never, readme: null, now })!] : [];
  const canonicalRef: RepoRef = { owner: data.meta.owner, repo: data.meta.name };
  const sameAsCanonical =
    data.ref.owner.toLowerCase() === canonicalRef.owner.toLowerCase() &&
    data.ref.repo.toLowerCase() === canonicalRef.repo.toLowerCase();
  const aliases = sameAsCanonical ? [] : [data.ref];
  const selfOwners = [...new Set([canonicalRef.owner.toLowerCase(), ...aliases.map((a) => a.owner.toLowerCase())])];
  const ctx: RuleContext = {
    data,
    meta: data.meta,
    readme: data.readme !== undefined ? readmeStats(data.readme, canonicalRef, aliases) : null,
    now,
    minPackageAgeHours,
    selfOwners,
  };
  const out: Evidence[] = [];
  for (const rule of RULES) {
    const e = rule(ctx);
    if (e) out.push(e);
  }
  return out;
}

/**
 * Pure offline markdown lure rule runner for local SKILL.md files (no RepoMeta or network calls).
 */
export function runLocalMarkdownRules(markdown: string, ref?: RepoRef | null): Evidence[] {
  const stats = readmeStats(markdown, ref);
  const coaching = runAnywayHits(markdown);
  const out: Evidence[] = [];

  const archiveLure = evaluateArchiveLure(stats, stats.lureArchiveLinks, coaching, false, "SKILL.md");
  if (archiveLure) out.push(archiveLure);

  const obfuscated = evaluateObfuscatedInstall(markdown, "SKILL.md");
  if (obfuscated) out.push(obfuscated);

  if (!archiveLure) {
    const archiveLink = evaluateArchiveDownloadLink(stats.lureArchiveLinks, "SKILL.md");
    if (archiveLink) out.push(archiveLink);
  }

  const filehost = evaluateFilehostDownload(stats, "SKILL.md");
  if (filehost) out.push(filehost);

  const badges = evaluateFakeBadges(markdown, "SKILL.md");
  if (badges) out.push(badges);

  const bypass = evaluateBypassWarnings(coaching, "SKILL.md");
  if (bypass) out.push(bypass);

  return out;
}

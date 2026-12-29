import type { RepoRef } from "./types.js";
import { safeDecodeURIComponent, sanitizeInlineText } from "./util.js";

export type LinkKind = "archive" | "binary" | "releases-page" | "pages" | "filehost" | "image" | "other";

export interface ReadmeLink {
  url: string;
  /** ~80 characters of README text before the link, lower-cased (link text, badge label…). */
  context: string;
  kind: LinkKind;
  /** For archive/binary links: where the file lives. */
  location?: "repo-tree" | "repo-release" | "other-github" | "ci-artifact" | "external";
  /** For filehost links: anonymous file hosts vs URL shorteners vs general cloud drives. */
  filehostKind?: "direct" | "shortener" | "cloud";
  /** GitHub account named in the link path (github.com, raw, nightly.link, codeload), lower-cased. */
  linkOwner?: string;
  /** For github.com links into another repository: `owner/repo`, lower-cased. */
  otherRepo?: string;
  /** The URL is a string assigned to a variable in sample code (`url = "https://…"`), not something to click. */
  codeString?: true;
}

/** Windows-style payload containers used by FakeGit-style lures. */
export const LURE_EXT = /\.(zip|rar|7z|exe|msi|scr|cmd|bat|com|vbs|lnk|hta|wsf)$/i;
/** Other binaries: plausible for real apps, still worth noting. */
const OTHER_BINARY_EXT = /\.(dmg|pkg|apk|iso|jar|appimage|deb|rpm|tar\.gz|tgz|xz)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico)$/i;
const IMAGE_HOSTS =
  /(^|\.)(img\.shields\.io|shields\.io|badgen\.net|user-images\.githubusercontent\.com|private-user-images\.githubusercontent\.com|camo\.githubusercontent\.com|forthebadge\.com|readme-typing-svg\.demolab\.com|skillicons\.dev)$/i;
const DIRECT_FILE_HOSTS =
  /(^|\.)(mediafire\.com|mega\.nz|gofile\.io|anonfiles\.com|pixeldrain\.com|workupload\.com|sendspace\.com)$/i;
const SHORTENER_HOSTS =
  /(^|\.)(bit\.ly|tinyurl\.com|cutt\.ly|t\.ly|is\.gd|rb\.gy|shorturl\.at|goo\.su|rebrand\.ly|clck\.ru)$/i;
const CLOUD_DRIVE_HOSTS = /(^|\.)(dropbox\.com|drive\.google\.com)$/i;
const NON_RESOURCE_FILEHOST_PATH =
  /^\/(index\.html?|home|about|pricing|plans?|pro|business|enterprise|features?|login|signin|sign-in|signup|sign-up|register|account|help|support|docs?|developers?|api|blog|news|press|careers?|contact|privacy|terms|legal|security|status|start|sync|desktop|mobile|apps?)(\/|$)/i;
const DRIVE_NON_RESOURCE_PATH = /^\/drive(?:\/u\/\d+)?(?:\/my-drive)?\/?$/i;
const MEGA_NON_RESOURCE_PATH = /^\/download\/?$/i;

const URL_RE = /https?:\/\/[^\s)"'<>\]]+/g;
const REL_REF_DEF_RE = /^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*<?([^\s>"']+)>?/gm;

/*
 * READMEs are written by the people being checked, and one slow regex blocks the event loop, so the hook's own
 * timeout cannot fire. Everything below must stay linear in the input: no unbounded quantifier that can restart
 * at every position. Length limits are not a substitute, because padding past them hides a link.
 */

/** Drops trailing characters. `/[…]+$/` rescans every run that is not at the end, which is quadratic. */
function trimTrailing(s: string, chars: string): string {
  let end = s.length;
  while (end > 0 && chars.includes(s[end - 1]!)) end--;
  return s.slice(0, end);
}

const URL_TRAILING_PUNCTUATION = ".,;:!?*_`";

/** Index of the next match at or after `from`. Successive calls must not go backwards, so each part is read once. */
function forwardFinder(s: string, re: RegExp): (from: number) => number {
  let at = -1;
  return (from) => {
    if (at < from) {
      re.lastIndex = from;
      at = re.exec(s)?.index ?? s.length;
    }
    return at;
  };
}

/** `name = "` right before a URL: a string in sample code. Not `href = "`, and not PowerShell's `$url = "`, which is run. */
const CODE_STRING_PREFIX = /[^$\w.-](?!(?:href|src)\b)[A-Za-z_]\w*[ \t]+=[ \t]+["']$/i;

interface RelativeLink {
  start: number;
  end: number;
  href: string;
}

/** Markdown links `[label](href "title")` on one line, including badges `[![alt](img)](href)` but not images `![alt](src)`. */
function markdownLinks(markdown: string): RelativeLink[] {
  const out: RelativeLink[] = [];
  const hrefStop = forwardFinder(markdown, /[)\s"']/g);
  const afterLeading = forwardFinder(markdown, /\S/g);
  const afterHref = forwardFinder(markdown, /\S/g);
  const titleStop = forwardFinder(markdown, /["'\n]/g);
  const afterTitle = forwardFinder(markdown, /\S/g);
  const bracket = /[[\]\n]/g;
  let open: number[] = [];
  for (let m = bracket.exec(markdown); m; m = bracket.exec(markdown)) {
    if (m[0] === "\n") open = [];
    if (m[0] === "[") open.push(m.index);
    if (m[0] !== "]") continue;
    const start = open.pop();
    if (start === undefined || markdown[start - 1] === "!" || markdown[m.index + 1] !== "(") continue;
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

/** HTML links: the last quoted `href` of each `<a …>` tag, closed or not. */
function htmlLinks(markdown: string): RelativeLink[] {
  const out: RelativeLink[] = [];
  const tag = /<a\b/gi;
  const attr = /\bhref(?=(\s*=\s*["']([^"'\s]+)["']))/gi;
  // Shared across tags: searching again from each `<a>` would rescan everything up to a distant `href`.
  let m = attr.exec(markdown);
  for (let open = tag.exec(markdown); open; open = tag.exec(markdown)) {
    const gt = markdown.indexOf(">", open.index);
    const tagEnd = gt === -1 ? markdown.length : gt;
    let last: RelativeLink | null = null;
    for (; m && m.index < tagEnd; m = attr.exec(markdown)) {
      if (m.index > open.index) last = { start: open.index, end: m.index + m[0].length + m[1]!.length, href: m[2]! };
    }
    if (last) out.push(last);
    tag.lastIndex = last ? Math.max(last.end, open.index + 2) : tagEnd;
  }
  return out;
}

function hasFilehostResource(
  u: URL,
  host: string,
  path: string,
  opts: { checkGenericPages: boolean; requirePath?: boolean },
): boolean {
  const trimmedPath = trimTrailing(path, "/");
  const hasPath = trimmedPath.length > 0;
  const hasQuery = u.search.length > 1;
  // Legacy MEGA links carry the file/folder ID in the fragment (https://mega.nz/#!id!key).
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

function repoPrefixes(ref: RepoRef, aliases: RepoRef[]): string[] {
  const out = [`/${ref.owner}/${ref.repo}/`.toLowerCase()];
  for (const a of aliases) {
    const p = `/${a.owner}/${a.repo}/`.toLowerCase();
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

function repoSelfKeys(ref: RepoRef, aliases: RepoRef[]): Set<string> {
  const keys = new Set<string>([`${ref.owner}/${ref.repo}`.toLowerCase()]);
  for (const a of aliases) keys.add(`${a.owner}/${a.repo}`.toLowerCase());
  return keys;
}

function classifyLinkWithPrefixes(
  rawUrl: string,
  selfPrefixes: string[],
): Pick<ReadmeLink, "kind" | "location" | "filehostKind" | "linkOwner"> {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return { kind: "other" };
  }
  const host = u.hostname.toLowerCase();
  const isGithub = host === "github.com" || host === "www.github.com";
  const path = safeDecodeURIComponent(u.pathname);
  const isSelfPath = (lowerPath: string) => selfPrefixes.some((p) => lowerPath.startsWith(p));
  const isSelfSubpath = (lowerPath: string, suffix: string) =>
    selfPrefixes.some((p) => lowerPath.startsWith(`${p}${suffix}`));
  const firstSegment = path.split("/")[1]?.toLowerCase();
  const linkOwner =
    isGithub || host === "raw.githubusercontent.com" || host === "nightly.link" || host === "codeload.github.com"
      ? firstSegment
      : undefined;

  if (IMAGE_HOSTS.test(host) || IMAGE_EXT.test(path)) return { kind: "image" };

  if (host === "codeload.github.com") {
    const lowerPath = `${path.toLowerCase()}/`;
    const isZip = /\/(legacy\.)?zip\//i.test(path);
    return {
      kind: isZip ? "archive" : "binary",
      location: isSelfPath(lowerPath) ? "repo-release" : "other-github",
      linkOwner,
    };
  }

  const isLure = LURE_EXT.test(path);
  const isBinary = OTHER_BINARY_EXT.test(path);
  if (isLure || isBinary) {
    const kind: LinkKind = isLure ? "archive" : "binary";
    const lowerPath = `${path.toLowerCase()}/`;
    // CI build artifacts (nightly builds) served by nightly.link or GitHub Actions.
    if (host === "nightly.link" || (isGithub && /^\/[^/]+\/[^/]+\/actions\//i.test(path))) {
      return { kind, location: "ci-artifact", linkOwner };
    }
    if (host === "raw.githubusercontent.com") {
      return { kind, location: isSelfPath(lowerPath) ? "repo-tree" : "other-github", linkOwner };
    }
    if (isGithub) {
      if (
        isSelfSubpath(lowerPath, "releases/download/") ||
        isSelfSubpath(lowerPath, "releases/latest/download/") ||
        isSelfSubpath(lowerPath, "archive/")
      ) {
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
  if (
    SHORTENER_HOSTS.test(host) &&
    hasFilehostResource(u, host, path, { checkGenericPages: false, requirePath: true })
  ) {
    return { kind: "filehost", filehostKind: "shortener" };
  }
  if (CLOUD_DRIVE_HOSTS.test(host) && hasFilehostResource(u, host, path, { checkGenericPages: true })) {
    return { kind: "filehost", filehostKind: "cloud" };
  }
  return { kind: "other" };
}

export function classifyLink(
  rawUrl: string,
  ref: RepoRef,
  aliases: RepoRef[] = [],
): Pick<ReadmeLink, "kind" | "location" | "filehostKind" | "linkOwner"> {
  return classifyLinkWithPrefixes(rawUrl, repoPrefixes(ref, aliases));
}

function otherRepoOf(rawUrl: string, selfKeys: Set<string>): string | undefined {
  const m = rawUrl.match(/^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)/i);
  if (!m) return undefined;
  const key = `${m[1]}/${m[2]!.replace(/\.git$/i, "")}`.toLowerCase();
  return selfKeys.has(key) ? undefined : key;
}

function resolveRelativeHref(href: string, ref: RepoRef, requirePathChar = false): string | null {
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

/** Every http(s) and relative Markdown/HTML URL in the README, in order, with the text that precedes it. */
export function extractLinks(markdown: string, ref: RepoRef, aliases: RepoRef[] = []): ReadmeLink[] {
  const selfPrefixes = repoPrefixes(ref, aliases);
  const selfKeys = repoSelfKeys(ref, aliases);
  const found: { index: number; link: ReadmeLink }[] = [];
  const push = (index: number, url: string, contextIndex = index) => {
    const context = markdown.slice(Math.max(0, contextIndex - 80), contextIndex).toLowerCase();
    const otherRepo = otherRepoOf(url, selfKeys);
    const classified = classifyLinkWithPrefixes(url, selfPrefixes);
    const cleanUrl = sanitizeInlineText(url, Infinity);
    // The context may start in the middle of a name, so only the start of the README counts as a boundary.
    const codeString = CODE_STRING_PREFIX.test(contextIndex <= 80 ? `\n${context}` : context);
    found.push({
      index,
      link: {
        url: cleanUrl,
        context,
        ...classified,
        ...(otherRepo ? { otherRepo } : {}),
        ...(codeString ? { codeString } : {}),
      },
    });
  };

  // Include the full link tag/text as preceding context so CTA labels ("Download") are preserved.
  const pushRelative = ({ start, end, href }: RelativeLink, requirePathChar = false) => {
    const resolved = resolveRelativeHref(href, ref, requirePathChar);
    if (resolved) push(start, resolved, end);
  };

  for (const m of markdown.matchAll(URL_RE)) push(m.index, trimTrailing(m[0], URL_TRAILING_PUNCTUATION));
  for (const link of markdownLinks(markdown)) pushRelative(link);
  for (const link of htmlLinks(markdown)) pushRelative(link);
  for (const m of markdown.matchAll(REL_REF_DEF_RE)) {
    pushRelative({ start: m.index, end: m.index + m[0].length, href: m[1]! }, true);
  }
  found.sort((a, b) => a.index - b.index);
  return found.map((f) => f.link);
}

/** The other repository the README sends people to most, if any. */
export function dominantOtherRepo(
  stats: ReadmeStats,
): { repo: string; count: number; releaseLinks: number; share: number } | null {
  const counts = new Map<string, { count: number; releaseLinks: number }>();
  for (const l of stats.clickable) {
    if (!l.otherRepo) continue;
    const c = counts.get(l.otherRepo) ?? { count: 0, releaseLinks: 0 };
    c.count++;
    if (l.kind === "releases-page" || l.location === "other-github") c.releaseLinks++;
    counts.set(l.otherRepo, c);
  }
  let best: { repo: string; count: number; releaseLinks: number } | null = null;
  for (const [repo, c] of counts) if (!best || c.count > best.count) best = { repo, ...c };
  return best ? { ...best, share: best.count / Math.max(1, stats.clickable.length) } : null;
}

/** Archive names in FakeGit's `<name>_<major>.<minor>[-alpha.N].zip` style, e.g. Software_v1.8.zip, v3.1-alpha.1.zip. */
export const LURE_ARCHIVE_NAME = /(?:^|[-_ ])v?\d{1,2}\.\d{1,2}(?:-(?:alpha|beta)\.\d{1,2})?\.(?:zip|rar|7z)$/i;

export interface ReadmeStats {
  /** Links that are not images. */
  clickable: ReadmeLink[];
  lureArchiveLinks: ReadmeLink[];
}

export function maxSameUrlCount(links: ReadmeLink[]): number {
  const counts = new Map<string, number>();
  for (const l of links) {
    const key = l.url.split(/[?#]/)[0]!.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Math.max(0, ...counts.values());
}

const BADGE_URL_HINT = /img\.shields\.io\/(?:badge\/|static\/v1\?)|badgen\.net\/badge\//i;

export function analyzeReadme(
  markdown: string,
  ref: RepoRef,
  aliases: RepoRef[] = [],
): { stats: ReadmeStats; badgeUrls: string[] } {
  const links = extractLinks(markdown, ref, aliases);
  const clickable: ReadmeLink[] = [];
  const lureArchiveLinks: ReadmeLink[] = [];
  const badgeUrls: string[] = [];
  for (const l of links) {
    if (l.kind === "image") {
      if (BADGE_URL_HINT.test(l.url)) badgeUrls.push(l.url);
    } else {
      clickable.push(l);
      if (l.kind === "archive") lureArchiveLinks.push(l);
    }
  }
  return {
    stats: {
      clickable,
      lureArchiveLinks,
    },
    badgeUrls,
  };
}

export function readmeStats(markdown: string, ref: RepoRef, aliases: RepoRef[] = []): ReadmeStats {
  return analyzeReadme(markdown, ref, aliases).stats;
}

/** Phrases that walk a non-technical user past OS and antivirus warnings. */
export const RUN_ANYWAY_PATTERNS: { id: string; re: RegExp }[] = [
  { id: "run-anyway", re: /\b(click|select|press)\s+["“]?(more info|run anyway)/i },
  { id: "smartscreen", re: /windows protected your pc|smartscreen/i },
  {
    id: "disable-av",
    re: /\b(disable|turn off|deactivate|pause)\s+(your\s+)?(antivirus|anti-virus|windows defender|defender|real-time protection|firewall)/i,
  },
  { id: "av-exclusion", re: /\badd (an )?exclusion\b|\bwhitelist (it|the file|the folder)\b/i },
  {
    id: "no-tech-skill",
    re: /\b(no|without any|do not need any|don't need any)\s+(technical|programming|coding)\s+(knowledge|skills|experience)/i,
  },
  { id: "archive-password", re: /\b(archive|zip|rar)\s+password\b|\bpassword\s*[:：]\s*\S{3,}/i },
  { id: "double-click-exe", re: /double[- ]click\s+(the\s+)?[\w.-]*\.(exe|cmd|bat|msi|scr)\b/i },
];

const RUN_ANYWAY_ANY = new RegExp(RUN_ANYWAY_PATTERNS.map((p) => `(?:${p.re.source})`).join("|"), "i");

export function runAnywayHits(markdown: string): string[] {
  if (!RUN_ANYWAY_ANY.test(markdown)) return [];
  return RUN_ANYWAY_PATTERNS.filter((p) => p.re.test(markdown)).map((p) => p.id);
}

/** A shell download on the same line, then `| base64 -d … | sh`; the pipes may continue on the next line. */
function downloadsBase64IntoShell(markdown: string): boolean {
  const tokens = /\b(?:curl|wget)\b|\n|\|(?=(\s*base64\s+(?:-d|--decode)\b[^|\n]*\|\s*(?:ba|z|da|k|a)?sh\b)?)/gi;
  let downloading = false;
  for (const m of markdown.matchAll(tokens)) {
    if (m[0] === "|" && m[1] && downloading) return true;
    downloading = m[0] !== "|" && m[0] !== "\n";
  }
  return false;
}

/** `powershell … -enc <payload>`, with any number of options in between. */
function runsEncodedPowershell(markdown: string): boolean {
  const tokens = /\b(?:powershell(?:\.exe)?|pwsh)\b|\s(?=(-(?:e|ec|enc|encodedcommand)\s+["']?[A-Za-z0-9+/=]{20})?)/gi;
  let powershell = false;
  for (const m of markdown.matchAll(tokens)) {
    if (/\S/.test(m[0])) powershell = true;
    else if (m[1] && powershell) return true;
    else if (m[0] === "\n") powershell = false;
  }
  return false;
}

/** Obfuscated shell/PowerShell install one-liners (e.g. ClickFix / macOS AMOS lures). */
export const OBFUSCATED_INSTALL_PATTERNS: { id: string; test: (markdown: string) => boolean }[] = [
  {
    id: "base64-pipe-shell",
    test: (md) =>
      /(?:echo|printf)\s+["']?[A-Za-z0-9+/=_-]{16,}["']?\s*\|\s*base64\s+(?:-d|--decode)\b[^|\n]*\|\s*(?:ba|z|da|k|a)?sh\b/i.test(
        md,
      ),
  },
  {
    id: "base64-herestring-shell",
    test: (md) =>
      /base64\s+(?:-d|--decode)\s*<<<\s*["']?[A-Za-z0-9+/=_-]{16,}["']?\s*\|\s*(?:ba|z|da|k|a)?sh\b/i.test(md),
  },
  { id: "download-base64-shell", test: downloadsBase64IntoShell },
  { id: "powershell-encoded", test: runsEncodedPowershell },
];

export function obfuscatedInstallHits(markdown: string): string[] {
  return OBFUSCATED_INSTALL_PATTERNS.filter((p) => p.test(markdown)).map((p) => p.id);
}

const FAKE_METRIC_LABEL = /^(installs?|downloads?|users?|rating|stars?|active users|reviews?|trusted by)$/;

const FAKE_METRIC_BADGE_SOURCE =
  "img\\.shields\\.io\\/badge\\/([^?)\\s\"']+)|img\\.shields\\.io\\/static\\/v1\\?([^)\\s\"']+)|badgen\\.net\\/badge\\/([^/)\\s\"']+)\\/([^/)\\s\"']+)";
const FAKE_METRIC_BADGE_RE = new RegExp(FAKE_METRIC_BADGE_SOURCE, "gi");
const FAKE_METRIC_BADGE_URL_RE = new RegExp(FAKE_METRIC_BADGE_SOURCE, "i");

function pushFakeMetricMatch(
  m: RegExpMatchArray,
  shieldsBadge: string[],
  shieldsStatic: string[],
  badgen: string[],
): void {
  if (m[1] !== undefined) {
    const spec = sanitizeInlineText(safeDecodeURIComponent(m[1]));
    const label = spec.split("-")[0]?.toLowerCase().replace(/_/g, " ") ?? "";
    if (FAKE_METRIC_LABEL.test(label) && spec) shieldsBadge.push(spec);
  } else if (m[2] !== undefined) {
    const params = new URLSearchParams(m[2]);
    const label = sanitizeInlineText(params.get("label") ?? "")
      .toLowerCase()
      .replace(/_/g, " ")
      .trim();
    const message = sanitizeInlineText(params.get("message") ?? "");
    if (FAKE_METRIC_LABEL.test(label) && message) shieldsStatic.push(sanitizeInlineText(`${label}-${message}`));
  } else if (m[3] !== undefined && m[4] !== undefined) {
    const label = sanitizeInlineText(safeDecodeURIComponent(m[3])).toLowerCase().replace(/_/g, " ").trim();
    const value = sanitizeInlineText(safeDecodeURIComponent(m[4]));
    if (FAKE_METRIC_LABEL.test(label) && value) badgen.push(sanitizeInlineText(`${label}/${value}`));
  }
}

/** Static shields.io / badgen.net badges parsed from pre-extracted URLs, in three-group order. */
export function fakeMetricBadgesFromUrls(urls: readonly string[]): string[] {
  const shieldsBadge: string[] = [];
  const shieldsStatic: string[] = [];
  const badgen: string[] = [];
  for (const url of urls) {
    const m = FAKE_METRIC_BADGE_URL_RE.exec(url);
    if (m) pushFakeMetricMatch(m, shieldsBadge, shieldsStatic, badgen);
  }
  return [...shieldsBadge, ...shieldsStatic, ...badgen];
}

/** Static shields.io / badgen.net badges that claim metrics a static image cannot know. */
export function fakeMetricBadges(markdown: string): string[] {
  const shieldsBadge: string[] = [];
  const shieldsStatic: string[] = [];
  const badgen: string[] = [];
  for (const m of markdown.matchAll(FAKE_METRIC_BADGE_RE)) {
    pushFakeMetricMatch(m, shieldsBadge, shieldsStatic, badgen);
  }
  return [...shieldsBadge, ...shieldsStatic, ...badgen];
}

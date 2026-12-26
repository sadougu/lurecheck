import type { RepoRef } from "./types.js";
import { safeDecodeURIComponent } from "./util.js";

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
}

/** Windows-style payload containers used by FakeGit-style lures. */
export const LURE_EXT = /\.(zip|rar|7z|exe|msi|scr|cmd|bat|com|vbs|lnk|hta|wsf)$/i;
/** Other binaries: plausible for real apps, still worth noting. */
const OTHER_BINARY_EXT = /\.(dmg|pkg|apk|iso|jar|appimage|deb|rpm|tar\.gz|tgz|xz)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico)$/i;
const IMAGE_HOSTS = /(^|\.)(img\.shields\.io|shields\.io|badgen\.net|user-images\.githubusercontent\.com|private-user-images\.githubusercontent\.com|camo\.githubusercontent\.com|forthebadge\.com|readme-typing-svg\.demolab\.com|skillicons\.dev)$/i;
const DIRECT_FILE_HOSTS = /(^|\.)(mediafire\.com|mega\.nz|gofile\.io|anonfiles\.com|pixeldrain\.com|workupload\.com|sendspace\.com)$/i;
const SHORTENER_HOSTS = /(^|\.)(bit\.ly|tinyurl\.com|cutt\.ly|t\.ly|is\.gd|rb\.gy|shorturl\.at|goo\.su|rebrand\.ly|clck\.ru)$/i;
const CLOUD_DRIVE_HOSTS = /(^|\.)(dropbox\.com|drive\.google\.com)$/i;
const NON_RESOURCE_FILEHOST_PATH =
  /^\/(index\.html?|home|about|pricing|plans?|pro|business|enterprise|features?|login|signin|sign-in|signup|sign-up|register|account|help|support|docs?|developers?|api|blog|news|press|careers?|contact|privacy|terms|legal|security|status|start|sync|desktop|mobile|apps?)(\/|$)/i;
const DRIVE_NON_RESOURCE_PATH = /^\/drive(?:\/u\/\d+)?(?:\/my-drive)?\/?$/i;
const MEGA_NON_RESOURCE_PATH = /^\/download\/?$/i;

const URL_RE = /https?:\/\/[^\s)"'<>\]]+/g;
const REL_HTML_LINK_RE = /<a\b[^<>]{0,512}\bhref\s*=\s*["']([^"'\s]+)["']/gi;
const REL_REF_DEF_RE = /^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*<?([^\s>"']+)>?/gm;

const MAX_MD_LABEL_LEN = 512;
const MAX_MD_DEST_LEN = 2048;

function isAsciiSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

/**
 * Linear-time O(N) scanner for Markdown inline links `[label](href "title")`,
 * excluding images `![alt](img)` while supporting single-level nested image badges `[![alt](img)](url)`.
 */
function scanRelativeMdLinks(markdown: string): { start: number; end: number; href: string }[] {
  const results: { start: number; end: number; href: string }[] = [];
  const len = markdown.length;
  let pos = 0;

  while (pos < len) {
    const closeBracket = markdown.indexOf("](", pos);
    if (closeBracket === -1) break;

    // Walk backward to find the matching `[` within a bounded window on the same line,
    // allowing at most one nested `[...]` (e.g. `[![alt](img)](url)`).
    let start = -1;
    let depth = 0;
    const minJ = Math.max(0, closeBracket - MAX_MD_LABEL_LEN);
    for (let j = closeBracket - 1; j >= minJ; j--) {
      const ch = markdown.charCodeAt(j);
      if (ch === 10 /* \n */) break;
      if (ch === 93 /* ] */) {
        if (depth === 0) {
          depth = 1;
        } else {
          break;
        }
      } else if (ch === 91 /* [ */) {
        if (depth === 1) {
          depth = 0;
        } else {
          if (j === 0 || markdown.charCodeAt(j - 1) !== 33 /* ! */) {
            start = j;
          }
          break;
        }
      }
    }

    if (start === -1) {
      pos = closeBracket + 2;
      continue;
    }

    // Parse `(\s*href(?:\s+["']title["'])?\s*)` forward within a bounded window.
    let k = closeBracket + 2;
    const limit = Math.min(len, k + MAX_MD_DEST_LEN);
    while (k < limit && isAsciiSpace(markdown.charCodeAt(k))) k++;

    const hrefStart = k;
    while (k < limit) {
      const ch = markdown.charCodeAt(k);
      if (ch === 41 /* ) */ || ch === 34 /* " */ || ch === 39 /* ' */ || isAsciiSpace(ch)) break;
      k++;
    }
    const hrefEnd = k;
    if (hrefEnd === hrefStart) {
      pos = closeBracket + 2;
      continue;
    }

    const wsStart = k;
    while (k < limit && isAsciiSpace(markdown.charCodeAt(k))) k++;

    // Optional quoted title preceded by whitespace.
    if (k > wsStart && k < limit && (markdown.charCodeAt(k) === 34 /* " */ || markdown.charCodeAt(k) === 39 /* ' */)) {
      k++;
      while (k < limit) {
        const ch = markdown.charCodeAt(k);
        if (ch === 34 /* " */ || ch === 39 /* ' */ || ch === 10 /* \n */) break;
        k++;
      }
      if (k < limit && (markdown.charCodeAt(k) === 34 /* " */ || markdown.charCodeAt(k) === 39 /* ' */)) {
        k++;
        while (k < limit && isAsciiSpace(markdown.charCodeAt(k))) k++;
      } else {
        pos = closeBracket + 2;
        continue;
      }
    }

    if (k < limit && markdown.charCodeAt(k) === 41 /* ) */) {
      results.push({ start, end: k + 1, href: markdown.slice(hrefStart, hrefEnd) });
      pos = k + 1;
    } else {
      pos = closeBracket + 2;
    }
  }

  return results;
}

function hasFilehostResource(
  u: URL,
  host: string,
  path: string,
  opts: { checkGenericPages: boolean; requirePath?: boolean },
): boolean {
  const trimmedPath = path.replace(/\/+$/, "");
  const hasPath = trimmedPath.length > 0;
  const hasQuery = u.search.length > 1;
  // Legacy MEGA links carry the file/folder ID in the fragment (https://mega.nz/#!id!key).
  const hasPayloadHash = u.hash.length > 2 && /^#[!F]/i.test(u.hash);
  if (opts.requirePath && !hasPath) return false;
  if (!hasPath && !hasQuery && !hasPayloadHash) return false;
  if (opts.checkGenericPages && hasPath && NON_RESOURCE_FILEHOST_PATH.test(path) && !hasQuery && !hasPayloadHash) return false;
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
  const isSelfSubpath = (lowerPath: string, suffix: string) => selfPrefixes.some((p) => lowerPath.startsWith(`${p}${suffix}`));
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
  if (SHORTENER_HOSTS.test(host) && hasFilehostResource(u, host, path, { checkGenericPages: false, requirePath: true })) {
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
  const clean = href.trim().replace(/[.,;:!?*_`]+$/, "");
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
    found.push({ index, link: { url, context, ...classifyLinkWithPrefixes(url, selfPrefixes), ...(otherRepo ? { otherRepo } : {}) } });
  };

  for (const m of markdown.matchAll(URL_RE)) {
    const url = m[0].replace(/[.,;:!?*_`]+$/, "");
    push(m.index ?? 0, url);
  }
  for (const m of scanRelativeMdLinks(markdown)) {
    const resolved = resolveRelativeHref(m.href, ref, false);
    if (!resolved) continue;
    // Include the full link tag/text as preceding context so CTA labels ("Download") are preserved.
    push(m.start, resolved, m.end);
  }
  for (const [re, requirePathChar] of [
    [REL_HTML_LINK_RE, false],
    [REL_REF_DEF_RE, true],
  ] as const) {
    for (const m of markdown.matchAll(re)) {
      const href = m[1];
      if (!href) continue;
      const resolved = resolveRelativeHref(href, ref, requirePathChar);
      if (!resolved) continue;
      const start = m.index ?? 0;
      // Include the full link tag/text as preceding context so CTA labels ("Download") are preserved.
      const ctxEnd = start + m[0].length;
      push(start, resolved, ctxEnd);
    }
  }
  found.sort((a, b) => a.index - b.index);
  return found.map((f) => f.link);
}

/** The other repository the README sends people to most, if any. */
export function dominantOtherRepo(stats: ReadmeStats): { repo: string; count: number; releaseLinks: number; share: number } | null {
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
  links: ReadmeLink[];
  /** Links that are not images. */
  clickable: ReadmeLink[];
  lureArchiveLinks: ReadmeLink[];
  /** Highest number of times a single archive URL is linked. */
  maxSameArchive: number;
  distinctArchives: string[];
}

export function maxSameUrlCount(links: ReadmeLink[]): number {
  const counts = new Map<string, number>();
  for (const l of links) {
    const key = l.url.split(/[?#]/)[0]!.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Math.max(0, ...counts.values());
}

export function readmeStats(markdown: string, ref: RepoRef, aliases: RepoRef[] = []): ReadmeStats {
  const links = extractLinks(markdown, ref, aliases);
  const clickable = links.filter((l) => l.kind !== "image");
  const lureArchiveLinks = clickable.filter((l) => l.kind === "archive");
  const counts = new Map<string, number>();
  for (const l of lureArchiveLinks) {
    const key = l.url.split(/[?#]/)[0]!.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return {
    links,
    clickable,
    lureArchiveLinks,
    maxSameArchive: Math.max(0, ...counts.values()),
    distinctArchives: [...counts.keys()],
  };
}

/** Phrases that walk a non-technical user past OS and antivirus warnings. */
export const RUN_ANYWAY_PATTERNS: { id: string; re: RegExp }[] = [
  { id: "run-anyway", re: /\b(click|select|press)\s+["“]?(more info|run anyway)/i },
  { id: "smartscreen", re: /windows protected your pc|smartscreen/i },
  { id: "disable-av", re: /\b(disable|turn off|deactivate|pause)\s+(your\s+)?(antivirus|anti-virus|windows defender|defender|real-time protection|firewall)/i },
  { id: "av-exclusion", re: /\badd (an )?exclusion\b|\bwhitelist (it|the file|the folder)\b/i },
  { id: "no-tech-skill", re: /\b(no|without any|do not need any|don't need any)\s+(technical|programming|coding)\s+(knowledge|skills|experience)/i },
  { id: "archive-password", re: /\b(archive|zip|rar)\s+password\b|\bpassword\s*[:：]\s*\S{3,}/i },
  { id: "double-click-exe", re: /double[- ]click\s+(the\s+)?[\w.-]*\.(exe|cmd|bat|msi|scr)\b/i },
];

export function runAnywayHits(markdown: string): string[] {
  return RUN_ANYWAY_PATTERNS.filter((p) => p.re.test(markdown)).map((p) => p.id);
}

/** Obfuscated shell/PowerShell install one-liners (e.g. ClickFix / macOS AMOS lures). */
export const OBFUSCATED_INSTALL_PATTERNS: { id: string; re: RegExp }[] = [
  {
    id: "base64-pipe-shell",
    re: /(?:echo|printf)\s+["']?[A-Za-z0-9+/=_-]{16,}["']?\s*\|\s*base64\s+(?:-d|-D|--decode)\b[^|\n]{0,128}\|\s*(?:ba|z|da|k|a)?sh\b/i,
  },
  {
    id: "base64-herestring-shell",
    re: /base64\s+(?:-d|-D|--decode)\s*<<<\s*["']?[A-Za-z0-9+/=_-]{16,}["']?\s*\|\s*(?:ba|z|da|k|a)?sh\b/i,
  },
  {
    id: "download-base64-shell",
    re: /\b(?:curl|wget)\b[^\n|]{0,512}\|\s*base64\s+(?:-d|-D|--decode)\b[^|\n]{0,128}\|\s*(?:ba|z|da|k|a)?sh\b/i,
  },
  {
    id: "powershell-encoded",
    re: /\b(?:powershell(?:\.exe)?|pwsh)\b[^\n]{0,256}?\s-(?:e|ec|enc|encodedcommand)\s+["']?[A-Za-z0-9+/=]{20,}["']?/i,
  },
];

const HAS_BASE64_RE = /base64/i;
const HAS_PS_ENC_FLAG_RE = /\s-(?:e|ec|enc|encodedcommand)\s/i;

export function obfuscatedInstallHits(markdown: string): string[] {
  const hasBase64 = HAS_BASE64_RE.test(markdown);
  const hasPsEnc = HAS_PS_ENC_FLAG_RE.test(markdown);
  if (!hasBase64 && !hasPsEnc) return [];

  const lines = markdown.split("\n");
  const hits: string[] = [];
  for (const p of OBFUSCATED_INSTALL_PATTERNS) {
    if (p.id === "powershell-encoded") {
      if (!hasPsEnc) continue;
      if (lines.some((line) => HAS_PS_ENC_FLAG_RE.test(line) && p.re.test(line))) hits.push(p.id);
    } else {
      if (!hasBase64) continue;
      if (lines.some((line) => HAS_BASE64_RE.test(line) && p.re.test(line))) hits.push(p.id);
    }
  }
  return hits;
}

const FAKE_METRIC_LABEL = /^(installs?|downloads?|users?|rating|stars?|active users|reviews?|trusted by)$/;

/** Static shields.io / badgen.net badges that claim metrics a static image cannot know. */
export function fakeMetricBadges(markdown: string): string[] {
  const out: string[] = [];
  for (const m of markdown.matchAll(/img\.shields\.io\/badge\/([^?)\s"']+)/gi)) {
    const spec = safeDecodeURIComponent(m[1] ?? "");
    const label = spec.split("-")[0]?.toLowerCase().replace(/_/g, " ") ?? "";
    if (FAKE_METRIC_LABEL.test(label)) out.push(spec);
  }
  for (const m of markdown.matchAll(/img\.shields\.io\/static\/v1\?([^)\s"']+)/gi)) {
    const params = new URLSearchParams(m[1] ?? "");
    const label = (params.get("label") ?? "").toLowerCase().replace(/_/g, " ").trim();
    const message = params.get("message") ?? "";
    if (FAKE_METRIC_LABEL.test(label) && message) out.push(`${label}-${message}`);
  }
  for (const m of markdown.matchAll(/badgen\.net\/badge\/([^/)\s"']+)\/([^/)\s"']+)/gi)) {
    const label = safeDecodeURIComponent(m[1] ?? "").toLowerCase().replace(/_/g, " ").trim();
    const value = safeDecodeURIComponent(m[2] ?? "");
    if (FAKE_METRIC_LABEL.test(label) && value) out.push(`${label}/${value}`);
  }
  return out;
}

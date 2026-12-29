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

/** Matches ECMAScript `\s` with a fast ASCII path. */
function isWhitespace(code: number): boolean {
  if (code <= 32) return code === 32 || (code >= 9 && code <= 13);
  if (code < 0xa0) return false;
  return (
    code === 0xa0 ||
    code === 0xfeff ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000
  );
}

/** Matches ASCII `\w` (`[A-Za-z0-9_]`). */
function isWordChar(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57) || code === 95;
}

/** Case-insensitive prefix match for an all-lowercase ASCII literal `prefix` at `s[start..end)`. */
function startsWithAsciiIgnoreCase(s: string, start: number, end: number, prefix: string): boolean {
  const plen = prefix.length;
  if (end - start < plen) return false;
  for (let i = 0; i < plen; i++) {
    let c = s.charCodeAt(start + i);
    if (c >= 65 && c <= 90) c += 32;
    if (c !== prefix.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * True when `s.slice(start, end)` is definitely rejected by `resolveRelativeHref` (`#`, `http://`, `https://`,
 * or `mailto:`/`javascript:`/`tel:`/`data:` followed by a non-punctuation character), checked without allocation.
 */
function isObviousNonRelative(s: string, start: number, end: number): boolean {
  if (start >= end) return true;
  const c0 = s.charCodeAt(start);
  if (c0 === 35 /* # */) return true;
  const lower0 = c0 >= 65 && c0 <= 90 ? c0 + 32 : c0;
  if (lower0 === 104 /* h */) {
    if (startsWithAsciiIgnoreCase(s, start, end, "https://") || startsWithAsciiIgnoreCase(s, start, end, "http://")) {
      return true;
    }
    return false;
  }
  // For other rejected schemes, ensure the trailing colon won't be stripped by trimTrailing(URL_TRAILING_PUNCTUATION).
  if (
    (lower0 === 109 /* m */ && startsWithAsciiIgnoreCase(s, start, end, "mailto:") && end - start > 7) ||
    (lower0 === 106 /* j */ && startsWithAsciiIgnoreCase(s, start, end, "javascript:") && end - start > 11) ||
    (lower0 === 116 /* t */ && startsWithAsciiIgnoreCase(s, start, end, "tel:") && end - start > 4) ||
    (lower0 === 100 /* d */ && startsWithAsciiIgnoreCase(s, start, end, "data:") && end - start > 5)
  ) {
    return !URL_TRAILING_PUNCTUATION.includes(s[end - 1]!);
  }
  return false;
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
  const len = markdown.length;
  let searchFrom = 0;
  let scanPos = 0;
  let lineEnd = -1;
  const open: number[] = [];

  // Monotonic forward cursors guarantee strict O(N) scanning even on adversarial inputs like `[a](` repeated.
  let afterLeadingAt = -1;
  let hrefStopAt = -1;
  let afterHrefAt = -1;
  let titleStopAt = -1;
  let afterTitleAt = -1;

  while (searchFrom < len) {
    const closeIdx = markdown.indexOf("](", searchFrom);
    if (closeIdx === -1) break;

    if (closeIdx > lineEnd) {
      const prevNl = closeIdx > 0 ? markdown.lastIndexOf("\n", closeIdx - 1) : -1;
      scanPos = prevNl + 1;
      const nextNl = markdown.indexOf("\n", closeIdx + 2);
      lineEnd = nextNl === -1 ? len : nextNl;
      open.length = 0;
    }

    while (scanPos < closeIdx) {
      const ch = markdown.charCodeAt(scanPos);
      if (ch === 91 /* [ */) open.push(scanPos);
      else if (ch === 93 /* ] */) open.pop();
      scanPos++;
    }
    const start = open.pop();
    scanPos = closeIdx + 1;

    if (start === undefined || (start > 0 && markdown.charCodeAt(start - 1) === 33) /* ! */) {
      searchFrom = closeIdx + 2;
      continue;
    }

    // Skip leading whitespace after `(`
    let p = closeIdx + 2;
    if (afterLeadingAt < p) {
      while (p < len && isWhitespace(markdown.charCodeAt(p))) p++;
      afterLeadingAt = p;
    }
    const hrefStart = afterLeadingAt;

    // Scan href until `)`, whitespace, `"`, or `'`
    if (hrefStopAt < hrefStart) {
      p = hrefStart;
      while (p < len) {
        const c = markdown.charCodeAt(p);
        if (c === 41 /* ) */ || c === 34 /* " */ || c === 39 /* ' */ || isWhitespace(c)) break;
        p++;
      }
      hrefStopAt = p;
    }
    const hrefEnd = hrefStopAt;
    if (hrefEnd === hrefStart) {
      searchFrom = closeIdx + 2;
      continue;
    }

    // Skip whitespace after href
    if (afterHrefAt < hrefEnd) {
      p = hrefEnd;
      while (p < len && isWhitespace(markdown.charCodeAt(p))) p++;
      afterHrefAt = p;
    }
    let end = afterHrefAt;

    // Optional quoted title on the same line
    if (end > hrefEnd && end < len) {
      const quoteCh = markdown.charCodeAt(end);
      if (quoteCh === 34 /* " */ || quoteCh === 39 /* ' */) {
        const titleFrom = end + 1;
        if (titleStopAt < titleFrom) {
          p = titleFrom;
          while (p < len) {
            const c = markdown.charCodeAt(p);
            if (c === 34 /* " */ || c === 39 /* ' */ || c === 10 /* \n */) break;
            p++;
          }
          titleStopAt = p;
        }
        const quote = titleStopAt;
        if (quote >= len || markdown.charCodeAt(quote) === 10 /* \n */) {
          searchFrom = closeIdx + 2;
          continue;
        }
        const afterQuoteFrom = quote + 1;
        if (afterTitleAt < afterQuoteFrom) {
          p = afterQuoteFrom;
          while (p < len && isWhitespace(markdown.charCodeAt(p))) p++;
          afterTitleAt = p;
        }
        end = afterTitleAt;
      }
    }

    if (end >= len || markdown.charCodeAt(end) !== 41 /* ) */) {
      searchFrom = closeIdx + 2;
      continue;
    }

    if (!isObviousNonRelative(markdown, hrefStart, hrefEnd)) {
      out.push({ start, end: end + 1, href: markdown.slice(hrefStart, hrefEnd) });
    }

    const nextPos = end + 1;
    searchFrom = nextPos;
    if (nextPos > lineEnd) {
      open.length = 0;
      scanPos = nextPos;
      const nextNl = markdown.indexOf("\n", nextPos);
      lineEnd = nextNl === -1 ? len : nextNl;
    } else {
      scanPos = nextPos;
    }
  }
  return out;
}

/** HTML links: the last quoted `href` of each `<a …>` tag, closed or not. */
function htmlLinks(markdown: string): RelativeLink[] {
  const out: RelativeLink[] = [];
  const len = markdown.length;
  let lowerA = markdown.indexOf("<a", 0);
  let upperA = markdown.indexOf("<A", 0);
  if (lowerA === -1 && upperA === -1) return out;

  const hrefRe = /\bhref/gi;
  // Shared across tags: searching again from each `<a>` would rescan everything up to a distant `href`.
  let hrefMatch = hrefRe.exec(markdown);
  let hrefValStopAt = -1;
  let pos = 0;

  while (pos < len) {
    if (lowerA !== -1 && lowerA < pos) lowerA = markdown.indexOf("<a", pos);
    if (upperA !== -1 && upperA < pos) upperA = markdown.indexOf("<A", pos);
    if (lowerA === -1 && upperA === -1) break;
    const openIdx = lowerA === -1 ? upperA : upperA === -1 ? lowerA : Math.min(lowerA, upperA);

    if (openIdx + 2 < len && isWordChar(markdown.charCodeAt(openIdx + 2))) {
      pos = openIdx + 2;
      continue;
    }

    const gt = markdown.indexOf(">", openIdx);
    const tagEnd = gt === -1 ? len : gt;
    let lastEnd = -1;
    let lastValStart = 0;
    let lastValEnd = 0;

    for (; hrefMatch && hrefMatch.index < tagEnd; hrefMatch = hrefRe.exec(markdown)) {
      if (hrefMatch.index <= openIdx) continue;
      let p = hrefMatch.index + 4;
      while (p < len && isWhitespace(markdown.charCodeAt(p))) p++;
      if (p >= len || markdown.charCodeAt(p) !== 61 /* = */) continue;
      p++;
      while (p < len && isWhitespace(markdown.charCodeAt(p))) p++;
      if (p >= len) continue;
      const openQuote = markdown.charCodeAt(p);
      if (openQuote !== 34 /* " */ && openQuote !== 39 /* ' */) continue;
      const valStart = p + 1;
      if (hrefValStopAt < valStart) {
        p = valStart;
        while (p < len) {
          const c = markdown.charCodeAt(p);
          if (c === 34 /* " */ || c === 39 /* ' */ || isWhitespace(c)) break;
          p++;
        }
        hrefValStopAt = p;
      }
      const valEnd = hrefValStopAt;
      if (valEnd === valStart || valEnd >= len) continue;
      const closeQuote = markdown.charCodeAt(valEnd);
      if (closeQuote !== 34 /* " */ && closeQuote !== 39 /* ' */) continue;
      lastEnd = valEnd + 1;
      lastValStart = valStart;
      lastValEnd = valEnd;
    }

    if (lastEnd !== -1 && !isObviousNonRelative(markdown, lastValStart, lastValEnd)) {
      out.push({ start: openIdx, end: lastEnd, href: markdown.slice(lastValStart, lastValEnd) });
    }
    pos = lastEnd !== -1 ? Math.max(lastEnd, openIdx + 2) : tagEnd;
  }
  return out;
}

/** Markdown reference definitions `^[ \t]{0,3}[label]:[ \t]*<?href>?` guarded by `indexOf("]:")`. */
function refDefLinks(markdown: string): RelativeLink[] {
  const out: RelativeLink[] = [];
  const len = markdown.length;
  let searchFrom = 0;

  while (searchFrom < len) {
    const colonIdx = markdown.indexOf("]:", searchFrom);
    if (colonIdx === -1) break;

    const prevNl = colonIdx > 0 ? markdown.lastIndexOf("\n", colonIdx - 1) : -1;
    const lineStart = prevNl + 1;
    const nextNl = markdown.indexOf("\n", colonIdx + 2);
    const nextLineStart = nextNl === -1 ? len : nextNl + 1;

    let p = lineStart;
    const maxIndent = Math.min(lineStart + 3, colonIdx);
    while (p < maxIndent) {
      const c = markdown.charCodeAt(p);
      if (c !== 32 /* space */ && c !== 9 /* \t */) break;
      p++;
    }

    if (
      p < colonIdx &&
      markdown.charCodeAt(p) === 91 /* [ */ &&
      colonIdx > p + 1 &&
      markdown.indexOf("]", p + 1) === colonIdx
    ) {
      let q = colonIdx + 2;
      while (q < len) {
        const c = markdown.charCodeAt(q);
        if (c !== 32 /* space */ && c !== 9 /* \t */) break;
        q++;
      }
      if (q < len && markdown.charCodeAt(q) === 60 /* < */) q++;
      const hrefStart = q;
      while (q < len) {
        const c = markdown.charCodeAt(q);
        if (c === 62 /* > */ || c === 34 /* " */ || c === 39 /* ' */ || isWhitespace(c)) break;
        q++;
      }
      const hrefEnd = q;
      if (hrefEnd > hrefStart) {
        if (q < len && markdown.charCodeAt(q) === 62 /* > */) q++;
        if (!isObviousNonRelative(markdown, hrefStart, hrefEnd)) {
          out.push({ start: lineStart, end: q, href: markdown.slice(hrefStart, hrefEnd) });
        }
      }
    }

    searchFrom = nextLineStart;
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

function firstPathSegment(path: string): string | undefined {
  const firstSlash = path.indexOf("/");
  if (firstSlash === -1) return undefined;
  const secondSlash = path.indexOf("/", firstSlash + 1);
  return (secondSlash === -1 ? path.slice(firstSlash + 1) : path.slice(firstSlash + 1, secondSlash)).toLowerCase();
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
  if (IMAGE_HOSTS.test(host)) return { kind: "image" };

  const rawPath = u.pathname;
  const path = rawPath.includes("%") ? safeDecodeURIComponent(rawPath) : rawPath;
  if (IMAGE_EXT.test(path)) return { kind: "image" };

  const isGithub = host === "github.com" || host === "www.github.com";
  const isSelfPath = (lowerPath: string) => selfPrefixes.some((p) => lowerPath.startsWith(p));
  const isSelfSubpath = (lowerPath: string, suffix: string) =>
    selfPrefixes.some((p) => lowerPath.startsWith(`${p}${suffix}`));
  const linkOwner =
    isGithub || host === "raw.githubusercontent.com" || host === "nightly.link" || host === "codeload.github.com"
      ? firstPathSegment(path)
      : undefined;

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

function extractLinksInternal(markdown: string, ref: RepoRef, aliases: RepoRef[], skipImages: boolean): ReadmeLink[] {
  const selfPrefixes = repoPrefixes(ref, aliases);
  const selfKeys = repoSelfKeys(ref, aliases);
  const found: { index: number; link: ReadmeLink }[] = [];
  const push = (index: number, url: string, contextIndex = index) => {
    const classified = classifyLinkWithPrefixes(url, selfPrefixes);
    if (skipImages && classified.kind === "image") return;
    const context = markdown.slice(Math.max(0, contextIndex - 80), contextIndex).toLowerCase();
    const otherRepo = otherRepoOf(url, selfKeys);
    const cleanUrl = sanitizeInlineText(url, Infinity);
    const prevChar = contextIndex > 0 ? markdown.charCodeAt(contextIndex - 1) : 0;
    // The context may start in the middle of a name, so only the start of the README counts as a boundary.
    const codeString =
      (prevChar === 34 || prevChar === 39) && CODE_STRING_PREFIX.test(contextIndex <= 80 ? `\n${context}` : context);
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
  for (const link of refDefLinks(markdown)) pushRelative(link, true);
  found.sort((a, b) => a.index - b.index);
  return found.map((f) => f.link);
}

/** Every http(s) and relative Markdown/HTML URL in the README, in order, with the text that precedes it. */
export function extractLinks(markdown: string, ref: RepoRef, aliases: RepoRef[] = []): ReadmeLink[] {
  return extractLinksInternal(markdown, ref, aliases, false);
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

export function readmeStats(markdown: string, ref: RepoRef, aliases: RepoRef[] = []): ReadmeStats {
  const clickable = extractLinksInternal(markdown, ref, aliases, true);
  const lureArchiveLinks = clickable.filter((l) => l.kind === "archive");
  return {
    clickable,
    lureArchiveLinks,
  };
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

export function runAnywayHits(markdown: string): string[] {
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

/** Static shields.io / badgen.net badges that claim metrics a static image cannot know. */
export function fakeMetricBadges(markdown: string): string[] {
  const out: string[] = [];
  for (const m of markdown.matchAll(/img\.shields\.io\/badge\/([^?)\s"']+)/gi)) {
    const spec = sanitizeInlineText(safeDecodeURIComponent(m[1] ?? ""));
    const label = spec.split("-")[0]?.toLowerCase().replace(/_/g, " ") ?? "";
    if (FAKE_METRIC_LABEL.test(label) && spec) out.push(spec);
  }
  for (const m of markdown.matchAll(/img\.shields\.io\/static\/v1\?([^)\s"']+)/gi)) {
    const params = new URLSearchParams(m[1] ?? "");
    const label = sanitizeInlineText(params.get("label") ?? "")
      .toLowerCase()
      .replace(/_/g, " ")
      .trim();
    const message = sanitizeInlineText(params.get("message") ?? "");
    if (FAKE_METRIC_LABEL.test(label) && message) out.push(sanitizeInlineText(`${label}-${message}`));
  }
  for (const m of markdown.matchAll(/badgen\.net\/badge\/([^/)\s"']+)\/([^/)\s"']+)/gi)) {
    const label = sanitizeInlineText(safeDecodeURIComponent(m[1] ?? ""))
      .toLowerCase()
      .replace(/_/g, " ")
      .trim();
    const value = sanitizeInlineText(safeDecodeURIComponent(m[2] ?? ""));
    if (FAKE_METRIC_LABEL.test(label) && value) out.push(sanitizeInlineText(`${label}/${value}`));
  }
  return out;
}

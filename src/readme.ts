import type { RepoRef } from "./types.js";

export type LinkKind = "archive" | "binary" | "releases-page" | "pages" | "filehost" | "image" | "other";

export interface ReadmeLink {
  url: string;
  /** ~80 characters of README text before the link, lower-cased (link text, badge label…). */
  context: string;
  kind: LinkKind;
  /** For archive/binary links: where the file lives. */
  location?: "repo-tree" | "repo-release" | "other-github" | "ci-artifact" | "external";
  /** GitHub account named in the link path (github.com, raw, nightly.link), lower-cased. */
  linkOwner?: string;
  /** For github.com links into another repository: `owner/repo`, lower-cased. */
  otherRepo?: string;
}

/** Windows-style payload containers used by FakeGit-style lures. */
export const LURE_EXT = /\.(zip|rar|7z|exe|msi|scr|cmd|bat|com|vbs|lnk)$/i;
/** Other binaries: plausible for real apps, still worth noting. */
const OTHER_BINARY_EXT = /\.(dmg|pkg|apk|iso|jar|appimage|deb|rpm|tar\.gz|tgz|xz)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico)$/i;
const IMAGE_HOSTS = /(^|\.)(img\.shields\.io|shields\.io|badgen\.net|user-images\.githubusercontent\.com|private-user-images\.githubusercontent\.com|camo\.githubusercontent\.com|forthebadge\.com|readme-typing-svg\.demolab\.com|skillicons\.dev)$/i;
const FILE_HOSTS = /(^|\.)(mediafire\.com|mega\.nz|gofile\.io|dropbox\.com|drive\.google\.com|anonfiles\.com|pixeldrain\.com|bit\.ly|tinyurl\.com|cutt\.ly|t\.ly|is\.gd|rb\.gy|shorturl\.at|goo\.su)$/i;

const URL_RE = /https?:\/\/[^\s)"'<>\]]+/g;

function pathOf(u: URL): string {
  try {
    return decodeURIComponent(u.pathname);
  } catch {
    return u.pathname;
  }
}

export function classifyLink(rawUrl: string, ref: RepoRef): Pick<ReadmeLink, "kind" | "location" | "linkOwner"> {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return { kind: "other" };
  }
  const host = u.hostname.toLowerCase();
  const path = pathOf(u);
  const self = `/${ref.owner}/${ref.repo}/`.toLowerCase();
  const firstSegment = path.split("/")[1]?.toLowerCase();
  const linkOwner = ["github.com", "www.github.com", "raw.githubusercontent.com", "nightly.link"].includes(host) ? firstSegment : undefined;

  if (IMAGE_HOSTS.test(host) || IMAGE_EXT.test(path)) return { kind: "image" };

  const isLure = LURE_EXT.test(path);
  const isBinary = OTHER_BINARY_EXT.test(path);
  if (isLure || isBinary) {
    const kind: LinkKind = isLure ? "archive" : "binary";
    const lowerPath = `${path.toLowerCase()}/`;
    // CI build artifacts (nightly builds) served by nightly.link or GitHub Actions.
    if (host === "nightly.link" || (host === "github.com" && /^\/[^/]+\/[^/]+\/actions\//i.test(path))) {
      return { kind, location: "ci-artifact", linkOwner };
    }
    if (host === "raw.githubusercontent.com") {
      return { kind, location: lowerPath.startsWith(self) ? "repo-tree" : "other-github", linkOwner };
    }
    if (host === "github.com") {
      if (lowerPath.startsWith(`${self}releases/download/`) || lowerPath.startsWith(`${self}releases/latest/download/`)) {
        return { kind, location: "repo-release", linkOwner };
      }
      if (lowerPath.startsWith(`${self}raw/`) || lowerPath.startsWith(`${self}blob/`)) return { kind, location: "repo-tree", linkOwner };
      return { kind, location: "other-github", linkOwner };
    }
    return { kind, location: "external" };
  }

  if (host === "github.com" && /\/releases(\/latest|\/tag\/[^/]+)?\/?$/i.test(path)) return { kind: "releases-page" };
  if (host.endsWith(".github.io")) return { kind: "pages" };
  if (FILE_HOSTS.test(host)) return { kind: "filehost" };
  return { kind: "other" };
}

function otherRepoOf(rawUrl: string, ref: RepoRef): string | undefined {
  const m = rawUrl.match(/^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)/i);
  if (!m) return undefined;
  const key = `${m[1]}/${m[2]!.replace(/\.git$/i, "")}`.toLowerCase();
  return key === `${ref.owner}/${ref.repo}`.toLowerCase() ? undefined : key;
}

/** Every http(s) URL in the README, in order, with the text that precedes it. */
export function extractLinks(markdown: string, ref: RepoRef): ReadmeLink[] {
  const links: ReadmeLink[] = [];
  for (const m of markdown.matchAll(URL_RE)) {
    const url = m[0].replace(/[.,;:!?*_`]+$/, "");
    const start = m.index ?? 0;
    const context = markdown.slice(Math.max(0, start - 80), start).toLowerCase();
    const otherRepo = otherRepoOf(url, ref);
    links.push({ url, context, ...classifyLink(url, ref), ...(otherRepo ? { otherRepo } : {}) });
  }
  return links;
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

export function readmeStats(markdown: string, ref: RepoRef): ReadmeStats {
  const links = extractLinks(markdown, ref);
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

/** Static shields.io badges that claim metrics a static image cannot know. */
export function fakeMetricBadges(markdown: string): string[] {
  const out: string[] = [];
  const re = /img\.shields\.io\/badge\/([^?)\s"']+)/gi;
  for (const m of markdown.matchAll(re)) {
    let spec = m[1] ?? "";
    try {
      spec = decodeURIComponent(spec);
    } catch {
      /* keep raw */
    }
    const label = spec.split("-")[0]?.toLowerCase().replace(/_/g, " ") ?? "";
    if (/^(installs?|downloads?|users?|rating|stars?|active users|reviews?|trusted by)$/.test(label)) out.push(spec);
  }
  return out;
}

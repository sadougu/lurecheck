import type { RepoRef, Target } from "./types.js";

const OWNER = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})";
const REPO = "[A-Za-z0-9._-]{1,100}";
const OWNER_RE = new RegExp(`^${OWNER}$`);
const REPO_RE = new RegExp(`^${REPO}$`);

/** Every scheme URL inside a string: a plain URL, `--git=<url>`, `pkg @ git+<url>` (PEP 508), a PowerShell script… */
const EMBEDDED_URL = /(?:git\+)?(?:https?|ssh|git):\/\/[^\s"'<>`|;(){}]+/gi;
/** `git+ssh://git@github.com:owner/repo`: npm accepts the scp-style colon, WHATWG URL rejects it as a bad port. */
const SCP_COLON = /^([a-z]+:\/\/(?:[^/\s@]+@)?(?:www\.)?github\.com\.?):(?!\d{1,5}\/+[^/]+\/+[^/])/i;
/** Download mirrors put the whole GitHub URL in their path: `https://ghproxy.example/https://github.com/owner/repo/…`. */
const PROXIED_URL = /https?:\/\/(?:www\.|codeload\.)?github\.com[.:/].*|https?:\/\/raw\.githubusercontent\.com[.:/].*/i;

const HTTP_PROTOCOLS = new Set(["http:", "https:"]);
const GITHUB_PAGE_HOSTS = new Set(["github.com", "www.github.com"]);
const GITHUB_ALL_HOSTS = new Set([...GITHUB_PAGE_HOSTS, "raw.githubusercontent.com", "codeload.github.com"]);

// Keep subdomains (api.github.com, gist.github.com) and paths on other hosts (example.com/github.com/a/b) from matching.
const GITHUB_BARE_URL = new RegExp(String.raw`(?<![\w./:@-])(?:www\.)?github\.com\.?/+(${OWNER})/+(${REPO})`, "i");
const CODELOAD_BARE_URL = new RegExp(String.raw`(?<![\w./:@-])codeload\.github\.com\.?/+(${OWNER})/+(${REPO})/`, "i");
const RAW_BARE_URL = new RegExp(String.raw`(?<![\w./:@-])raw\.githubusercontent\.com\.?/+(${OWNER})/+(${REPO})/`, "i");
const SSH_URL = new RegExp(String.raw`(?<![\w.-])git@github\.com\.?:/*(${OWNER})/+(${REPO})`, "i");

/** Paths on github.com that are not owners. */
const RESERVED_OWNERS = new Set([
  "orgs",
  "organizations",
  "settings",
  "marketplace",
  "topics",
  "collections",
  "trending",
  "search",
  "sponsors",
  "features",
  "about",
  "login",
  "join",
  "signup",
  "explore",
  "notifications",
  "apps",
  "site",
  "pricing",
  "enterprise",
  "security",
  "advisories",
  "readme",
  "codespaces",
  "issues",
  "pulls",
  "new",
  "repos",
  "users",
  "account",
  "dashboard",
  "customer-stories",
  "resources",
  "solutions",
  "team",
  "events",
  "contact",
]);

function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.+$/, "");
}

/** Returns true when a lowercased owner string is a reserved GitHub path segment. */
export function isReservedOwnerLower(lowerOwner: string): boolean {
  return lowerOwner.length <= 16 && RESERVED_OWNERS.has(lowerOwner);
}

export function cleanRepoName(name: string): string {
  if (!name) return name;
  const last = name.charCodeAt(name.length - 1);
  if (
    last === 116 ||
    last === 84 ||
    last === 46 ||
    last === 44 ||
    last === 59 ||
    last === 58 ||
    last === 41 ||
    last === 93 ||
    last === 39 ||
    last === 34
  ) {
    return name.replace(/\.git$/i, "").replace(/[.,;:)\]'"]+$/, "");
  }
  return name;
}

export function refFromMatch(owner: string | undefined, repo: string | undefined): RepoRef | null {
  if (!owner || !repo) return null;
  if (RESERVED_OWNERS.has(owner.toLowerCase())) return null;
  const r = cleanRepoName(repo);
  if (!r || r === "." || r === "..") return null;
  return { owner, repo: r };
}

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw.replace(/^git\+/i, "").replace(SCP_COLON, "$1/"));
  } catch {
    return null;
  }
}

/** The repository a parsed URL points at, judged by its real host and its first two decoded path segments. */
function refFromUrl(url: URL, hosts: Set<string>): RepoRef | null {
  if (!hosts.has(normalizeHost(url.hostname))) return null;
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  let owner: string;
  let rawRepo: string;
  try {
    owner = decodeURIComponent(segments[0]!);
    rawRepo = decodeURIComponent(segments[1]!);
  } catch {
    return null;
  }
  // `repo@ref` (pip, go) and punctuation glued to the end of a URL are not part of the name.
  const repo = cleanRepoName(rawRepo.replace(/[@,:&=+$!*~)\]].*$/s, ""));
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo)) return null;
  return refFromMatch(owner, repo);
}

/** A GitHub URL, or a download mirror URL that carries one in its path. */
function refFromSchemeUrl(raw: string): RepoRef | null {
  const url = parseUrl(raw);
  if (!url) return null;
  const direct = refFromUrl(url, GITHUB_ALL_HOSTS);
  if (direct || GITHUB_ALL_HOSTS.has(normalizeHost(url.hostname))) return direct;
  const proxied = url.pathname.match(PROXIED_URL);
  const inner = proxied ? parseUrl(proxied[0]) : null;
  return inner ? refFromUrl(inner, GITHUB_ALL_HOSTS) : null;
}

/**
 * Parses an HTTP(S) GitHub repository page URL (`github.com` or `www.github.com`)
 * with canonical hostname, port, slash, and percent-encoding handling.
 */
export function githubWebUrlRef(s: string): RepoRef | null {
  const trimmed = s.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  const url = parseUrl(trimmed);
  return url && HTTP_PROTOCOLS.has(url.protocol) ? refFromUrl(url, GITHUB_PAGE_HOSTS) : null;
}

const SSH_URL_ALL = new RegExp(SSH_URL.source, "gi");
const RAW_BARE_URL_ALL = new RegExp(RAW_BARE_URL.source, "gi");
const CODELOAD_BARE_URL_ALL = new RegExp(CODELOAD_BARE_URL.source, "gi");
const GITHUB_BARE_URL_ALL = new RegExp(GITHUB_BARE_URL.source, "gi");

/** Extracts all GitHub repository references found anywhere in a string, in source order. */
export function githubRefsFromString(s: string): RepoRef[] {
  const found: { index: number; ref: RepoRef }[] = [];
  for (const m of s.matchAll(EMBEDDED_URL)) {
    const ref = refFromSchemeUrl(m[0]);
    if (ref) found.push({ index: m.index ?? 0, ref });
  }
  // Scheme-less forms; URLs are blanked out (preserving offsets) so a path on another host cannot match.
  const rest = s.replace(EMBEDDED_URL, (m) => " ".repeat(m.length));
  for (const re of [SSH_URL_ALL, RAW_BARE_URL_ALL, CODELOAD_BARE_URL_ALL, GITHUB_BARE_URL_ALL]) {
    for (const m of rest.matchAll(re)) {
      const ref = refFromMatch(m[1], m[2]);
      if (ref) found.push({ index: m.index ?? 0, ref });
    }
  }
  found.sort((a, b) => a.index - b.index);
  return found.map((f) => f.ref);
}

/** Extracts the first GitHub repository reference found anywhere in a string. */
export function githubRefFromString(s: string): RepoRef | null {
  for (const m of s.matchAll(EMBEDDED_URL)) {
    const ref = refFromSchemeUrl(m[0]);
    if (ref) return ref;
  }
  // Scheme-less forms; URLs are blanked out so a path on another host cannot match.
  const rest = s.replace(EMBEDDED_URL, " ");
  for (const re of [SSH_URL, RAW_BARE_URL, CODELOAD_BARE_URL, GITHUB_BARE_URL]) {
    const m = rest.match(re);
    if (m) {
      const ref = refFromMatch(m[1], m[2]);
      if (ref) return ref;
    }
  }
  return null;
}

function reservedOwnerFromUrl(url: URL, hosts: Set<string>): string | null {
  if (!hosts.has(normalizeHost(url.hostname))) return null;
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length < 1) return null;
  let owner: string;
  try {
    owner = decodeURIComponent(segments[0]!);
  } catch {
    return null;
  }
  const lower = owner.toLowerCase();
  return RESERVED_OWNERS.has(lower) ? lower : null;
}

function reservedGithubOwnerFromString(s: string): string | null {
  for (const m of s.matchAll(EMBEDDED_URL)) {
    const url = parseUrl(m[0]);
    if (!url) continue;
    const direct = reservedOwnerFromUrl(url, GITHUB_ALL_HOSTS);
    if (direct) return direct;
    if (GITHUB_ALL_HOSTS.has(normalizeHost(url.hostname))) continue;
    const proxied = url.pathname.match(PROXIED_URL);
    const inner = proxied ? parseUrl(proxied[0]) : null;
    const proxiedOwner = inner ? reservedOwnerFromUrl(inner, GITHUB_ALL_HOSTS) : null;
    if (proxiedOwner) return proxiedOwner;
  }
  const rest = s.replace(EMBEDDED_URL, " ");
  for (const re of [SSH_URL, RAW_BARE_URL, CODELOAD_BARE_URL, GITHUB_BARE_URL]) {
    const m = rest.match(re);
    if (m?.[1] && RESERVED_OWNERS.has(m[1].toLowerCase())) {
      return m[1].toLowerCase();
    }
  }
  return null;
}

const SHORT_REF = new RegExp(
  `^(?:(?:github|gh):)?(${OWNER})/(${REPO})(?:/(?:(?:tree/[^?#\\s]+|blob/[^/?#\\s]+/[^?#\\s]+)?))?(?:#.*)?$`,
  "i",
);
const NPM_URL =
  /^https?:\/\/(?:www\.)?npmjs\.com\/package\/((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)(?:\/|$|\?|#)/i;
const NPM_NAME = /^(?:npm:)?((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)(?:@[^/]+)?$/i;
export const PYPI_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const PYPI_URL = /^https?:\/\/(?:www\.)?pypi\.org\/project\/([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)(?:\/|$|\?|#)/i;
const PYPI_PREFIX_NAME =
  /^pypi:([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)(?:\[[^\]]*\])?(?:(?:===?|!=|~=|<=?|>=?|@)[^/]*)?$/i;

export type TargetParseFailureReason = "empty" | "reserved-github-path" | "invalid-syntax";

export type TargetParseResult =
  { ok: true; target: Target } | { ok: false; reason: TargetParseFailureReason; raw: string; reservedOwner?: string };

/** PEP 503 package name normalization: collapse runs of `-`, `_`, `.` to `-` and lowercase. */
export function normalizePypiName(name: string): string {
  return name.replace(/[-_.]+/g, "-").toLowerCase();
}

/**
 * Parses a GitHub shorthand reference (`owner/repo`, `owner/repo/`, `owner/repo/tree/<ref>`,
 * `owner/repo/blob/<ref>/<path>`, `github:owner/repo`, or `gh:owner/repo`, with optional `#ref`).
 */
export function githubShortRefFromString(s: string): RepoRef | null {
  const m = s.trim().match(SHORT_REF);
  return m ? refFromMatch(m[1], m[2]) : null;
}

/**
 * Parses a user-supplied target and returns structured failure diagnostics when parsing fails.
 * Set `allowBareNpm: false` to accept only explicit target formats (used for top-level CLI shortcuts).
 */
export function parseTargetDiagnostic(input: string, opts?: { allowBareNpm?: boolean }): TargetParseResult {
  const raw = input.trim();
  if (!raw) return { ok: false, reason: "empty", raw };

  const npmUrl = raw.match(NPM_URL);
  if (npmUrl?.[1]) return { ok: true, target: { kind: "npm", name: npmUrl[1].toLowerCase(), raw } };

  const pypiUrl = raw.match(PYPI_URL);
  if (pypiUrl?.[1]) return { ok: true, target: { kind: "pypi", name: normalizePypiName(pypiUrl[1]), raw } };

  if (/github\.com|githubusercontent\.com/i.test(raw)) {
    const ref = githubRefFromString(raw);
    if (ref) return { ok: true, target: { kind: "github", ref, raw } };
    const reservedOwner = reservedGithubOwnerFromString(raw);
    if (reservedOwner) return { ok: false, reason: "reserved-github-path", raw, reservedOwner };
    return { ok: false, reason: "invalid-syntax", raw };
  }

  if (/^pypi:/i.test(raw)) {
    const m = raw.match(PYPI_PREFIX_NAME);
    return m?.[1]
      ? { ok: true, target: { kind: "pypi", name: normalizePypiName(m[1]), raw } }
      : { ok: false, reason: "invalid-syntax", raw };
  }

  if (/^npm:/i.test(raw) || raw.startsWith("@")) {
    const m = raw.match(NPM_NAME);
    return m?.[1]
      ? { ok: true, target: { kind: "npm", name: m[1].toLowerCase(), raw } }
      : { ok: false, reason: "invalid-syntax", raw };
  }

  const shortMatch = raw.match(SHORT_REF);
  if (shortMatch) {
    const owner = shortMatch[1]!;
    const repo = shortMatch[2]!;
    if (RESERVED_OWNERS.has(owner.toLowerCase())) {
      return { ok: false, reason: "reserved-github-path", raw, reservedOwner: owner.toLowerCase() };
    }
    const short = refFromMatch(owner, repo);
    if (short) return { ok: true, target: { kind: "github", ref: short, raw } };
    return { ok: false, reason: "invalid-syntax", raw };
  }

  if (opts?.allowBareNpm !== false) {
    const npm = raw.match(NPM_NAME);
    if (npm?.[1]) return { ok: true, target: { kind: "npm", name: npm[1].toLowerCase(), raw } };
  }
  return { ok: false, reason: "invalid-syntax", raw };
}

/**
 * Returns true when a top-level CLI argument matches an explicit target format
 * (or a reserved GitHub path like `https://github.com/orgs/acme` that should report a target error).
 */
export function isTopLevelTargetShortcut(input: string): boolean {
  const res = parseTargetDiagnostic(input, { allowBareNpm: false });
  return res.ok || res.reason === "reserved-github-path";
}

/**
 * Parses a user-supplied target: a GitHub URL, `owner/repo`, `github:owner/repo`,
 * an npmjs.com URL, `npm:<package>`, a pypi.org URL, `pypi:<package>`, or a bare npm package name.
 */
export function parseTarget(input: string): Target | null {
  const res = parseTargetDiagnostic(input);
  return res.ok ? res.target : null;
}

export function formatTargetLabel(t: Target): string {
  return t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : `${t.kind}:${t.name}`;
}

export function refKey(ref: RepoRef): string {
  return `${ref.owner}/${ref.repo}`.toLowerCase();
}

import type { Forge, RepoRef, Target } from "./types.js";

const OWNER = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})";
const REPO = "[A-Za-z0-9._-]{1,100}";
const OWNER_RE = new RegExp(`^${OWNER}$`);
const REPO_RE = new RegExp(`^${REPO}$`);
const GITLAB_SEG_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,254}$/;
const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;

/** Every scheme URL inside a string: a plain URL, `--git=<url>`, `pkg @ git+<url>` (PEP 508), a PowerShell script… */
const EMBEDDED_URL = /(?:git\+)?(?:https?|ssh|git):\/\/[^\s"'<>`|;(){}]+/gi;
/** `git+ssh://git@host:owner/repo`: npm/git accept the scp-style colon, WHATWG URL rejects it as a bad port. */
const SCP_COLON = /^([a-z]+:\/\/(?:[^/\s@]+@)?[^/:\s@]+)(?![^/]*@):(?!\d{1,5}\/+[^/]+\/+[^/])/i;
/** Download mirrors put the whole GitHub URL in their path: `https://ghproxy.example/https://github.com/owner/repo/…`. */
const PROXIED_URL = /https?:\/\/(?:www\.|codeload\.)?github\.com[.:/].*|https?:\/\/raw\.githubusercontent\.com[.:/].*/i;

const HTTP_PROTOCOLS = new Set(["http:", "https:"]);
const GITHUB_PAGE_HOSTS = new Set(["github.com", "www.github.com"]);
const GITHUB_ALL_HOSTS = new Set([...GITHUB_PAGE_HOSTS, "raw.githubusercontent.com", "codeload.github.com"]);
const GITLAB_DEFAULT_HOSTS = new Set(["gitlab.com", "www.gitlab.com"]);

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

/** Top-level routes on GitLab instances that are not user/group namespaces. */
const GITLAB_RESERVED_ROOTS = new Set([
  "explore",
  "help",
  "users",
  "groups",
  "projects",
  "admin",
  "api",
  "oauth",
  "assets",
  "search",
  "dashboard",
  "snippets",
  "import",
  "profile",
  "-",
]);

/** Legacy GitLab project sub-paths used before the `/-/` separator convention. */
const GITLAB_LEGACY_SUBPATHS = new Set([
  "tree",
  "blob",
  "raw",
  "commits",
  "commit",
  "issues",
  "merge_requests",
  "releases",
  "pipelines",
  "wikis",
  "uploads",
  "tags",
  "branches",
  "network",
  "graphs",
  "compare",
  "blame",
  "edit",
]);

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.+$/, "");
}

function normalizeConfiguredHost(raw: string | undefined): string | null {
  if (!raw) return null;
  let v = raw.trim();
  if (!v) return null;
  v = v.replace(/^https?:\/\//i, "").replace(/[/?#].*$/, "");
  v = v.replace(/:\d+$/, "");
  const host = normalizeHost(v);
  if (!host || !HOST_RE.test(host)) return null;
  return host;
}

/** Configured GitHub Enterprise Server host from `LURECHECK_GITHUB_HOST` or `GH_HOST`, or null if unset/public github.com. */
export function configuredGitHubHost(env: NodeJS.ProcessEnv = process.env): string | null {
  const host = normalizeConfiguredHost(env.LURECHECK_GITHUB_HOST) ?? normalizeConfiguredHost(env.GH_HOST);
  if (!host || GITHUB_PAGE_HOSTS.has(host)) return null;
  return host;
}

/** Configured self-hosted GitLab host from `LURECHECK_GITLAB_HOST` or `GL_HOST`, or null if unset/public gitlab.com. */
export function configuredGitLabHost(env: NodeJS.ProcessEnv = process.env): string | null {
  const host = normalizeConfiguredHost(env.LURECHECK_GITLAB_HOST) ?? normalizeConfiguredHost(env.GL_HOST);
  if (!host || GITLAB_DEFAULT_HOSTS.has(host)) return null;
  return host;
}

export function refForge(ref: RepoRef): Forge {
  return ref.forge ?? "github";
}

export function refHost(ref: RepoRef): string {
  if (ref.host) return normalizeHost(ref.host);
  return refForge(ref) === "gitlab" ? "gitlab.com" : "github.com";
}

export function isDefaultGitHubRef(ref: RepoRef): boolean {
  return refForge(ref) === "github" && refHost(ref) === "github.com";
}

export function refDisplayName(ref: RepoRef): string {
  return isDefaultGitHubRef(ref) ? `${ref.owner}/${ref.repo}` : `${refHost(ref)}/${ref.owner}/${ref.repo}`;
}

export function isRepoTarget(t: Target): t is Extract<Target, { ref: RepoRef }> {
  return t.kind === "github" || t.kind === "gitlab";
}

export function targetFromRepoRef(ref: RepoRef, raw: string): Target {
  const forge = refForge(ref);
  if (forge === "gitlab") {
    return { kind: "gitlab", ref, raw, forge: "gitlab", host: refHost(ref) };
  }
  return {
    kind: "github",
    ref,
    raw,
    ...(ref.host ? { forge: "github", host: refHost(ref) } : {}),
  };
}

export function cleanRepoName(name: string): string {
  return name.replace(/\.git$/i, "").replace(/[.,;:)\]'"]+$/, "");
}

export function refFromMatch(
  owner: string | undefined,
  repo: string | undefined,
  opts?: { forge?: Forge; host?: string },
): RepoRef | null {
  if (!owner || !repo) return null;
  if (RESERVED_OWNERS.has(owner.toLowerCase())) return null;
  const r = cleanRepoName(repo);
  if (!r || r === "." || r === "..") return null;
  if (opts?.host && normalizeHost(opts.host) !== "github.com") {
    return { owner, repo: r, forge: opts.forge ?? "github", host: normalizeHost(opts.host) };
  }
  return { owner, repo: r };
}

function gitlabRefFromSegments(rawSegments: string[], host: string): RepoRef | null {
  const decoded: string[] = [];
  for (const seg of rawSegments) {
    let d: string;
    try {
      d = decodeURIComponent(seg);
    } catch {
      return null;
    }
    if (!d || d.includes("/") || d.includes("\\")) return null;
    decoded.push(d);
  }

  let cut = decoded.length;
  const dashIdx = decoded.indexOf("-");
  if (dashIdx !== -1) cut = dashIdx;

  // Stop at the first `.git` segment if present before `/-/`
  for (let i = 1; i < cut; i++) {
    if (/\.git$/i.test(decoded[i]!)) {
      cut = i + 1;
      break;
    }
  }

  // Stop at legacy GitLab subpaths (e.g. `/group/repo/tree/main`) when no `/-/` or `.git` was seen.
  if (dashIdx === -1) {
    for (let i = 2; i < cut; i++) {
      if (GITLAB_LEGACY_SUBPATHS.has(decoded[i]!.toLowerCase())) {
        cut = i;
        break;
      }
    }
  }

  const segments = decoded.slice(0, cut);
  if (segments.length < 2) return null;
  if (GITLAB_RESERVED_ROOTS.has(segments[0]!.toLowerCase())) return null;

  const rawRepo = segments[segments.length - 1]!;
  const repo = cleanRepoName(rawRepo.replace(/[@,:&=+$!*~)\]].*$/s, ""));
  if (!repo || repo === "." || repo === ".." || !GITLAB_SEG_RE.test(repo)) return null;

  const ownerSegments = segments.slice(0, -1);
  for (const seg of ownerSegments) {
    if (seg === "." || seg === ".." || !GITLAB_SEG_RE.test(seg)) return null;
  }

  const normalizedHost = normalizeHost(host).replace(/^www\./, "");
  return {
    owner: ownerSegments.join("/"),
    repo,
    forge: "gitlab",
    host: normalizedHost,
  };
}

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw.replace(/^git\+/i, "").replace(SCP_COLON, "$1/"));
  } catch {
    return null;
  }
}

/** The repository a parsed URL points at, judged by its real host and its first two decoded path segments. */
function refFromUrl(url: URL, hosts: Set<string>, opts?: { forge?: Forge; host?: string }): RepoRef | null {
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
  return refFromMatch(owner, repo, opts);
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

function multiForgeRefFromUrl(url: URL, ghHost: string | null, glHost: string | null): RepoRef | null {
  const hostname = normalizeHost(url.hostname);
  if (GITHUB_ALL_HOSTS.has(hostname)) {
    return refFromUrl(url, GITHUB_ALL_HOSTS);
  }
  if (ghHost && hostname === ghHost) {
    return refFromUrl(url, new Set([ghHost]), { forge: "github", host: ghHost });
  }
  if (GITLAB_DEFAULT_HOSTS.has(hostname) || (glHost && hostname === glHost)) {
    const segments = url.pathname.split("/").filter(Boolean);
    return gitlabRefFromSegments(segments, hostname);
  }
  return null;
}

function multiForgeRefFromSchemeUrl(raw: string, ghHost: string | null, glHost: string | null): RepoRef | null {
  const url = parseUrl(raw);
  if (!url) return null;
  const hostname = normalizeHost(url.hostname);
  const direct = multiForgeRefFromUrl(url, ghHost, glHost);
  if (
    direct ||
    GITHUB_ALL_HOSTS.has(hostname) ||
    GITLAB_DEFAULT_HOSTS.has(hostname) ||
    (ghHost && hostname === ghHost) ||
    (glHost && hostname === glHost)
  ) {
    return direct;
  }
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

/** Parses an HTTP(S) repository page URL for GitHub, configured GHES, GitLab.com, or configured GitLab. */
export function repoWebUrlRef(s: string, env: NodeJS.ProcessEnv = process.env): RepoRef | null {
  const trimmed = s.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  const url = parseUrl(trimmed);
  if (!url || !HTTP_PROTOCOLS.has(url.protocol)) return null;
  const hostname = normalizeHost(url.hostname);
  if (GITHUB_PAGE_HOSTS.has(hostname)) return refFromUrl(url, GITHUB_PAGE_HOSTS);
  const ghHost = configuredGitHubHost(env);
  if (ghHost && hostname === ghHost) return refFromUrl(url, new Set([ghHost]), { forge: "github", host: ghHost });
  const glHost = configuredGitLabHost(env);
  if (GITLAB_DEFAULT_HOSTS.has(hostname) || (glHost && hostname === glHost)) {
    return gitlabRefFromSegments(url.pathname.split("/").filter(Boolean), hostname);
  }
  return null;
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

function matchGitLabBareOrSsh(rest: string, host: string): RepoRef | null {
  const hostRe = host === "gitlab.com" ? String.raw`(?:www\.)?gitlab\.com` : escapeRe(host);
  const pathTail = `[^\\s"'<>\`|;(){}#?]+`;
  const sshRe = new RegExp(`(?<![\\w.-])git@${hostRe}\\.?:/*(${pathTail})`, "i");
  const sshMatch = rest.match(sshRe);
  if (sshMatch?.[1]) {
    const ref = gitlabRefFromSegments(sshMatch[1].split("/").filter(Boolean), host);
    if (ref) return ref;
  }
  const bareRe = new RegExp(`(?<![\\w./:@-])${hostRe}\\.?/+(${pathTail})`, "i");
  const bareMatch = rest.match(bareRe);
  if (bareMatch?.[1]) {
    const ref = gitlabRefFromSegments(bareMatch[1].split("/").filter(Boolean), host);
    if (ref) return ref;
  }
  return null;
}

function matchGhesBareOrSsh(rest: string, host: string): RepoRef | null {
  const hostRe = escapeRe(host);
  const sshRe = new RegExp(String.raw`(?<![\w.-])git@${hostRe}\.?:/*(${OWNER})/+(${REPO})`, "i");
  const sshMatch = rest.match(sshRe);
  if (sshMatch) {
    const ref = refFromMatch(sshMatch[1], sshMatch[2], { forge: "github", host });
    if (ref) return ref;
  }
  const bareRe = new RegExp(String.raw`(?<![\w./:@-])${hostRe}\.?/+(${OWNER})/+(${REPO})`, "i");
  const bareMatch = rest.match(bareRe);
  if (bareMatch) {
    const ref = refFromMatch(bareMatch[1], bareMatch[2], { forge: "github", host });
    if (ref) return ref;
  }
  return null;
}

/** Extracts the first supported forge repository reference (GitHub, GHES, GitLab.com, or GL_HOST) from a string. */
export function repoRefFromString(s: string, env: NodeJS.ProcessEnv = process.env): RepoRef | null {
  const ghHost = configuredGitHubHost(env);
  const glHost = configuredGitLabHost(env);

  for (const m of s.matchAll(EMBEDDED_URL)) {
    const ref = multiForgeRefFromSchemeUrl(m[0], ghHost, glHost);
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

  if (ghHost) {
    const ref = matchGhesBareOrSsh(rest, ghHost);
    if (ref) return ref;
  }

  const gitlabCom = matchGitLabBareOrSsh(rest, "gitlab.com");
  if (gitlabCom) return gitlabCom;

  if (glHost) {
    const ref = matchGitLabBareOrSsh(rest, glHost);
    if (ref) return ref;
  }

  return null;
}

const SHORT_REF = new RegExp(`^(?:(?:github|gh):)?(${OWNER})/(${REPO})(?:#.*)?$`, "i");
const GITLAB_SHORT_REF = /^gitlab:([^\s#?]+)(?:#.*)?$/i;
const NPM_URL =
  /^https?:\/\/(?:www\.)?npmjs\.com\/package\/((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)(?:\/|$|\?|#)/i;
const NPM_NAME = /^(?:npm:)?((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)(?:@[^/]+)?$/i;
export const PYPI_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const PYPI_URL = /^https?:\/\/(?:www\.)?pypi\.org\/project\/([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)(?:\/|$|\?|#)/i;
const PYPI_PREFIX_NAME =
  /^pypi:([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)(?:\[[^\]]*\])?(?:(?:===?|!=|~=|<=?|>=?|@)[^/]*)?$/i;

/** PEP 503 package name normalization: collapse runs of `-`, `_`, `.` to `-` and lowercase. */
export function normalizePypiName(name: string): string {
  return name.replace(/[-_.]+/g, "-").toLowerCase();
}

/** Parses a GitHub shorthand reference (`owner/repo`, `github:owner/repo`, or `gh:owner/repo`, with optional `#ref`). */
export function githubShortRefFromString(s: string): RepoRef | null {
  const m = s.trim().match(SHORT_REF);
  return m ? refFromMatch(m[1], m[2]) : null;
}

/**
 * Parses a repository shorthand reference: `gitlab:<group>[/<sub...>]/<repo>`,
 * `github:owner/repo`, `gh:owner/repo`, or bare `owner/repo` (resolving to `GH_HOST` if set).
 */
export function repoShortRefFromString(
  s: string,
  env: NodeJS.ProcessEnv = process.env,
  opts?: { defaultToConfiguredHost?: boolean },
): RepoRef | null {
  const trimmed = s.trim();
  const glMatch = trimmed.match(GITLAB_SHORT_REF);
  if (glMatch?.[1]) {
    const glHost = opts?.defaultToConfiguredHost === false ? "gitlab.com" : (configuredGitLabHost(env) ?? "gitlab.com");
    return gitlabRefFromSegments(glMatch[1].split("/").filter(Boolean), glHost);
  }
  const ghMatch = trimmed.match(SHORT_REF);
  if (ghMatch) {
    const ghHost = opts?.defaultToConfiguredHost === false ? null : configuredGitHubHost(env);
    return refFromMatch(ghMatch[1], ghMatch[2], ghHost ? { forge: "github", host: ghHost } : undefined);
  }
  return null;
}

/**
 * Parses a user-supplied target: a GitHub/GHES/GitLab URL, `owner/repo`, `github:owner/repo`, `gitlab:group/repo`,
 * an npmjs.com URL, `npm:<package>`, a pypi.org URL, `pypi:<package>`, or a bare npm package name.
 */
export function parseTarget(input: string, env: NodeJS.ProcessEnv = process.env): Target | null {
  const raw = input.trim();
  if (!raw) return null;

  const npmUrl = raw.match(NPM_URL);
  if (npmUrl?.[1]) return { kind: "npm", name: npmUrl[1].toLowerCase(), raw };

  const pypiUrl = raw.match(PYPI_URL);
  if (pypiUrl?.[1]) return { kind: "pypi", name: normalizePypiName(pypiUrl[1]), raw };

  const urlRef = repoRefFromString(raw, env);
  if (urlRef) return targetFromRepoRef(urlRef, raw);

  // Reject malformed URLs on known forge hosts instead of falling through to npm package names.
  if (/(?:^|\/\/|:\/\/)[^\s]*(?:github\.com|githubusercontent\.com|gitlab\.com)/i.test(raw)) {
    return null;
  }

  if (/^pypi:/i.test(raw)) {
    const m = raw.match(PYPI_PREFIX_NAME);
    return m?.[1] ? { kind: "pypi", name: normalizePypiName(m[1]), raw } : null;
  }

  if (raw.startsWith("npm:") || raw.startsWith("@")) {
    const m = raw.match(NPM_NAME);
    return m?.[1] ? { kind: "npm", name: m[1].toLowerCase(), raw } : null;
  }

  const short = repoShortRefFromString(raw, env);
  if (short) return targetFromRepoRef(short, raw);

  const npm = raw.match(NPM_NAME);
  if (npm?.[1]) return { kind: "npm", name: npm[1].toLowerCase(), raw };
  return null;
}

export function formatTargetLabel(t: Target): string {
  return isRepoTarget(t) ? refDisplayName(t.ref) : `${t.kind}:${t.name}`;
}

export function refKey(ref: RepoRef): string {
  if (isDefaultGitHubRef(ref)) return `${ref.owner}/${ref.repo}`.toLowerCase();
  return `${refForge(ref)}:${refHost(ref)}/${ref.owner}/${ref.repo}`.toLowerCase();
}

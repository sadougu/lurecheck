import type { RepoRef, Target } from "./types.js";

const OWNER = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})";
const REPO = "[A-Za-z0-9._-]{1,100}";

// Keep subdomains (api.github.com, gist.github.com) and paths on other hosts (example.com/github.com/a/b) from matching.
const GITHUB_SCHEME_URL = new RegExp(
  String.raw`(?:(?:git\+)?(?:https?|ssh)|git)://(?:[^/\s@]+@)?(?:www\.)?github\.com[/:](${OWNER})/(${REPO})`,
  "i",
);
const GITHUB_BARE_URL = new RegExp(
  String.raw`(?<![\w./:@-])(?:www\.)?github\.com/(${OWNER})/(${REPO})`,
  "i",
);
const CODELOAD_URL = new RegExp(
  String.raw`(?:https?://|(?<![\w./:@-]))codeload\.github\.com/(${OWNER})/(${REPO})/`,
  "i",
);
const RAW_URL = new RegExp(
  String.raw`(?:https?://|(?<![\w./:@-]))raw\.githubusercontent\.com/(${OWNER})/(${REPO})/`,
  "i",
);
const SSH_URL = new RegExp(String.raw`(?<![\w.-])git@github\.com:(${OWNER})/(${REPO})`, "i");

const GITHUB_SCHEME_TOKEN = new RegExp(
  String.raw`^(?:(?:git\+)?(?:https?|ssh)|git)://(?:[^/\s@]+@)?(?:www\.)?github\.com[/:](${OWNER})/(${REPO})(?:[/?#@][^\s"']*)?$`,
  "i",
);
const GITHUB_BARE_TOKEN = new RegExp(
  String.raw`^(?:www\.)?github\.com/(${OWNER})/(${REPO})(?:[/?#@][^\s"']*)?$`,
  "i",
);
const CODELOAD_TOKEN = new RegExp(
  String.raw`^(?:https?://)?codeload\.github\.com/(${OWNER})/(${REPO})/[^\s"']*$`,
  "i",
);
const RAW_TOKEN = new RegExp(
  String.raw`^(?:https?://)?raw\.githubusercontent\.com/(${OWNER})/(${REPO})/[^\s"']*$`,
  "i",
);
const SSH_TOKEN = new RegExp(String.raw`^git@github\.com:(${OWNER})/(${REPO})(?:[/?#@][^\s"']*)?$`, "i");

/** Paths on github.com that are not owners. */
const RESERVED_OWNERS = new Set([
  "orgs", "organizations", "settings", "marketplace", "topics", "collections", "trending", "search", "sponsors",
  "features", "about", "login", "join", "signup", "explore", "notifications", "apps", "site", "pricing",
  "enterprise", "security", "advisories", "readme", "codespaces", "issues", "pulls", "new", "repos", "users",
  "account", "dashboard", "customer-stories", "resources", "solutions", "team", "events", "contact",
]);

export function cleanRepoName(name: string): string {
  return name.replace(/\.git$/i, "").replace(/[.,;:)\]'"]+$/, "");
}

export function refFromMatch(owner: string | undefined, repo: string | undefined): RepoRef | null {
  if (!owner || !repo) return null;
  if (RESERVED_OWNERS.has(owner.toLowerCase())) return null;
  const r = cleanRepoName(repo);
  if (!r || r === "." || r === "..") return null;
  return { owner, repo: r };
}

/** Extracts a GitHub repository reference from any URL-ish string. */
export function githubRefFromString(s: string): RepoRef | null {
  for (const re of [SSH_URL, RAW_URL, CODELOAD_URL, GITHUB_SCHEME_URL, GITHUB_BARE_URL]) {
    const m = s.match(re);
    if (m) {
      const ref = refFromMatch(m[1], m[2]);
      if (ref) return ref;
    }
  }
  return null;
}

/** Extracts a GitHub repository reference only when the entire token is a standalone GitHub URL. */
export function githubRefFromToken(s: string): RepoRef | null {
  if (!s || /\s/.test(s)) return null;
  for (const re of [SSH_TOKEN, RAW_TOKEN, CODELOAD_TOKEN, GITHUB_SCHEME_TOKEN, GITHUB_BARE_TOKEN]) {
    const m = s.match(re);
    if (m) {
      const ref = refFromMatch(m[1], m[2]);
      if (ref) return ref;
    }
  }
  return null;
}

const SHORT_REF = new RegExp(String.raw`^(?:(?:github|gh):)?(${OWNER})/(${REPO})(?:#.*)?$`, "i");
const NPM_URL = /^https?:\/\/(?:www\.)?npmjs\.com\/package\/((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)(?:\/|$|\?|#)/i;
const NPM_NAME = /^(?:npm:)?((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)(?:@[^/]+)?$/i;

/**
 * Parses a user-supplied target: a GitHub URL, `owner/repo`, `github:owner/repo`,
 * an npmjs.com URL, `npm:<package>` or a bare npm package name.
 */
export function parseTarget(input: string): Target | null {
  const raw = input.trim();
  if (!raw) return null;

  const npmUrl = raw.match(NPM_URL);
  if (npmUrl?.[1]) return { kind: "npm", name: npmUrl[1].toLowerCase(), raw };

  if (/github\.com|githubusercontent\.com/i.test(raw)) {
    const ref = githubRefFromString(raw);
    return ref ? { kind: "github", ref, raw } : null;
  }

  if (raw.startsWith("npm:") || raw.startsWith("@")) {
    const m = raw.match(NPM_NAME);
    return m?.[1] ? { kind: "npm", name: m[1].toLowerCase(), raw } : null;
  }

  const short = raw.match(SHORT_REF);
  if (short) {
    const ref = refFromMatch(short[1], short[2]);
    return ref ? { kind: "github", ref, raw } : null;
  }

  const npm = raw.match(NPM_NAME);
  if (npm?.[1]) return { kind: "npm", name: npm[1].toLowerCase(), raw };
  return null;
}

export function refKey(ref: RepoRef): string {
  return `${ref.owner}/${ref.repo}`.toLowerCase();
}

import { githubRefFromString, parseTarget, refFromMatch, refKey } from "./target.js";
import type { Target } from "./types.js";

/**
 * Packages so widely used that checking them on every `npx` would only add latency.
 * Exact names only: typosquats of these are still checked.
 */
export const COMMON_NPM = new Set([
  "typescript", "tsc", "tsx", "ts-node", "vite", "vitest", "jest", "eslint", "prettier", "biome", "@biomejs/biome",
  "create-vite", "create-next-app", "create-react-app", "create-t3-app", "next", "nuxi", "astro", "nodemon", "serve",
  "http-server", "npm-check-updates", "playwright", "@playwright/test", "wrangler", "vercel", "netlify-cli", "turbo",
  "nx", "prisma", "drizzle-kit", "shadcn", "shadcn-ui", "@anthropic-ai/claude-code", "@openai/codex", "@google/gemini-cli",
  "@modelcontextprotocol/inspector", "pnpm", "yarn", "npm", "corepack", "rimraf", "concurrently", "cross-env", "tailwindcss",
  "@tailwindcss/cli", "esbuild", "tsup", "rollup", "webpack", "webpack-cli", "storybook", "lerna", "changeset", "@changesets/cli",
  "semantic-release", "husky", "lint-staged", "degit", "giget", "skills", "lurecheck",
]);

const INSTALL_VERBS = new Set([
  "git", "gh", "curl", "wget", "iwr", "irm", "invoke-webrequest", "invoke-restmethod", "pip", "pip3", "pipx", "uv", "uvx",
  "npx", "npm", "pnpm", "pnpx", "yarn", "bun", "bunx", "deno", "go", "cargo", "claude", "codex", "gemini", "brew", "degit",
  "giget", "aria2c", "powershell", "pwsh",
]);

const WRAPPERS = new Set(["sudo", "env", "time", "nohup", "command", "exec", "nice", "doas"]);

/** Splits a shell command line into simple commands, each as a token list. Good enough for hook use. */
export function tokenize(command: string): string[][] {
  const segments: string[][] = [];
  let cur: string[] = [];
  let tok = "";
  let inTok = false;
  let quote: "'" | '"' | null = null;
  const push = () => {
    if (inTok) cur.push(tok);
    tok = "";
    inTok = false;
  };
  const endSegment = () => {
    push();
    if (cur.length) segments.push(cur);
    cur = [];
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < command.length) tok += command[++i];
      else tok += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      inTok = true;
    } else if (c === "\\" && i + 1 < command.length) {
      const next = command[++i]!;
      if (next !== "\n") {
        tok += next;
        inTok = true;
      }
    } else if (c === " " || c === "\t") push();
    else if (c === "\n" || c === ";" || c === "|" || c === "&" || c === "(" || c === ")" || c === "`") {
      endSegment();
    } else if (c === "$" && command[i + 1] === "(") {
      endSegment();
      i++;
    } else {
      tok += c;
      inTok = true;
    }
  }
  endSegment();
  return segments;
}

function basename(p: string): string {
  return (p.split(/[\\/]/).pop() ?? p).toLowerCase().replace(/\.exe$/, "");
}

function stripVersion(spec: string): string {
  if (spec.startsWith("@")) {
    const at = spec.indexOf("@", 1);
    return at === -1 ? spec : spec.slice(0, at);
  }
  const at = spec.indexOf("@");
  return at === -1 ? spec : spec.slice(0, at);
}

function isLocalPath(s: string): boolean {
  return /^(\.{1,2}(\/|$)|\/|~|[A-Za-z]:\\|file:)/.test(s) || /\.(tgz|tar\.gz)$/.test(s);
}

/** Turns a package spec (npx / npm install argument) into a target. */
function packageTarget(spec: string, out: Target[], opts: { skipCommon: boolean }): void {
  if (!spec || spec.startsWith("-") || isLocalPath(spec)) return;
  if (/^(github:|gh:)/i.test(spec) || /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+(#.*)?$/.test(spec)) {
    const t = parseTarget(spec.replace(/^gh:/i, "github:").replace(/#.*$/, ""));
    if (t?.kind === "github") out.push(t);
    return;
  }
  const ref = githubRefFromString(spec);
  if (ref) {
    out.push({ kind: "github", ref, raw: spec });
    return;
  }
  const name = stripVersion(spec).toLowerCase();
  if (!/^(@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*$/.test(name)) return;
  if (opts.skipCommon && (COMMON_NPM.has(name) || name.startsWith("@modelcontextprotocol/server-") || name.startsWith("@types/"))) return;
  out.push({ kind: "npm", name, raw: spec });
}

/** npx/bunx/pnpm dlx: returns [package, ...rest args]. */
function runnerPackage(args: string[]): { pkg: string | null; rest: string[]; explicit: string[] } {
  const explicit: string[] = [];
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-p" || a === "--package") {
      if (args[i + 1]) explicit.push(args[++i]!);
    } else if (a.startsWith("--package=")) explicit.push(a.slice(10));
    else if (a === "--") {
      i++;
      break;
    } else if (!a.startsWith("-")) break;
  }
  return { pkg: args[i] ?? null, rest: args.slice(i + 1), explicit };
}

function analyzeSegment(tokens: string[], out: Target[], opts: { skipCommon: boolean }, depth = 0): void {
  let t = tokens;
  while (t.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t[0]!) || WRAPPERS.has(basename(t[0]!)))) t = t.slice(1);
  if (!t.length) return;
  const verb = basename(t[0]!);
  const args = t.slice(1);
  if (!INSTALL_VERBS.has(verb)) return;

  // Any GitHub URL handed to an install/download command.
  for (const a of args) {
    const ref = githubRefFromString(a);
    if (ref) out.push({ kind: "github", ref, raw: a });
  }

  const sub = args.filter((a) => !a.startsWith("-"));

  if (verb === "gh" && sub[0] === "repo" && (sub[1] === "clone" || sub[1] === "fork") && sub[2]) {
    const tg = parseTarget(sub[2]);
    if (tg?.kind === "github") out.push(tg);
  }

  if (verb === "brew" && (sub[0] === "tap" || sub[0] === "install" || sub[0] === "reinstall")) {
    for (const s of sub.slice(1)) {
      const m = s.match(/^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)(\/[^/]+)?$/);
      if (!m || m[1]!.toLowerCase() === "homebrew") continue;
      if (sub[0] !== "tap" && !m[3]) continue; // `brew install foo/bar` without a formula is not a tap ref
      const repo = m[2]!.startsWith("homebrew-") ? m[2]! : `homebrew-${m[2]}`;
      const ref = refFromMatch(m[1], repo);
      if (ref) out.push({ kind: "github", ref, raw: s });
    }
  }

  if (verb === "degit" || verb === "giget") {
    if (sub[0]) packageTarget(sub[0].replace(/^(github:|gh:)/, "github:"), out, { skipCommon: false });
  }

  const runner =
    verb === "npx" || verb === "bunx" || verb === "pnpx"
      ? args
      : (verb === "pnpm" || verb === "yarn") && args[0] === "dlx"
        ? args.slice(1)
        : verb === "npm" && (args[0] === "exec" || args[0] === "x")
          ? args.slice(1)
          : null;
  if (runner) {
    const { pkg, rest, explicit } = runnerPackage(runner);
    for (const e of explicit) packageTarget(e, out, opts);
    if (pkg) {
      const name = stripVersion(pkg).toLowerCase();
      if ((name === "skills" || name === "add-skill") && rest[0] === "add" && rest[1]) packageTarget(rest[1], out, { skipCommon: false });
      else if ((name === "degit" || name === "giget") && rest[0]) packageTarget(rest[0], out, { skipCommon: false });
      if (!explicit.length) packageTarget(pkg, out, opts);
    }
    return;
  }

  const installSubs = new Set(["install", "i", "add", "a", "isntall", "global"]);
  if ((verb === "npm" || verb === "pnpm" || verb === "yarn" || verb === "bun") && sub[0] && installSubs.has(sub[0])) {
    const global = sub[0] === "global" || args.includes("-g") || args.includes("--global");
    // Project dependencies are a package-scanner's job; the hook only looks at global installs,
    // which is how CLIs, MCP servers and agent tools get onto a machine.
    if (opts.skipCommon && !global) return;
    const pkgs = sub[0] === "global" ? sub.slice(2) : sub.slice(1);
    for (const p of pkgs) packageTarget(p, out, opts);
    return;
  }

  if ((verb === "claude" || verb === "codex" || verb === "gemini") && depth < 2) {
    const dd = args.indexOf("--");
    if (sub[0] === "mcp" && sub[1] === "add" && dd !== -1) analyzeSegment(args.slice(dd + 1), out, { skipCommon: false }, depth + 1);
    if (sub[0] === "plugin" && sub[1] === "marketplace" && sub[2] === "add" && sub[3]) packageTarget(sub[3], out, { skipCommon: false });
  }
}

export interface ExtractOptions {
  /** Skip very common npm packages (used by the hook to keep latency down). */
  skipCommon?: boolean;
  limit?: number;
}

/** Finds every GitHub repository or npm package a shell command would fetch or install. */
export function extractTargets(command: string, opts: ExtractOptions = {}): Target[] {
  const out: Target[] = [];
  for (const seg of tokenize(command)) analyzeSegment(seg, out, { skipCommon: opts.skipCommon ?? false });
  const seen = new Set<string>();
  const unique: Target[] = [];
  for (const t of out) {
    const key = t.kind === "github" ? `gh:${refKey(t.ref)}` : `npm:${t.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(t);
  }
  return unique.slice(0, opts.limit ?? 5);
}

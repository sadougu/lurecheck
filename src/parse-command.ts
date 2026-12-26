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

const WRAPPERS = new Set(["sudo", "env", "time", "nohup", "command", "exec", "nice", "doas", "timeout", "stdbuf", "caffeinate"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "powershell", "pwsh"]);
const SHELL_VALUE_FLAGS = new Set(["-o", "+o", "-O", "+O", "--rcfile", "--init-file"]);

const WRAPPER_VALUE_FLAGS: Record<string, Set<string>> = {
  sudo: new Set(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-T", "-U"]),
  env: new Set(["-u", "-C", "-S", "--unset", "--chdir", "--split-string"]),
  nice: new Set(["-n", "--adjustment"]),
  doas: new Set(["-u", "-C"]),
  timeout: new Set(["-k", "-s", "--kill-after", "--signal"]),
  stdbuf: new Set(["-i", "-o", "-e"]),
};

const RUNNER_VALUE_FLAGS = new Set([
  "--registry", "--cache", "--prefix", "--userconfig", "--workspace", "-w", "-C", "--cwd", "--dir", "--config",
  "--node-options", "--shell", "--location", "--filter", "-F",
]);

const SEGMENT_BREAK = new Set(["\n", "\r", ";", "|", "&", "(", ")", "`"]);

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
    if (c === "#" && !inTok) {
      while (i < command.length && command[i] !== "\n") i++;
      endSegment();
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      inTok = true;
    } else if (c === "\\" && i + 1 < command.length) {
      const next = command[++i]!;
      if (next === "\r" && command[i + 1] === "\n") {
        i++;
      } else if (next !== "\n" && next !== "\r") {
        tok += next;
        inTok = true;
      }
    } else if (c === " " || c === "\t") {
      push();
    } else if (SEGMENT_BREAK.has(c)) {
      endSegment();
    } else if (c === ">" || c === "<") {
      // Skip redirection operators and their target file so `npm i -g foo > out.log` does not parse `out.log` as a package.
      if (inTok && /^\d+$/.test(tok)) {
        tok = "";
        inTok = false;
      } else {
        push();
      }
      if (c === "<" && command.slice(i, i + 3) === "<<<") {
        cur.push("<<<");
        i += 2;
        continue;
      }
      if (c === "<" && command[i + 1] === "<") {
        i++;
        continue;
      }
      while (i + 1 < command.length && (command[i + 1] === ">" || command[i + 1] === "<" || command[i + 1] === "&")) i++;
      while (i + 1 < command.length && (command[i + 1] === " " || command[i + 1] === "\t")) i++;
      let rq: "'" | '"' | null = null;
      while (i + 1 < command.length) {
        const nc = command[i + 1]!;
        if (rq) {
          i++;
          if (nc === rq) rq = null;
        } else if (nc === "'" || nc === '"') {
          rq = nc;
          i++;
        } else if (nc === " " || nc === "\t" || SEGMENT_BREAK.has(nc) || nc === ">" || nc === "<") {
          break;
        } else {
          i++;
        }
      }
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
  const aliasMatch = /^.+@npm:(.+)$/i.exec(spec);
  const effective = aliasMatch ? aliasMatch[1]! : spec;
  if (effective.startsWith("@")) {
    const at = effective.indexOf("@", 1);
    return at === -1 ? effective : effective.slice(0, at);
  }
  const at = effective.indexOf("@");
  return at === -1 ? effective : effective.slice(0, at);
}

function isLocalPath(s: string): boolean {
  return /^(\.{1,2}(\/|$)|\/|~|[A-Za-z]:\\|file:)/.test(s) || /\.(tgz|tar\.gz)$/.test(s);
}

function isExplicitGithubSpec(spec: string): boolean {
  if (!spec || spec.startsWith("-") || isLocalPath(spec)) return false;
  return /^(github:|gh:)/i.test(spec) || /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+(#.*)?$/.test(spec);
}

/** Turns a package spec (npx / npm install argument) into a target. */
function packageTarget(spec: string, out: Target[], opts: { skipCommon: boolean }): void {
  if (!spec || spec.startsWith("-") || isLocalPath(spec)) return;
  if (isExplicitGithubSpec(spec)) {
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
    } else if (a.startsWith("--package=")) {
      explicit.push(a.slice(10));
    } else if (a.startsWith("-p=")) {
      explicit.push(a.slice(3));
    } else if (a.startsWith("-p") && a.length > 2) {
      explicit.push(a.slice(2));
    } else if (a === "<<<" || RUNNER_VALUE_FLAGS.has(a)) {
      i++;
    } else if (a === "--") {
      i++;
      break;
    } else if (!a.startsWith("-")) {
      break;
    }
  }
  return { pkg: args[i] ?? null, rest: args.slice(i + 1), explicit };
}

function stripWrappers(tokens: string[]): string[] {
  let i = 0;
  while (i < tokens.length) {
    const cur = tokens[i]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(cur)) {
      i++;
      continue;
    }
    const w = basename(cur);
    if (!WRAPPERS.has(w)) break;
    i++;
    const valFlags = WRAPPER_VALUE_FLAGS[w];
    while (i < tokens.length && tokens[i]!.startsWith("-")) {
      const f = tokens[i]!;
      i++;
      if (f === "--") break;
      if (valFlags?.has(f) && i < tokens.length) i++;
    }
    // `timeout` takes a positional duration argument before the wrapped command.
    if (w === "timeout" && i < tokens.length && /^\d+(\.\d+)?[smhd]?$/i.test(tokens[i]!)) i++;
  }
  return tokens.slice(i);
}

function positionalArgs(args: string[], valueFlags: Set<string> = RUNNER_VALUE_FLAGS): string[] {
  const out: string[] = [];
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (afterDoubleDash) {
      out.push(a);
      continue;
    }
    if (a === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (a === "<<<" || valueFlags.has(a)) {
      i++;
      continue;
    }
    if (!a.startsWith("-")) out.push(a);
  }
  return out;
}

function findFirstPositional(args: string[]): { value: string; index: number } | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") return args[i + 1] ? { value: args[i + 1]!, index: i + 1 } : null;
    if (a === "<<<" || RUNNER_VALUE_FLAGS.has(a)) {
      i++;
      continue;
    }
    if (!a.startsWith("-")) return { value: a, index: i };
  }
  return null;
}

function analyzeSegment(tokens: string[], out: Target[], opts: { skipCommon: boolean }, depth = 0): void {
  const t = stripWrappers(tokens);
  if (!t.length) return;
  const verb = basename(t[0]!);
  const args = t.slice(1);

  // `eval` executes its non-option arguments as a shell script.
  if (verb === "eval" && depth < 3) {
    const scriptArgs = args[0] === "--" ? args.slice(1) : args;
    const script = scriptArgs.join(" ").trim();
    if (script) {
      for (const seg of tokenize(script)) analyzeSegment(seg, out, opts, depth + 1);
    }
    return;
  }

  // Shell sub-commands: `sh -c "..."`, `bash -lc "..."`, `pwsh -Command "..."`, `bash <<< "..."` (and Codex argv arrays).
  if (SHELLS.has(verb) && depth < 3) {
    const isPs = verb === "powershell" || verb === "pwsh";
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (a === "<<<") {
        if (args[i + 1]) {
          for (const seg of tokenize(args[i + 1]!)) analyzeSegment(seg, out, opts, depth + 1);
        }
        return;
      }
      if (a === "--") break;
      const isCmdFlag = isPs ? /^-(c|command)$/i.test(a) : /^-[a-z]*c[a-z]*$/i.test(a);
      if (isCmdFlag) {
        let next = i + 1;
        if (!isPs && args[next] === "--") next++;
        if (args[next]) {
          const script = isPs ? args.slice(next).join(" ") : args[next]!;
          for (const seg of tokenize(script)) analyzeSegment(seg, out, opts, depth + 1);
        }
        return;
      }
      if (!isPs && SHELL_VALUE_FLAGS.has(a)) {
        i++;
        continue;
      }
      if (!a.startsWith("-") && !(!isPs && a.startsWith("+"))) break;
    }
    const hsIdx = args.indexOf("<<<");
    if (hsIdx !== -1 && args[hsIdx + 1]) {
      for (const seg of tokenize(args[hsIdx + 1]!)) analyzeSegment(seg, out, opts, depth + 1);
      return;
    }
  }

  if (!INSTALL_VERBS.has(verb)) return;

  // Any GitHub URL handed to an install/download command.
  for (const a of args) {
    const ref = githubRefFromString(a);
    if (ref) out.push({ kind: "github", ref, raw: a });
  }

  const sub = positionalArgs(args);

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

  if (verb === "deno" && (sub[0] === "run" || sub[0] === "install")) {
    for (const a of args) {
      if (/^npm:/i.test(a)) packageTarget(a.slice(4), out, opts);
    }
  }

  const firstPos = findFirstPositional(args);
  const runner =
    verb === "npx" || verb === "bunx" || verb === "pnpx"
      ? args
      : (verb === "pnpm" || verb === "yarn") && firstPos?.value === "dlx"
        ? args.slice(firstPos.index + 1)
        : verb === "npm" && (firstPos?.value === "exec" || firstPos?.value === "x")
          ? args.slice(firstPos.index + 1)
          : null;
  if (runner) {
    const { pkg, rest, explicit } = runnerPackage(runner);
    for (const e of explicit) packageTarget(e, out, opts);
    if (pkg) {
      const name = stripVersion(pkg).toLowerCase();
      const restPos = rest.filter((a) => !a.startsWith("-"));
      if ((name === "skills" || name === "add-skill") && restPos[0] === "add" && restPos[1]) {
        packageTarget(restPos[1], out, { skipCommon: false });
      } else if ((name === "degit" || name === "giget") && restPos[0]) {
        packageTarget(restPos[0], out, { skipCommon: false });
      }
      if (!explicit.length) packageTarget(pkg, out, opts);
    }
    return;
  }

  const installSubs = new Set(["install", "i", "add", "a", "isntall", "global"]);
  if ((verb === "npm" || verb === "pnpm" || verb === "yarn" || verb === "bun") && sub[0] && installSubs.has(sub[0])) {
    const ddIdx = args.indexOf("--");
    const flagArgs = ddIdx === -1 ? args : args.slice(0, ddIdx);
    const locIdx = flagArgs.indexOf("--location");
    const global =
      sub[0] === "global" ||
      flagArgs.some((a) => /^-[A-Za-z]*g[A-Za-z]*$/.test(a)) ||
      flagArgs.includes("--global") ||
      flagArgs.includes("--location=global") ||
      (locIdx !== -1 && flagArgs[locIdx + 1] === "global");
    const pkgs = sub[0] === "global" ? sub.slice(2) : sub.slice(1);
    // Project dependencies are a package-scanner's job; in hook mode only check global installs,
    // plus direct GitHub references (`npm install github:owner/repo` or `owner/repo`).
    for (const p of pkgs) {
      if (opts.skipCommon && !global && !isExplicitGithubSpec(p)) continue;
      packageTarget(p, out, opts);
    }
    return;
  }

  if ((verb === "claude" || verb === "codex" || verb === "gemini") && depth < 2) {
    const mcpFlags = new Set(["-s", "--scope", "-t", "--transport", "-e", "--env", "-H", "--header"]);
    const mcpSub = positionalArgs(args, mcpFlags);
    const dd = args.indexOf("--");
    if (mcpSub[0] === "mcp" && mcpSub[1] === "add") {
      if (dd !== -1) {
        analyzeSegment(args.slice(dd + 1), out, { skipCommon: false }, depth + 1);
      } else {
        // Also handle `claude mcp add <name> npx -y <pkg>` without `--`.
        const nameIdx = mcpSub[2] ? args.indexOf(mcpSub[2]) : -1;
        const start = nameIdx !== -1 ? nameIdx + 1 : 2;
        const cmdIdx = args.findIndex(
          (a, idx) => idx >= start && (INSTALL_VERBS.has(basename(a)) || WRAPPERS.has(basename(a)) || SHELLS.has(basename(a))),
        );
        if (cmdIdx !== -1) analyzeSegment(args.slice(cmdIdx), out, { skipCommon: false }, depth + 1);
      }
    }
    if (mcpSub[0] === "mcp" && mcpSub[1] === "add-json") {
      for (const a of args) {
        if (!a.trim().startsWith("{")) continue;
        try {
          const parsed = JSON.parse(a) as { command?: unknown; args?: unknown };
          if (typeof parsed.command === "string") {
            const cmdArgs = Array.isArray(parsed.args) ? parsed.args.filter((x): x is string => typeof x === "string") : [];
            analyzeSegment([parsed.command, ...cmdArgs], out, { skipCommon: false }, depth + 1);
          }
        } catch {
          /* ignore non-JSON args */
        }
      }
    }
    if (mcpSub[0] === "plugin" && mcpSub[1] === "marketplace" && mcpSub[2] === "add" && mcpSub[3]) {
      packageTarget(mcpSub[3], out, { skipCommon: false });
    }
  }
}

export interface ExtractOptions {
  /** Skip very common npm packages (used by the hook to keep latency down). */
  skipCommon?: boolean;
  limit?: number;
}

function dedupeTargets(out: Target[], limit: number): Target[] {
  const seen = new Set<string>();
  const unique: Target[] = [];
  for (const t of out) {
    const key = t.kind === "github" ? `gh:${refKey(t.ref)}` : `npm:${t.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(t);
  }
  return unique.slice(0, limit);
}

/** Finds every GitHub repository or npm package a shell command would fetch or install. */
export function extractTargets(command: string, opts: ExtractOptions = {}): Target[] {
  const out: Target[] = [];
  for (const seg of tokenize(command)) analyzeSegment(seg, out, { skipCommon: opts.skipCommon ?? false });
  return dedupeTargets(out, opts.limit ?? 5);
}

/** Same as `extractTargets`, for already-tokenized argv arrays (e.g. Codex `["bash", "-lc", "..."]`). */
export function extractTargetsFromArgv(argv: string[], opts: ExtractOptions = {}): Target[] {
  const out: Target[] = [];
  analyzeSegment(argv, out, { skipCommon: opts.skipCommon ?? false });
  return dedupeTargets(out, opts.limit ?? 5);
}

import { githubRefFromToken, parseTarget, refFromMatch, refKey } from "./target.js";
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
  "giget", "aria2c",
]);

const WRAPPERS = new Set(["sudo", "env", "time", "nohup", "command", "exec", "nice", "doas", "timeout", "stdbuf", "caffeinate"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "powershell", "pwsh"]);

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

const GIT_GLOBAL_VALUE_FLAGS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env"]);
const GIT_FETCH_SUBCOMMANDS = new Set(["clone", "fetch", "pull", "ls-remote"]);
const GIT_CLONE_VALUE_FLAGS = new Set([
  "-b", "--branch", "-o", "--origin", "--depth", "-c", "--config", "-u", "--upload-pack",
  "--reference", "--reference-if-able", "--separate-git-dir", "--filter", "-j", "--jobs",
  "--shallow-since", "--shallow-exclude", "--server-option", "--template", "--name",
]);

const GH_VALUE_FLAGS = new Set([
  "-R", "--repo", "--org", "--fork-name", "--remote-name", "--pin", "-p", "--pattern",
  "-D", "--dir", "-O", "--output", "-A", "--archive", "-H", "--hostname",
]);

const CURL_VALUE_FLAGS = new Set([
  "-d", "--data", "--data-raw", "--data-ascii", "--data-binary", "--data-urlencode", "--json",
  "-H", "--header", "--proxy-header", "-F", "--form", "--form-string",
  "-b", "--cookie", "-c", "--cookie-jar", "-A", "--user-agent", "-e", "--referer",
  "-o", "--output", "--output-dir", "-D", "--dump-header", "-T", "--upload-file",
  "-K", "--config", "--trace", "--trace-ascii", "-w", "--write-out",
  "-u", "--user", "-X", "--request", "-x", "--proxy", "-U", "--proxy-user",
  "--resolve", "--connect-to", "--interface", "--cacert", "--capath", "--cert", "--key",
  "-m", "--max-time", "--connect-timeout", "--retry", "--retry-delay", "--max-redirs",
  "--limit-rate", "-r", "--range",
]);
const CURL_SHORT_VALUE_FLAGS = new Set(["d", "H", "F", "b", "c", "A", "e", "o", "D", "T", "K", "w", "u", "X", "x", "U", "m", "r"]);

const WGET_VALUE_FLAGS = new Set([
  "-O", "--output-document", "-P", "--directory-prefix", "-o", "--output-file", "-a", "--append-output",
  "--header", "-U", "--user-agent", "--referer", "--load-cookies", "--save-cookies",
  "--post-data", "--post-file", "--body-data", "--body-file", "--method",
  "--user", "--password", "--http-user", "--http-password", "-i", "--input-file",
  "-t", "--tries", "-T", "--timeout", "--wait", "--limit-rate", "--bind-address",
  "--ca-certificate", "--certificate", "--private-key", "-e", "--execute",
]);

const ARIA2_VALUE_FLAGS = new Set([
  "-o", "--out", "-d", "--dir", "-l", "--log", "-i", "--input-file",
  "--header", "-U", "--user-agent", "--referer", "--load-cookies", "--save-cookies",
  "-x", "--max-connection-per-server", "-s", "--split", "-j", "--max-concurrent-downloads",
  "--http-user", "--http-passwd", "--all-proxy", "--https-proxy", "--http-proxy",
]);

const PS_WEB_VALUE_FLAGS = new Set([
  "-outfile", "-o", "-headers", "-h", "-body", "-useragent", "-method", "-contenttype",
  "-infile", "-websession", "-sessionvariable", "-credential", "-proxy", "-proxycredential",
  "-timeoutsec", "-maximumredirection", "-form", "-certificate", "-certificatethumbprint",
  "-authentication", "-token",
]);

const PIP_GLOBAL_VALUE_FLAGS = new Set([
  "--python", "--cache-dir", "--config", "--log", "--proxy", "--retries", "--timeout",
  "--cert", "--client-cert", "--keyring-provider",
]);
const PIP_INSTALL_VALUE_FLAGS = new Set([
  "-i", "--index-url", "--extra-index-url", "-f", "--find-links", "-t", "--target",
  "-c", "--constraint", "-r", "--requirement", "--prefix", "--root", "--src",
  "--platform", "--python-version", "--implementation", "--abi", "--cache-dir", "--log",
]);

const UV_GLOBAL_VALUE_FLAGS = new Set(["--directory", "--project", "--config-file", "--cache-dir", "-C"]);
const UV_PKG_VALUE_FLAGS = new Set([
  "--python", "-p", "--index-url", "--extra-index-url", "--default-index", "--index",
  "--cache-dir", "--config-file", "--directory", "--project", "-C", "--exclude-newer",
  "--resolution", "--prerelease", "--python-preference", "--with-requirements",
  "-r", "--requirement", "-c", "--constraint", "--target", "--prefix",
]);
const UV_SPEC_FLAGS = new Set(["--from", "--with", "--with-editable", "-e", "--editable"]);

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
  const ref = githubRefFromToken(spec);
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
    } else if (RUNNER_VALUE_FLAGS.has(a)) {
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
    if (valueFlags.has(a)) {
      i++;
      continue;
    }
    if (!a.startsWith("-")) out.push(a);
  }
  return out;
}

function findFirstPositional(args: string[], valueFlags: Set<string> = RUNNER_VALUE_FLAGS): { value: string; index: number } | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") return args[i + 1] ? { value: args[i + 1]!, index: i + 1 } : null;
    if (valueFlags.has(a)) {
      i++;
      continue;
    }
    if (!a.startsWith("-")) return { value: a, index: i };
  }
  return null;
}

function pushGithubToken(token: string, out: Target[]): boolean {
  const ref = githubRefFromToken(token);
  if (!ref) return false;
  out.push({ kind: "github", ref, raw: token });
  return true;
}

function pushGithubSpec(spec: string, out: Target[]): boolean {
  if (!spec || spec.startsWith("-") || /\s/.test(spec)) return false;
  if (pushGithubToken(spec, out)) return true;
  if (isExplicitGithubSpec(spec)) {
    const t = parseTarget(spec.replace(/^gh:/i, "github:").replace(/#.*$/, ""));
    if (t?.kind === "github") {
      out.push(t);
      return true;
    }
  }
  return false;
}

interface ScanArgsOpts {
  valueFlags?: Set<string>;
  urlFlags?: Set<string>;
  shortValueFlags?: Set<string>;
  caseInsensitive?: boolean;
  stopAfterFirstPositional?: boolean;
}

function extractGithubArgs(args: string[], out: Target[], opts: ScanArgsOpts = {}): void {
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (afterDoubleDash) {
      pushGithubToken(a, out);
      if (opts.stopAfterFirstPositional) return;
      continue;
    }
    if (a === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (a.startsWith("-")) {
      const eq = a.indexOf("=");
      if (eq !== -1) {
        const flag = opts.caseInsensitive ? a.slice(0, eq).toLowerCase() : a.slice(0, eq);
        if (opts.urlFlags?.has(flag)) pushGithubToken(a.slice(eq + 1), out);
        continue;
      }
      const flag = opts.caseInsensitive ? a.toLowerCase() : a;
      if (opts.urlFlags?.has(flag)) {
        if (args[i + 1]) pushGithubToken(args[++i]!, out);
        continue;
      }
      if (opts.valueFlags?.has(flag)) {
        i++;
        continue;
      }
      if (opts.shortValueFlags && /^-[a-zA-Z]+$/.test(a) && opts.shortValueFlags.has(a[a.length - 1]!)) {
        i++;
        continue;
      }
      continue;
    }
    pushGithubToken(a, out);
    if (opts.stopAfterFirstPositional) return;
  }
}

function analyzeSegment(tokens: string[], out: Target[], opts: { skipCommon: boolean }, depth = 0): void {
  const t = stripWrappers(tokens);
  if (!t.length) return;
  const verb = basename(t[0]!);
  const args = t.slice(1);

  // Shell sub-commands: `sh -c "..."`, `bash -lc "..."`, `pwsh -Command "..."` (and Codex argv arrays).
  if (SHELLS.has(verb) && depth < 3) {
    const isPs = verb === "powershell" || verb === "pwsh";
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      const isCmdFlag = isPs ? /^-(c|command)$/i.test(a) : /^-[a-z]*c$/i.test(a);
      if (isCmdFlag && args[i + 1]) {
        const script = isPs ? args.slice(i + 1).join(" ") : args[i + 1]!;
        for (const seg of tokenize(script)) analyzeSegment(seg, out, opts, depth + 1);
        return;
      }
      if (!a.startsWith("-")) break;
    }
  }

  if (!INSTALL_VERBS.has(verb)) return;

  if (verb === "git") {
    const first = findFirstPositional(args, GIT_GLOBAL_VALUE_FLAGS);
    if (!first) return;
    const subArgs = args.slice(first.index + 1);
    if (GIT_FETCH_SUBCOMMANDS.has(first.value)) {
      extractGithubArgs(subArgs, out, { valueFlags: GIT_CLONE_VALUE_FLAGS });
    } else if (first.value === "submodule") {
      const sub2 = findFirstPositional(subArgs, new Set());
      if (sub2?.value === "add") {
        extractGithubArgs(subArgs.slice(sub2.index + 1), out, { valueFlags: GIT_CLONE_VALUE_FLAGS });
      }
    } else if (first.value === "remote") {
      const sub2 = findFirstPositional(subArgs, new Set());
      if (sub2 && (sub2.value === "add" || sub2.value === "set-url")) {
        extractGithubArgs(subArgs.slice(sub2.index + 1), out, { valueFlags: new Set(["-t", "-m"]) });
      }
    }
    return;
  }

  if (verb === "gh") {
    const ghSub = positionalArgs(args, GH_VALUE_FLAGS);
    if (ghSub[0] === "repo" && (ghSub[1] === "clone" || ghSub[1] === "fork") && ghSub[2]) {
      pushGithubSpec(ghSub[2], out);
    } else if ((ghSub[0] === "extension" || ghSub[0] === "ext") && ghSub[1] === "install" && ghSub[2]) {
      pushGithubSpec(ghSub[2], out);
    } else if (ghSub[0] === "release" && ghSub[1] === "download") {
      for (let i = 0; i < args.length; i++) {
        const a = args[i]!;
        if (a === "-R" || a === "--repo") {
          if (args[i + 1]) pushGithubSpec(args[++i]!, out);
        } else if (a.startsWith("--repo=")) {
          pushGithubSpec(a.slice(7), out);
        } else if (a.startsWith("-R=")) {
          pushGithubSpec(a.slice(3), out);
        }
      }
    }
    return;
  }

  if (verb === "curl") {
    extractGithubArgs(args, out, {
      valueFlags: CURL_VALUE_FLAGS,
      urlFlags: new Set(["--url"]),
      shortValueFlags: CURL_SHORT_VALUE_FLAGS,
    });
    return;
  }

  if (verb === "wget") {
    extractGithubArgs(args, out, { valueFlags: WGET_VALUE_FLAGS });
    return;
  }

  if (verb === "aria2c") {
    extractGithubArgs(args, out, { valueFlags: ARIA2_VALUE_FLAGS });
    return;
  }

  if (verb === "iwr" || verb === "irm" || verb === "invoke-webrequest" || verb === "invoke-restmethod") {
    extractGithubArgs(args, out, {
      valueFlags: PS_WEB_VALUE_FLAGS,
      urlFlags: new Set(["-uri"]),
      caseInsensitive: true,
    });
    return;
  }

  if (verb === "pip" || verb === "pip3") {
    const first = findFirstPositional(args, PIP_GLOBAL_VALUE_FLAGS);
    if (first && (first.value === "install" || first.value === "download" || first.value === "wheel")) {
      extractGithubArgs(args.slice(first.index + 1), out, {
        valueFlags: PIP_INSTALL_VALUE_FLAGS,
        urlFlags: new Set(["-e", "--editable"]),
      });
    }
    return;
  }

  if (verb === "pipx") {
    const first = findFirstPositional(args, new Set());
    if (first && (first.value === "install" || first.value === "run" || first.value === "inject" || first.value === "upgrade")) {
      extractGithubArgs(args.slice(first.index + 1), out, {
        valueFlags: new Set(["--python", "--index-url", "--pip-args", "--suffix"]),
        urlFlags: new Set(["--spec"]),
        stopAfterFirstPositional: first.value === "run",
      });
    }
    return;
  }

  if (verb === "uv") {
    const first = findFirstPositional(args, UV_GLOBAL_VALUE_FLAGS);
    if (!first) return;
    const rest = args.slice(first.index + 1);
    if (first.value === "pip") {
      const sub2 = findFirstPositional(rest, UV_GLOBAL_VALUE_FLAGS);
      if (sub2 && (sub2.value === "install" || sub2.value === "download")) {
        extractGithubArgs(rest.slice(sub2.index + 1), out, { valueFlags: UV_PKG_VALUE_FLAGS, urlFlags: UV_SPEC_FLAGS });
      }
    } else if (first.value === "tool") {
      const sub2 = findFirstPositional(rest, UV_GLOBAL_VALUE_FLAGS);
      if (sub2 && (sub2.value === "install" || sub2.value === "run")) {
        extractGithubArgs(rest.slice(sub2.index + 1), out, {
          valueFlags: UV_PKG_VALUE_FLAGS,
          urlFlags: UV_SPEC_FLAGS,
          stopAfterFirstPositional: sub2.value === "run",
        });
      }
    } else if (first.value === "add" || first.value === "run") {
      extractGithubArgs(rest, out, {
        valueFlags: UV_PKG_VALUE_FLAGS,
        urlFlags: UV_SPEC_FLAGS,
        stopAfterFirstPositional: first.value === "run",
      });
    }
    return;
  }

  if (verb === "uvx") {
    extractGithubArgs(args, out, {
      valueFlags: UV_PKG_VALUE_FLAGS,
      urlFlags: UV_SPEC_FLAGS,
      stopAfterFirstPositional: true,
    });
    return;
  }

  if (verb === "go") {
    const first = findFirstPositional(args, new Set(["-C"]));
    if (first && (first.value === "install" || first.value === "get" || first.value === "run")) {
      extractGithubArgs(args.slice(first.index + 1), out, {
        valueFlags: new Set(["-C", "-o", "-mod", "-modfile", "-tags", "-ldflags", "-gcflags", "-overlay"]),
        stopAfterFirstPositional: first.value === "run",
      });
    }
    return;
  }

  if (verb === "cargo") {
    const cargoArgs = args[0]?.startsWith("+") ? args.slice(1) : args;
    const first = findFirstPositional(cargoArgs, new Set(["-C", "--config", "--manifest-path", "--color"]));
    if (first && (first.value === "install" || first.value === "add" || first.value === "binstall")) {
      extractGithubArgs(cargoArgs.slice(first.index + 1), out, {
        valueFlags: new Set([
          "--branch", "--tag", "--rev", "--path", "--root", "--target", "--target-dir",
          "--features", "-F", "--bin", "--example", "--jobs", "-j", "--profile",
          "--registry", "--index", "--version", "--manifest-path", "--config",
        ]),
        urlFlags: new Set(["--git"]),
      });
    }
    return;
  }

  const sub = positionalArgs(args);

  if (verb === "brew") {
    if (sub[0] === "tap" || sub[0] === "install" || sub[0] === "reinstall") {
      for (const s of sub.slice(1)) {
        if (pushGithubToken(s, out)) continue;
        const m = s.match(/^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)(\/[^/]+)?$/);
        if (!m || m[1]!.toLowerCase() === "homebrew") continue;
        if (sub[0] !== "tap" && !m[3]) continue; // `brew install foo/bar` without a formula is not a tap ref
        const repo = m[2]!.startsWith("homebrew-") ? m[2]! : `homebrew-${m[2]}`;
        const ref = refFromMatch(m[1], repo);
        if (ref) out.push({ kind: "github", ref, raw: s });
      }
    }
    return;
  }

  if (verb === "degit" || verb === "giget") {
    if (sub[0]) packageTarget(sub[0].replace(/^(github:|gh:)/, "github:"), out, { skipCommon: false });
    return;
  }

  if (verb === "deno") {
    const first = findFirstPositional(args, new Set(["-c", "--config", "--import-map", "-n", "--name", "--root", "--lock"]));
    if (first && (first.value === "run" || first.value === "install" || first.value === "add")) {
      const denoValFlags = new Set(["-c", "--config", "--import-map", "-n", "--name", "--root", "--lock", "--env-file", "--ext"]);
      const rest = args.slice(first.index + 1);
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i]!;
        if (a === "--") break;
        if (denoValFlags.has(a)) {
          i++;
          continue;
        }
        if (a.startsWith("-")) continue;
        if (/^npm:/i.test(a)) packageTarget(a.slice(4), out, opts);
        else pushGithubToken(a, out);
        if (first.value === "run") break;
      }
    }
    return;
  }

  const firstPos = findFirstPositional(args);
  const runner =
    verb === "npx" || verb === "bunx" || verb === "pnpx"
      ? args
      : (verb === "pnpm" || verb === "yarn") && firstPos?.value === "dlx"
        ? args.slice(firstPos.index + 1)
        : (verb === "npm" && (firstPos?.value === "exec" || firstPos?.value === "x")) ||
            (verb === "bun" && firstPos?.value === "x")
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
    const locIdx = args.indexOf("--location");
    const global =
      sub[0] === "global" ||
      args.includes("-g") ||
      args.includes("--global") ||
      args.includes("--location=global") ||
      (locIdx !== -1 && args[locIdx + 1] === "global");
    const pkgs = sub[0] === "global" ? sub.slice(2) : sub.slice(1);
    // Project dependencies are a package-scanner's job; in hook mode only check global installs,
    // plus direct GitHub references (`npm install github:owner/repo`, `owner/repo`, or a GitHub URL).
    for (const p of pkgs) {
      if (opts.skipCommon && !global && !isExplicitGithubSpec(p) && !githubRefFromToken(p)) continue;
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

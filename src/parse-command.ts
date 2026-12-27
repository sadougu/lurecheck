import {
  githubRefFromString,
  githubShortRefFromString,
  normalizePypiName,
  PYPI_NAME_RE,
  parseTarget,
  refFromMatch,
  refKey,
} from "./target.js";
import type { Target } from "./types.js";

/**
 * Packages so widely used that checking them on every `npx` would only add latency.
 * Exact names only: typosquats of these are still checked.
 */
export const COMMON_NPM = new Set([
  "typescript",
  "tsc",
  "tsx",
  "ts-node",
  "vite",
  "vitest",
  "jest",
  "eslint",
  "prettier",
  "biome",
  "@biomejs/biome",
  "create-vite",
  "create-next-app",
  "create-react-app",
  "create-t3-app",
  "next",
  "nuxi",
  "astro",
  "nodemon",
  "serve",
  "http-server",
  "npm-check-updates",
  "playwright",
  "@playwright/test",
  "wrangler",
  "vercel",
  "netlify-cli",
  "turbo",
  "nx",
  "prisma",
  "drizzle-kit",
  "shadcn",
  "shadcn-ui",
  "@anthropic-ai/claude-code",
  "@openai/codex",
  "@google/gemini-cli",
  "@modelcontextprotocol/inspector",
  "pnpm",
  "yarn",
  "npm",
  "corepack",
  "rimraf",
  "concurrently",
  "cross-env",
  "tailwindcss",
  "@tailwindcss/cli",
  "esbuild",
  "tsup",
  "rollup",
  "webpack",
  "webpack-cli",
  "storybook",
  "lerna",
  "changeset",
  "@changesets/cli",
  "semantic-release",
  "husky",
  "lint-staged",
  "degit",
  "giget",
  "skills",
  "lurecheck",
]);

/**
 * Ubiquitous Python tools and libraries skipped in hook mode (`skipCommon: true`) to avoid adding latency.
 * Exact PEP 503 normalized names only: typosquats of these are still checked.
 */
export const COMMON_PYPI = new Set([
  "pytest",
  "ruff",
  "black",
  "mypy",
  "flake8",
  "pylint",
  "isort",
  "pyright",
  "basedpyright",
  "bandit",
  "pre-commit",
  "tox",
  "nox",
  "coverage",
  "pip",
  "setuptools",
  "wheel",
  "build",
  "twine",
  "virtualenv",
  "pipenv",
  "poetry",
  "pdm",
  "hatch",
  "flit",
  "uv",
  "pipx",
  "ipython",
  "jupyter",
  "jupyterlab",
  "notebook",
  "httpie",
  "cookiecutter",
  "mkdocs",
  "sphinx",
  "ansible",
  "awscli",
  "alembic",
  "uvicorn",
  "gunicorn",
  "celery",
  "flask",
  "django",
  "fastapi",
  "requests",
  "httpx",
  "numpy",
  "pandas",
  "scipy",
  "pydantic",
  "rich",
  "click",
  "typer",
  "pyyaml",
  "cryptography",
  "boto3",
  "sqlalchemy",
  "psycopg2",
  "psycopg2-binary",
  "redis",
]);

const INSTALL_VERBS = new Set([
  "git",
  "gh",
  "curl",
  "wget",
  "iwr",
  "irm",
  "invoke-webrequest",
  "invoke-restmethod",
  "pip",
  "pipx",
  "uv",
  "uvx",
  "npx",
  "npm",
  "pnpm",
  "pnpx",
  "yarn",
  "bun",
  "bunx",
  "deno",
  "go",
  "cargo",
  "claude",
  "codex",
  "gemini",
  "brew",
  "degit",
  "giget",
  "aria2c",
  "powershell",
  "pwsh",
]);

const WRAPPERS = new Set([
  "sudo",
  "env",
  "time",
  "nohup",
  "command",
  "exec",
  "nice",
  "doas",
  "timeout",
  "stdbuf",
  "caffeinate",
]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "powershell", "pwsh", "cmd"]);
const SHELL_VALUE_FLAGS = new Set(["-o", "+o", "-O", "+O", "--rcfile", "--init-file"]);
/** PowerShell options that take a value, in the abbreviations it accepts (`-ep`, `-exec`, `-w`, `-WindowStyle`…). */
const PS_VALUE_FLAG =
  /^-(?:ex[a-z]*|ep|w[a-z]*|o[a-z]*|inp[a-z]*|if|config[a-z]*|cus[a-z]*|settings[a-z]*|psc[a-z]*|v[a-z]*)$/i;

const WRAPPER_VALUE_FLAGS: Record<string, Set<string>> = {
  sudo: new Set(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-T", "-U"]),
  env: new Set(["-u", "-C", "-S", "--unset", "--chdir", "--split-string"]),
  nice: new Set(["-n", "--adjustment"]),
  doas: new Set(["-u", "-C"]),
  timeout: new Set(["-k", "-s", "--kill-after", "--signal"]),
  stdbuf: new Set(["-i", "-o", "-e"]),
};

const RUNNER_VALUE_FLAGS = new Set([
  "--registry",
  "--cache",
  "--prefix",
  "--userconfig",
  "--globalconfig",
  "--workspace",
  "-w",
  "-C",
  "--cwd",
  "--dir",
  "--config",
  "--node-options",
  "--shell",
  "--location",
  "--filter",
  "-F",
  "--loglevel",
  "-L",
  "--tag",
  "--fetch-retries",
  "--fetch-retry-factor",
  "--fetch-retry-mintimeout",
  "--fetch-retry-maxtimeout",
  "--fetch-timeout",
  "--cafile",
  "--proxy",
  "--https-proxy",
  "--noproxy",
  "--store-dir",
  "--modules-dir",
  "--virtual-store-dir",
  "--reporter",
  "--omit",
  "--include",
  "--os",
  "--cpu",
  "--libc",
  "--env-file",
]);

const RUNNER_BOOLEAN_FLAGS = new Set([
  "-y",
  "--yes",
  "--no",
  "-n",
  "-q",
  "--quiet",
  "-s",
  "--silent",
  "-d",
  "--verbose",
  "--dd",
  "--ddd",
  "--silly",
  "--timing",
  "-g",
  "--global",
  "-D",
  "--save-dev",
  "-S",
  "--save",
  "-P",
  "--save-prod",
  "-O",
  "--save-optional",
  "-E",
  "--save-exact",
  "-B",
  "--save-bundle",
  "--save-peer",
  "--no-save",
  "-f",
  "--force",
  "--no-install",
  "--prefer-offline",
  "--prefer-online",
  "--offline",
  "--online",
  "--ignore-scripts",
  "--audit",
  "--fund",
  "--dry-run",
  "--json",
  "--parseable",
  "-l",
  "--long",
  "-a",
  "--all",
  "--workspaces",
  "--ws",
  "--include-workspace-root",
  "--legacy-peer-deps",
  "--strict-peer-deps",
  "--frozen-lockfile",
  "--shamefully-hoist",
  "--production",
  "--prod",
  "--dev",
  "--exact",
  "--tilde",
  "--prefer-frozen-lockfile",
  "--bun",
  "--color",
]);

const RUNNER_SHORT_BOOLEAN_RE = /^-[yqsgDSPOEBfladn]+$/;

function isKnownBooleanFlag(arg: string, booleanFlags?: Set<string>): boolean {
  if (!booleanFlags) return false;
  if (booleanFlags.has(arg)) return true;
  if (booleanFlags === RUNNER_BOOLEAN_FLAGS) {
    return arg.startsWith("--no-") || RUNNER_SHORT_BOOLEAN_RE.test(arg);
  }
  return false;
}

const SKILLS_VALUE_FLAGS = new Set([
  "-a",
  "--agent",
  "-s",
  "--skill",
  "-d",
  "--dir",
  "--directory",
  "-o",
  "--output",
  "--path",
  "--target",
  "--ref",
  "--branch",
  "--tag",
  "--registry",
  "--config",
  "--cwd",
  "--scope",
  "--provider",
]);

const DEGIT_VALUE_FLAGS = new Set(["-m", "--mode", "--dir", "--cwd", "--registry", "--auth", "--subdir", "--provider"]);

const words = (s: string): Set<string> => new Set(s.trim().split(/\s+/));
const phrases = (group: string, subs: string): string[] => [...words(subs)].map((w) => `${group} ${w}`);

/**
 * Subcommands that never fetch or install code, so a GitHub URL in their arguments is only text.
 * Deliberately a deny-list: anything not named here is still checked, so a new or rare way to
 * install something costs one extra lookup instead of a missed lure.
 */
const NPM_NON_FETCH = words(
  "test t tst run run-script start stop restart publish unpublish info view show list ls ll la why explain outdated version whoami login logout config search docs repo bugs help",
);
const NON_FETCH_SUBCOMMANDS: Record<string, Set<string>> = {
  git: words(
    "commit log push status diff show tag branch grep blame annotate notes stash rebase merge cherry-pick revert reset add rm mv describe shortlog rev-parse rev-list reflog bisect switch checkout restore clean gc help version format-patch request-pull send-email cat-file ls-files ls-tree",
  ),
  gh: new Set([
    ...words(
      "issue api search browse auth label status project secret variable alias config completion help workflow cache ruleset org ssh-key gpg-key",
    ),
    ...phrases("pr", "create comment edit view list review close merge diff ready reopen status checks lock unlock"),
    ...phrases("repo", "view list edit delete archive unarchive rename set-default"),
    ...phrases("release", "create view list edit delete upload delete-asset"),
    ...phrases("run", "view list watch rerun cancel delete"),
  ]),
  npm: NPM_NON_FETCH,
  pnpm: NPM_NON_FETCH,
  yarn: NPM_NON_FETCH,
  bun: NPM_NON_FETCH,
  pip: words("list show freeze check config search index cache inspect hash debug help uninstall"),
  pipx: words("list uninstall environment help"),
  uv: new Set([...words("tree version cache help self"), ...phrases("pip", "list show freeze check tree uninstall")]),
  go: words("test vet fmt doc list version env clean help"),
  cargo: words("test publish build run check clippy doc fmt bench login search info tree update clean version help"),
  brew: words("info search list ls home desc uninstall remove rm untap log cat doctor config deps uses outdated help"),
  deno: words("fmt lint doc info task help"),
};

/** Flags before the subcommand that take a separate value (npm-style runners fall back to RUNNER_VALUE_FLAGS). */
const GLOBAL_VALUE_FLAGS: Record<string, Set<string>> = {
  git: words("-C -c --git-dir --work-tree --namespace --super-prefix --config-env --attr-source"),
  gh: words("-R --repo --hostname"),
  go: words("-C"),
  cargo: words("-C --config --color --manifest-path"),
};

/** Global and subcommand value-taking flags for `gh` clone/fork/install/download commands. */
const GH_VALUE_FLAGS = words(
  "-R --repo --hostname -u --upstream-remote-name --remote-name --org --fork-name --pin -D --dir -O --output -p --pattern -A --archive -n --name -b --branch",
);

/** AI CLIs take a free-text prompt; only these subcommands install something. */
const AGENT_CLIS = new Set(["claude", "codex", "gemini"]);
const AGENT_INSTALL_SUBCOMMANDS = words("mcp plugin plugins extension extensions skill skills marketplace");

/** Download-tool flags whose value is request data, never something that is fetched. */
const CURL_DATA_FLAGS = words(
  "-d --data --data-raw --data-ascii --data-binary --data-urlencode --json --url-query -H --header --proxy-header -F --form --form-string -b --cookie -A --user-agent -e --referer -w --write-out",
);
/** Every short curl option that takes a value; the first one in a cluster (`-sSLd`, `-ofile`) claims the rest. */
const CURL_SHORT_VALUE = words("A b c C d D e E F h H K m o P Q r t T u U w x X y Y z");
const WGET_DATA_FLAGS = words("--header -U --user-agent --referer --post-data --body-data");
const PS_WEB_DATA_FLAGS = words("-body -headers -useragent -form");
const DATA_FLAGS: Record<string, Set<string>> = {
  curl: CURL_DATA_FLAGS,
  wget: WGET_DATA_FLAGS,
  aria2c: WGET_DATA_FLAGS,
  iwr: PS_WEB_DATA_FLAGS,
  irm: PS_WEB_DATA_FLAGS,
  "invoke-webrequest": PS_WEB_DATA_FLAGS,
  "invoke-restmethod": PS_WEB_DATA_FLAGS,
};

/** `python3.12`, `pythonw`, `pypy3` and the Windows `py` launcher. */
const PYTHON = /^(?:python|pypy|py)[\d.]*[tw]?$/;
/** Installers that also run as `python -m <module>`. */
const PYTHON_INSTALL_MODULES = new Set(["pip", "pipx", "uv"]);

/** .NET `WebClient` calls that fetch their first argument; `(` ends a segment, so the URL opens the next one. */
const WEBCLIENT_DOWNLOAD = /\.(?:download(?:string|data|file)|openread)(?:(?:task)?async)?$/i;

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
      while (i + 1 < command.length && (command[i + 1] === ">" || command[i + 1] === "<" || command[i + 1] === "&"))
        i++;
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

/** The command a path runs: `/usr/bin/git` is `git`, `npx.cmd` is `npx`, and `pip3.12` or `pip-3.12` is `pip`. */
function basename(p: string): string {
  const name = (p.split(/[\\/]/).pop() ?? p).toLowerCase().replace(/\.(?:exe|cmd|bat)$/, "");
  return /^pip-?\d[\d.]*$/.test(name) ? "pip" : name;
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
  return githubShortRefFromString(spec) !== null;
}

/** Turns a package spec (npx / npm install argument) into a target. */
function packageTarget(spec: string, out: Target[], opts: { skipCommon: boolean }): void {
  if (!spec || spec.startsWith("-") || isLocalPath(spec)) return;
  const shortRef = githubShortRefFromString(spec);
  if (shortRef) {
    out.push({ kind: "github", ref: shortRef, raw: spec });
    return;
  }
  const ref = githubRefFromString(spec);
  if (ref) {
    out.push({ kind: "github", ref, raw: spec });
    return;
  }
  const name = stripVersion(spec).toLowerCase();
  if (!/^(@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*$/.test(name)) return;
  if (
    opts.skipCommon &&
    (COMMON_NPM.has(name) || name.startsWith("@modelcontextprotocol/server-") || name.startsWith("@types/"))
  )
    return;
  out.push({ kind: "npm", name, raw: spec });
}

const PIP_VALUE_FLAGS = words(
  "-r --requirement -c --constraint -e --editable -t --target -i --index-url --extra-index-url -f --find-links " +
    "--prefix --root --src --platform --python-version --implementation --abi --cache-dir --log --proxy --retries " +
    "--timeout --exists-action --trusted-host --cert --client-cert -C --config-settings --config-setting " +
    "--global-option --install-option --build-option --report -p --python --python-platform --overrides --exclude-newer " +
    "--directory --project --config-file --index --default-index --keyring-provider --link-mode --resolution " +
    "--prerelease --index-strategy --exclude --group --only-group --no-binary --only-binary --upgrade-strategy " +
    "--progress-bar --root-user-action --env-file",
);

const UV_TOOL_VALUE_FLAGS = words(
  "-p --python --python-platform -i --index-url --extra-index-url --default-index --index -f --find-links " +
    "--cache-dir --config-file --directory --project -c --constraints --overrides --exclude-newer --resolution " +
    "--prerelease --index-strategy --keyring-provider --link-mode --with-requirements --with-editable " +
    "-C --config-setting --env-file --bin-dir --tool-dir",
);

const PIPX_VALUE_FLAGS = words("--python -i --index-url --pip-args --suffix");

/** Extracts a PEP 503 normalized PyPI package name from a PEP 508 / uvx spec, or null for paths/URLs. */
function parsePypiSpec(spec: string): string | null {
  const trimmed = spec.trim();
  if (!trimmed || trimmed.startsWith("-") || isLocalPath(trimmed)) return null;
  if (/:\/\//.test(trimmed) || /^git\+/i.test(trimmed)) return null;
  if (/\.(whl|zip|egg|tar\.gz|tar\.bz2|tgz)$/i.test(trimmed) || /[\\/]/.test(trimmed)) return null;
  const head = trimmed
    .split(";")[0]!
    .trim()
    .replace(/\[[^\]]*\]$/, "")
    .replace(/(?:\[[^\]]*\])?\s*(?:===?|!=|~=|<=?|>=?|@).*$/, "")
    .trim();
  if (!PYPI_NAME_RE.test(head)) return null;
  return normalizePypiName(head);
}

/** Turns a Python package spec (uvx / pip / pipx argument) into a target. */
function pypiTarget(spec: string, out: Target[], opts: { skipCommon: boolean }): void {
  if (!spec || spec.startsWith("-") || isLocalPath(spec)) return;
  const ref = githubRefFromString(spec);
  if (ref) {
    out.push({ kind: "github", ref, raw: spec });
    return;
  }
  const name = parsePypiSpec(spec);
  if (!name) return;
  if (opts.skipCommon && COMMON_PYPI.has(name)) return;
  out.push({ kind: "pypi", name, raw: spec });
}

function splitWithSpecs(val: string): string[] {
  // Split comma-separated `--with a,b` without breaking version ranges like `pkg>=1.0,<2.0`.
  return val
    .split(/,(?![<>=!~])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function extractUvTool(args: string[], out: Target[], opts: { skipCommon: boolean }): void {
  let hasFrom = false;
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--from") {
      hasFrom = true;
      if (args[i + 1]) pypiTarget(args[++i]!, out, opts);
    } else if (a.startsWith("--from=")) {
      hasFrom = true;
      pypiTarget(a.slice(7), out, opts);
    } else if (a === "--with") {
      if (args[i + 1]) {
        for (const s of splitWithSpecs(args[++i]!)) pypiTarget(s, out, opts);
      }
    } else if (a.startsWith("--with=")) {
      for (const s of splitWithSpecs(a.slice(7))) pypiTarget(s, out, opts);
    } else if (a === "<<<" || UV_TOOL_VALUE_FLAGS.has(a)) {
      i++;
    } else if (a === "--") {
      i++;
      break;
    } else if (!a.startsWith("-")) {
      break;
    }
  }
  if (!hasFrom && args[i]) pypiTarget(args[i]!, out, opts);
}

function extractPipInstall(args: string[], out: Target[], opts: { skipCommon: boolean }): void {
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (afterDoubleDash) {
      pypiTarget(a, out, opts);
      continue;
    }
    if (a === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (a === "<<<" || PIP_VALUE_FLAGS.has(a)) {
      i++;
      continue;
    }
    if (!a.startsWith("-")) pypiTarget(a, out, opts);
  }
}

function extractPipx(subcmd: "run" | "install", args: string[], out: Target[], opts: { skipCommon: boolean }): void {
  let hasSpec = false;
  let editable = false;
  const names: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (subcmd === "run" && a === "--spec") {
      hasSpec = true;
      if (args[i + 1]) pypiTarget(args[++i]!, out, opts);
    } else if (subcmd === "run" && a.startsWith("--spec=")) {
      hasSpec = true;
      pypiTarget(a.slice(7), out, opts);
    } else if (subcmd === "install" && a === "--preinstall") {
      if (args[i + 1]) pypiTarget(args[++i]!, out, opts);
    } else if (subcmd === "install" && (a === "-e" || a === "--editable")) {
      editable = true;
    } else if (a === "<<<" || PIPX_VALUE_FLAGS.has(a)) {
      i++;
    } else if (!a.startsWith("-")) {
      names.push(a);
      if (subcmd === "run") break; // The rest belongs to the tool.
    }
  }
  if (!hasSpec && !editable) for (const name of names) pypiTarget(name, out, opts);
}

/** npx/bunx/pnpm dlx: returns candidate [package, ...rest args] entries plus explicit `-p`/`--package` specs. */
function runnerPackage(args: string[]): { candidates: { pkg: string; rest: string[] }[]; explicit: string[] } {
  const explicit: string[] = [];
  const candidates: { pkg: string; rest: string[] }[] = [];
  let prevUnknownFlag = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-p" || a === "--package") {
      if (args[i + 1]) explicit.push(args[++i]!);
      prevUnknownFlag = false;
    } else if (a.startsWith("--package=")) {
      explicit.push(a.slice(10));
      prevUnknownFlag = false;
    } else if (a.startsWith("-p=")) {
      explicit.push(a.slice(3));
      prevUnknownFlag = false;
    } else if (a.startsWith("-p") && a.length > 2) {
      explicit.push(a.slice(2));
      prevUnknownFlag = false;
    } else if (a === "<<<" || RUNNER_VALUE_FLAGS.has(a)) {
      i++;
      prevUnknownFlag = false;
    } else if (a === "--") {
      if (args[i + 1]) candidates.push({ pkg: args[i + 1]!, rest: args.slice(i + 2) });
      break;
    } else if (a.startsWith("-")) {
      prevUnknownFlag = !a.includes("=") && !isKnownBooleanFlag(a, RUNNER_BOOLEAN_FLAGS);
    } else {
      candidates.push({ pkg: a, rest: args.slice(i + 1) });
      if (!prevUnknownFlag) break;
      // The previous flag was unrecognized and had no `=`, so `a` might be its value; keep scanning.
      prevUnknownFlag = false;
    }
  }
  return { candidates, explicit };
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

function findPositionalCandidates(
  args: string[],
  valueFlags: Set<string> = RUNNER_VALUE_FLAGS,
  booleanFlags?: Set<string>,
): { value: string; index: number }[] {
  const candidates: { value: string; index: number }[] = [];
  let prevUnknownFlag = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") {
      if (args[i + 1]) candidates.push({ value: args[i + 1]!, index: i + 1 });
      break;
    }
    if (a === "<<<" || valueFlags.has(a)) {
      i++;
      prevUnknownFlag = false;
      continue;
    }
    if (a.startsWith("-")) {
      prevUnknownFlag = !a.includes("=") && !isKnownBooleanFlag(a, booleanFlags);
      continue;
    }
    candidates.push({ value: a, index: i });
    if (!prevUnknownFlag) break;
    prevUnknownFlag = false;
  }
  return candidates;
}

function findFirstPositional(
  args: string[],
  valueFlags: Set<string> = RUNNER_VALUE_FLAGS,
  expected?: Set<string>,
  booleanFlags?: Set<string>,
): { value: string; index: number } | null {
  const candidates = findPositionalCandidates(args, valueFlags, booleanFlags);
  if (!expected) return candidates[0] ?? null;
  return candidates.find((c) => expected.has(c.value)) ?? null;
}

/** False only when the subcommand is known not to fetch or install anything. */
function mayFetch(verb: string, args: string[]): boolean {
  if (AGENT_CLIS.has(verb)) return args.some((a) => AGENT_INSTALL_SUBCOMMANDS.has(a));
  const nonFetch = NON_FETCH_SUBCOMMANDS[verb];
  if (!nonFetch) return true;
  const valueFlags = GLOBAL_VALUE_FLAGS[verb] ?? RUNNER_VALUE_FLAGS;
  let path = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (valueFlags.has(a)) {
      i++;
    } else if (a.startsWith("-")) {
      // `npm --loglevel info install <url>`: the next word may be this flag's value, so do not trust it.
      if (!a.includes("=")) return true;
    } else if (!(verb === "cargo" && a.startsWith("+"))) {
      if (nonFetch.has(path ? `${path} ${a}` : a)) return false;
      if (path) return true;
      path = a;
    }
  }
  return true;
}

/** Whether a flag carries request data: in the next argument, in this one, or not at all. */
function dataFlagValue(verb: string, arg: string): "next" | "inline" | null {
  const flags = DATA_FLAGS[verb];
  if (!flags || !arg.startsWith("-")) return null;
  const name = flags === PS_WEB_DATA_FLAGS ? arg.toLowerCase() : arg;
  if (flags.has(name)) return "next";
  const cut = name.search(/[=:]/);
  if (cut > 0 && flags.has(name.slice(0, cut))) return "inline";
  if (verb === "curl" && /^-[A-Za-z]{2}/.test(arg)) {
    const at = [...arg].findIndex((c, i) => i > 0 && CURL_SHORT_VALUE.has(c));
    if (at > 0 && flags.has(`-${arg[at]}`)) return at === arg.length - 1 ? "next" : "inline";
  }
  return null;
}

/** Any GitHub URL handed to an install/download command, except inside request data. */
function pushGithubUrls(verb: string, args: string[], out: Target[]): void {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const data = a === "<<<" && DATA_FLAGS[verb] ? "next" : dataFlagValue(verb, a);
    if (data === "next") i++;
    if (data) continue;
    const ref = githubRefFromString(a);
    if (ref) out.push({ kind: "github", ref, raw: a });
  }
}

/** `python [options] -m <module> [args]` as `[module, ...args]`; null when Python runs a script, `-c` code or a REPL. */
function pythonModule(args: string[]): string[] | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--check-hash-based-pycs") {
      i++;
      continue;
    }
    if (!a.startsWith("-") || a === "-" || a === "--") return null;
    // Long options, and the `py` launcher's version selectors (`-3.12`, `-V:3.12`).
    if (/^-(?:-|\d|V:)/.test(a)) continue;
    // Short options cluster (`-Im pip`); the first one that takes a value claims the rest.
    const at = a.search(/[cmWX]/);
    if (at === -1) continue;
    const inline = a.slice(at + 1);
    if (a[at] === "c") return null;
    if (a[at] === "m") return inline ? [inline, ...args.slice(i + 1)] : args.slice(i + 1);
    if (!inline) i++;
  }
  return null;
}

function analyzeScript(script: string, out: Target[], opts: { skipCommon: boolean }, depth = 0): void {
  const segments = tokenize(script);
  segments.forEach((seg, i) => {
    analyzeSegment(seg, out, opts, depth);
    if (!WEBCLIENT_DOWNLOAD.test(seg[seg.length - 1]!)) return;
    const url = segments[i + 1]?.[0];
    const ref = url ? githubRefFromString(url) : null;
    if (ref) out.push({ kind: "github", ref, raw: url! });
  });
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
    if (script) analyzeScript(script, out, opts, depth + 1);
    return;
  }

  // `cmd /c npx …`, the usual way to start an MCP server on Windows (`//c` in Git Bash).
  if (verb === "cmd" && depth < 3) {
    const at = args.findIndex((a) => /^\/{1,2}[ck]$/i.test(a));
    if (at !== -1 && args[at + 1]) analyzeScript(args.slice(at + 1).join(" "), out, opts, depth + 1);
    return;
  }

  // Shell sub-commands: `sh -c "..."`, `bash -lc "..."`, `pwsh -Command "..."`, `bash <<< "..."` (and Codex argv arrays).
  if (SHELLS.has(verb) && depth < 3) {
    const isPs = verb === "powershell" || verb === "pwsh";
    let psValueFlag = false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (a === "<<<") {
        if (args[i + 1]) analyzeScript(args[i + 1]!, out, opts, depth + 1);
        return;
      }
      if (a === "--") break;
      const isCmdFlag = isPs ? /^-(c|command)$/i.test(a) : /^-[a-z]*c[a-z]*$/i.test(a);
      if (isCmdFlag) {
        let next = i + 1;
        if (!isPs && args[next] === "--") next++;
        if (args[next]) {
          const script = isPs ? args.slice(next).join(" ") : args[next]!;
          analyzeScript(script, out, opts, depth + 1);
        }
        // `-ep bypass` / `-w hidden` one-liners are the usual lure form, so do not stop at known commands:
        // the check below also finds a GitHub URL held in a variable (`$u = '…'; iwr $u`).
        if (psValueFlag) break;
        return;
      }
      if (isPs && PS_VALUE_FLAG.test(a) && !args[i + 1]?.startsWith("-")) {
        psValueFlag = true;
        i++;
        continue;
      }
      if (!isPs && SHELL_VALUE_FLAGS.has(a)) {
        i++;
        continue;
      }
      if (!a.startsWith("-") && !(!isPs && a.startsWith("+"))) break;
    }
    const hsIdx = args.indexOf("<<<");
    if (hsIdx !== -1 && args[hsIdx + 1]) {
      analyzeScript(args[hsIdx + 1]!, out, opts, depth + 1);
      return;
    }
  }

  // `python -m pip install …` is `pip install …`.
  if (PYTHON.test(verb)) {
    const module = pythonModule(args);
    if (module && PYTHON_INSTALL_MODULES.has(module[0]!)) analyzeSegment(module, out, opts, depth);
    return;
  }

  if (!INSTALL_VERBS.has(verb)) return;

  if (!mayFetch(verb, args)) return;
  pushGithubUrls(verb, args, out);

  const sub = positionalArgs(args);

  if (verb === "gh") {
    const ghSub = positionalArgs(args, GH_VALUE_FLAGS);
    const specs: (string | undefined)[] = [];
    if (ghSub[0] === "repo" && (ghSub[1] === "clone" || ghSub[1] === "fork")) specs.push(...ghSub.slice(2));
    if (/^ext(ensions?)?$/.test(ghSub[0] ?? "") && ghSub[1] === "install") specs.push(...ghSub.slice(2));
    if (["release download", "run download", "pr checkout"].includes(`${ghSub[0]} ${ghSub[1]}`)) {
      args.forEach((a, i) => {
        if (a === "-R" || a === "--repo") specs.push(args[i + 1]);
        else if (/^(-R|--repo)=/.test(a)) specs.push(a.slice(a.indexOf("=") + 1));
      });
    }
    for (const spec of specs) {
      const tg = spec ? parseTarget(spec) : null;
      if (tg?.kind === "github") out.push(tg);
    }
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
    const degitPos = positionalArgs(args, DEGIT_VALUE_FLAGS);
    if (degitPos[0]) packageTarget(degitPos[0], out, { skipCommon: false });
    for (const p of degitPos.slice(1)) {
      if (isExplicitGithubSpec(p) || githubRefFromString(p)) packageTarget(p, out, { skipCommon: false });
    }
  }

  if (verb === "deno" && (sub[0] === "run" || sub[0] === "install" || sub[0] === "add")) {
    for (const a of args) {
      if (/^npm:/i.test(a)) packageTarget(a.slice(4), out, opts);
    }
  }

  if (verb === "uvx") {
    extractUvTool(args, out, opts);
    return;
  }

  if (verb === "uv") {
    const first = findFirstPositional(args, UV_TOOL_VALUE_FLAGS);
    if (first?.value === "tool") {
      const rest = args.slice(first.index + 1);
      const second = findFirstPositional(rest, UV_TOOL_VALUE_FLAGS);
      if (second?.value === "run" || second?.value === "install") {
        extractUvTool(rest.slice(second.index + 1), out, opts);
      }
      return;
    }
    if (first?.value === "pip") {
      const rest = args.slice(first.index + 1);
      const second = findFirstPositional(rest, PIP_VALUE_FLAGS);
      if (second?.value === "install" && !opts.skipCommon) {
        extractPipInstall(rest.slice(second.index + 1), out, opts);
      }
      return;
    }
  }

  // Like `npm install <pkg>`, a plain `pip install` adds project dependencies: a package scanner's job, and far too
  // frequent to look up on every hook call. Hook mode checks PyPI packages that are run or installed as tools.
  if (verb === "pip") {
    const first = findFirstPositional(args, PIP_VALUE_FLAGS);
    if (first?.value === "install" && !opts.skipCommon) {
      extractPipInstall(args.slice(first.index + 1), out, opts);
      return;
    }
  }

  if (verb === "pipx") {
    const first = findFirstPositional(args, PIPX_VALUE_FLAGS);
    if (first?.value === "run" || first?.value === "install") {
      extractPipx(first.value, args.slice(first.index + 1), out, opts);
      return;
    }
  }

  const runnerSub =
    verb === "pnpm" || verb === "yarn"
      ? findFirstPositional(args, RUNNER_VALUE_FLAGS, new Set(["dlx"]), RUNNER_BOOLEAN_FLAGS)
      : verb === "npm"
        ? findFirstPositional(args, RUNNER_VALUE_FLAGS, new Set(["exec", "x"]), RUNNER_BOOLEAN_FLAGS)
        : verb === "bun"
          ? findFirstPositional(args, RUNNER_VALUE_FLAGS, new Set(["x"]), RUNNER_BOOLEAN_FLAGS)
          : null;
  const runner =
    verb === "npx" || verb === "bunx" || verb === "pnpx" ? args : runnerSub ? args.slice(runnerSub.index + 1) : null;
  if (runner) {
    const { candidates, explicit } = runnerPackage(runner);
    for (const e of explicit) packageTarget(e, out, opts);
    for (const { pkg, rest } of candidates) {
      const name = stripVersion(pkg).toLowerCase();
      if (name === "skills" || name === "add-skill") {
        const skillsPos = positionalArgs(rest, SKILLS_VALUE_FLAGS);
        const addIdx = skillsPos.indexOf("add");
        if (addIdx !== -1) {
          for (const target of skillsPos.slice(addIdx + 1)) {
            packageTarget(target, out, { skipCommon: false });
          }
        }
      } else if (name === "degit" || name === "giget") {
        const degitPos = positionalArgs(rest, DEGIT_VALUE_FLAGS);
        if (degitPos[0]) packageTarget(degitPos[0], out, { skipCommon: false });
        for (const p of degitPos.slice(1)) {
          if (isExplicitGithubSpec(p) || githubRefFromString(p)) packageTarget(p, out, { skipCommon: false });
        }
      }
      if (!explicit.length) packageTarget(pkg, out, opts);
    }
    return;
  }

  const installSubs = new Set(["install", "i", "add", "a", "isntall", "global"]);
  const installSub =
    verb === "npm" || verb === "pnpm" || verb === "yarn" || verb === "bun"
      ? findFirstPositional(args, RUNNER_VALUE_FLAGS, installSubs, RUNNER_BOOLEAN_FLAGS)
      : null;
  if (installSub) {
    const ddIdx = args.indexOf("--");
    const flagArgs = ddIdx === -1 ? args : args.slice(0, ddIdx);
    const locIdx = flagArgs.indexOf("--location");
    const global =
      installSub.value === "global" ||
      flagArgs.some((a) => /^-[A-Za-z]*g[A-Za-z]*$/.test(a)) ||
      flagArgs.includes("--global") ||
      flagArgs.includes("--location=global") ||
      (locIdx !== -1 && flagArgs[locIdx + 1] === "global");
    const afterSub = args.slice(installSub.index + 1);
    let pkgs: string[];
    if (installSub.value === "global") {
      const globalAction = findFirstPositional(afterSub, RUNNER_VALUE_FLAGS, new Set(["add"]), RUNNER_BOOLEAN_FLAGS);
      pkgs = globalAction ? positionalArgs(afterSub.slice(globalAction.index + 1)) : positionalArgs(afterSub).slice(1);
    } else {
      pkgs = positionalArgs(afterSub);
    }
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
          (a, idx) =>
            idx >= start && (INSTALL_VERBS.has(basename(a)) || WRAPPERS.has(basename(a)) || SHELLS.has(basename(a))),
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
            const cmdArgs = Array.isArray(parsed.args)
              ? parsed.args.filter((x): x is string => typeof x === "string")
              : [];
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

export interface ExtractResult {
  targets: Target[];
  truncated: boolean;
  totalCount: number;
  uncheckedTargets: Target[];
}

function dedupeTargetsDetailed(out: Target[], limit: number): ExtractResult {
  const seen = new Set<string>();
  const unique: Target[] = [];
  for (const t of out) {
    const key = t.kind === "github" ? `gh:${refKey(t.ref)}` : `${t.kind}:${t.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(t);
  }
  const cap = Math.max(0, limit);
  const targets = unique.slice(0, cap);
  const uncheckedTargets = unique.slice(cap);
  return {
    targets,
    truncated: uncheckedTargets.length > 0,
    totalCount: unique.length,
    uncheckedTargets,
  };
}

/** Finds every GitHub repository or npm package a shell command would fetch or install, plus truncation metadata. */
export function extractTargetsDetailed(command: string, opts: ExtractOptions = {}): ExtractResult {
  const out: Target[] = [];
  analyzeScript(command, out, { skipCommon: opts.skipCommon ?? false });
  return dedupeTargetsDetailed(out, opts.limit ?? 5);
}

/** Same as `extractTargetsDetailed`, for already-tokenized argv arrays (e.g. Codex `["bash", "-lc", "..."]`). */
export function extractTargetsFromArgvDetailed(argv: string[], opts: ExtractOptions = {}): ExtractResult {
  const out: Target[] = [];
  analyzeSegment(argv, out, { skipCommon: opts.skipCommon ?? false });
  return dedupeTargetsDetailed(out, opts.limit ?? 5);
}

/** Finds every GitHub repository, npm package or PyPI package a shell command would fetch or install. */
export function extractTargets(command: string, opts: ExtractOptions = {}): Target[] {
  return extractTargetsDetailed(command, opts).targets;
}

/** Same as `extractTargets`, for already-tokenized argv arrays (e.g. Codex `["bash", "-lc", "..."]`). */
export function extractTargetsFromArgv(argv: string[], opts: ExtractOptions = {}): Target[] {
  return extractTargetsFromArgvDetailed(argv, opts).targets;
}

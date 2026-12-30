import {
  githubRefFromString,
  githubRefsFromString,
  githubShortRefFromString,
  normalizePypiName,
  PYPI_NAME_RE,
  parseTarget,
  refFromMatch,
  refKey,
} from "./target.js";
import type { RepoRef, Target } from "./types.js";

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
  "poetry",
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
  env: new Set(["-u", "-C", "--unset", "--chdir"]),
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

function isKnownBooleanFlag(arg: string, booleanFlags?: ReadonlySet<string>): boolean {
  if (!booleanFlags) return false;
  if (booleanFlags.has(arg) || arg.startsWith("--no-")) return true;
  return booleanFlags === RUNNER_BOOLEAN_FLAGS && RUNNER_SHORT_BOOLEAN_RE.test(arg);
}

const words = (s: string): Set<string> => new Set(s.trim().split(/\s+/));
const phrases = (group: string, subs: string): string[] => [...words(subs)].map((w) => `${group} ${w}`);

interface RunnerToolDescriptor {
  /** Flags for this tool that consume the next argument as a value. */
  valueFlags: ReadonlySet<string>;
  /** Flags for this tool that take no value. After any other flag, the next argument may be its value or the target. */
  booleanFlags: ReadonlySet<string>;
  /** Optional required subcommand before the target positional argument (e.g. `add` for `skills`). */
  subcommands?: ReadonlySet<string>;
}

const SKILLS_VALUE_FLAGS = words(
  "-s --skill --skills -a --agent --agents -t --target -d --dir --directory --cwd -o --output " +
    "-b --branch --ref --tag --path --subpath --registry --source -c --config --scope --provider",
);
const DEGIT_VALUE_FLAGS = words("-m --mode --dir --cwd --registry --auth --subdir --provider");
const GIGET_VALUE_FLAGS = words("--dir --cwd --registry --auth --provider --subdir");
const SKILLS_BOOLEAN_FLAGS = words("-y --yes -g --global -l --list --all --copy --full-depth");
const DEGIT_BOOLEAN_FLAGS = words("-c --cache -f --force -v --verbose");
const GIGET_BOOLEAN_FLAGS = words(
  "--force --force-clean --offline --prefer-offline --install --shell --verbose --silent",
);

/** Declarative rules for runner-invoked (and direct) repository/skill fetchers. */
const RUNNER_TOOL_DESCRIPTORS: Record<string, RunnerToolDescriptor> = {
  skills: { valueFlags: SKILLS_VALUE_FLAGS, booleanFlags: SKILLS_BOOLEAN_FLAGS, subcommands: words("add") },
  "add-skill": { valueFlags: SKILLS_VALUE_FLAGS, booleanFlags: SKILLS_BOOLEAN_FLAGS, subcommands: words("add") },
  degit: { valueFlags: DEGIT_VALUE_FLAGS, booleanFlags: DEGIT_BOOLEAN_FLAGS },
  giget: { valueFlags: GIGET_VALUE_FLAGS, booleanFlags: GIGET_BOOLEAN_FLAGS },
};

interface PackageManagerDescriptor {
  runnerSubcommands: ReadonlySet<string>;
  runnerPreValueFlags: ReadonlySet<string>;
  allowPreShortPackageFlag: boolean;
  installSubcommands: ReadonlySet<string>;
  createSubcommands: ReadonlySet<string>;
  createValueFlags: ReadonlySet<string>;
}

const PM_INSTALL_SUBS = words("install i add a isntall global");
const RUNNER_PRE_SUBCOMMAND_VALUE_FLAGS = new Set([...RUNNER_VALUE_FLAGS, "--package"]);
const RUNNER_PRE_SUBCOMMAND_SHORT_VALUE_FLAGS = new Set([...RUNNER_PRE_SUBCOMMAND_VALUE_FLAGS, "-p"]);
const NPM_CREATE_VALUE_FLAGS = new Set([
  ...RUNNER_VALUE_FLAGS,
  ...words(
    "--scope --init-author-name --init-author-email --init-author-url --init-license --init-module --init-type " +
      "--init-version",
  ),
]);

/**
 * Declarative subcommand descriptors for JavaScript package managers. Only npm treats `init <name>` as `create <name>`:
 * the argument of `bun init` or `yarn init` is a folder.
 */
const PACKAGE_MANAGER_DESCRIPTORS: Record<string, PackageManagerDescriptor> = {
  npm: {
    runnerSubcommands: words("exec x"),
    // Bare `-p` is npm's boolean `--parseable` flag, so only `--package` consumes the next token before `exec`/`x`.
    runnerPreValueFlags: RUNNER_PRE_SUBCOMMAND_VALUE_FLAGS,
    allowPreShortPackageFlag: false,
    installSubcommands: PM_INSTALL_SUBS,
    createSubcommands: words("create init innit"),
    createValueFlags: NPM_CREATE_VALUE_FLAGS,
  },
  pnpm: {
    runnerSubcommands: words("dlx"),
    runnerPreValueFlags: RUNNER_PRE_SUBCOMMAND_SHORT_VALUE_FLAGS,
    allowPreShortPackageFlag: true,
    installSubcommands: PM_INSTALL_SUBS,
    createSubcommands: words("create"),
    createValueFlags: RUNNER_VALUE_FLAGS,
  },
  yarn: {
    runnerSubcommands: words("dlx"),
    runnerPreValueFlags: RUNNER_PRE_SUBCOMMAND_SHORT_VALUE_FLAGS,
    allowPreShortPackageFlag: true,
    installSubcommands: PM_INSTALL_SUBS,
    createSubcommands: words("create"),
    createValueFlags: RUNNER_VALUE_FLAGS,
  },
  bun: {
    runnerSubcommands: words("x"),
    runnerPreValueFlags: RUNNER_PRE_SUBCOMMAND_SHORT_VALUE_FLAGS,
    allowPreShortPackageFlag: true,
    installSubcommands: PM_INSTALL_SUBS,
    createSubcommands: words("create"),
    createValueFlags: RUNNER_VALUE_FLAGS,
  },
};

interface GhSubcommandRule {
  match: (sub0: string | undefined, sub1: string | undefined) => boolean;
  valueFlags: ReadonlySet<string>;
  extract: "positional" | "repo-flag";
}

const GH_GLOBAL_VALUE_FLAGS = words("-R --repo --hostname");
const GH_REPO_VALUE_FLAGS = new Set([
  ...GH_GLOBAL_VALUE_FLAGS,
  ...words("-u --upstream-remote-name --remote-name --org --fork-name"),
]);
const GH_BOOLEAN_FLAGS = words("--clone --remote --default-branch-only --force");
const GH_EXT_VALUE_FLAGS = new Set([...GH_GLOBAL_VALUE_FLAGS, "--pin"]);
const GH_DOWNLOAD_VALUE_FLAGS = new Set([
  ...GH_GLOBAL_VALUE_FLAGS,
  ...words("-D --dir -O --output -p --pattern -A --archive -n --name -b --branch"),
]);

/** Declarative subcommand rules for the GitHub CLI (`gh`). */
const GH_SUBCOMMAND_RULES: readonly GhSubcommandRule[] = [
  {
    match: (sub0, sub1) => sub0 === "repo" && (sub1 === "clone" || sub1 === "fork"),
    valueFlags: GH_REPO_VALUE_FLAGS,
    extract: "positional",
  },
  {
    match: (sub0, sub1) => /^ext(ensions?)?$/.test(sub0 ?? "") && sub1 === "install",
    valueFlags: GH_EXT_VALUE_FLAGS,
    extract: "positional",
  },
  {
    match: (sub0, sub1) =>
      (sub0 === "release" && sub1 === "download") ||
      (sub0 === "run" && sub1 === "download") ||
      (sub0 === "pr" && sub1 === "checkout"),
    valueFlags: GH_DOWNLOAD_VALUE_FLAGS,
    extract: "repo-flag",
  },
];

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
  // Not `run`: like `uv run`, it starts any command, such as `poetry run pip install git+https://…`.
  poetry: words("show check about version config env export search remove publish build shell cache debug help list"),
  uv: new Set([...words("tree version cache help self"), ...phrases("pip", "list show freeze check tree uninstall")]),
  go: words("test vet fmt doc list version env clean help"),
  cargo: words("test publish build run check clippy doc fmt bench login search info tree update clean version help"),
  brew: words("info search list ls home desc uninstall remove rm untap log cat doctor config deps uses outdated help"),
  deno: words("fmt lint doc info task help"),
};

/** Flags before the subcommand that take a separate value (npm-style runners fall back to RUNNER_VALUE_FLAGS). */
const GLOBAL_VALUE_FLAGS: Record<string, Set<string>> = {
  git: words("-C -c --git-dir --work-tree --namespace --super-prefix --config-env --attr-source"),
  gh: GH_GLOBAL_VALUE_FLAGS,
  go: words("-C"),
  cargo: words("-C --config --color --manifest-path"),
  poetry: words("-C --directory -P --project"),
};

/** Known boolean flags before the subcommand that never take a separate value. */
const GLOBAL_BOOLEAN_FLAGS: Record<string, Set<string>> = {
  git: words(
    "--no-pager -p --paginate --bare --no-replace-objects --literal-pathspecs --glob-pathspecs --noglob-pathspecs --icase-pathspecs --no-optional-locks",
  ),
};

/** AI CLIs take a free-text prompt; only these subcommands install something. */
const AGENT_CLIS = new Set(["claude", "codex", "gemini"]);
const AGENT_INSTALL_SUBCOMMANDS = words("mcp plugin plugins extension extensions skill skills marketplace");
const AGENT_NON_FETCH_ACTIONS = words("remove rm uninstall list ls show info get status");
const AGENT_VALUE_FLAGS = words("-s --scope -t --transport -e --env -H --header --ref");

/** Download-tool flags whose value is request data, never something that is fetched. */
const CURL_DATA_FLAGS = words(
  "-d --data --data-raw --data-ascii --data-binary --data-urlencode --json --url-query -H --header --proxy-header -F --form --form-string -b --cookie -A --user-agent -e --referer -w --write-out",
);
/** Every short curl option that takes a value; the first one in a cluster (`-sSLd`, `-ofile`) claims the rest. */
const CURL_SHORT_VALUE = words("A b c C d D e E F h H K m o P Q r t T u U w x X y Y z");
const WGET_SHORT_VALUE = words("a A B D e i I l o O P Q R t T U w W X");
const ARIA2C_SHORT_VALUE = words("d i j k l m M o O s t T u U x");
const STDIN_URL_FLAGS: Record<string, { long: string; short: string; shortValues: Set<string> }> = {
  curl: { long: "--config", short: "K", shortValues: CURL_SHORT_VALUE },
  wget: { long: "--input-file", short: "i", shortValues: WGET_SHORT_VALUE },
  aria2c: { long: "--input-file", short: "i", shortValues: ARIA2C_SHORT_VALUE },
};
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
const MAX_SUBST_DEPTH = 6;

/** A closed command substitution: its commands without here-document text, the same as written, and its last index. */
interface Substitution {
  commands: string;
  raw: string;
  end: number;
}

/** Scans the backtick substitution opened at `start`; null when it is never closed. */
function scanBacktick(command: string, start: number, inDoubleQuote: boolean): Substitution | null {
  let inner = "";
  for (let j = start + 1; j < command.length; j++) {
    const ch = command[j]!;
    if (ch === "`") return { commands: inner, raw: inner, end: j };
    if (ch === "\\" && j + 1 < command.length) {
      const next = command[++j]!;
      const escapes = next === "\\" || next === "$" || next === "`" || (inDoubleQuote && next === '"');
      inner += escapes ? next : ch + next;
    } else {
      inner += ch;
    }
  }
  return null;
}

const HEREDOC = /<<(-?)[ \t]*((?:'[^'\n]*'|"(?:\\[^\n]|[^"\\\n])*"|\\[^\n]|[^\s;|&()<>'"\\])+)/y;

interface HeredocSpec {
  delimiter: string;
  stripTabs: boolean;
  quoted: boolean;
  length: number;
}

/** Parses a `<<` / `<<-` here-document operator at `index`, recording whether any part of the delimiter was quoted. */
function parseHeredocOperator(input: string, index: number): HeredocSpec | null {
  HEREDOC.lastIndex = index;
  const m = HEREDOC.exec(input);
  if (!m) return null;
  const rawDelim = m[2]!;
  let delimiter = "";
  let quoted = false;
  for (let k = 0; k < rawDelim.length; k++) {
    const c = rawDelim[k]!;
    if (c === "'") {
      quoted = true;
      const close = rawDelim.indexOf("'", k + 1);
      delimiter += rawDelim.slice(k + 1, close);
      k = close;
    } else if (c === '"') {
      quoted = true;
      k++;
      while (k < rawDelim.length && rawDelim[k] !== '"') {
        if (rawDelim[k] === "\\" && k + 1 < rawDelim.length) {
          const next = rawDelim[++k]!;
          delimiter += next === '"' || next === "\\" || next === "$" || next === "`" ? next : `\\${next}`;
        } else {
          delimiter += rawDelim[k]!;
        }
        k++;
      }
    } else if (c === "\\") {
      quoted = true;
      if (k + 1 < rawDelim.length) delimiter += rawDelim[++k]!;
    } else {
      delimiter += c;
    }
  }
  if (!delimiter) return null;
  return { delimiter, stripTabs: m[1] === "-", quoted, length: m[0].length };
}

/**
 * Returns true only when a here-document header line is a single simple `cat` command with no pipes, command
 * separators, command substitutions, or non-heredoc redirections. Fails closed on any unrecognized syntax.
 */
function isInertCatHeredocHeader(header: string): boolean {
  const line = header.endsWith("\r") ? header.slice(0, -1) : header;
  const tokens: string[] = [];
  let tok = "";
  let inTok = false;
  let quote: "'" | '"' | null = null;
  const flush = () => {
    if (inTok) tokens.push(tok);
    tok = "";
    inTok = false;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote === "'") {
      if (c === "'") {
        quote = null;
      } else {
        tok += c;
      }
      continue;
    }
    if (quote === '"') {
      if (c === '"') {
        quote = null;
      } else if (c === "\\") {
        if (i + 1 >= line.length) return false;
        const next = line[++i]!;
        tok += next === '"' || next === "\\" || next === "$" || next === "`" ? next : `\\${next}`;
      } else if ((c === "$" && line[i + 1] === "(") || c === "`") {
        return false;
      } else {
        tok += c;
      }
      continue;
    }
    if (c === " " || c === "\t") {
      flush();
    } else if (c === "#" && !inTok) {
      break;
    } else if (c === "'" || c === '"') {
      quote = c;
      inTok = true;
    } else if (c === "\\") {
      if (i + 1 >= line.length) return false;
      tok += line[++i]!;
      inTok = true;
    } else if (c === "|" || c === ";" || c === "&" || c === "(" || c === ")" || c === "`" || c === ">") {
      return false;
    } else if (c === "$" && line[i + 1] === "(") {
      return false;
    } else if (c === "<") {
      if (inTok && /^\d+$/.test(tok)) {
        tok = "";
        inTok = false;
      } else {
        flush();
      }
      if (line[i + 1] !== "<" || line[i + 2] === "<") return false;
      const spec = parseHeredocOperator(line, i);
      if (!spec) return false;
      i += spec.length - 1;
    } else {
      tok += c;
      inTok = true;
    }
  }
  if (quote !== null) return false;
  flush();
  return tokens.length > 0 && basename(tokens[0]!) === "cat";
}

/** Extracts `$(...)` and backtick command substitutions from an unquoted here-document body. */
function extractHeredocSubstitutions(body: string, depth: number): string[] {
  if (depth >= MAX_SUBST_DEPTH) return [];
  const extracted: string[] = [];
  let unclosedDollar = false;
  let unclosedBacktick = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch === "\\" && i + 1 < body.length) {
      i++;
      continue;
    }
    if (!unclosedDollar && ch === "$" && body[i + 1] === "(") {
      const sub = scanDollarParen(body, i, depth + 1);
      if (sub) {
        if (sub.commands.trim()) extracted.push(sub.commands);
        i = sub.end;
      } else {
        unclosedDollar = true;
      }
    } else if (!unclosedBacktick && ch === "`") {
      const sub = scanBacktick(body, i, false);
      if (sub) {
        if (sub.commands.trim()) extracted.push(sub.commands);
        i = sub.end;
      } else {
        unclosedBacktick = true;
      }
    }
  }
  return extracted;
}

/** Reserved words that introduce a command in command position (so `case` after them still opens a `case` block). */
const CASE_CMD_PREFIX = new Set(["if", "then", "else", "elif", "while", "until", "do", "!", "{", "time"]);

interface CaseFrame {
  parenDepth: number;
  state: "word" | "in" | "pattern" | "body";
  patternStart: boolean;
}

/** Index of the line break before a here-document's closing delimiter line, or -1. `from` is the line break before its body. */
function heredocEnd(command: string, from: number, delimiter: string, stripTabs: boolean): number {
  for (let at = from; at !== -1; at = command.indexOf("\n", at + 1)) {
    const eol = command.indexOf("\n", at + 1);
    const line = command.slice(at + 1, eol === -1 ? command.length : eol).replace(/\r$/, "");
    if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) return at;
  }
  return -1;
}

/**
 * Scans the `$(...)` substitution opened at `start`, following quotes, escapes, comments, here-documents, POSIX `case`
 * patterns and nested substitutions; null when it is never closed. Here-document text is left out of `commands` only for
 * a simple `cat` command (such as `git commit -m "$(cat <<'EOF' ...)"`); unquoted `cat` bodies are still scanned for
 * `$(...)` and backtick substitutions, and all other commands/pipes fail closed so their bodies remain in `commands`.
 */
function scanDollarParen(command: string, start: number, depth: number): Substitution | null {
  let parenDepth = 1;
  let innerQuote: "'" | '"' | null = null;
  let commands = "";
  let copied = start + 2;
  let lineStart = start + 2;
  const heredocs: { delimiter: string; stripTabs: boolean; quoted: boolean }[] = [];
  const caseStack: CaseFrame[] = [];
  let cmdPos = true;
  let inWord = false;
  let wordPlain = true;
  let word = "";

  const topCaseAtDepth = (): CaseFrame | undefined => {
    const top = caseStack[caseStack.length - 1];
    return top && top.parenDepth === parenDepth ? top : undefined;
  };

  const finishWord = () => {
    if (!inWord) return;
    const w = wordPlain ? word : "";
    inWord = false;
    wordPlain = true;
    word = "";

    const top = topCaseAtDepth();
    if (top) {
      if (top.state === "word") {
        top.state = "in";
        cmdPos = false;
        return;
      }
      if (top.state === "in") {
        if (w === "in") {
          top.state = "pattern";
          top.patternStart = true;
        } else {
          caseStack.pop();
        }
        cmdPos = false;
        return;
      }
      if (top.state === "pattern") {
        if (top.patternStart && w === "esac") {
          caseStack.pop();
          cmdPos = false;
        } else {
          top.patternStart = false;
        }
        return;
      }
    }

    if (cmdPos) {
      if (w === "case") {
        caseStack.push({ parenDepth, state: "word", patternStart: false });
        cmdPos = false;
      } else if (w === "esac" && top?.state === "body") {
        caseStack.pop();
        cmdPos = false;
      } else {
        cmdPos = CASE_CMD_PREFIX.has(w);
      }
    }
  };

  for (let j = start + 2; j < command.length; j++) {
    const ch = command[j]!;
    if (innerQuote === "'") {
      if (ch === "'") innerQuote = null;
      continue;
    }
    if (ch === "\\") {
      if (!innerQuote) {
        const next = command[j + 1];
        if (next === "\n") {
          j++;
          continue;
        }
        if (next === "\r" && command[j + 2] === "\n") {
          j += 2;
          continue;
        }
        inWord = true;
        wordPlain = false;
      }
      j++;
      continue;
    }
    if (ch === "`") {
      const sub = scanBacktick(command, j, innerQuote !== null);
      if (!sub) return null;
      if (!innerQuote) {
        inWord = true;
        wordPlain = false;
      }
      j = sub.end;
      continue;
    }
    if (innerQuote) {
      if (ch === '"') {
        innerQuote = null;
      } else if (ch === "$" && command[j + 1] === "(" && depth < MAX_SUBST_DEPTH) {
        const sub = scanDollarParen(command, j, depth + 1);
        if (!sub) return null;
        j = sub.end;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      innerQuote = ch;
      inWord = true;
      wordPlain = false;
    } else if (ch === "$" && command[j + 1] === "(" && depth < MAX_SUBST_DEPTH) {
      const sub = scanDollarParen(command, j, depth + 1);
      if (!sub) return null;
      commands += command.slice(copied, j + 2) + sub.commands;
      copied = sub.end;
      // Look inside the substitution only: searching back from its end would read the whole command again each time.
      const lastNl = sub.raw.lastIndexOf("\n");
      if (lastNl !== -1) lineStart = j + 2 + lastNl + 1;
      j = sub.end;
      inWord = true;
      wordPlain = false;
    } else if (ch === "#" && !inWord) {
      const eol = command.indexOf("\n", j);
      if (eol === -1) return null;
      j = eol - 1;
    } else if (ch === " " || ch === "\t" || ch === "\r") {
      finishWord();
    } else if (ch === "<" && command[j + 1] === "<") {
      finishWord();
      if (command[j + 2] === "<") {
        j += 2;
        continue;
      }
      const spec = parseHeredocOperator(command, j);
      if (spec) heredocs.push({ delimiter: spec.delimiter, stripTabs: spec.stripTabs, quoted: spec.quoted });
      j += spec ? spec.length - 1 : 1;
    } else if (ch === "<" || ch === ">") {
      finishWord();
      const next = command[j + 1];
      if ((ch === ">" && (next === "&" || next === "|")) || (ch === "<" && next === "&")) {
        j++;
      }
    } else if (ch === "\n") {
      finishWord();
      const isData = heredocs.length > 0 && isInertCatHeredocHeader(command.slice(lineStart, j));
      const extractedSubsts: string[] = [];
      for (const { delimiter, stripTabs, quoted } of heredocs.splice(0)) {
        const docBodyStart = j + 1;
        const end = heredocEnd(command, j, delimiter, stripTabs);
        if (end === -1) return null;
        if (isData && !quoted && end > docBodyStart) {
          extractedSubsts.push(...extractHeredocSubstitutions(command.slice(docBodyStart, end), depth));
        }
        const eol = command.indexOf("\n", end + 1);
        if (eol === -1) return null;
        j = eol;
      }
      if (isData) {
        commands += command.slice(copied, lineStart);
        if (extractedSubsts.length > 0) commands += `\n${extractedSubsts.join("\n")}`;
        copied = j;
      }
      lineStart = j + 1;
      const top = topCaseAtDepth();
      if (!top || top.state === "body") cmdPos = true;
    } else if (ch === ";") {
      finishWord();
      const top = topCaseAtDepth();
      const next = command[j + 1];
      if (top?.state === "body" && (next === ";" || next === "&")) {
        if (next === ";" && command[j + 2] === "&") j += 2;
        else j++;
        top.state = "pattern";
        top.patternStart = true;
        cmdPos = false;
      } else {
        if (top && (top.state === "word" || top.state === "in")) caseStack.pop();
        if (top?.state !== "pattern") cmdPos = true;
      }
    } else if (ch === "|" || ch === "&") {
      finishWord();
      const top = topCaseAtDepth();
      if (top?.state === "pattern") {
        top.patternStart = false;
      } else {
        if (top && (top.state === "word" || top.state === "in")) caseStack.pop();
        cmdPos = true;
      }
    } else if (ch === "(") {
      finishWord();
      const top = topCaseAtDepth();
      if (top?.state === "pattern" && top.patternStart) {
        top.patternStart = false;
      } else {
        parenDepth++;
        if (top?.state !== "pattern") cmdPos = true;
      }
    } else if (ch === ")") {
      finishWord();
      const top = topCaseAtDepth();
      if (top?.state === "pattern") {
        top.state = "body";
        cmdPos = true;
      } else if (--parenDepth === 0) {
        return { commands: commands + command.slice(copied, j), raw: command.slice(start + 2, j), end: j };
      } else {
        cmdPos = false;
      }
    } else {
      inWord = true;
      if (wordPlain) {
        if (word.length < 6) word += ch;
        else wordPlain = false;
      }
    }
  }
  return null;
}

/** Splits a shell command line into simple commands, each as a token list. Good enough for hook use. */
export function tokenize(command: string): string[][] {
  return tokenizeInternal(command, 0);
}

function tokenizeInternal(command: string, depth: number): string[][] {
  const segments: string[][] = [];
  let pendingSegments: string[][] = [];
  let cur: string[] = [];
  const pendingHeredocs: { segment: string[]; delimiter: string; stripTabs: boolean; quoted: boolean }[] = [];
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
    if (pendingSegments.length) {
      segments.push(...pendingSegments);
      pendingSegments = [];
    }
  };
  /** Consumes all here-document bodies queued on the line ending at `newlineIndex`, returning the new scan index. */
  const consumePendingHeredocs = (newlineIndex: number): number => {
    let at = newlineIndex;
    for (const { segment, delimiter, stripTabs, quoted } of pendingHeredocs.splice(0)) {
      if (at >= command.length) break;
      const bodyStart = at + 1;
      const end = heredocEnd(command, at, delimiter, stripTabs);
      let rawBody: string;
      if (end === -1) {
        rawBody = command.slice(bodyStart);
        at = command.length;
      } else {
        rawBody = end > bodyStart ? command.slice(bodyStart, end) : "";
        const eol = command.indexOf("\n", end + 1);
        at = eol === -1 ? command.length : eol;
      }
      const body = stripTabs ? rawBody.replace(/^\t+/gm, "") : rawBody;
      if (segment.length > 0) {
        segment.push("<<<", body);
      }
      const { tokens: unwrapped } = stripWrappers(segment, { depthExceeded: false }, 0);
      const verb = unwrapped[0] ? basename(unwrapped[0]) : "";
      if (DATA_FLAGS[verb]) {
        if (!quoted && body && depth < MAX_SUBST_DEPTH) {
          for (const sub of extractHeredocSubstitutions(body, depth)) {
            segments.push(...tokenizeInternal(sub, depth + 1));
          }
        }
      } else if (!SHELLS.has(verb)) {
        if (body.trim() && depth < MAX_SUBST_DEPTH) {
          segments.push(...tokenizeInternal(body, depth + 1));
        }
      }
    }
    return at;
  };
  // Once one is never closed, neither is any later one: do not scan to the end again for each.
  let unclosed = false;
  /** Queues the commands of the substitution opened at `at` and returns its last index, or null when there is none. */
  const substitution = (at: number, inDoubleQuote: boolean): number | null => {
    const isBacktick = command[at] === "`";
    if (unclosed || depth >= MAX_SUBST_DEPTH || !(isBacktick || (command[at] === "$" && command[at + 1] === "("))) {
      return null;
    }
    const sub = isBacktick ? scanBacktick(command, at, inDoubleQuote) : scanDollarParen(command, at, depth);
    if (!sub) {
      unclosed = true;
      return null;
    }
    const script = inDoubleQuote ? sub.commands : sub.raw;
    if (script.trim()) pendingSegments.push(...tokenizeInternal(script, depth + 1));
    return sub.end;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === quote) {
        quote = null;
      } else if (c === "\\" && quote === '"' && i + 1 < command.length) {
        tok += command[++i];
      } else {
        // The text stays in the token as well, so `sh -c "$(curl ...)"` is still read as a script.
        const end = quote === '"' ? substitution(i, true) : null;
        tok += end === null ? c : command.slice(i, end + 1);
        i = end ?? i;
      }
      continue;
    }
    if (c === "#" && !inTok) {
      while (i < command.length && command[i] !== "\n") i++;
      endSegment();
      if (i < command.length && command[i] === "\n" && pendingHeredocs.length > 0) {
        i = consumePendingHeredocs(i);
      }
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
      if (c === "\n" && pendingHeredocs.length > 0) {
        i = consumePendingHeredocs(i);
      }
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
        const spec = parseHeredocOperator(command, i);
        if (spec) {
          pendingHeredocs.push({
            segment: cur,
            delimiter: spec.delimiter,
            stripTabs: spec.stripTabs,
            quoted: spec.quoted,
          });
          i += spec.length - 1;
        } else {
          i++;
        }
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
          if (nc === rq) {
            rq = null;
          } else if (nc === "\\" && rq === '"' && i + 1 < command.length) {
            i++;
          } else if (rq === '"') {
            i = substitution(i, true) ?? i;
          }
        } else if (nc === "'" || nc === '"') {
          rq = nc;
          i++;
        } else if (nc === "\\") {
          i++;
          if (i + 1 < command.length) i++;
        } else if (nc === "$" || nc === "`") {
          const end = substitution(i + 1, false);
          if (end === null && nc === "`") break;
          i = end ?? i + 1;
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

function unwrapAliasTarget(spec: string): string | null {
  const at = spec.startsWith("@") ? spec.indexOf("@", 1) : spec.indexOf("@");
  if (at <= 0 || at === spec.length - 1) return null;
  return spec.slice(at + 1);
}

function githubRefFromPackageSpec(spec: string): RepoRef | null {
  const direct = githubShortRefFromString(spec) ?? githubRefFromString(spec);
  if (direct) return direct;
  const aliasTarget = unwrapAliasTarget(spec);
  if (!aliasTarget) return null;
  return githubShortRefFromString(aliasTarget) ?? githubRefFromString(aliasTarget);
}

function isLocalPath(s: string): boolean {
  return /^(\.{1,2}(\/|$)|\/|~|[A-Za-z]:\\|file:)/.test(s) || /\.(tgz|tar\.gz)$/.test(s);
}

function isExplicitGithubSpec(spec: string): boolean {
  if (!spec || spec.startsWith("-") || isLocalPath(spec)) return false;
  return githubRefFromPackageSpec(spec) !== null;
}

/** Turns a package spec (npx / npm install argument) into a target. */
function packageTarget(spec: string, out: Target[], opts: { skipCommon: boolean }): void {
  if (!spec || spec.startsWith("-") || isLocalPath(spec)) return;
  const ref = githubRefFromPackageSpec(spec);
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

/**
 * Normalizes a `create` / `init` scaffolding argument (`foo` -> `create-foo`, `@scope` -> `@scope/create`,
 * `@scope/foo` -> `@scope/create-foo`) while passing GitHub specs directly.
 */
function createPackageTarget(spec: string, out: Target[], opts: { skipCommon: boolean }): void {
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
  const stripped = stripVersion(spec).toLowerCase();
  let normalized: string;
  if (stripped.startsWith("@")) {
    const slash = stripped.indexOf("/");
    if (slash === -1) {
      normalized = `${stripped}/create`;
    } else {
      const scope = stripped.slice(0, slash);
      const pkg = stripped.slice(slash + 1);
      if (!pkg) return;
      normalized = pkg === "create" || pkg.startsWith("create-") ? `${scope}/${pkg}` : `${scope}/create-${pkg}`;
    }
  } else {
    normalized = stripped.startsWith("create-") ? stripped : `create-${stripped}`;
  }
  if (!/^(@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*$/.test(normalized)) return;
  if (
    opts.skipCommon &&
    (COMMON_NPM.has(normalized) ||
      normalized.startsWith("@modelcontextprotocol/server-") ||
      normalized.startsWith("@types/"))
  ) {
    return;
  }
  out.push({ kind: "npm", name: normalized, raw: spec });
}

/**
 * Extracts the target of a runner tool (`skills`, `add-skill`, `degit`, `giget`) using its declarative descriptor.
 * What follows the target is a local folder (`degit owner/repo packages/app`), so it is not read as a second target.
 */
function extractRunnerToolTarget(toolName: string, args: string[], out: Target[]): void {
  const desc = RUNNER_TOOL_DESCRIPTORS[toolName];
  if (!desc) return;
  let rest = args;
  if (desc.subcommands) {
    const sub = findFirstPositional(args, desc.valueFlags, desc.subcommands, desc.booleanFlags);
    if (!sub) return;
    rest = args.slice(sub.index + 1);
  }
  for (const { value } of findPositionalCandidates(rest, desc.valueFlags, desc.booleanFlags)) {
    packageTarget(value, out, { skipCommon: false });
  }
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

const UV_RUN_VALUE_FLAGS = new Set([
  ...UV_TOOL_VALUE_FLAGS,
  ...words(
    "--extra --no-extra --group --no-group --only-group --package --no-editable-package -P --upgrade-package " +
      "--refresh-package --reinstall-package --no-build-package --no-binary-package --python-preference --color " +
      "--allow-insecure-host",
  ),
]);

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

function consumeUvWith(args: string[], i: number, out: Target[], opts: { skipCommon: boolean }): number | null {
  const a = args[i]!;
  let spec: string | null = null;
  let next = i;
  if (a === "--with" || a === "-w" || a === "--with-executables-from") {
    if (args[i + 1]) spec = args[++next]!;
    else return i;
  } else if (a.startsWith("--with=")) {
    spec = a.slice(7);
  } else if (a.startsWith("--with-executables-from=")) {
    spec = a.slice("--with-executables-from=".length);
  } else if (a.startsWith("-w=")) {
    spec = a.slice(3);
  } else if (a.startsWith("-w") && a.length > 2) {
    spec = a.slice(2);
  } else {
    return null;
  }
  if (spec) {
    for (const s of splitWithSpecs(spec)) pypiTarget(s, out, opts);
  }
  return next;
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
    } else {
      const consumed = consumeUvWith(args, i, out, opts);
      if (consumed !== null) {
        i = consumed;
      } else if (a === "<<<" || UV_TOOL_VALUE_FLAGS.has(a)) {
        i++;
      } else if (a === "--") {
        i++;
        break;
      } else if (!a.startsWith("-")) {
        break;
      }
    }
  }
  if (!hasFrom && args[i]) pypiTarget(args[i]!, out, opts);
}

function extractUvRun(args: string[], out: Target[], opts: { skipCommon: boolean }): void {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const consumed = consumeUvWith(args, i, out, opts);
    if (consumed !== null) {
      i = consumed;
    } else if (a === "<<<" || UV_RUN_VALUE_FLAGS.has(a)) {
      i++;
    } else if (a === "--" || !a.startsWith("-")) {
      break;
    }
  }
}

function extractPipInstall(args: string[], out: Target[], opts: { skipCommon: boolean }): void {
  for (const a of positionalArgs(args, PIP_VALUE_FLAGS)) {
    pypiTarget(a, out, opts);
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
    } else if (subcmd === "install" && a.startsWith("--preinstall=")) {
      const val = a.slice("--preinstall=".length);
      if (val) pypiTarget(val, out, opts);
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

/** Explicit `--package` / `-p` flags placed before a package-manager runner subcommand (`exec`, `x`, `dlx`). */
function preSubcommandPackages(args: string[], valueFlags: ReadonlySet<string>, allowShortValue: boolean): string[] {
  const explicit: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") break;
    if (a === "--package" || (allowShortValue && a === "-p")) {
      if (args[i + 1]) explicit.push(args[++i]!);
    } else if (a.startsWith("--package=")) {
      const val = a.slice(10);
      if (val) explicit.push(val);
    } else if (a.startsWith("-p=")) {
      const val = a.slice(3);
      if (val) explicit.push(val);
    } else if (a.startsWith("-p") && a.length > 2) {
      explicit.push(a.slice(2));
    } else if (a === "<<<" || valueFlags.has(a)) {
      i++;
    }
  }
  return explicit;
}

/** npx/bunx/pnpm dlx: returns candidate packages with their position, plus explicit `-p`/`--package` specs. */
function runnerPackage(args: string[]): { candidates: { pkg: string; index: number }[]; explicit: string[] } {
  const explicit: string[] = [];
  const candidates: { pkg: string; index: number }[] = [];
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
      if (args[i + 1]) candidates.push({ pkg: args[i + 1]!, index: i + 1 });
      break;
    } else if (a.startsWith("-")) {
      prevUnknownFlag = !a.includes("=") && !isKnownBooleanFlag(a, RUNNER_BOOLEAN_FLAGS);
    } else {
      candidates.push({ pkg: a, index: i });
      if (!prevUnknownFlag) break;
      // The previous flag was unrecognized and had no `=`, so `a` might be its value; keep scanning.
      prevUnknownFlag = false;
    }
  }
  return { candidates, explicit };
}

/** Splits an `env -S` / `env --split-string` payload into argv tokens. */
function splitEnvString(input: string): string[] {
  const tokens: string[] = [];
  let tok = "";
  let inTok = false;
  let quote: "'" | '"' | null = null;
  const push = () => {
    if (inTok) tokens.push(tok);
    tok = "";
    inTok = false;
  };
  for (let i = 0; i < input.length; i++) {
    const c = input[i]!;
    if (quote === "'") {
      if (c === "'") {
        quote = null;
      } else if (c === "\\" && i + 1 < input.length && (input[i + 1] === "'" || input[i + 1] === "\\")) {
        tok += input[++i];
      } else {
        tok += c;
      }
      continue;
    }
    if (quote === '"') {
      if (c === '"') {
        quote = null;
      } else if (c === "\\" && i + 1 < input.length) {
        const next = input[++i]!;
        if (next === "_") tok += " ";
        else if (next === "t") tok += "\t";
        else if (next === "n") tok += "\n";
        else if (next === "r") tok += "\r";
        else if (next === "f") tok += "\f";
        else if (next === "v") tok += "\v";
        else if (next === "c") break;
        else tok += next;
      } else {
        tok += c;
      }
      continue;
    }
    if (c === "#" && !inTok) break;
    if (c === "'" || c === '"') {
      quote = c;
      inTok = true;
    } else if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f" || c === "\v") {
      push();
    } else if (c === "\\" && i + 1 < input.length) {
      const next = input[++i]!;
      if (next === "_") {
        push();
      } else if (next === "c") {
        break;
      } else if (next === "t") {
        tok += "\t";
        inTok = true;
      } else if (next === "n") {
        tok += "\n";
        inTok = true;
      } else if (next === "r") {
        tok += "\r";
        inTok = true;
      } else if (next === "f") {
        tok += "\f";
        inTok = true;
      } else if (next === "v") {
        tok += "\v";
        inTok = true;
      } else {
        tok += next;
        inTok = true;
      }
    } else {
      tok += c;
      inTok = true;
    }
  }
  push();
  return tokens;
}

function stripWrappers(tokens: string[], state: AnalyzeState, depth: number): { tokens: string[]; depth: number } {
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
      if (w === "env") {
        let splitStr: string | null = null;
        if (f === "--split-string") {
          splitStr = i < tokens.length ? tokens[i++]! : "";
        } else if (f.startsWith("--split-string=")) {
          splitStr = f.slice("--split-string=".length);
        } else if (f.startsWith("--")) {
          if (valFlags?.has(f) && i < tokens.length) i++;
        } else if (f.length > 1) {
          for (let j = 1; j < f.length; j++) {
            const ch = f[j]!;
            if (ch === "S") {
              const inline = f.slice(j + 1);
              splitStr = inline || (i < tokens.length ? tokens[i++]! : "");
              break;
            }
            if (ch === "u" || ch === "C") {
              if (j === f.length - 1 && i < tokens.length) i++;
              break;
            }
          }
        }
        if (splitStr !== null) {
          if (depth >= 3) {
            state.depthExceeded = true;
            return { tokens: [], depth };
          }
          const expanded = splitEnvString(splitStr);
          return stripWrappers(["env", ...expanded, ...tokens.slice(i)], state, depth + 1);
        }
        continue;
      }
      if (valFlags?.has(f) && i < tokens.length) i++;
    }
    // `timeout` takes a positional duration argument before the wrapped command.
    if (w === "timeout" && i < tokens.length && /^\d+(\.\d+)?[smhd]?$/i.test(tokens[i]!)) i++;
  }
  return { tokens: tokens.slice(i), depth };
}

function scanPositionals(
  args: string[],
  valueFlags: ReadonlySet<string> = RUNNER_VALUE_FLAGS,
): { value: string; index: number }[] {
  const out: { value: string; index: number }[] = [];
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (afterDoubleDash) {
      out.push({ value: a, index: i });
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
    if (!a.startsWith("-")) out.push({ value: a, index: i });
  }
  return out;
}

function findPositionalCandidates(
  args: string[],
  valueFlags: ReadonlySet<string> = RUNNER_VALUE_FLAGS,
  booleanFlags?: ReadonlySet<string>,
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

function positionalArgs(args: string[], valueFlags: ReadonlySet<string> = RUNNER_VALUE_FLAGS): string[] {
  return scanPositionals(args, valueFlags).map((p) => p.value);
}

function findFirstPositional(
  args: string[],
  valueFlags: ReadonlySet<string> = RUNNER_VALUE_FLAGS,
  expected?: ReadonlySet<string>,
  booleanFlags?: ReadonlySet<string>,
): { value: string; index: number } | null {
  const candidates = findPositionalCandidates(args, valueFlags, booleanFlags);
  if (!expected) return candidates[0] ?? null;
  return candidates.find((c) => expected.has(c.value)) ?? null;
}

/** False only when the subcommand is known not to fetch or install anything. */
function mayFetch(verb: string, args: string[]): boolean {
  if (AGENT_CLIS.has(verb)) {
    const dd = args.indexOf("--");
    const head = dd === -1 ? args : args.slice(0, dd);
    const idx = head.findIndex((a) => AGENT_INSTALL_SUBCOMMANDS.has(a));
    if (idx === -1) return false;
    for (let i = idx + 1; i < head.length; i++) {
      const a = head[i]!;
      if (AGENT_VALUE_FLAGS.has(a)) {
        i++;
      } else if (a.startsWith("-")) {
        if (!a.includes("=")) return true;
      } else if (!AGENT_INSTALL_SUBCOMMANDS.has(a)) {
        return !AGENT_NON_FETCH_ACTIONS.has(a);
      }
    }
    return true;
  }
  const nonFetch = NON_FETCH_SUBCOMMANDS[verb];
  if (!nonFetch) return true;
  const valueFlags = GLOBAL_VALUE_FLAGS[verb] ?? RUNNER_VALUE_FLAGS;
  const booleanFlags = GLOBAL_BOOLEAN_FLAGS[verb];
  let path = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (valueFlags.has(a)) {
      i++;
    } else if (booleanFlags?.has(a)) {
      // Known boolean pre-subcommand flag; does not consume the next argument.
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

function isStdinPath(val: string | undefined): boolean {
  return val === "-" || val === "/dev/stdin";
}

/** Whether `args` tells `curl`, `wget`, or `aria2c` to read URLs or config from stdin. */
function readsUrlsFromStdin(verb: string, args: string[]): boolean {
  const spec = STDIN_URL_FLAGS[verb];
  if (!spec) return false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") break;
    if (a === "<<<") {
      i++;
      continue;
    }
    if (a === spec.long) {
      if (isStdinPath(args[i + 1])) return true;
      i++;
      continue;
    }
    if (a.startsWith(`${spec.long}=`)) {
      if (isStdinPath(a.slice(spec.long.length + 1))) return true;
      continue;
    }
    const data = dataFlagValue(verb, a);
    if (data === "next") i++;
    if (data) continue;
    if (a.startsWith("-") && !a.startsWith("--") && a.length >= 2) {
      const at = [...a].findIndex((c, idx) => idx > 0 && spec.shortValues.has(c));
      if (at > 0 && a[at] === spec.short) {
        const inline = a.slice(at + 1);
        if (inline ? isStdinPath(inline) : isStdinPath(args[i + 1])) return true;
        if (!inline) i++;
      }
    }
  }
  return false;
}

const MAX_CURL_GLOB_EXPANSIONS = 32;

/** Whether `args` disables `curl` URL globbing via `-g` or `--globoff` (without a subsequent `--no-globoff`). */
function isCurlGlobOff(args: string[]): boolean {
  let globoff = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") break;
    if (a === "<<<") {
      i++;
      continue;
    }
    if (a === "--globoff") {
      globoff = true;
      continue;
    }
    if (a === "--no-globoff") {
      globoff = false;
      continue;
    }
    const data = dataFlagValue("curl", a);
    if (data === "next") i++;
    if (data) continue;
    if (a.startsWith("-") && !a.startsWith("--") && a.length >= 2) {
      for (let j = 1; j < a.length; j++) {
        const c = a[j]!;
        if (c === "g") {
          globoff = true;
          continue;
        }
        if (CURL_SHORT_VALUE.has(c)) {
          if (j === a.length - 1) i++;
          break;
        }
      }
    }
  }
  return globoff;
}

/**
 * Expands bounded `curl` `{single}` and `{a,b}` brace-globbing expressions into candidate strings.
 * Caps expansion at `maxCombinations` and flags `exceeded` if the Cartesian product would exceed the cap.
 */
function expandCurlBraces(
  input: string,
  maxCombinations = MAX_CURL_GLOB_EXPANSIONS,
): { expanded: string[]; exceeded: boolean } {
  if (!input.includes("{") || !input.includes("}")) {
    return { expanded: [input], exceeded: false };
  }
  let results = [""];
  let exceeded = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (
      ch === "\\" &&
      i + 1 < input.length &&
      (input[i + 1] === "{" || input[i + 1] === "}" || input[i + 1] === "\\")
    ) {
      const lit = input[++i]!;
      for (let r = 0; r < results.length; r++) results[r] += lit;
      continue;
    }
    if (ch === "{") {
      const choices: string[] = [];
      let cur = "";
      let close = -1;
      for (let j = i + 1; j < input.length; j++) {
        const c = input[j]!;
        if (c === "\\" && j + 1 < input.length) {
          cur += input[++j]!;
        } else if (c === "{") {
          break;
        } else if (c === ",") {
          choices.push(cur);
          cur = "";
        } else if (c === "}") {
          choices.push(cur);
          close = j;
          break;
        } else {
          cur += c;
        }
      }
      if (close !== -1) {
        const next: string[] = [];
        for (const prefix of results) {
          for (const choice of choices) {
            if (next.length >= maxCombinations) {
              exceeded = true;
              break;
            }
            next.push(prefix + choice);
          }
          if (exceeded) break;
        }
        results = next;
        i = close;
        continue;
      }
    }
    for (let r = 0; r < results.length; r++) results[r] += ch;
  }
  return { expanded: results, exceeded };
}

/** Any GitHub URL handed to an install/download command, except inside request data. */
function pushGithubUrls(verb: string, args: string[], out: Target[], state: AnalyzeState): void {
  const stdinUrls = readsUrlsFromStdin(verb, args);
  const expandCurl = verb === "curl" && !isCurlGlobOff(args);
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "<<<") {
      const payload = args[++i];
      if (payload && (!DATA_FLAGS[verb] || stdinUrls)) {
        if (expandCurl && payload.includes("{") && payload.includes("}")) {
          for (const token of payload.split(/[\s"']+/)) {
            if (!token) continue;
            if (token.includes("{") && token.includes("}")) {
              const { expanded, exceeded } = expandCurlBraces(token);
              if (exceeded) state.depthExceeded = true;
              for (const candidate of expanded) {
                for (const ref of githubRefsFromString(candidate)) {
                  out.push({ kind: "github", ref, raw: `${ref.owner}/${ref.repo}` });
                }
              }
            } else {
              for (const ref of githubRefsFromString(token)) {
                out.push({ kind: "github", ref, raw: `${ref.owner}/${ref.repo}` });
              }
            }
          }
        } else {
          for (const ref of githubRefsFromString(payload)) {
            out.push({ kind: "github", ref, raw: `${ref.owner}/${ref.repo}` });
          }
        }
      }
      continue;
    }
    const data = dataFlagValue(verb, a);
    if (data === "next") i++;
    if (data) continue;
    if (expandCurl && a.includes("{") && a.includes("}")) {
      const { expanded, exceeded } = expandCurlBraces(a);
      if (exceeded) state.depthExceeded = true;
      for (const candidate of expanded) {
        const ref = githubRefFromString(candidate);
        if (ref) out.push({ kind: "github", ref, raw: candidate });
      }
    } else {
      const ref = githubRefFromString(a);
      if (ref) out.push({ kind: "github", ref, raw: a });
    }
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

interface AnalyzeState {
  depthExceeded: boolean;
}

function analyzeScript(
  script: string,
  out: Target[],
  opts: { skipCommon: boolean },
  state: AnalyzeState,
  depth = 0,
): void {
  const segments = tokenize(script);
  segments.forEach((seg, i) => {
    analyzeSegment(seg, out, opts, state, depth);
    if (!WEBCLIENT_DOWNLOAD.test(seg[seg.length - 1]!)) return;
    const url = segments[i + 1]?.[0];
    const ref = url ? githubRefFromString(url) : null;
    if (ref) out.push({ kind: "github", ref, raw: url! });
  });
}

function analyzeSegment(
  tokens: string[],
  out: Target[],
  opts: { skipCommon: boolean },
  state: AnalyzeState,
  depth = 0,
): void {
  const { tokens: t, depth: nextDepth } = stripWrappers(tokens, state, depth);
  if (!t.length) return;
  const verb = basename(t[0]!);
  const args = t.slice(1);

  // `eval` executes its non-option arguments as a shell script.
  if (verb === "eval") {
    const scriptArgs = args[0] === "--" ? args.slice(1) : args;
    const script = scriptArgs.join(" ").trim();
    if (script) {
      if (nextDepth < 3) analyzeScript(script, out, opts, state, nextDepth + 1);
      else state.depthExceeded = true;
    }
    return;
  }

  // `cmd /c npx …`, the usual way to start an MCP server on Windows (`//c` in Git Bash).
  if (verb === "cmd") {
    const at = args.findIndex((a) => /^\/{1,2}[ck]$/i.test(a));
    if (at !== -1 && args[at + 1]) {
      if (nextDepth < 3) analyzeScript(args.slice(at + 1).join(" "), out, opts, state, nextDepth + 1);
      else state.depthExceeded = true;
    }
    return;
  }

  // Shell sub-commands: `sh -c "..."`, `bash -lc "..."`, `pwsh -Command "..."`, `bash <<< "..."` (and Codex argv arrays).
  if (SHELLS.has(verb)) {
    const analyzeHerePayloads = (): boolean => {
      let found = false;
      for (let k = 0; k < args.length; k++) {
        if (args[k] === "<<<") {
          found = true;
          const payload = args[++k];
          if (payload) {
            if (nextDepth < 3) analyzeScript(payload, out, opts, state, nextDepth + 1);
            else state.depthExceeded = true;
          }
        }
      }
      return found;
    };
    if (verb === "powershell" || verb === "pwsh") {
      let psValueFlag = false;
      for (let i = 0; i < args.length; i++) {
        const a = args[i]!;
        if (a === "<<<") {
          analyzeHerePayloads();
          return;
        }
        if (a === "--") break;
        if (/^-(c|command)$/i.test(a)) {
          const next = i + 1;
          if (args[next]) {
            if (nextDepth < 3) {
              analyzeScript(args.slice(next).join(" "), out, opts, state, nextDepth + 1);
            } else {
              state.depthExceeded = true;
            }
          }
          // `-ep bypass` / `-w hidden` one-liners are the usual lure form, so do not stop at known commands:
          // the check below also finds a GitHub URL held in a variable (`$u = '…'; iwr $u`).
          // At the depth limit that check is the only one left for PowerShell.
          if (psValueFlag || nextDepth >= 3) break;
          return;
        }
        if (PS_VALUE_FLAG.test(a) && !args[i + 1]?.startsWith("-")) {
          psValueFlag = true;
          i++;
          continue;
        }
        if (!a.startsWith("-")) break;
      }
    } else {
      let hasCmdFlag = false;
      let cmdIndex = -1;
      for (let i = 0; i < args.length; i++) {
        const a = args[i]!;
        if (a === "<<<") {
          analyzeHerePayloads();
          return;
        }
        if (a === "--" || a === "-") {
          cmdIndex = i + 1;
          break;
        }
        if (!a.startsWith("-") && !a.startsWith("+")) {
          cmdIndex = i;
          break;
        }
        if (/^-[a-z]*c[a-z]*$/i.test(a)) {
          hasCmdFlag = true;
        }
        if (SHELL_VALUE_FLAGS.has(a) || /^[+-][a-z]*o$/i.test(a)) {
          i++;
        }
      }
      if (hasCmdFlag && cmdIndex !== -1 && args[cmdIndex]) {
        if (nextDepth < 3) analyzeScript(args[cmdIndex]!, out, opts, state, nextDepth + 1);
        else state.depthExceeded = true;
        return;
      }
    }
    if (analyzeHerePayloads()) return;
  }

  // `python -m pip install …` is `pip install …`.
  if (PYTHON.test(verb)) {
    const module = pythonModule(args);
    if (module && PYTHON_INSTALL_MODULES.has(module[0]!)) analyzeSegment(module, out, opts, state, nextDepth);
    return;
  }

  if (!INSTALL_VERBS.has(verb)) return;

  if (!mayFetch(verb, args)) return;
  pushGithubUrls(verb, args, out, state);

  const sub = positionalArgs(args);

  if (verb === "gh") {
    const ghSub = scanPositionals(args, GH_GLOBAL_VALUE_FLAGS);
    const specs: (string | undefined)[] = [];
    for (const rule of GH_SUBCOMMAND_RULES) {
      if (!rule.match(ghSub[0]?.value, ghSub[1]?.value)) continue;
      if (rule.extract === "positional") {
        // The next argument is the folder to clone into: `gh repo clone cli/cli work/cli`.
        const rest = args.slice(ghSub[1]!.index + 1);
        specs.push(...findPositionalCandidates(rest, rule.valueFlags, GH_BOOLEAN_FLAGS).map((c) => c.value));
      } else {
        args.forEach((a, i) => {
          if (a === "-R" || a === "--repo") specs.push(args[i + 1]);
          else if (/^(-R|--repo)=/.test(a)) specs.push(a.slice(a.indexOf("=") + 1));
        });
      }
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
    extractRunnerToolTarget(verb, args, out);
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
    if (first?.value === "run") {
      extractUvRun(args.slice(first.index + 1), out, opts);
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

  const pm = PACKAGE_MANAGER_DESCRIPTORS[verb];
  const runnerSub = pm
    ? findFirstPositional(args, pm.runnerPreValueFlags, pm.runnerSubcommands, RUNNER_BOOLEAN_FLAGS)
    : null;
  const runner =
    verb === "npx" || verb === "bunx" || verb === "pnpx" ? args : runnerSub ? args.slice(runnerSub.index + 1) : null;
  if (runner) {
    const preExplicit =
      pm && runnerSub
        ? preSubcommandPackages(args.slice(0, runnerSub.index), pm.runnerPreValueFlags, pm.allowPreShortPackageFlag)
        : [];
    const { candidates, explicit } = runnerPackage(runner);
    const allExplicit = [...preExplicit, ...explicit];
    for (const e of allExplicit) packageTarget(e, out, opts);
    // Reading a tool's arguments once is enough, and keeps a command padded with thousands of flags from holding the hook
    // until it times out: the first occurrence already sees everything after the later ones.
    const tools = new Set<string>();
    for (const { pkg, index } of candidates) {
      const name = stripVersion(pkg).toLowerCase();
      if (RUNNER_TOOL_DESCRIPTORS[name] && !tools.has(name)) {
        tools.add(name);
        extractRunnerToolTarget(name, runner.slice(index + 1), out);
      }
      if (!allExplicit.length) packageTarget(pkg, out, opts);
    }
    return;
  }

  const createSub = pm
    ? findFirstPositional(args, RUNNER_VALUE_FLAGS, pm.createSubcommands, RUNNER_BOOLEAN_FLAGS)
    : null;
  if (pm && createSub) {
    const createTarget = findFirstPositional(
      args.slice(createSub.index + 1),
      pm.createValueFlags,
      undefined,
      RUNNER_BOOLEAN_FLAGS,
    );
    if (createTarget) createPackageTarget(createTarget.value, out, opts);
    return;
  }

  const installSub = pm
    ? findFirstPositional(args, RUNNER_VALUE_FLAGS, pm.installSubcommands, RUNNER_BOOLEAN_FLAGS)
    : null;
  if (installSub) {
    const ddIdx = args.indexOf("--");
    const flagArgs = ddIdx === -1 ? args : args.slice(0, ddIdx);
    const locIdx = flagArgs.findIndex((a) => a === "--location" || a === "-L");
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

  if (verb === "claude" || verb === "codex" || verb === "gemini") {
    const mcpSub = positionalArgs(args, AGENT_VALUE_FLAGS);
    const dd = args.indexOf("--");
    if (mcpSub[0] === "mcp" && mcpSub[1] === "add") {
      if (dd !== -1) {
        const subTokens = args.slice(dd + 1);
        if (subTokens.length > 0) {
          if (nextDepth < 2) analyzeSegment(subTokens, out, { skipCommon: false }, state, nextDepth + 1);
          else state.depthExceeded = true;
        }
      } else {
        // Also handle `claude mcp add <name> npx -y <pkg>` without `--`.
        const nameIdx = mcpSub[2] ? args.indexOf(mcpSub[2]) : -1;
        const start = nameIdx !== -1 ? nameIdx + 1 : 2;
        const cmdIdx = args.findIndex(
          (a, idx) =>
            idx >= start && (INSTALL_VERBS.has(basename(a)) || WRAPPERS.has(basename(a)) || SHELLS.has(basename(a))),
        );
        if (cmdIdx !== -1) {
          if (nextDepth < 2) analyzeSegment(args.slice(cmdIdx), out, { skipCommon: false }, state, nextDepth + 1);
          else state.depthExceeded = true;
        }
      }
    }
    if (mcpSub[0] === "mcp" && mcpSub[1] === "add-json") {
      for (const a of args) {
        if (!a.trim().startsWith("{")) continue;
        try {
          const parsed = JSON.parse(a) as { command?: unknown; args?: unknown };
          if (typeof parsed.command === "string") {
            if (nextDepth < 2) {
              const cmdArgs = Array.isArray(parsed.args)
                ? parsed.args.filter((x): x is string => typeof x === "string")
                : [];
              analyzeSegment([parsed.command, ...cmdArgs], out, { skipCommon: false }, state, nextDepth + 1);
            } else {
              state.depthExceeded = true;
            }
          }
        } catch {
          /* ignore non-JSON args */
        }
      }
    }
    if (mcpSub[0] === "plugin" && mcpSub[1] === "marketplace" && mcpSub[2] === "add" && mcpSub[3]) {
      packageTarget(mcpSub[3], out, { skipCommon: false });
    }
    if (
      verb === "gemini" &&
      (mcpSub[0] === "extensions" || mcpSub[0] === "extension") &&
      mcpSub[1] === "install" &&
      mcpSub[2] &&
      !isLocalPath(mcpSub[2])
    ) {
      const ref = githubShortRefFromString(mcpSub[2]);
      if (ref) out.push({ kind: "github", ref, raw: mcpSub[2] });
    }
  }
}

export interface ExtractOptions {
  /** Skip very common npm packages (used by the hook to keep latency down). */
  skipCommon?: boolean;
  limit?: number;
}

/** Shared extraction options used by hook mode and default `lurecheck parse`. */
export const HOOK_EXTRACT_OPTIONS = { skipCommon: true, limit: 3 } as const satisfies ExtractOptions;

export interface ExtractResult {
  targets: Target[];
  truncated: boolean;
  depthExceeded: boolean;
  totalCount: number;
  uncheckedTargets: Target[];
}

function dedupeTargetsDetailed(out: Target[], limit: number, depthExceeded: boolean): ExtractResult {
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
    truncated: uncheckedTargets.length > 0 || depthExceeded,
    depthExceeded,
    totalCount: unique.length,
    uncheckedTargets,
  };
}

/** Finds every GitHub repository or npm package a shell command would fetch or install, plus truncation metadata. */
export function extractTargetsDetailed(command: string, opts: ExtractOptions = {}): ExtractResult {
  const out: Target[] = [];
  const state: AnalyzeState = { depthExceeded: false };
  analyzeScript(command, out, { skipCommon: opts.skipCommon ?? false }, state);
  return dedupeTargetsDetailed(out, opts.limit ?? 5, state.depthExceeded);
}

/** Same as `extractTargetsDetailed`, for already-tokenized argv arrays (e.g. Codex `["bash", "-lc", "..."]`). */
export function extractTargetsFromArgvDetailed(argv: string[], opts: ExtractOptions = {}): ExtractResult {
  const out: Target[] = [];
  const state: AnalyzeState = { depthExceeded: false };
  analyzeSegment(argv, out, { skipCommon: opts.skipCommon ?? false }, state);
  return dedupeTargetsDetailed(out, opts.limit ?? 5, state.depthExceeded);
}

/** Finds every GitHub repository, npm package or PyPI package a shell command would fetch or install. */
export function extractTargets(command: string, opts: ExtractOptions = {}): Target[] {
  return extractTargetsDetailed(command, opts).targets;
}

/** Same as `extractTargets`, for already-tokenized argv arrays (e.g. Codex `["bash", "-lc", "..."]`). */
export function extractTargetsFromArgv(argv: string[], opts: ExtractOptions = {}): Target[] {
  return extractTargetsFromArgvDetailed(argv, opts).targets;
}

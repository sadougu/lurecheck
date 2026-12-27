import {
  PYPI_NAME_RE,
  deriveScoreBreakdown,
  formatCollectorName,
  githubRefFromString,
  githubShortRefFromString,
  localizeCheckError,
  normalizePypiName,
  parseLang,
  parseTarget,
  refFromMatch,
  refKey,
  sanitizeInlineText
} from "./chunk-24DB64CC.mjs";

// src/parse-command.ts
var COMMON_NPM = /* @__PURE__ */ new Set([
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
  "lurecheck"
]);
var COMMON_PYPI = /* @__PURE__ */ new Set([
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
  "redis"
]);
var INSTALL_VERBS = /* @__PURE__ */ new Set([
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
  "pwsh"
]);
var WRAPPERS = /* @__PURE__ */ new Set([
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
  "caffeinate"
]);
var SHELLS = /* @__PURE__ */ new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "powershell", "pwsh", "cmd"]);
var SHELL_VALUE_FLAGS = /* @__PURE__ */ new Set(["-o", "+o", "-O", "+O", "--rcfile", "--init-file"]);
var PS_VALUE_FLAG = /^-(?:ex[a-z]*|ep|w[a-z]*|o[a-z]*|inp[a-z]*|if|config[a-z]*|cus[a-z]*|settings[a-z]*|psc[a-z]*|v[a-z]*)$/i;
var WRAPPER_VALUE_FLAGS = {
  sudo: /* @__PURE__ */ new Set(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-T", "-U"]),
  env: /* @__PURE__ */ new Set(["-u", "-C", "-S", "--unset", "--chdir", "--split-string"]),
  nice: /* @__PURE__ */ new Set(["-n", "--adjustment"]),
  doas: /* @__PURE__ */ new Set(["-u", "-C"]),
  timeout: /* @__PURE__ */ new Set(["-k", "-s", "--kill-after", "--signal"]),
  stdbuf: /* @__PURE__ */ new Set(["-i", "-o", "-e"])
};
var RUNNER_VALUE_FLAGS = /* @__PURE__ */ new Set([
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
  "--env-file"
]);
var RUNNER_BOOLEAN_FLAGS = /* @__PURE__ */ new Set([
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
  "--color"
]);
var RUNNER_SHORT_BOOLEAN_RE = /^-[yqsgDSPOEBfladn]+$/;
function isKnownBooleanFlag(arg, booleanFlags) {
  if (!booleanFlags) return false;
  if (booleanFlags.has(arg)) return true;
  if (booleanFlags === RUNNER_BOOLEAN_FLAGS) {
    return arg.startsWith("--no-") || RUNNER_SHORT_BOOLEAN_RE.test(arg);
  }
  return false;
}
var words = (s) => new Set(s.trim().split(/\s+/));
var phrases = (group, subs) => [...words(subs)].map((w) => `${group} ${w}`);
var SKILLS_VALUE_FLAGS = words(
  "-s --skill --skills -a --agent --agents -t --target -d --dir --directory --cwd -o --output -b --branch --ref --tag --path --subpath --registry --source -c --config --scope --provider"
);
var DEGIT_VALUE_FLAGS = words("-m --mode --dir --cwd --registry --auth --subdir --provider");
var GIGET_VALUE_FLAGS = words("--dir --cwd --registry --auth --provider --subdir");
var RUNNER_TOOL_DESCRIPTORS = {
  skills: { valueFlags: SKILLS_VALUE_FLAGS, subcommands: words("add"), targetIndex: 0 },
  "add-skill": { valueFlags: SKILLS_VALUE_FLAGS, subcommands: words("add"), targetIndex: 0 },
  degit: { valueFlags: DEGIT_VALUE_FLAGS, targetIndex: 0 },
  giget: { valueFlags: GIGET_VALUE_FLAGS, targetIndex: 0 }
};
var PM_INSTALL_SUBS = words("install i add a isntall global");
var NPM_CREATE_VALUE_FLAGS = /* @__PURE__ */ new Set([
  ...RUNNER_VALUE_FLAGS,
  ...words(
    "--scope --init-author-name --init-author-email --init-author-url --init-license --init-module --init-type --init-version"
  )
]);
var PACKAGE_MANAGER_DESCRIPTORS = {
  npm: {
    runnerSubcommands: words("exec x"),
    installSubcommands: PM_INSTALL_SUBS,
    createSubcommands: words("create init innit"),
    createValueFlags: NPM_CREATE_VALUE_FLAGS
  },
  pnpm: {
    runnerSubcommands: words("dlx"),
    installSubcommands: PM_INSTALL_SUBS,
    createSubcommands: words("create"),
    createValueFlags: RUNNER_VALUE_FLAGS
  },
  yarn: {
    runnerSubcommands: words("dlx"),
    installSubcommands: PM_INSTALL_SUBS,
    createSubcommands: words("create"),
    createValueFlags: RUNNER_VALUE_FLAGS
  },
  bun: {
    runnerSubcommands: words("x"),
    installSubcommands: PM_INSTALL_SUBS,
    createSubcommands: words("create"),
    createValueFlags: RUNNER_VALUE_FLAGS
  }
};
var GH_GLOBAL_VALUE_FLAGS = words("-R --repo --hostname");
var GH_REPO_VALUE_FLAGS = /* @__PURE__ */ new Set([
  ...GH_GLOBAL_VALUE_FLAGS,
  ...words("-u --upstream-remote-name --remote-name --org --fork-name")
]);
var GH_EXT_VALUE_FLAGS = /* @__PURE__ */ new Set([...GH_GLOBAL_VALUE_FLAGS, "--pin"]);
var GH_DOWNLOAD_VALUE_FLAGS = /* @__PURE__ */ new Set([
  ...GH_GLOBAL_VALUE_FLAGS,
  ...words("-D --dir -O --output -p --pattern -A --archive -n --name -b --branch")
]);
var GH_SUBCOMMAND_RULES = [
  {
    match: (sub0, sub1) => sub0 === "repo" && (sub1 === "clone" || sub1 === "fork"),
    valueFlags: GH_REPO_VALUE_FLAGS,
    extract: "positional"
  },
  {
    match: (sub0, sub1) => /^ext(ensions?)?$/.test(sub0 ?? "") && sub1 === "install",
    valueFlags: GH_EXT_VALUE_FLAGS,
    extract: "positional"
  },
  {
    match: (sub0, sub1) => sub0 === "release" && sub1 === "download" || sub0 === "run" && sub1 === "download" || sub0 === "pr" && sub1 === "checkout",
    valueFlags: GH_DOWNLOAD_VALUE_FLAGS,
    extract: "repo-flag"
  }
];
var NPM_NON_FETCH = words(
  "test t tst run run-script start stop restart publish unpublish info view show list ls ll la why explain outdated version whoami login logout config search docs repo bugs help"
);
var NON_FETCH_SUBCOMMANDS = {
  git: words(
    "commit log push status diff show tag branch grep blame annotate notes stash rebase merge cherry-pick revert reset add rm mv describe shortlog rev-parse rev-list reflog bisect switch checkout restore clean gc help version format-patch request-pull send-email cat-file ls-files ls-tree"
  ),
  gh: /* @__PURE__ */ new Set([
    ...words(
      "issue api search browse auth label status project secret variable alias config completion help workflow cache ruleset org ssh-key gpg-key"
    ),
    ...phrases("pr", "create comment edit view list review close merge diff ready reopen status checks lock unlock"),
    ...phrases("repo", "view list edit delete archive unarchive rename set-default"),
    ...phrases("release", "create view list edit delete upload delete-asset"),
    ...phrases("run", "view list watch rerun cancel delete")
  ]),
  npm: NPM_NON_FETCH,
  pnpm: NPM_NON_FETCH,
  yarn: NPM_NON_FETCH,
  bun: NPM_NON_FETCH,
  pip: words("list show freeze check config search index cache inspect hash debug help uninstall"),
  pipx: words("list uninstall environment help"),
  uv: /* @__PURE__ */ new Set([...words("tree version cache help self"), ...phrases("pip", "list show freeze check tree uninstall")]),
  go: words("test vet fmt doc list version env clean help"),
  cargo: words("test publish build run check clippy doc fmt bench login search info tree update clean version help"),
  brew: words("info search list ls home desc uninstall remove rm untap log cat doctor config deps uses outdated help"),
  deno: words("fmt lint doc info task help")
};
var GLOBAL_VALUE_FLAGS = {
  git: words("-C -c --git-dir --work-tree --namespace --super-prefix --config-env --attr-source"),
  gh: GH_GLOBAL_VALUE_FLAGS,
  go: words("-C"),
  cargo: words("-C --config --color --manifest-path")
};
var AGENT_CLIS = /* @__PURE__ */ new Set(["claude", "codex", "gemini"]);
var AGENT_INSTALL_SUBCOMMANDS = words("mcp plugin plugins extension extensions skill skills marketplace");
var CURL_DATA_FLAGS = words(
  "-d --data --data-raw --data-ascii --data-binary --data-urlencode --json --url-query -H --header --proxy-header -F --form --form-string -b --cookie -A --user-agent -e --referer -w --write-out"
);
var CURL_SHORT_VALUE = words("A b c C d D e E F h H K m o P Q r t T u U w x X y Y z");
var WGET_DATA_FLAGS = words("--header -U --user-agent --referer --post-data --body-data");
var PS_WEB_DATA_FLAGS = words("-body -headers -useragent -form");
var DATA_FLAGS = {
  curl: CURL_DATA_FLAGS,
  wget: WGET_DATA_FLAGS,
  aria2c: WGET_DATA_FLAGS,
  iwr: PS_WEB_DATA_FLAGS,
  irm: PS_WEB_DATA_FLAGS,
  "invoke-webrequest": PS_WEB_DATA_FLAGS,
  "invoke-restmethod": PS_WEB_DATA_FLAGS
};
var PYTHON = /^(?:python|pypy|py)[\d.]*[tw]?$/;
var PYTHON_INSTALL_MODULES = /* @__PURE__ */ new Set(["pip", "pipx", "uv"]);
var WEBCLIENT_DOWNLOAD = /\.(?:download(?:string|data|file)|openread)(?:(?:task)?async)?$/i;
var SEGMENT_BREAK = /* @__PURE__ */ new Set(["\n", "\r", ";", "|", "&", "(", ")", "`"]);
var MAX_SUBST_DEPTH = 6;
function scanBacktick(command, start, inDoubleQuote) {
  let inner = "";
  for (let j = start + 1; j < command.length; j++) {
    const ch = command[j];
    if (ch === "`") return { commands: inner, raw: inner, end: j };
    if (ch === "\\" && j + 1 < command.length) {
      const next = command[++j];
      const escapes = next === "\\" || next === "$" || next === "`" || inDoubleQuote && next === '"';
      inner += escapes ? next : ch + next;
    } else {
      inner += ch;
    }
  }
  return null;
}
var HEREDOC = /<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+))/y;
var FEEDS_SHELL = /(?:^|[\s|;&(/])(?:ba|z|da|k)?sh(?=\s|<|$)/;
function heredocEnd(command, from, delimiter, stripTabs) {
  for (let at = from; at !== -1; at = command.indexOf("\n", at + 1)) {
    const eol = command.indexOf("\n", at + 1);
    const line = command.slice(at + 1, eol === -1 ? command.length : eol).replace(/\r$/, "");
    if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) return at;
  }
  return -1;
}
function scanDollarParen(command, start, depth) {
  let parenDepth = 1;
  let innerQuote = null;
  let commands = "";
  let copied = start + 2;
  let lineStart = start + 2;
  const heredocs = [];
  for (let j = start + 2; j < command.length; j++) {
    const ch = command[j];
    if (innerQuote === "'") {
      if (ch === "'") innerQuote = null;
      continue;
    }
    if (ch === "\\") {
      j++;
      continue;
    }
    if (ch === "`") {
      const sub = scanBacktick(command, j, innerQuote !== null);
      if (!sub) return null;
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
    } else if (ch === "#" && (j === start + 2 || /[\s;|&()]/.test(command[j - 1]))) {
      const eol = command.indexOf("\n", j);
      if (eol === -1) return null;
      j = eol - 1;
    } else if (ch === "<" && command[j + 1] === "<") {
      if (command[j + 2] === "<") {
        j += 2;
        continue;
      }
      HEREDOC.lastIndex = j;
      const m = HEREDOC.exec(command);
      if (m) heredocs.push({ delimiter: m[2] ?? m[3] ?? m[4], stripTabs: m[1] === "-" });
      j += m ? m[0].length - 1 : 1;
    } else if (ch === "\n") {
      const isData = heredocs.length > 0 && !FEEDS_SHELL.test(command.slice(lineStart, j));
      const bodyStart = j;
      for (const { delimiter, stripTabs } of heredocs.splice(0)) {
        const end = heredocEnd(command, j, delimiter, stripTabs);
        if (end === -1) return null;
        const eol = command.indexOf("\n", end + 1);
        if (eol === -1) return null;
        j = eol;
      }
      if (isData) {
        commands += command.slice(copied, bodyStart);
        copied = j;
      }
      lineStart = j + 1;
    } else if (ch === "(") {
      parenDepth++;
    } else if (ch === ")" && --parenDepth === 0) {
      return { commands: commands + command.slice(copied, j), raw: command.slice(start + 2, j), end: j };
    }
  }
  return null;
}
function tokenize(command) {
  return tokenizeInternal(command, 0);
}
function tokenizeInternal(command, depth) {
  const segments = [];
  let pendingSegments = [];
  let cur = [];
  let tok = "";
  let inTok = false;
  let quote = null;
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
  let unclosed = false;
  const substitution = (at, inDoubleQuote) => {
    const isBacktick = command[at] === "`";
    if (unclosed || depth >= MAX_SUBST_DEPTH || !(isBacktick || command[at] === "$" && command[at + 1] === "(")) {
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
    const c = command[i];
    if (quote) {
      if (c === quote) {
        quote = null;
      } else if (c === "\\" && quote === '"' && i + 1 < command.length) {
        tok += command[++i];
      } else {
        const end = quote === '"' ? substitution(i, true) : null;
        tok += end === null ? c : command.slice(i, end + 1);
        i = end ?? i;
      }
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
      const next = command[++i];
      if (next === "\r" && command[i + 1] === "\n") {
        i++;
      } else if (next !== "\n" && next !== "\r") {
        tok += next;
        inTok = true;
      }
    } else if (c === " " || c === "	") {
      push();
    } else if (SEGMENT_BREAK.has(c)) {
      endSegment();
    } else if (c === ">" || c === "<") {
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
      while (i + 1 < command.length && (command[i + 1] === " " || command[i + 1] === "	")) i++;
      let rq = null;
      while (i + 1 < command.length) {
        const nc = command[i + 1];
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
        } else if (nc === " " || nc === "	" || SEGMENT_BREAK.has(nc) || nc === ">" || nc === "<") {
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
function basename(p) {
  const name = (p.split(/[\\/]/).pop() ?? p).toLowerCase().replace(/\.(?:exe|cmd|bat)$/, "");
  return /^pip-?\d[\d.]*$/.test(name) ? "pip" : name;
}
function stripVersion(spec) {
  const aliasMatch = /^.+@npm:(.+)$/i.exec(spec);
  const effective = aliasMatch ? aliasMatch[1] : spec;
  if (effective.startsWith("@")) {
    const at2 = effective.indexOf("@", 1);
    return at2 === -1 ? effective : effective.slice(0, at2);
  }
  const at = effective.indexOf("@");
  return at === -1 ? effective : effective.slice(0, at);
}
function unwrapAliasTarget(spec) {
  const at = spec.startsWith("@") ? spec.indexOf("@", 1) : spec.indexOf("@");
  if (at <= 0 || at === spec.length - 1) return null;
  return spec.slice(at + 1);
}
function githubRefFromPackageSpec(spec) {
  const direct = githubShortRefFromString(spec) ?? githubRefFromString(spec);
  if (direct) return direct;
  const aliasTarget = unwrapAliasTarget(spec);
  if (!aliasTarget) return null;
  return githubShortRefFromString(aliasTarget) ?? githubRefFromString(aliasTarget);
}
function isLocalPath(s) {
  return /^(\.{1,2}(\/|$)|\/|~|[A-Za-z]:\\|file:)/.test(s) || /\.(tgz|tar\.gz)$/.test(s);
}
function isExplicitGithubSpec(spec) {
  if (!spec || spec.startsWith("-") || isLocalPath(spec)) return false;
  return githubRefFromPackageSpec(spec) !== null;
}
function packageTarget(spec, out, opts) {
  if (!spec || spec.startsWith("-") || isLocalPath(spec)) return;
  const ref = githubRefFromPackageSpec(spec);
  if (ref) {
    out.push({ kind: "github", ref, raw: spec });
    return;
  }
  const name = stripVersion(spec).toLowerCase();
  if (!/^(@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*$/.test(name)) return;
  if (opts.skipCommon && (COMMON_NPM.has(name) || name.startsWith("@modelcontextprotocol/server-") || name.startsWith("@types/")))
    return;
  out.push({ kind: "npm", name, raw: spec });
}
function createPackageTarget(spec, out, opts) {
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
  let normalized;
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
  if (opts.skipCommon && (COMMON_NPM.has(normalized) || normalized.startsWith("@modelcontextprotocol/server-") || normalized.startsWith("@types/"))) {
    return;
  }
  out.push({ kind: "npm", name: normalized, raw: spec });
}
function extractRunnerToolTarget(toolName, args, out) {
  const desc = RUNNER_TOOL_DESCRIPTORS[toolName];
  if (!desc) return;
  const pos = positionalArgs(args, desc.valueFlags);
  if (desc.subcommands) {
    const subIdx = pos.findIndex((p) => desc.subcommands.has(p));
    if (subIdx === -1) return;
    for (const target of pos.slice(subIdx + 1 + desc.targetIndex)) {
      packageTarget(target, out, { skipCommon: false });
    }
    return;
  }
  const spec = pos[desc.targetIndex];
  if (spec) packageTarget(spec, out, { skipCommon: false });
  for (const p of pos.slice(desc.targetIndex + 1)) {
    if (isExplicitGithubSpec(p) || githubRefFromString(p)) packageTarget(p, out, { skipCommon: false });
  }
}
var PIP_VALUE_FLAGS = words(
  "-r --requirement -c --constraint -e --editable -t --target -i --index-url --extra-index-url -f --find-links --prefix --root --src --platform --python-version --implementation --abi --cache-dir --log --proxy --retries --timeout --exists-action --trusted-host --cert --client-cert -C --config-settings --config-setting --global-option --install-option --build-option --report -p --python --python-platform --overrides --exclude-newer --directory --project --config-file --index --default-index --keyring-provider --link-mode --resolution --prerelease --index-strategy --exclude --group --only-group --no-binary --only-binary --upgrade-strategy --progress-bar --root-user-action --env-file"
);
var UV_TOOL_VALUE_FLAGS = words(
  "-p --python --python-platform -i --index-url --extra-index-url --default-index --index -f --find-links --cache-dir --config-file --directory --project -c --constraints --overrides --exclude-newer --resolution --prerelease --index-strategy --keyring-provider --link-mode --with-requirements --with-editable --with-executables-from -C --config-setting --env-file --bin-dir --tool-dir"
);
var UV_RUN_VALUE_FLAGS = /* @__PURE__ */ new Set([
  ...UV_TOOL_VALUE_FLAGS,
  ...words(
    "--extra --no-extra --group --no-group --only-group --package --no-editable-package -P --upgrade-package --refresh-package --reinstall-package --no-build-package --no-binary-package --python-preference --color --allow-insecure-host"
  )
]);
var PIPX_VALUE_FLAGS = words("--python -i --index-url --pip-args --suffix");
function parsePypiSpec(spec) {
  const trimmed = spec.trim();
  if (!trimmed || trimmed.startsWith("-") || isLocalPath(trimmed)) return null;
  if (/:\/\//.test(trimmed) || /^git\+/i.test(trimmed)) return null;
  if (/\.(whl|zip|egg|tar\.gz|tar\.bz2|tgz)$/i.test(trimmed) || /[\\/]/.test(trimmed)) return null;
  const head = trimmed.split(";")[0].trim().replace(/\[[^\]]*\]$/, "").replace(/(?:\[[^\]]*\])?\s*(?:===?|!=|~=|<=?|>=?|@).*$/, "").trim();
  if (!PYPI_NAME_RE.test(head)) return null;
  return normalizePypiName(head);
}
function pypiTarget(spec, out, opts) {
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
function splitWithSpecs(val) {
  return val.split(/,(?![<>=!~])/).map((s) => s.trim()).filter(Boolean);
}
function consumeUvWith(args, i, out, opts) {
  const a = args[i];
  let spec = null;
  let next = i;
  if (a === "--with" || a === "-w") {
    if (args[i + 1]) spec = args[++next];
    else return i;
  } else if (a.startsWith("--with=")) {
    spec = a.slice(7);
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
function extractUvTool(args, out, opts) {
  let hasFrom = false;
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i];
    if (a === "--from") {
      hasFrom = true;
      if (args[i + 1]) pypiTarget(args[++i], out, opts);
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
  if (!hasFrom && args[i]) pypiTarget(args[i], out, opts);
}
function extractUvRun(args, out, opts) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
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
function extractPipInstall(args, out, opts) {
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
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
function extractPipx(subcmd, args, out, opts) {
  let hasSpec = false;
  let editable = false;
  const names = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (subcmd === "run" && a === "--spec") {
      hasSpec = true;
      if (args[i + 1]) pypiTarget(args[++i], out, opts);
    } else if (subcmd === "run" && a.startsWith("--spec=")) {
      hasSpec = true;
      pypiTarget(a.slice(7), out, opts);
    } else if (subcmd === "install" && a === "--preinstall") {
      if (args[i + 1]) pypiTarget(args[++i], out, opts);
    } else if (subcmd === "install" && (a === "-e" || a === "--editable")) {
      editable = true;
    } else if (a === "<<<" || PIPX_VALUE_FLAGS.has(a)) {
      i++;
    } else if (!a.startsWith("-")) {
      names.push(a);
      if (subcmd === "run") break;
    }
  }
  if (!hasSpec && !editable) for (const name of names) pypiTarget(name, out, opts);
}
function runnerPackage(args) {
  const explicit = [];
  const candidates = [];
  let prevUnknownFlag = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-p" || a === "--package") {
      if (args[i + 1]) explicit.push(args[++i]);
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
      if (args[i + 1]) candidates.push({ pkg: args[i + 1], rest: args.slice(i + 2) });
      break;
    } else if (a.startsWith("-")) {
      prevUnknownFlag = !a.includes("=") && !isKnownBooleanFlag(a, RUNNER_BOOLEAN_FLAGS);
    } else {
      candidates.push({ pkg: a, rest: args.slice(i + 1) });
      if (!prevUnknownFlag) break;
      prevUnknownFlag = false;
    }
  }
  return { candidates, explicit };
}
function stripWrappers(tokens) {
  let i = 0;
  while (i < tokens.length) {
    const cur = tokens[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(cur)) {
      i++;
      continue;
    }
    const w = basename(cur);
    if (!WRAPPERS.has(w)) break;
    i++;
    const valFlags = WRAPPER_VALUE_FLAGS[w];
    while (i < tokens.length && tokens[i].startsWith("-")) {
      const f = tokens[i];
      i++;
      if (f === "--") break;
      if (valFlags?.has(f) && i < tokens.length) i++;
    }
    if (w === "timeout" && i < tokens.length && /^\d+(\.\d+)?[smhd]?$/i.test(tokens[i])) i++;
  }
  return tokens.slice(i);
}
function positionalArgs(args, valueFlags = RUNNER_VALUE_FLAGS) {
  const out = [];
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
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
function findPositionalCandidates(args, valueFlags = RUNNER_VALUE_FLAGS, booleanFlags) {
  const candidates = [];
  let prevUnknownFlag = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      if (args[i + 1]) candidates.push({ value: args[i + 1], index: i + 1 });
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
function findFirstPositional(args, valueFlags = RUNNER_VALUE_FLAGS, expected, booleanFlags) {
  const candidates = findPositionalCandidates(args, valueFlags, booleanFlags);
  if (!expected) return candidates[0] ?? null;
  return candidates.find((c) => expected.has(c.value)) ?? null;
}
function mayFetch(verb, args) {
  if (AGENT_CLIS.has(verb)) return args.some((a) => AGENT_INSTALL_SUBCOMMANDS.has(a));
  const nonFetch = NON_FETCH_SUBCOMMANDS[verb];
  if (!nonFetch) return true;
  const valueFlags = GLOBAL_VALUE_FLAGS[verb] ?? RUNNER_VALUE_FLAGS;
  let path = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (valueFlags.has(a)) {
      i++;
    } else if (a.startsWith("-")) {
      if (!a.includes("=")) return true;
    } else if (!(verb === "cargo" && a.startsWith("+"))) {
      if (nonFetch.has(path ? `${path} ${a}` : a)) return false;
      if (path) return true;
      path = a;
    }
  }
  return true;
}
function dataFlagValue(verb, arg) {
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
function pushGithubUrls(verb, args, out) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const data = a === "<<<" && DATA_FLAGS[verb] ? "next" : dataFlagValue(verb, a);
    if (data === "next") i++;
    if (data) continue;
    const ref = githubRefFromString(a);
    if (ref) out.push({ kind: "github", ref, raw: a });
  }
}
function pythonModule(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--check-hash-based-pycs") {
      i++;
      continue;
    }
    if (!a.startsWith("-") || a === "-" || a === "--") return null;
    if (/^-(?:-|\d|V:)/.test(a)) continue;
    const at = a.search(/[cmWX]/);
    if (at === -1) continue;
    const inline = a.slice(at + 1);
    if (a[at] === "c") return null;
    if (a[at] === "m") return inline ? [inline, ...args.slice(i + 1)] : args.slice(i + 1);
    if (!inline) i++;
  }
  return null;
}
function analyzeScript(script, out, opts, depth = 0) {
  const segments = tokenize(script);
  segments.forEach((seg, i) => {
    analyzeSegment(seg, out, opts, depth);
    if (!WEBCLIENT_DOWNLOAD.test(seg[seg.length - 1])) return;
    const url = segments[i + 1]?.[0];
    const ref = url ? githubRefFromString(url) : null;
    if (ref) out.push({ kind: "github", ref, raw: url });
  });
}
function analyzeSegment(tokens, out, opts, depth = 0) {
  const t = stripWrappers(tokens);
  if (!t.length) return;
  const verb = basename(t[0]);
  const args = t.slice(1);
  if (verb === "eval" && depth < 3) {
    const scriptArgs = args[0] === "--" ? args.slice(1) : args;
    const script = scriptArgs.join(" ").trim();
    if (script) analyzeScript(script, out, opts, depth + 1);
    return;
  }
  if (verb === "cmd" && depth < 3) {
    const at = args.findIndex((a) => /^\/{1,2}[ck]$/i.test(a));
    if (at !== -1 && args[at + 1]) analyzeScript(args.slice(at + 1).join(" "), out, opts, depth + 1);
    return;
  }
  if (SHELLS.has(verb) && depth < 3) {
    const isPs = verb === "powershell" || verb === "pwsh";
    let psValueFlag = false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "<<<") {
        if (args[i + 1]) analyzeScript(args[i + 1], out, opts, depth + 1);
        return;
      }
      if (a === "--") break;
      const isCmdFlag = isPs ? /^-(c|command)$/i.test(a) : /^-[a-z]*c[a-z]*$/i.test(a);
      if (isCmdFlag) {
        let next = i + 1;
        if (!isPs && args[next] === "--") next++;
        if (args[next]) {
          const script = isPs ? args.slice(next).join(" ") : args[next];
          analyzeScript(script, out, opts, depth + 1);
        }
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
      analyzeScript(args[hsIdx + 1], out, opts, depth + 1);
      return;
    }
  }
  if (PYTHON.test(verb)) {
    const module = pythonModule(args);
    if (module && PYTHON_INSTALL_MODULES.has(module[0])) analyzeSegment(module, out, opts, depth);
    return;
  }
  if (!INSTALL_VERBS.has(verb)) return;
  if (!mayFetch(verb, args)) return;
  pushGithubUrls(verb, args, out);
  const sub = positionalArgs(args);
  if (verb === "gh") {
    const ghSub = positionalArgs(args, GH_GLOBAL_VALUE_FLAGS);
    const specs = [];
    for (const rule of GH_SUBCOMMAND_RULES) {
      if (!rule.match(ghSub[0], ghSub[1])) continue;
      if (rule.extract === "positional") {
        const rulePos = rule.valueFlags === GH_GLOBAL_VALUE_FLAGS ? ghSub : positionalArgs(args, rule.valueFlags);
        specs.push(...rulePos.slice(2));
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
      if (!m || m[1].toLowerCase() === "homebrew") continue;
      if (sub[0] !== "tap" && !m[3]) continue;
      const repo = m[2].startsWith("homebrew-") ? m[2] : `homebrew-${m[2]}`;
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
  const runnerSub = pm ? findFirstPositional(args, RUNNER_VALUE_FLAGS, pm.runnerSubcommands, RUNNER_BOOLEAN_FLAGS) : null;
  const runner = verb === "npx" || verb === "bunx" || verb === "pnpx" ? args : runnerSub ? args.slice(runnerSub.index + 1) : null;
  if (runner) {
    const { candidates, explicit } = runnerPackage(runner);
    for (const e of explicit) packageTarget(e, out, opts);
    for (const { pkg, rest } of candidates) {
      const name = stripVersion(pkg).toLowerCase();
      extractRunnerToolTarget(name, rest, out);
      if (!explicit.length) packageTarget(pkg, out, opts);
    }
    return;
  }
  const createSub = pm ? findFirstPositional(args, RUNNER_VALUE_FLAGS, pm.createSubcommands, RUNNER_BOOLEAN_FLAGS) : null;
  if (pm && createSub) {
    const createTarget = findFirstPositional(
      args.slice(createSub.index + 1),
      pm.createValueFlags,
      void 0,
      RUNNER_BOOLEAN_FLAGS
    );
    if (createTarget) createPackageTarget(createTarget.value, out, opts);
    return;
  }
  const installSub = pm ? findFirstPositional(args, RUNNER_VALUE_FLAGS, pm.installSubcommands, RUNNER_BOOLEAN_FLAGS) : null;
  if (installSub) {
    const ddIdx = args.indexOf("--");
    const flagArgs = ddIdx === -1 ? args : args.slice(0, ddIdx);
    const locIdx = flagArgs.indexOf("--location");
    const global = installSub.value === "global" || flagArgs.some((a) => /^-[A-Za-z]*g[A-Za-z]*$/.test(a)) || flagArgs.includes("--global") || flagArgs.includes("--location=global") || locIdx !== -1 && flagArgs[locIdx + 1] === "global";
    const afterSub = args.slice(installSub.index + 1);
    let pkgs;
    if (installSub.value === "global") {
      const globalAction = findFirstPositional(afterSub, RUNNER_VALUE_FLAGS, /* @__PURE__ */ new Set(["add"]), RUNNER_BOOLEAN_FLAGS);
      pkgs = globalAction ? positionalArgs(afterSub.slice(globalAction.index + 1)) : positionalArgs(afterSub).slice(1);
    } else {
      pkgs = positionalArgs(afterSub);
    }
    for (const p of pkgs) {
      if (opts.skipCommon && !global && !isExplicitGithubSpec(p)) continue;
      packageTarget(p, out, opts);
    }
    return;
  }
  if ((verb === "claude" || verb === "codex" || verb === "gemini") && depth < 2) {
    const mcpFlags = /* @__PURE__ */ new Set(["-s", "--scope", "-t", "--transport", "-e", "--env", "-H", "--header"]);
    const mcpSub = positionalArgs(args, mcpFlags);
    const dd = args.indexOf("--");
    if (mcpSub[0] === "mcp" && mcpSub[1] === "add") {
      if (dd !== -1) {
        analyzeSegment(args.slice(dd + 1), out, { skipCommon: false }, depth + 1);
      } else {
        const nameIdx = mcpSub[2] ? args.indexOf(mcpSub[2]) : -1;
        const start = nameIdx !== -1 ? nameIdx + 1 : 2;
        const cmdIdx = args.findIndex(
          (a, idx) => idx >= start && (INSTALL_VERBS.has(basename(a)) || WRAPPERS.has(basename(a)) || SHELLS.has(basename(a)))
        );
        if (cmdIdx !== -1) analyzeSegment(args.slice(cmdIdx), out, { skipCommon: false }, depth + 1);
      }
    }
    if (mcpSub[0] === "mcp" && mcpSub[1] === "add-json") {
      for (const a of args) {
        if (!a.trim().startsWith("{")) continue;
        try {
          const parsed = JSON.parse(a);
          if (typeof parsed.command === "string") {
            const cmdArgs = Array.isArray(parsed.args) ? parsed.args.filter((x) => typeof x === "string") : [];
            analyzeSegment([parsed.command, ...cmdArgs], out, { skipCommon: false }, depth + 1);
          }
        } catch {
        }
      }
    }
    if (mcpSub[0] === "plugin" && mcpSub[1] === "marketplace" && mcpSub[2] === "add" && mcpSub[3]) {
      packageTarget(mcpSub[3], out, { skipCommon: false });
    }
  }
}
function dedupeTargetsDetailed(out, limit) {
  const seen = /* @__PURE__ */ new Set();
  const unique = [];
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
    uncheckedTargets
  };
}
function extractTargetsDetailed(command, opts = {}) {
  const out = [];
  analyzeScript(command, out, { skipCommon: opts.skipCommon ?? false });
  return dedupeTargetsDetailed(out, opts.limit ?? 5);
}
function extractTargetsFromArgvDetailed(argv, opts = {}) {
  const out = [];
  analyzeSegment(argv, out, { skipCommon: opts.skipCommon ?? false });
  return dedupeTargetsDetailed(out, opts.limit ?? 5);
}
function extractTargets(command, opts = {}) {
  return extractTargetsDetailed(command, opts).targets;
}

// src/report.ts
function detectLang(argLang, env = process.env) {
  const explicit = parseLang(argLang);
  if (explicit) return explicit;
  const v = (env.LURECHECK_LANG ?? env.LC_ALL ?? env.LANG ?? "").toLowerCase();
  return v.startsWith("zh") ? "zh" : "en";
}
var VERDICT_LABEL = {
  "known-malicious": { en: "KNOWN MALICIOUS \u2014 do not install", zh: "\u5DF2\u77E5\u6076\u610F \u2014\u2014 \u4E0D\u8981\u5B89\u88C5" },
  high: { en: "HIGH RISK \u2014 do not install", zh: "\u9AD8\u98CE\u9669 \u2014\u2014 \u4E0D\u8981\u5B89\u88C5" },
  review: { en: "REVIEW \u2014 check before installing", zh: "\u9700\u8981\u6838\u5B9E \u2014\u2014 \u5B89\u88C5\u524D\u8BF7\u4EBA\u5DE5\u786E\u8BA4" },
  "no-lure-signals": { en: "NO LURE SIGNALS FOUND", zh: "\u672A\u53D1\u73B0\u8BF1\u9975\u4FE1\u53F7" },
  incomplete: { en: "INCOMPLETE \u2014 not enough data for a verdict", zh: "\u6570\u636E\u4E0D\u5168 \u2014\u2014 \u65E0\u6CD5\u7ED9\u51FA\u7ED3\u8BBA" },
  "not-found": { en: "NOT FOUND", zh: "\u627E\u4E0D\u5230\u8BE5\u4ED3\u5E93\u6216\u5305" },
  error: { en: "ERROR", zh: "\u51FA\u9519" }
};
var BELOW_THRESHOLD_LABEL = {
  weak: {
    en: "BELOW REVIEW THRESHOLD \u2014 weak signals only, listed below",
    zh: "\u672A\u8FBE\u5230\u6838\u5B9E\u6807\u51C6 \u2014\u2014 \u53EA\u6709\u8F83\u5F31\u7684\u4FE1\u53F7\uFF0C\u89C1\u4E0B\u6587"
  },
  offset: {
    en: "BELOW REVIEW THRESHOLD \u2014 risk signals offset by trust signals, both listed below",
    zh: "\u672A\u8FBE\u5230\u6838\u5B9E\u6807\u51C6 \u2014\u2014 \u6709\u98CE\u9669\u4FE1\u53F7\uFF0C\u4F46\u88AB\u4FE1\u4EFB\u4FE1\u53F7\u62B5\u6D88\uFF0C\u89C1\u4E0B\u6587"
  }
};
function verdictLabel(r, lang) {
  if (r.verdict !== "no-lure-signals" || r.evidence.length === 0) return VERDICT_LABEL[r.verdict][lang];
  const { riskTotal, thresholds } = deriveScoreBreakdown(r);
  return BELOW_THRESHOLD_LABEL[riskTotal >= thresholds.review ? "offset" : "weak"][lang];
}
var COLORS = {
  red: "\x1B[31m",
  yellow: "\x1B[33m",
  green: "\x1B[32m",
  dim: "\x1B[2m",
  bold: "\x1B[1m",
  reset: "\x1B[0m"
};
function painter(enabled) {
  return (color, s) => enabled ? `${COLORS[color]}${s}${COLORS.reset}` : s;
}
function verdictColor(r) {
  const v = r.verdict;
  if (v === "known-malicious" || v === "high") return "red";
  if (v === "review" || v === "incomplete" || v === "error") return "yellow";
  if (v === "no-lure-signals") return r.evidence.length > 0 ? "yellow" : "green";
  return "dim";
}
function formatWeightTag(e, lang, ignored = false) {
  if (e.severity === "critical") {
    return lang === "zh" ? `[+${e.weight} \u51B3\u5B9A\u6027]` : `[+${e.weight} decisive]`;
  }
  if (e.severity === "trust") {
    if (ignored) {
      return lang === "zh" ? `[${e.weight} \u5DF2\u5FFD\u7565]` : `[${e.weight} ignored]`;
    }
    return `[${e.weight}]`;
  }
  return `[+${e.weight}]`;
}
function evidenceLine(e, lang, paint, ignored = false) {
  const weightTag = paint("dim", formatWeightTag(e, lang, ignored));
  const title = sanitizeInlineText(e.title[lang], 240);
  const detail = sanitizeInlineText(e.detail[lang], 600);
  if (e.severity === "trust" && ignored) {
    const mark2 = paint("dim", "\u2013");
    return [`  ${mark2} ${paint("dim", title)}  ${weightTag}`, paint("dim", `    ${detail}`)];
  }
  const mark = e.severity === "critical" ? paint("red", "\u2716") : e.severity === "trust" ? paint("green", "\u2713") : paint("yellow", "!");
  return [`  ${mark} ${title}  ${weightTag}`, paint("dim", `    ${detail}`)];
}
function formatScoreBreakdownLine(b, lang) {
  const { review, high } = b.thresholds;
  if (b.critical) {
    return lang === "zh" ? `\u8BC4\u5206\uFF1A\u547D\u4E2D\u51B3\u5B9A\u6027\u89C4\u5219\uFF08100/100\uFF09\xB7 \u9608\u503C\uFF1A\u6838\u5B9E \u2265 ${review}\uFF0C\u9AD8\u98CE\u9669 \u2265 ${high}` : `Score: decisive rule triggered (100/100) \xB7 thresholds: review \u2265 ${review}, high \u2265 ${high}`;
  }
  const capped = b.riskTotal + b.appliedTrustOffset > 99;
  if (lang === "zh") {
    const trust2 = b.trustIgnoredReason ? `0\uFF08\u5DF2\u5FFD\u7565 ${b.trustOffset}\uFF09` : `${b.appliedTrustOffset}`;
    return `\u8BC4\u5206\uFF1A\u98CE\u9669 +${b.riskTotal}\uFF0C\u4FE1\u4EFB ${trust2}${capped ? "\uFF0C\u6700\u9AD8\u8BA1 99" : ""} \xB7 \u9608\u503C\uFF1A\u6838\u5B9E \u2265 ${review}\uFF0C\u9AD8\u98CE\u9669 \u2265 ${high}`;
  }
  const trust = b.trustIgnoredReason ? `0 trust (${b.trustOffset} ignored)` : `${b.appliedTrustOffset} trust`;
  return `Score: +${b.riskTotal} risk, ${trust}${capped ? ", capped at 99" : ""} \xB7 thresholds: review \u2265 ${review}, high \u2265 ${high}`;
}
function resultSubject(r) {
  const pkg = r.npmPackage ?? r.pypiPackage;
  const cleanPkg = pkg ? sanitizeInlineText(pkg) : void 0;
  const repo = r.repo ? sanitizeInlineText(r.repo) : null;
  if (cleanPkg) return repo ? `${cleanPkg} \u2192 ${repo}` : cleanPkg;
  return repo ?? sanitizeInlineText(r.target);
}
function failureHint(reason, lang, resetAt, tokenInvalidAlreadyShown = false) {
  switch (reason) {
    case "rate-limit":
      if (resetAt) {
        return lang === "zh" ? `GitHub API \u989D\u5EA6\u4E0D\u591F\uFF08\u5C06\u4E8E ${resetAt} \u91CD\u7F6E\uFF09\u3002\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C \`gh auth login\`\uFF0C\u989D\u5EA6\u4F1A\u4ECE\u6BCF\u5C0F\u65F6 60 \u6B21\u63D0\u9AD8\u5230 5,000 \u6B21\u3002` : `Ran out of GitHub API quota (resets at ${resetAt}). Set GITHUB_TOKEN or run \`gh auth login\` to go from 60 to 5,000 requests per hour.`;
      }
      return lang === "zh" ? "GitHub API \u989D\u5EA6\u4E0D\u591F\u3002\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\uFF0C\u989D\u5EA6\u4F1A\u4ECE\u6BCF\u5C0F\u65F6 60 \u6B21\u63D0\u9AD8\u5230 5,000 \u6B21\u3002" : "Ran out of GitHub API quota. Set GITHUB_TOKEN or run `gh auth login` to go from 60 to 5,000 requests per hour.";
    case "budget":
      return lang === "zh" ? "\u672C\u6B21\u68C0\u67E5\u7684 GitHub API \u8C03\u7528\u9884\u7B97\u5DF2\u7528\u5B8C\uFF0C\u90E8\u5206\u6570\u636E\u672A\u91C7\u96C6\u5B8C\u6210\u3002\u8BF7\u7A0D\u540E\u91CD\u8BD5\u6216\u5355\u72EC\u68C0\u67E5\u8BE5\u4ED3\u5E93\u3002" : "Reached the per-check GitHub API call budget before all collectors finished. Retry later or check a single repository.";
    case "token-invalid":
      if (tokenInvalidAlreadyShown) return null;
      return lang === "zh" ? "GitHub \u8BA4\u8BC1\u5931\u8D25\uFF08HTTP 401\uFF09\u3002\u8BF7\u8BBE\u7F6E\u6709\u6548\u7684 GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\u3002" : "GitHub authentication failed (HTTP 401). Set a valid GITHUB_TOKEN or run `gh auth login`.";
    case "forbidden":
      return lang === "zh" ? "\u8BBF\u95EE\u8BE5\u4ED3\u5E93\u6216\u63A5\u53E3\u53D7\u9650\uFF08HTTP 403\uFF09\u3002\u8BF7\u68C0\u67E5\u4ED3\u5E93\u6743\u9650\u3001SSO \u6388\u6743\uFF0C\u6216\u8BBE\u7F6E GITHUB_TOKEN / \u8FD0\u884C `gh auth login`\u3002" : "Access to this repository or endpoint is restricted (HTTP 403). Check permissions, SSO authorization, or set GITHUB_TOKEN / run `gh auth login`.";
    case "legal-unavailable":
      return lang === "zh" ? "\u8BE5\u4ED3\u5E93\u56E0\u6CD5\u5F8B\u539F\u56E0\u4E0D\u53EF\u7528\uFF08HTTP 451\uFF0C\u4F8B\u5982 DMCA \u4E0B\u67B6\uFF09\uFF0C\u65E0\u6CD5\u68C0\u67E5\u3002" : "This repository is unavailable for legal reasons (HTTP 451, such as a DMCA takedown) and cannot be inspected.";
    case "timeout":
      return lang === "zh" ? "\u7F51\u7EDC\u8BF7\u6C42\u8D85\u65F6\u672A\u80FD\u5B8C\u6210\u3002\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5\u540E\u91CD\u8BD5\u3002" : "A network request timed out before completing. Check your network connection and retry.";
    case "server-error":
      return lang === "zh" ? "\u8FDC\u7A0B\u670D\u52A1\u8FD4\u56DE\u4E86 5xx \u9519\u8BEF\uFF0C\u901A\u5E38\u662F\u4E34\u65F6\u6545\u969C\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002" : "The remote service returned a 5xx server error. This is usually temporary \u2014 wait a moment and retry.";
    case "network":
      return lang === "zh" ? "\u56E0\u7F51\u7EDC\u9519\u8BEF\u65E0\u6CD5\u8FDE\u63A5\u8FDC\u7A0B\u670D\u52A1\u3002\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5\u6216\u4EE3\u7406\u8BBE\u7F6E\u540E\u91CD\u8BD5\u3002" : "Could not reach the remote service due to a network error. Check your internet connection or proxy settings and retry.";
  }
}
function formatResult(r, lang, color = false) {
  const paint = painter(color);
  const lines = [];
  const noRepoLabel = lang === "zh" ? "\u672A\u627E\u5230\u5173\u8054\u4ED3\u5E93" : "no repository found";
  const pkg = r.npmPackage ?? r.pypiPackage;
  const cleanPkg = pkg ? sanitizeInlineText(pkg) : void 0;
  const repo = r.repo ? sanitizeInlineText(r.repo) : null;
  const subject = cleanPkg ? `${cleanPkg} \u2192 ${repo ?? noRepoLabel}` : repo ?? sanitizeInlineText(r.target);
  lines.push(`${paint("bold", "lurecheck")} \xB7 ${subject}`);
  const label = paint(verdictColor(r), paint("bold", verdictLabel(r, lang)));
  const scoreText = lang === "zh" ? `\u98CE\u9669\u5206 ${r.score}/100` : `score ${r.score}/100`;
  const hideScore = r.verdict === "error" || r.verdict === "not-found" || r.verdict === "incomplete";
  const breakdown = r.scoreBreakdown ?? deriveScoreBreakdown(r);
  lines.push(hideScore ? label : `${label}   ${paint("dim", scoreText)}`);
  if (!hideScore) {
    lines.push(paint("dim", formatScoreBreakdownLine(breakdown, lang)));
  }
  const localizedError = localizeCheckError(r, lang);
  if (localizedError) lines.push(paint("dim", `  ${sanitizeInlineText(localizedError, 300)}`));
  lines.push("");
  const trustIgnored = breakdown.trustIgnoredReason !== void 0;
  for (const e of r.evidence) lines.push(...evidenceLine(e, lang, paint));
  if (r.trust.length) {
    if (r.evidence.length) lines.push("");
    for (const e of r.trust) lines.push(...evidenceLine(e, lang, paint, trustIgnored));
    if (trustIgnored) {
      const note = lang === "zh" ? "  \u8BF4\u660E\uFF1A\u8BE5\u5305\u58F0\u79F0\u7684\u4ED3\u5E93\u672A\u7ECF\u9A8C\u8BC1\uFF0C\u6240\u4EE5\u4EE5\u4E0A\u4FE1\u4EFB\u4FE1\u53F7\u4E0D\u8BA1\u5165\u8BC4\u5206\u3002" : "  Note: these trust signals do not count, because the package's link to this repository is unverified.";
      lines.push(paint("dim", note));
    }
  }
  if (r.evidence.length || r.trust.length) lines.push("");
  if (r.verdict !== "not-found" && r.verdict !== "error") {
    const missingNames = r.coverage.missing.map((k) => sanitizeInlineText(formatCollectorName(k, lang), 80));
    const cov = r.coverage.complete ? lang === "zh" ? "\u6570\u636E\u5B8C\u6574" : "complete" : lang === "zh" ? `\u7F3A\u5C11\uFF1A${missingNames.join("\u3001")}` : `missing: ${missingNames.join(", ")}`;
    lines.push(
      paint(
        "dim",
        lang === "zh" ? `\u8986\u76D6\uFF1A${cov} \xB7 \u8C03\u7528 GitHub API ${r.apiCalls} \u6B21` : `Coverage: ${cov} \xB7 ${r.apiCalls} GitHub API calls`
      )
    );
  }
  const isStale = Boolean(r.stale || r.coverage.stale);
  if (isStale) {
    const ts = r.coverage.staleFetchedAt ? sanitizeInlineText(r.coverage.staleFetchedAt, 80) : void 0;
    const staleMsg = ts ? lang === "zh" ? `\u5B9E\u65F6\u8BF7\u6C42\u5931\u8D25\uFF0C\u672C\u6B21\u7ED3\u679C\u6765\u81EA\u8FC7\u671F\u7F13\u5B58\uFF08\u6293\u53D6\u4E8E ${ts}\uFF09\uFF0C\u4FE1\u53F7\u53EF\u80FD\u5DF2\u8FC7\u671F\u3002` : `Served from stale cache (fetched ${ts}) because a live request failed; results may be outdated.` : lang === "zh" ? "\u5B9E\u65F6\u8BF7\u6C42\u5931\u8D25\uFF0C\u672C\u6B21\u7ED3\u679C\u6765\u81EA\u8FC7\u671F\u7F13\u5B58\uFF0C\u4FE1\u53F7\u53EF\u80FD\u5DF2\u8FC7\u671F\u3002" : "Served from stale cache because a live request failed; results may be outdated.";
    lines.push(paint("yellow", staleMsg));
  }
  if (r.verdict !== "error") {
    if (r.coverage.missing.includes("ioc")) {
      lines.push(
        paint(
          "yellow",
          lang === "zh" ? "\u672A\u80FD\u52A0\u8F7D\u5DF2\u77E5\u6076\u610F\u4ED3\u5E93\uFF08IOC\uFF09\u5217\u8868\uFF1B\u8BF7\u8FD0\u884C `lurecheck update-ioc` \u5237\u65B0\u3002" : "Known-malicious IOC list could not be loaded; run `lurecheck update-ioc` to refresh it."
        )
      );
    } else if (r.coverage.iocStale) {
      const iocTs = r.coverage.iocStaleFetchedAt;
      const iocStaleMsg = iocTs ? lang === "zh" ? `\u5DF2\u77E5\u6076\u610F\u4ED3\u5E93\uFF08IOC\uFF09\u5217\u8868\u5DF2\u8FC7\u671F\uFF08\u7F13\u5B58\u4E8E ${iocTs}\uFF09\uFF0C\u5237\u65B0\u5931\u8D25\u540E\u4F7F\u7528\u4E86\u672C\u5730\u7F13\u5B58\uFF1B\u8054\u7F51\u540E\u8BF7\u8FD0\u884C \`lurecheck update-ioc\` \u66F4\u65B0\u3002` : `Known-malicious IOC list is stale (cached ${iocTs}) because refresh failed; run \`lurecheck update-ioc\` when online.` : lang === "zh" ? "\u5DF2\u77E5\u6076\u610F\u4ED3\u5E93\uFF08IOC\uFF09\u5217\u8868\u5DF2\u8FC7\u671F\uFF0C\u5237\u65B0\u5931\u8D25\u540E\u4F7F\u7528\u4E86\u672C\u5730\u7F13\u5B58\uFF1B\u8054\u7F51\u540E\u8BF7\u8FD0\u884C `lurecheck update-ioc` \u66F4\u65B0\u3002" : "Known-malicious IOC list is stale because refresh failed; run `lurecheck update-ioc` when online.";
      lines.push(paint("yellow", iocStaleMsg));
    }
  }
  const isTokenInvalid = Boolean(r.tokenInvalid || r.coverage.tokenInvalid);
  if (isTokenInvalid) {
    lines.push(
      paint(
        "yellow",
        lang === "zh" ? "\u914D\u7F6E\u7684 GitHub Token \u88AB\u62D2\u7EDD\uFF08HTTP 401\uFF09\uFF0C\u5DF2\u964D\u7EA7\u4E3A\u533F\u540D\u8BF7\u6C42\uFF08\u6BCF\u5C0F\u65F6 60 \u6B21\uFF09\u3002\u8BF7\u66F4\u65B0 GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\u3002" : "Configured GitHub token was rejected (HTTP 401); fell back to unauthenticated requests (60/hour). Refresh GITHUB_TOKEN or run `gh auth login`."
      )
    );
  }
  const reason = r.failureReason ?? (r.coverage.reason && r.coverage.reason !== "fetch-errors" ? r.coverage.reason : void 0);
  const rawResetAt = r.resetAt ?? r.coverage.resetAt;
  const resetAt = rawResetAt ? sanitizeInlineText(rawResetAt, 80) : void 0;
  if (reason) {
    const hint = failureHint(reason, lang, resetAt, isTokenInvalid);
    if (hint) lines.push(paint("yellow", hint));
  }
  if (r.verdict === "not-found" && r.unauthenticated && !r.npmPackage && !r.pypiPackage) {
    lines.push(
      paint(
        "yellow",
        lang === "zh" ? "\u672A\u8BA4\u8BC1\u65F6\uFF0CGitHub \u5BF9\u79C1\u6709\u4ED3\u5E93\u4E5F\u4F1A\u8FD4\u56DE 404\u3002\u5982\u679C\u8FD9\u662F\u79C1\u6709\u4ED3\u5E93\uFF0C\u8BF7\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\u3002" : "GitHub also returns 404 for private repositories when unauthenticated. If this is a private repo, set GITHUB_TOKEN or run `gh auth login`."
      )
    );
  }
  if (r.verdict === "no-lure-signals") {
    lines.push(
      paint(
        "dim",
        lang === "zh" ? "lurecheck \u68C0\u67E5\u7684\u662F\u6765\u6E90\u548C\u8BF1\u9975\u4FE1\u53F7\uFF0C\u4E0D\u626B\u63CF\u4EE3\u7801\u5185\u5BB9\uFF1B\u5B89\u88C5\u4E0D\u719F\u6089\u7684\u4EE3\u7801\u524D\u4ECD\u5EFA\u8BAE\u7528\u5185\u5BB9\u626B\u63CF\u5668\u6216\u6C99\u7BB1\u3002" : "lurecheck checks provenance and lure signals, not code. Unfamiliar code still deserves a content scanner or a sandbox."
      )
    );
  }
  return lines.join("\n");
}
function skipReasonLabel(reason, lang) {
  switch (reason) {
    case "local-only":
      return lang === "zh" ? "\u4EC5\u672C\u5730\u547D\u4EE4/\u76EE\u5F55\uFF08\u5DF2\u8DF3\u8FC7\uFF09" : "local-only (skipped)";
    case "unsupported-source":
      return lang === "zh" ? "\u5BB9\u5668\u955C\u50CF\u6216\u6682\u4E0D\u652F\u6301\u7684\u542F\u52A8\u65B9\u5F0F\uFF08\u672A\u68C0\u67E5\uFF09" : "container image or unsupported launcher, which lurecheck cannot check (NOT checked)";
    case "non-github-url":
      return lang === "zh" ? "\u975E GitHub \u8FDC\u7A0B\u5730\u5740\uFF08\u5DF2\u8DF3\u8FC7\uFF09" : "non-GitHub remote URL (skipped)";
    case "no-targets":
      return lang === "zh" ? "\u672A\u53D1\u73B0\u53EF\u68C0\u67E5\u76EE\u6807\uFF08\u5DF2\u8DF3\u8FC7\uFF09" : "no checkable targets (skipped)";
  }
}
function formatScanReport(report, lang, color = false) {
  const paint = painter(color);
  const lines = [];
  const scopeText = report.scope === "explicit" ? lang === "zh" ? "\u6307\u5B9A\u8DEF\u5F84" : "explicit paths" : report.scope;
  lines.push(`${paint("bold", "lurecheck scan")} \xB7 ${scopeText}`);
  for (const u of report.unreadable) {
    lines.push(
      paint(
        "yellow",
        lang === "zh" ? `\u65E0\u6CD5\u8BFB\u53D6\uFF0C\u5176\u4E2D\u5185\u5BB9\u672A\u68C0\u67E5\uFF1A${sanitizeInlineText(u.source, Infinity)} [${u.agent}]\uFF08${u.error}\uFF09` : `Could not read, nothing in it was checked: ${sanitizeInlineText(u.source, Infinity)} [${u.agent}] (${u.error})`
      )
    );
  }
  if (report.sources.length === 0) {
    if (report.unreadable.length > 0) return lines.join("\n");
    lines.push(
      paint(
        "dim",
        lang === "zh" ? "\u672A\u53D1\u73B0\u672C\u5730 MCP \u914D\u7F6E\u6587\u4EF6\u6216\u6280\u80FD\u76EE\u5F55\u3002" : "No local MCP config files or skill directories found."
      )
    );
    return lines.join("\n");
  }
  const s = report.summary;
  const summaryLine = lang === "zh" ? `\u53D1\u73B0 ${s.sources} \u4E2A\u914D\u7F6E/\u6280\u80FD\u6E90 \xB7 \u68C0\u67E5 ${s.targets} \u4E2A\u76EE\u6807\uFF08\u53BB\u91CD\u540E ${s.uniqueTargets} \u4E2A\uFF09\xB7 \u8DF3\u8FC7 ${s.skipped} \u4E2A\u672C\u5730\u9879` : `Scanned ${s.sources} source(s) \xB7 ${s.targets} target(s) (${s.uniqueTargets} unique) \xB7 ${s.skipped} skipped`;
  lines.push(paint("dim", summaryLine));
  if (s.targets === 0 && s.skipped === 0) {
    lines.push("");
    lines.push(
      paint(
        "dim",
        lang === "zh" ? "\u5DF2\u626B\u63CF\u7684\u914D\u7F6E\u6587\u4EF6\u4E2D\u672A\u53D1\u73B0\u53EF\u68C0\u67E5\u7684 GitHub \u4ED3\u5E93\u6216 npm \u5305\u3002" : "No GitHub repositories or npm packages were found in the scanned configs."
      )
    );
    return lines.join("\n");
  }
  for (const src of report.sources) {
    if (src.entries.length === 0 && src.skipped.length === 0) continue;
    lines.push("");
    lines.push(`${paint("bold", sanitizeInlineText(src.path, Infinity))} ${paint("dim", `[${src.agent}]`)}`);
    for (const entry of src.entries) {
      const r = entry.result;
      const hideScore = r.verdict === "error" || r.verdict === "not-found" || r.verdict === "incomplete";
      const label = paint(verdictColor(r), paint("bold", verdictLabel(r, lang)));
      const scorePart = hideScore ? "" : ` ${paint("dim", lang === "zh" ? `(${r.score}/100)` : `(score ${r.score}/100)`)}`;
      const subject = resultSubject(r);
      const kindTag = entry.kind === "skill" ? lang === "zh" ? "\u6280\u80FD" : "skill" : "mcp";
      lines.push(
        `  \u2022 ${paint("bold", sanitizeInlineText(entry.name))} ${paint("dim", `(${kindTag}: ${subject})`)} \u2014 ${label}${scorePart}`
      );
      for (const e of r.evidence.slice(0, 3)) {
        const mark = e.severity === "critical" ? paint("red", "\u2716") : paint("yellow", "!");
        lines.push(`      ${mark} ${sanitizeInlineText(e.title[lang], 240)}`);
      }
      if (r.verdict === "incomplete" || r.verdict === "error") {
        const error = localizeCheckError(r, lang);
        if (error) lines.push(paint("dim", `      ${sanitizeInlineText(error, 300)}`));
      }
    }
    for (const sk of src.skipped) {
      const kindTag = sk.kind === "skill" ? lang === "zh" ? "\u6280\u80FD" : "skill" : "mcp";
      lines.push(paint("dim", `  \xB7 ${sanitizeInlineText(sk.name)} (${kindTag}) \u2014 ${skipReasonLabel(sk.reason, lang)}`));
    }
  }
  const rateLimitedEntry = report.results.find(
    (e) => e.result.failureReason === "rate-limit" || e.result.coverage.reason === "rate-limit"
  );
  const tokenInvalid = report.results.some((e) => e.result.tokenInvalid || e.result.coverage.tokenInvalid);
  const warnings = [];
  if (report.truncated && report.uncheckedTargets.length > 0) {
    const unchecked = report.uncheckedTargets.map((t) => sanitizeInlineText(t));
    warnings.push(
      lang === "zh" ? `\u8B66\u544A\uFF1A\u90E8\u5206\u914D\u7F6E\u6216\u6280\u80FD\u7684\u76EE\u6807\u6570\u8D85\u8FC7\u5355\u6B21\u63D0\u53D6\u4E0A\u9650\uFF0C\u4EE5\u4E0B ${unchecked.length} \u4E2A\u76EE\u6807\u672A\u68C0\u67E5\uFF1A${unchecked.join("\u3001")}\u3002\u8BF7\u4F7F\u7528 \`lurecheck check\` \u5355\u72EC\u68C0\u67E5\u3002` : `WARNING: Some configs or skills exceeded the per-entry target extraction limit; ${unchecked.length} target(s) were NOT checked: ${unchecked.join(", ")}. Check them individually with \`lurecheck check\`.`
    );
  }
  if (tokenInvalid) {
    warnings.push(
      lang === "zh" ? "\u914D\u7F6E\u7684 GitHub Token \u88AB\u62D2\u7EDD\uFF08HTTP 401\uFF09\uFF0C\u5DF2\u964D\u7EA7\u4E3A\u533F\u540D\u8BF7\u6C42\uFF08\u6BCF\u5C0F\u65F6 60 \u6B21\uFF09\u3002\u8BF7\u66F4\u65B0 GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\u3002" : "Configured GitHub token was rejected (HTTP 401); fell back to unauthenticated requests (60/hour). Refresh GITHUB_TOKEN or run `gh auth login`."
    );
  }
  if (rateLimitedEntry) {
    const rawResetAt = rateLimitedEntry.result.resetAt ?? rateLimitedEntry.result.coverage.resetAt;
    const resetAt = rawResetAt ? sanitizeInlineText(rawResetAt, 80) : void 0;
    const hint = failureHint("rate-limit", lang, resetAt, tokenInvalid);
    if (hint) warnings.push(hint);
  }
  if (warnings.length > 0) {
    lines.push("");
    for (const w of warnings) lines.push(paint("yellow", w));
  }
  if (s.targets > 0 && s.worstVerdict === "no-lure-signals") {
    lines.push("");
    lines.push(
      paint(
        "dim",
        lang === "zh" ? "lurecheck \u68C0\u67E5\u7684\u662F\u6765\u6E90\u548C\u8BF1\u9975\u4FE1\u53F7\uFF0C\u4E0D\u626B\u63CF\u4EE3\u7801\u5185\u5BB9\uFF1B\u5B89\u88C5\u4E0D\u719F\u6089\u7684\u4EE3\u7801\u524D\u4ECD\u5EFA\u8BAE\u7528\u5185\u5BB9\u626B\u63CF\u5668\u6216\u6C99\u7BB1\u3002" : "lurecheck checks provenance and lure signals, not code. Unfamiliar code still deserves a content scanner or a sandbox."
      )
    );
  }
  return lines.join("\n");
}

export {
  extractTargetsDetailed,
  extractTargetsFromArgvDetailed,
  extractTargets,
  detectLang,
  VERDICT_LABEL,
  resultSubject,
  formatResult,
  formatScanReport
};

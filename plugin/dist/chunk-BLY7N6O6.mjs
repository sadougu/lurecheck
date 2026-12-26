import {
  githubRefFromString,
  parseTarget,
  refFromMatch,
  refKey
} from "./chunk-EEGCGYBC.mjs";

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
  "pip3",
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
var WRAPPERS = /* @__PURE__ */ new Set(["sudo", "env", "time", "nohup", "command", "exec", "nice", "doas", "timeout", "stdbuf", "caffeinate"]);
var SHELLS = /* @__PURE__ */ new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "powershell", "pwsh"]);
var SHELL_VALUE_FLAGS = /* @__PURE__ */ new Set(["-o", "+o", "-O", "+O", "--rcfile", "--init-file"]);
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
  "-F"
]);
var words = (s) => new Set(s.trim().split(/\s+/));
var phrases = (group, subs) => [...words(subs)].map((w) => `${group} ${w}`);
var NPM_NON_FETCH = words(
  "test t tst run run-script start stop restart publish unpublish info view show list ls ll la why explain outdated version whoami login logout config search docs repo bugs help"
);
var NON_FETCH_SUBCOMMANDS = {
  git: words(
    "commit log push status diff show tag branch grep blame annotate notes stash rebase merge cherry-pick revert reset add rm mv describe shortlog rev-parse rev-list reflog bisect switch checkout restore clean gc help version format-patch request-pull send-email cat-file ls-files ls-tree"
  ),
  gh: /* @__PURE__ */ new Set([
    ...words("issue api search browse auth label status project secret variable alias config completion help workflow cache ruleset org ssh-key gpg-key"),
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
  pip3: words("list show freeze check config search index cache inspect hash debug help uninstall"),
  pipx: words("list uninstall environment help"),
  uv: /* @__PURE__ */ new Set([...words("tree version cache help self"), ...phrases("pip", "list show freeze check tree uninstall")]),
  go: words("test vet fmt doc list version env clean help"),
  cargo: words("test publish build run check clippy doc fmt bench login search info tree update clean version help"),
  brew: words("info search list ls home desc uninstall remove rm untap log cat doctor config deps uses outdated help"),
  deno: words("fmt lint doc info task help")
};
var GLOBAL_VALUE_FLAGS = {
  git: words("-C -c --git-dir --work-tree --namespace --super-prefix --config-env --attr-source"),
  gh: words("-R --repo"),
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
var SEGMENT_BREAK = /* @__PURE__ */ new Set(["\n", "\r", ";", "|", "&", "(", ")", "`"]);
function tokenize(command) {
  const segments = [];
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
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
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
      while (i + 1 < command.length && (command[i + 1] === ">" || command[i + 1] === "<" || command[i + 1] === "&")) i++;
      while (i + 1 < command.length && (command[i + 1] === " " || command[i + 1] === "	")) i++;
      let rq = null;
      while (i + 1 < command.length) {
        const nc = command[i + 1];
        if (rq) {
          i++;
          if (nc === rq) rq = null;
        } else if (nc === "'" || nc === '"') {
          rq = nc;
          i++;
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
  return (p.split(/[\\/]/).pop() ?? p).toLowerCase().replace(/\.exe$/, "");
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
function isLocalPath(s) {
  return /^(\.{1,2}(\/|$)|\/|~|[A-Za-z]:\\|file:)/.test(s) || /\.(tgz|tar\.gz)$/.test(s);
}
function isExplicitGithubSpec(spec) {
  if (!spec || spec.startsWith("-") || isLocalPath(spec)) return false;
  return /^(github:|gh:)/i.test(spec) || /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+(#.*)?$/.test(spec);
}
function packageTarget(spec, out, opts) {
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
function runnerPackage(args) {
  const explicit = [];
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i];
    if (a === "-p" || a === "--package") {
      if (args[i + 1]) explicit.push(args[++i]);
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
function findFirstPositional(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") return args[i + 1] ? { value: args[i + 1], index: i + 1 } : null;
    if (a === "<<<" || RUNNER_VALUE_FLAGS.has(a)) {
      i++;
      continue;
    }
    if (!a.startsWith("-")) return { value: a, index: i };
  }
  return null;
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
function analyzeSegment(tokens, out, opts, depth = 0) {
  const t = stripWrappers(tokens);
  if (!t.length) return;
  const verb = basename(t[0]);
  const args = t.slice(1);
  if (verb === "eval" && depth < 3) {
    const scriptArgs = args[0] === "--" ? args.slice(1) : args;
    const script = scriptArgs.join(" ").trim();
    if (script) {
      for (const seg of tokenize(script)) analyzeSegment(seg, out, opts, depth + 1);
    }
    return;
  }
  if (SHELLS.has(verb) && depth < 3) {
    const isPs = verb === "powershell" || verb === "pwsh";
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "<<<") {
        if (args[i + 1]) {
          for (const seg of tokenize(args[i + 1])) analyzeSegment(seg, out, opts, depth + 1);
        }
        return;
      }
      if (a === "--") break;
      const isCmdFlag = isPs ? /^-(c|command)$/i.test(a) : /^-[a-z]*c[a-z]*$/i.test(a);
      if (isCmdFlag) {
        let next = i + 1;
        if (!isPs && args[next] === "--") next++;
        if (args[next]) {
          const script = isPs ? args.slice(next).join(" ") : args[next];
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
      for (const seg of tokenize(args[hsIdx + 1])) analyzeSegment(seg, out, opts, depth + 1);
      return;
    }
  }
  if (!INSTALL_VERBS.has(verb)) return;
  if (!mayFetch(verb, args)) return;
  pushGithubUrls(verb, args, out);
  const sub = positionalArgs(args);
  if (verb === "gh") {
    const ghSub = positionalArgs(args, GLOBAL_VALUE_FLAGS.gh);
    const specs = [];
    if (ghSub[0] === "repo" && (ghSub[1] === "clone" || ghSub[1] === "fork")) specs.push(ghSub[2]);
    if (/^ext(ensions?)?$/.test(ghSub[0] ?? "") && ghSub[1] === "install") specs.push(ghSub[2]);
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
      if (!m || m[1].toLowerCase() === "homebrew") continue;
      if (sub[0] !== "tap" && !m[3]) continue;
      const repo = m[2].startsWith("homebrew-") ? m[2] : `homebrew-${m[2]}`;
      const ref = refFromMatch(m[1], repo);
      if (ref) out.push({ kind: "github", ref, raw: s });
    }
  }
  if (verb === "degit" || verb === "giget") {
    if (sub[0]) packageTarget(sub[0].replace(/^(github:|gh:)/, "github:"), out, { skipCommon: false });
  }
  if (verb === "deno" && (sub[0] === "run" || sub[0] === "install" || sub[0] === "add")) {
    for (const a of args) {
      if (/^npm:/i.test(a)) packageTarget(a.slice(4), out, opts);
    }
  }
  const firstPos = findFirstPositional(args);
  const runner = verb === "npx" || verb === "bunx" || verb === "pnpx" ? args : (verb === "pnpm" || verb === "yarn") && firstPos?.value === "dlx" ? args.slice(firstPos.index + 1) : verb === "npm" && (firstPos?.value === "exec" || firstPos?.value === "x") || verb === "bun" && firstPos?.value === "x" ? args.slice(firstPos.index + 1) : null;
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
  const installSubs = /* @__PURE__ */ new Set(["install", "i", "add", "a", "isntall", "global"]);
  if ((verb === "npm" || verb === "pnpm" || verb === "yarn" || verb === "bun") && sub[0] && installSubs.has(sub[0])) {
    const ddIdx = args.indexOf("--");
    const flagArgs = ddIdx === -1 ? args : args.slice(0, ddIdx);
    const locIdx = flagArgs.indexOf("--location");
    const global = sub[0] === "global" || flagArgs.some((a) => /^-[A-Za-z]*g[A-Za-z]*$/.test(a)) || flagArgs.includes("--global") || flagArgs.includes("--location=global") || locIdx !== -1 && flagArgs[locIdx + 1] === "global";
    const pkgs = sub[0] === "global" ? sub.slice(2) : sub.slice(1);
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
function dedupeTargets(out, limit) {
  const seen = /* @__PURE__ */ new Set();
  const unique = [];
  for (const t of out) {
    const key = t.kind === "github" ? `gh:${refKey(t.ref)}` : `npm:${t.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(t);
  }
  return unique.slice(0, limit);
}
function extractTargets(command, opts = {}) {
  const out = [];
  for (const seg of tokenize(command)) analyzeSegment(seg, out, { skipCommon: opts.skipCommon ?? false });
  return dedupeTargets(out, opts.limit ?? 5);
}
function extractTargetsFromArgv(argv, opts = {}) {
  const out = [];
  analyzeSegment(argv, out, { skipCommon: opts.skipCommon ?? false });
  return dedupeTargets(out, opts.limit ?? 5);
}

// src/report.ts
function detectLang(argLang, env = process.env) {
  const v = (argLang ?? env.LURECHECK_LANG ?? env.LC_ALL ?? env.LANG ?? "").toLowerCase();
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
var COLORS = { red: "\x1B[31m", yellow: "\x1B[33m", green: "\x1B[32m", dim: "\x1B[2m", bold: "\x1B[1m", reset: "\x1B[0m" };
function painter(enabled) {
  return (color, s) => enabled ? `${COLORS[color]}${s}${COLORS.reset}` : s;
}
function verdictColor(v) {
  if (v === "known-malicious" || v === "high") return "red";
  if (v === "review" || v === "incomplete" || v === "error") return "yellow";
  if (v === "no-lure-signals") return "green";
  return "dim";
}
function evidenceLine(e, lang, paint) {
  const mark = e.severity === "critical" ? paint("red", "\u2716") : e.severity === "trust" ? paint("green", "\u2713") : paint("yellow", "!");
  return [`  ${mark} ${e.title[lang]}`, paint("dim", `    ${e.detail[lang]}`)];
}
function resultSubject(r) {
  if (r.npmPackage) return r.repo ? `${r.npmPackage} \u2192 ${r.repo}` : r.npmPackage;
  return r.repo ?? r.target;
}
function formatResult(r, lang, color = false) {
  const paint = painter(color);
  const lines = [];
  const subject = r.npmPackage ? `${r.npmPackage} \u2192 ${r.repo ?? "?"}` : r.repo ?? r.target;
  lines.push(`${paint("bold", "lurecheck")} \xB7 ${subject}`);
  const label = paint(verdictColor(r.verdict), paint("bold", VERDICT_LABEL[r.verdict][lang]));
  const scoreText = lang === "zh" ? `\u98CE\u9669\u5206 ${r.score}/100` : `score ${r.score}/100`;
  lines.push(r.verdict === "error" || r.verdict === "not-found" ? label : `${label}   ${paint("dim", scoreText)}`);
  if (r.error) lines.push(paint("dim", `  ${r.error}`));
  lines.push("");
  for (const e of r.evidence) lines.push(...evidenceLine(e, lang, paint));
  if (r.trust.length) {
    if (r.evidence.length) lines.push("");
    for (const e of r.trust) lines.push(...evidenceLine(e, lang, paint));
  }
  if (r.evidence.length || r.trust.length) lines.push("");
  const cov = r.coverage.complete ? lang === "zh" ? "\u6570\u636E\u5B8C\u6574" : "complete" : lang === "zh" ? `\u7F3A\u5C11\uFF1A${r.coverage.missing.join(", ")}` : `missing: ${r.coverage.missing.join(", ")}`;
  lines.push(
    paint("dim", lang === "zh" ? `\u8986\u76D6\uFF1A${cov} \xB7 \u8C03\u7528 GitHub API ${r.apiCalls} \u6B21` : `Coverage: ${cov} \xB7 ${r.apiCalls} GitHub API calls`)
  );
  if (r.coverage.reason === "rate-limit") {
    lines.push(
      paint(
        "yellow",
        lang === "zh" ? "GitHub API \u989D\u5EA6\u4E0D\u591F\u3002\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\uFF0C\u989D\u5EA6\u4F1A\u4ECE\u6BCF\u5C0F\u65F6 60 \u6B21\u63D0\u9AD8\u5230 5,000 \u6B21\u3002" : "Ran out of GitHub API quota. Set GITHUB_TOKEN or run `gh auth login` to go from 60 to 5,000 requests per hour."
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

export {
  extractTargets,
  extractTargetsFromArgv,
  detectLang,
  VERDICT_LABEL,
  resultSubject,
  formatResult
};

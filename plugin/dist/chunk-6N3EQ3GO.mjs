#!/usr/bin/env node
import { createRequire as __lcCreateRequire } from 'node:module'; const require = __lcCreateRequire(import.meta.url);
import {
  detectLang,
  extractTargets,
  formatResult
} from "./chunk-4PI7IACE.mjs";
import {
  Checker,
  EXIT_CODES,
  Http,
  IOC_SOURCES,
  IocStore,
  VERDICT_RANK,
  checkerOptionsFromEnv,
  defaultCacheDir
} from "./chunk-VSSPT2R2.mjs";

// src/cli.ts
var VERSION = "0.1.0";
var HELP = `lurecheck ${VERSION} \u2014 is this repo, skill or MCP server what it claims to be?

Usage
  lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc]
      target: owner/repo, a GitHub URL, github:owner/repo, npm:<package> or a package name
  lurecheck parse "<shell command>"     show which repos/packages a command would install
  lurecheck hook                        agent hook: reads the hook JSON on stdin
  lurecheck mcp                         run the MCP server (stdio)
  lurecheck update-ioc                  refresh the public malicious-repo lists

Exit codes: 0 no lure signals \xB7 1 error/not found \xB7 2 review \xB7 3 high risk \xB7 4 incomplete
GitHub token: GITHUB_TOKEN, GH_TOKEN or \`gh auth login\` (60 \u2192 5,000 requests/hour).`;
function parseFlags(args) {
  const f = { json: false, lang: null, noIoc: false, positional: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--json") f.json = true;
    else if (a === "--no-ioc") f.noIoc = true;
    else if (a === "--lang") f.lang = args[++i] ?? null;
    else if (a.startsWith("--lang=")) f.lang = a.slice(7);
    else f.positional.push(a);
  }
  return f;
}
async function cmdCheck(flags) {
  if (flags.positional.length === 0) {
    console.error("lurecheck check: give at least one target, e.g. lurecheck check owner/repo");
    return 1;
  }
  const lang = detectLang(flags.lang);
  const checker = new Checker({ ...checkerOptionsFromEnv(), ...flags.noIoc ? { ioc: null } : {} });
  const results = [];
  for (const t of flags.positional) results.push(await checker.check(t));
  if (flags.json || !process.stdout.isTTY) {
    process.stdout.write(`${JSON.stringify(results.length === 1 ? results[0] : results, null, 2)}
`);
  } else {
    const color = !process.env.NO_COLOR;
    process.stdout.write(`${results.map((r) => formatResult(r, lang, color)).join("\n\n")}
`);
  }
  const worst = results.reduce((w, r) => VERDICT_RANK[r.verdict] > VERDICT_RANK[w.verdict] ? r : w);
  return EXIT_CODES[worst.verdict];
}
function cmdParse(flags) {
  const targets = extractTargets(flags.positional.join(" "));
  process.stdout.write(`${JSON.stringify(targets, null, 2)}
`);
  return 0;
}
async function cmdUpdateIoc() {
  const http = new Http({ cacheDir: defaultCacheDir() });
  let failed = 0;
  for (const src of IOC_SOURCES) {
    const { response } = await http.get(src.url, { Accept: "text/plain" }, 0);
    if (response.status !== 200) {
      failed++;
      console.error(`\u2716 ${src.id}: HTTP ${response.status}`);
    }
  }
  const store = await IocStore.load(http);
  console.log(`IOC entries: ${store.size.toLocaleString("en")} from ${store.loaded.join(", ") || "none"}`);
  for (const src of IOC_SOURCES) console.log(`  \xB7 ${src.attribution}`);
  return failed ? 1 : 0;
}
async function main(argv) {
  const [cmd, ...rest] = argv;
  const flags = parseFlags(rest);
  switch (cmd) {
    case "check":
      return cmdCheck(flags);
    case "parse":
      return cmdParse(flags);
    case "hook": {
      const { runHook } = await import("./hook-ZT3O2D7C.mjs");
      return runHook(rest);
    }
    case "mcp": {
      const { runMcpServer } = await import("./mcp-UXDTB5FB.mjs");
      await runMcpServer();
      return -1;
    }
    case "update-ioc":
      return cmdUpdateIoc();
    case "--version":
    case "-v":
      console.log(VERSION);
      return 0;
    case void 0:
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return 0;
    default:
      return cmdCheck(parseFlags(argv));
  }
}

export {
  VERSION,
  main
};

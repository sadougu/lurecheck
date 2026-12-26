import {
  detectLang,
  extractTargets,
  formatResult
} from "./chunk-7E3XU7BI.mjs";
import {
  Checker,
  EXIT_CODES,
  Http,
  IOC_SOURCES,
  IocStore,
  VERDICT_RANK,
  checkerOptionsFromEnv,
  defaultCacheDir,
  mapLimited
} from "./chunk-F44Z7YLF.mjs";

// src/cli.ts
var VERSION = "0.1.4";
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
  const f = {
    json: false,
    lang: null,
    noIoc: false,
    help: false,
    unknown: [],
    positional: []
  };
  let restPositional = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (restPositional) {
      f.positional.push(a);
    } else if (a === "--") {
      restPositional = true;
    } else if (a === "--json") {
      f.json = true;
    } else if (a === "--no-ioc") {
      f.noIoc = true;
    } else if (a === "--help" || a === "-h") {
      f.help = true;
    } else if (a === "--lang") {
      f.lang = args[++i] ?? null;
    } else if (a.startsWith("--lang=")) {
      f.lang = a.slice(7);
    } else if (a.startsWith("-")) {
      f.unknown.push(a);
    } else {
      f.positional.push(a);
    }
  }
  return f;
}
async function cmdCheck(flags) {
  if (flags.help) {
    console.log(HELP);
    return 0;
  }
  if (flags.unknown.length > 0) {
    console.error(`lurecheck check: unknown option(s): ${flags.unknown.join(", ")}`);
    return 1;
  }
  if (flags.positional.length === 0) {
    console.error("lurecheck check: give at least one target, e.g. lurecheck check owner/repo");
    return 1;
  }
  const lang = detectLang(flags.lang);
  const checker = new Checker({
    ...checkerOptionsFromEnv(),
    ...flags.noIoc ? { ioc: null } : {}
  });
  const results = await mapLimited(flags.positional, 4, (t) => checker.check(t));
  if (flags.json || !process.stdout.isTTY) {
    process.stdout.write(
      `${JSON.stringify(results.length === 1 ? results[0] : results, null, 2)}
`
    );
  } else {
    const color = !process.env.NO_COLOR;
    process.stdout.write(`${results.map((r) => formatResult(r, lang, color)).join("\n\n")}
`);
  }
  const worst = results.reduce(
    (w, r) => VERDICT_RANK[r.verdict] > VERDICT_RANK[w.verdict] ? r : w
  );
  return EXIT_CODES[worst.verdict];
}
function cmdParse(args) {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log(HELP);
    return 0;
  }
  const cmdArgs = args[0] === "--" ? args.slice(1) : args;
  const targets = extractTargets(cmdArgs.join(" "));
  process.stdout.write(`${JSON.stringify(targets, null, 2)}
`);
  return 0;
}
async function cmdUpdateIoc(args) {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return 0;
  }
  const http = new Http({ cacheDir: defaultCacheDir() });
  let failed = 0;
  for (const src of IOC_SOURCES) {
    try {
      const { response } = await http.get(src.url, { Accept: "text/plain" }, 0);
      if (response.status !== 200) {
        failed++;
        console.error(`\u2716 ${src.id}: HTTP ${response.status}`);
      }
    } catch (err) {
      failed++;
      console.error(`\u2716 ${src.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const store = await IocStore.load(http);
  const sources = [...store.loaded, ...store.stale.map((id) => `${id} (stale)`)];
  console.log(
    `IOC entries: ${store.size.toLocaleString("en")} from ${sources.join(", ") || "none"}`
  );
  for (const src of IOC_SOURCES) console.log(`  \xB7 ${src.attribution}`);
  return failed ? 1 : 0;
}
async function main(argv) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "check":
      return cmdCheck(parseFlags(rest));
    case "parse":
      return cmdParse(rest);
    case "hook": {
      const { runHook } = await import("./hook-MALJCZEQ.mjs");
      return runHook(rest);
    }
    case "mcp": {
      const { runMcpServer } = await import("./mcp-R5JHWR5U.mjs");
      await runMcpServer();
      return -1;
    }
    case "update-ioc":
      return cmdUpdateIoc(rest);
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

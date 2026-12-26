import { Checker, checkerOptionsFromEnv } from "./check.js";
import { defaultCacheDir, Http } from "./github/http.js";
import { extractTargets } from "./parse-command.js";
import { detectLang, formatResult, formatScanReport } from "./report.js";
import { scanLocalConfigs, ScanPathError } from "./scan.js";
import { EXIT_CODES, VERDICT_RANK } from "./score.js";
import { IOC_SOURCES, IocStore } from "./sources/ioc.js";
import type { ScanScope } from "./types.js";
import { mapLimited } from "./util.js";

const VERSION = "0.1.4";

const HELP = `lurecheck ${VERSION} — is this repo, skill or MCP server what it claims to be?

Usage
  lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc]
      target: owner/repo, a GitHub URL, github:owner/repo, npm:<package>, pypi:<package> or a package name
  lurecheck scan [path...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc]
      audit local MCP configs and skill directories (auto-discovers when no paths are given)
  lurecheck parse "<shell command>"     show which repos/packages a command would install
  lurecheck hook                        agent hook: reads the hook JSON on stdin
  lurecheck mcp                         run the MCP server (stdio)
  lurecheck update-ioc                  refresh the public malicious-repo lists

Exit codes: 0 no lure signals · 1 error/not found · 2 review · 3 high risk · 4 incomplete
GitHub token: GITHUB_TOKEN, GH_TOKEN or \`gh auth login\` (60 → 5,000 requests/hour).`;

interface Flags {
  json: boolean;
  lang: string | null;
  noIoc: boolean;
  scope: string | null;
  help: boolean;
  unknown: string[];
  positional: string[];
}

function parseFlags(args: string[]): Flags {
  const f: Flags = { json: false, lang: null, noIoc: false, scope: null, help: false, unknown: [], positional: [] };
  let restPositional = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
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
    } else if (a === "--scope") {
      f.scope = args[++i] ?? "";
    } else if (a.startsWith("--scope=")) {
      f.scope = a.slice(8);
    } else if (a.startsWith("-")) {
      f.unknown.push(a);
    } else {
      f.positional.push(a);
    }
  }
  return f;
}

async function cmdCheck(flags: Flags): Promise<number> {
  if (flags.help) {
    console.log(HELP);
    return 0;
  }
  const unknown = flags.scope !== null ? [...flags.unknown, "--scope"] : flags.unknown;
  if (unknown.length > 0) {
    console.error(`lurecheck check: unknown option(s): ${unknown.join(", ")}`);
    return 1;
  }
  if (flags.positional.length === 0) {
    console.error("lurecheck check: give at least one target, e.g. lurecheck check owner/repo");
    return 1;
  }
  const lang = detectLang(flags.lang);
  const checker = new Checker({ ...checkerOptionsFromEnv(), ...(flags.noIoc ? { ioc: null } : {}) });
  const results = await mapLimited(flags.positional, 4, (t) => checker.check(t));

  if (flags.json || !process.stdout.isTTY) {
    process.stdout.write(`${JSON.stringify(results.length === 1 ? results[0] : results, null, 2)}\n`);
  } else {
    const color = !process.env.NO_COLOR;
    process.stdout.write(`${results.map((r) => formatResult(r, lang, color)).join("\n\n")}\n`);
  }
  const worst = results.reduce((w, r) => (VERDICT_RANK[r.verdict] > VERDICT_RANK[w.verdict] ? r : w));
  return EXIT_CODES[worst.verdict];
}

const VALID_SCOPES = new Set<ScanScope>(["user", "project", "all"]);

async function cmdScan(flags: Flags): Promise<number> {
  if (flags.help) {
    console.log(HELP);
    return 0;
  }
  if (flags.unknown.length > 0) {
    console.error(`lurecheck scan: unknown option(s): ${flags.unknown.join(", ")}`);
    return 1;
  }
  let scope: ScanScope = "all";
  if (flags.scope !== null) {
    if (!VALID_SCOPES.has(flags.scope as ScanScope)) {
      console.error(`lurecheck scan: invalid --scope "${flags.scope}" (expected user, project, or all)`);
      return 1;
    }
    scope = flags.scope as ScanScope;
  }

  const lang = detectLang(flags.lang);
  const checker = new Checker({ ...checkerOptionsFromEnv(), ...(flags.noIoc ? { ioc: null } : {}) });
  let report;
  try {
    report = await scanLocalConfigs(checker, {
      paths: flags.positional.length > 0 ? flags.positional : undefined,
      scope,
    });
  } catch (err) {
    if (err instanceof ScanPathError) {
      console.error(`lurecheck scan: ${err.message}`);
      return 1;
    }
    throw err;
  }

  if (flags.json || !process.stdout.isTTY) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const color = !process.env.NO_COLOR;
    process.stdout.write(`${formatScanReport(report, lang, color)}\n`);
  }
  const code = report.summary.worstVerdict ? EXIT_CODES[report.summary.worstVerdict] : 0;
  return code === 0 && report.unreadable.length > 0 ? EXIT_CODES.incomplete : code;
}

function cmdParse(args: string[]): number {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log(HELP);
    return 0;
  }
  const cmdArgs = args[0] === "--" ? args.slice(1) : args;
  const targets = extractTargets(cmdArgs.join(" "));
  process.stdout.write(`${JSON.stringify(targets, null, 2)}\n`);
  return 0;
}

async function cmdUpdateIoc(args: string[]): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return 0;
  }
  // ttl 0 forces revalidation against the source.
  const http = new Http({ cacheDir: defaultCacheDir() });
  let failed = 0;
  for (const src of IOC_SOURCES) {
    try {
      const { response } = await http.get(src.url, { Accept: "text/plain" }, 0);
      if (response.status !== 200) {
        failed++;
        console.error(`✖ ${src.id}: HTTP ${response.status}`);
      }
    } catch (err) {
      failed++;
      console.error(`✖ ${src.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const store = await IocStore.load(http);
  const sources = [...store.loaded, ...store.stale.map((id) => `${id} (stale)`)];
  console.log(`IOC entries: ${store.size.toLocaleString("en")} from ${sources.join(", ") || "none"}`);
  for (const src of IOC_SOURCES) console.log(`  · ${src.attribution}`);
  return failed ? 1 : 0;
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "check":
      return cmdCheck(parseFlags(rest));
    case "scan":
      return cmdScan(parseFlags(rest));
    case "parse":
      return cmdParse(rest);
    case "hook": {
      const { runHook } = await import("./hook.js");
      return runHook(rest);
    }
    case "mcp": {
      const { runMcpServer } = await import("./mcp.js");
      await runMcpServer();
      return -1; // keep running
    }
    case "update-ioc":
      return cmdUpdateIoc(rest);
    case "--version":
    case "-v":
      console.log(VERSION);
      return 0;
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return 0;
    default:
      // `lurecheck owner/repo` is a shortcut for `lurecheck check owner/repo`.
      return cmdCheck(parseFlags(argv));
  }
}

export { VERSION };

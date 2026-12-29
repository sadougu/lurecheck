import { Checker, checkerOptionsFromEnv } from "./check.js";
import { defaultCacheDir, Http } from "./github/http.js";
import {
  cliHelpText,
  cliInvalidScanAgentError,
  cliInvalidScopeError,
  cliLangError,
  cliMissingTargetError,
  cliUnknownOptionsError,
  parseLang,
} from "./i18n.js";
import { extractTargets, HOOK_EXTRACT_OPTIONS } from "./parse-command.js";
import { detectLang, formatInspectReport, formatResult, formatScanReport } from "./report.js";
import {
  inspectLocalConfigs,
  KNOWN_SCAN_AGENTS,
  resolveScanAgentName,
  ScanPathError,
  scanLocalConfigs,
} from "./scan.js";
import { EXIT_CODES, VERDICT_RANK } from "./score.js";
import { IOC_SOURCES, IocStore } from "./sources/ioc.js";
import type { InspectReport, Lang, ScanReport, ScanScope } from "./types.js";
import { mapLimited } from "./util.js";

const VERSION = "0.1.8";

type LangError = { kind: "missing" } | { kind: "unsupported"; value: string };

interface Flags {
  json: boolean;
  lang: Lang | null;
  langError: LangError | null;
  noIoc: boolean;
  scope: string | null;
  inspect: boolean;
  noSkills: boolean;
  agents: string[];
  agentError: boolean;
  scanOnly: string[];
  help: boolean;
  unknown: string[];
  positional: string[];
}

/** Looks like a BCP-47-ish language code (e.g. "en", "zh", "fr", "zh-CN"), not a repo/URL/flag. */
const LANG_TOKEN_RE = /^[a-z]{2,3}(?:[-_][a-z0-9]{2,4})*$/i;

function applyLangValue(f: Flags, raw: string | null): void {
  if (raw === null || !raw.trim()) {
    f.langError = { kind: "missing" };
    return;
  }
  const parsed = parseLang(raw);
  if (parsed) {
    f.lang = parsed;
    f.langError = null;
  } else {
    f.langError = { kind: "unsupported", value: raw };
  }
}

function parseFlags(args: string[]): Flags {
  const f: Flags = {
    json: false,
    lang: null,
    langError: null,
    noIoc: false,
    scope: null,
    inspect: false,
    noSkills: false,
    agents: [],
    agentError: false,
    scanOnly: [],
    help: false,
    unknown: [],
    positional: [],
  };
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
      const next = args[i + 1];
      if (!next || next.startsWith("-") || !LANG_TOKEN_RE.test(next)) {
        applyLangValue(f, null);
      } else {
        i++;
        applyLangValue(f, next);
      }
    } else if (a.startsWith("--lang=")) {
      applyLangValue(f, a.slice(7));
    } else if (a === "--scope") {
      f.scope = args[++i] ?? "";
      f.scanOnly.push("--scope");
    } else if (a.startsWith("--scope=")) {
      f.scope = a.slice(8);
      f.scanOnly.push("--scope");
    } else if (a === "--inspect" || a === "--dry-run") {
      f.inspect = true;
      f.scanOnly.push(a);
    } else if (a === "--no-skills") {
      f.noSkills = true;
      f.scanOnly.push("--no-skills");
    } else if (a === "--agent") {
      f.scanOnly.push("--agent");
      const next = args[i + 1];
      if (!next || next.startsWith("-") || !next.trim()) {
        f.agentError = true;
      } else {
        i++;
        f.agents.push(next.trim());
      }
    } else if (a.startsWith("--agent=")) {
      f.scanOnly.push("--agent");
      const raw = a.slice(8).trim();
      if (!raw) {
        f.agentError = true;
      } else {
        f.agents.push(raw);
      }
    } else if (a.startsWith("-")) {
      f.unknown.push(a);
    } else {
      f.positional.push(a);
    }
  }
  return f;
}

type CommandGuardResult = { ok: true; lang: Lang } | { ok: false; exitCode: number };

function validateCommandFlags(
  command: "check" | "scan" | "inspect",
  flags: Flags,
  allowScanFlags: boolean,
): CommandGuardResult {
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(cliHelpText(VERSION, lang));
    return { ok: false, exitCode: 0 };
  }
  if (flags.langError) {
    console.error(cliLangError(command, flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return { ok: false, exitCode: 1 };
  }
  const unknown = !allowScanFlags && flags.scanOnly.length > 0 ? [...flags.unknown, ...flags.scanOnly] : flags.unknown;
  if (unknown.length > 0) {
    console.error(cliUnknownOptionsError(command, unknown, lang));
    return { ok: false, exitCode: 1 };
  }
  return { ok: true, lang };
}

async function cmdCheck(flags: Flags): Promise<number> {
  const guard = validateCommandFlags("check", flags, false);
  if (!guard.ok) return guard.exitCode;
  const { lang } = guard;
  if (flags.positional.length === 0) {
    console.error(cliMissingTargetError(lang));
    return 1;
  }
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

async function cmdScan(flags: Flags, command: "scan" | "inspect" = "scan"): Promise<number> {
  const guard = validateCommandFlags(command, flags, true);
  if (!guard.ok) return guard.exitCode;
  const { lang } = guard;
  if (flags.agentError) {
    console.error(cliInvalidScanAgentError(null, KNOWN_SCAN_AGENTS, lang, command));
    return 1;
  }
  for (const agent of flags.agents) {
    if (resolveScanAgentName(agent) === null) {
      console.error(cliInvalidScanAgentError(agent, KNOWN_SCAN_AGENTS, lang, command));
      return 1;
    }
  }
  let scope: ScanScope = "all";
  if (flags.scope !== null) {
    if (!VALID_SCOPES.has(flags.scope as ScanScope)) {
      console.error(cliInvalidScopeError(flags.scope, lang, command));
      return 1;
    }
    scope = flags.scope as ScanScope;
  }

  const commonOpts = {
    paths: flags.positional.length > 0 ? flags.positional : undefined,
    scope,
    includeSkills: !flags.noSkills,
    agents: flags.agents.length > 0 ? flags.agents : undefined,
  };

  if (flags.inspect) {
    let report: InspectReport;
    try {
      report = inspectLocalConfigs(commonOpts);
    } catch (err) {
      if (err instanceof ScanPathError) {
        console.error(`lurecheck ${command}: ${err.message}`);
        return 1;
      }
      throw err;
    }
    if (flags.json || !process.stdout.isTTY) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      const color = !process.env.NO_COLOR;
      process.stdout.write(`${formatInspectReport(report, lang, color)}\n`);
    }
    return report.unreadable.length > 0 || report.truncated ? EXIT_CODES.incomplete : 0;
  }

  const checker = new Checker({ ...checkerOptionsFromEnv(), ...(flags.noIoc ? { ioc: null } : {}) });
  let report: ScanReport;
  try {
    report = await scanLocalConfigs(checker, commonOpts);
  } catch (err) {
    if (err instanceof ScanPathError) {
      console.error(`lurecheck ${command}: ${err.message}`);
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
  return code === 0 && (report.unreadable.length > 0 || report.truncated) ? EXIT_CODES.incomplete : code;
}

function cmdParse(args: string[]): number {
  let mode: "hook" | "all" = "hook";
  let sawDoubleDash = false;
  let i = 0;
  while (i < args.length) {
    const a = args[i]!;
    if (a === "--") {
      sawDoubleDash = true;
      i++;
      break;
    }
    if (a === "--all") {
      mode = "all";
      i++;
    } else if (a === "--hook") {
      mode = "hook";
      i++;
    } else if (i === 0 && args.length === 1 && (a === "--help" || a === "-h")) {
      console.log(cliHelpText(VERSION, detectLang(null)));
      return 0;
    } else {
      break;
    }
  }
  let cmdArgs = args.slice(i);
  // Also allow trailing `--all` / `--hook` after a single quoted command string (e.g. `lurecheck parse "npm i x" --all`).
  if (
    !sawDoubleDash &&
    cmdArgs.length >= 2 &&
    /\s/.test(cmdArgs[0]!) &&
    cmdArgs.slice(1).every((a) => a === "--all" || a === "--hook")
  ) {
    for (const flag of cmdArgs.slice(1)) mode = flag === "--all" ? "all" : "hook";
    cmdArgs = [cmdArgs[0]!];
  }
  const targets =
    mode === "all" ? extractTargets(cmdArgs.join(" ")) : extractTargets(cmdArgs.join(" "), HOOK_EXTRACT_OPTIONS);
  process.stdout.write(`${JSON.stringify(targets, null, 2)}\n`);
  return 0;
}

async function cmdUpdateIoc(args: string[]): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(cliHelpText(VERSION, detectLang(null)));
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
      return cmdScan(parseFlags(rest), "scan");
    case "inspect":
      return cmdScan({ ...parseFlags(rest), inspect: true }, "inspect");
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
    case "-h": {
      const helpFlags = parseFlags(rest);
      console.log(cliHelpText(VERSION, helpFlags.lang ?? detectLang(null)));
      return 0;
    }
    default:
      // `lurecheck owner/repo` is a shortcut for `lurecheck check owner/repo`.
      return cmdCheck(parseFlags(argv));
  }
}

export { VERSION };

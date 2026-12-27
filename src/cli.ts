import { Checker, checkerOptionsFromEnv } from "./check.js";
import { defaultCacheDir, Http } from "./github/http.js";
import {
  cliHelpText,
  cliInvalidScopeError,
  cliInvalidSetupAgentError,
  cliInvalidSetupScopeError,
  cliLangError,
  cliMissingCommandError,
  cliMissingTargetError,
  cliUnknownOptionsError,
  parseLang,
} from "./i18n.js";
import { extractTargets } from "./parse-command.js";
import { detectLang, formatResult, formatScanReport } from "./report.js";
import { ScanPathError, scanLocalConfigs } from "./scan.js";
import { EXIT_CODES, VERDICT_RANK } from "./score.js";
import { IOC_SOURCES, IocStore } from "./sources/ioc.js";
import type { Lang, ScanReport, ScanScope } from "./types.js";
import { mapLimited } from "./util.js";

const VERSION = "0.1.6";

type LangError = { kind: "missing" } | { kind: "unsupported"; value: string };

interface Flags {
  json: boolean;
  lang: Lang | null;
  langError: LangError | null;
  noIoc: boolean;
  scope: string | null;
  help: boolean;
  unknown: string[];
  positional: string[];
}

/** Looks like a BCP-47-ish language code (e.g. "en", "zh", "fr", "zh-CN"), not a repo/URL/flag. */
const LANG_TOKEN_RE = /^[a-z]{2,3}(?:[-_][a-z0-9]{2,4})*$/i;

function parseFlags(args: string[]): Flags {
  const f: Flags = {
    json: false,
    lang: null,
    langError: null,
    noIoc: false,
    scope: null,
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
        f.langError = { kind: "missing" };
      } else {
        i++;
        const parsed = parseLang(next);
        if (parsed) {
          f.lang = parsed;
          f.langError = null;
        } else {
          f.langError = { kind: "unsupported", value: next };
        }
      }
    } else if (a.startsWith("--lang=")) {
      const raw = a.slice(7);
      if (!raw.trim()) {
        f.langError = { kind: "missing" };
      } else {
        const parsed = parseLang(raw);
        if (parsed) {
          f.lang = parsed;
          f.langError = null;
        } else {
          f.langError = { kind: "unsupported", value: raw };
        }
      }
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
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(cliHelpText(VERSION, lang));
    return 0;
  }
  if (flags.langError) {
    console.error(cliLangError("check", flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return 1;
  }
  const unknown = flags.scope !== null ? [...flags.unknown, "--scope"] : flags.unknown;
  if (unknown.length > 0) {
    console.error(cliUnknownOptionsError("check", unknown, lang));
    return 1;
  }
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

async function cmdScan(flags: Flags): Promise<number> {
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(cliHelpText(VERSION, lang));
    return 0;
  }
  if (flags.langError) {
    console.error(cliLangError("scan", flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return 1;
  }
  if (flags.unknown.length > 0) {
    console.error(cliUnknownOptionsError("scan", flags.unknown, lang));
    return 1;
  }
  let scope: ScanScope = "all";
  if (flags.scope !== null) {
    if (!VALID_SCOPES.has(flags.scope as ScanScope)) {
      console.error(cliInvalidScopeError(flags.scope, lang));
      return 1;
    }
    scope = flags.scope as ScanScope;
  }

  const checker = new Checker({ ...checkerOptionsFromEnv(), ...(flags.noIoc ? { ioc: null } : {}) });
  let report: ScanReport;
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
  return code === 0 && (report.unreadable.length > 0 || report.truncated) ? EXIT_CODES.incomplete : code;
}

function cmdParse(args: string[]): number {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log(cliHelpText(VERSION, detectLang(null)));
    return 0;
  }
  const cmdArgs = args[0] === "--" ? args.slice(1) : args;
  const targets = extractTargets(cmdArgs.join(" "));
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

interface SetupFlags {
  json: boolean;
  lang: Lang | null;
  langError: LangError | null;
  scope: string | null;
  command: string | null;
  commandMissing: boolean;
  dryRun: boolean;
  verify: boolean;
  help: boolean;
  unknown: string[];
  positional: string[];
}

function parseSetupFlags(args: string[], allowVerify: boolean): SetupFlags {
  const f: SetupFlags = {
    json: false,
    lang: null,
    langError: null,
    scope: null,
    command: null,
    commandMissing: false,
    dryRun: false,
    verify: false,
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
    } else if (a === "--dry-run") {
      f.dryRun = true;
    } else if (a === "--verify" && allowVerify) {
      f.verify = true;
    } else if (a === "--help" || a === "-h") {
      f.help = true;
    } else if (a === "--lang") {
      const next = args[i + 1];
      if (!next || next.startsWith("-") || !LANG_TOKEN_RE.test(next)) {
        f.langError = { kind: "missing" };
      } else {
        i++;
        const parsed = parseLang(next);
        if (parsed) {
          f.lang = parsed;
          f.langError = null;
        } else {
          f.langError = { kind: "unsupported", value: next };
        }
      }
    } else if (a.startsWith("--lang=")) {
      const raw = a.slice(7);
      if (!raw.trim()) {
        f.langError = { kind: "missing" };
      } else {
        const parsed = parseLang(raw);
        if (parsed) {
          f.lang = parsed;
          f.langError = null;
        } else {
          f.langError = { kind: "unsupported", value: raw };
        }
      }
    } else if (a === "--scope") {
      f.scope = args[++i] ?? "";
    } else if (a.startsWith("--scope=")) {
      f.scope = a.slice(8);
    } else if (a === "--command") {
      const next = args[i + 1];
      if (!next?.trim() || next.startsWith("-")) {
        f.commandMissing = true;
      } else {
        i++;
        f.command = next;
        f.commandMissing = false;
      }
    } else if (a.startsWith("--command=")) {
      const raw = a.slice(10);
      if (!raw.trim()) {
        f.commandMissing = true;
      } else {
        f.command = raw;
        f.commandMissing = false;
      }
    } else if (a.startsWith("-")) {
      f.unknown.push(a);
    } else {
      f.positional.push(a);
    }
  }
  return f;
}

async function cmdSetupOrUninstall(action: "setup" | "uninstall", args: string[]): Promise<number> {
  const flags = parseSetupFlags(args, action === "setup");
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(cliHelpText(VERSION, lang));
    return 0;
  }
  if (flags.langError) {
    console.error(cliLangError(action, flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return 1;
  }
  if (flags.unknown.length > 0) {
    console.error(cliUnknownOptionsError(action, flags.unknown, lang));
    return 1;
  }
  if (flags.commandMissing) {
    console.error(cliMissingCommandError(action, lang));
    return 1;
  }

  let scope: "user" | "project" = "user";
  if (flags.scope !== null) {
    if (flags.scope !== "user" && flags.scope !== "project") {
      console.error(cliInvalidSetupScopeError(action, flags.scope, lang));
      return 1;
    }
    scope = flags.scope;
  }

  const { formatSetupReport, runSetup, runUninstall, SUPPORTED_AGENTS } = await import("./setup.js");
  type Agent = (typeof SUPPORTED_AGENTS)[number];
  const validAgents = new Set<string>(SUPPORTED_AGENTS);

  const selected: Agent[] = [];
  const rawTargets = flags.positional.length === 0 ? ["all"] : flags.positional;
  for (const raw of rawTargets) {
    const normalized = raw.toLowerCase();
    if (normalized === "all") {
      for (const a of SUPPORTED_AGENTS) {
        if (!selected.includes(a)) selected.push(a);
      }
    } else if (validAgents.has(normalized)) {
      const agent = normalized as Agent;
      if (!selected.includes(agent)) selected.push(agent);
    } else {
      console.error(cliInvalidSetupAgentError(action, raw, lang));
      return 1;
    }
  }

  const report =
    action === "setup"
      ? await runSetup({
          agents: selected,
          scope,
          command: flags.command ?? undefined,
          dryRun: flags.dryRun,
          verify: flags.verify,
          lang,
        })
      : await runUninstall({
          agents: selected,
          scope,
          command: flags.command ?? undefined,
          dryRun: flags.dryRun,
          lang,
        });

  if (flags.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const text = `${formatSetupReport(report, lang)}\n`;
    if (report.ok) {
      process.stdout.write(text);
    } else {
      process.stderr.write(text);
    }
  }
  return report.ok ? 0 : 1;
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "check":
      return cmdCheck(parseFlags(rest));
    case "scan":
      return cmdScan(parseFlags(rest));
    case "setup":
      return cmdSetupOrUninstall("setup", rest);
    case "uninstall":
      return cmdSetupOrUninstall("uninstall", rest);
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

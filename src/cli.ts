import { Checker, checkerOptionsFromEnv } from "./check.js";
import { defaultCacheDir, Http } from "./github/http.js";
import {
  cliCheckProgress,
  cliFormatError,
  cliHelpText,
  cliInvalidScopeError,
  cliLangError,
  cliMissingTargetError,
  cliScanDiscoverProgress,
  cliScanProgress,
  cliUnknownOptionsError,
  cliUpdateIocProgress,
  type FormatFlagError,
  parseLang,
} from "./i18n.js";
import { extractTargets } from "./parse-command.js";
import { ProgressReporter } from "./progress.js";
import { detectLang, formatResults, formatScanReport } from "./report.js";
import { ScanPathError, scanLocalConfigs } from "./scan.js";
import { EXIT_CODES, VERDICT_RANK } from "./score.js";
import { IOC_SOURCES, IocStore } from "./sources/ioc.js";
import type { Lang, ScanReport, ScanScope } from "./types.js";
import { mapLimited } from "./util.js";

const VERSION = "0.1.8";

export type OutputFormat = "text" | "json" | "jsonl";

const VALID_FORMATS = new Set<OutputFormat>(["text", "json", "jsonl"]);
const CHECK_FORMATS: readonly OutputFormat[] = ["text", "json", "jsonl"];
const SCAN_FORMATS: readonly OutputFormat[] = ["text", "json"];

type LangError = { kind: "missing" } | { kind: "unsupported"; value: string };

interface Flags {
  format: OutputFormat | null;
  formatSource: string | null;
  formatError: FormatFlagError | null;
  lang: Lang | null;
  langError: LangError | null;
  noIoc: boolean;
  noProgress: boolean;
  scope: string | null;
  help: boolean;
  unknown: string[];
  positional: string[];
}

/** Looks like a BCP-47-ish language code (e.g. "en", "zh", "fr", "zh-CN"), not a repo/URL/flag. */
const LANG_TOKEN_RE = /^[a-z]{2,3}(?:[-_][a-z0-9]{2,4})*$/i;

function parseFlags(args: string[]): Flags {
  const f: Flags = {
    format: null,
    formatSource: null,
    formatError: null,
    lang: null,
    langError: null,
    noIoc: false,
    noProgress: false,
    scope: null,
    help: false,
    unknown: [],
    positional: [],
  };

  const applyFormat = (next: OutputFormat, sourceFlag: string) => {
    if (f.formatError) return;
    if (f.format !== null && f.format !== next) {
      f.formatError = { kind: "conflict", flags: [f.formatSource!, sourceFlag] };
      return;
    }
    f.format = next;
    f.formatSource = sourceFlag;
  };

  let restPositional = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (restPositional) {
      f.positional.push(a);
    } else if (a === "--") {
      restPositional = true;
    } else if (a === "--json") {
      applyFormat("json", "--json");
    } else if (a === "--text") {
      applyFormat("text", "--text");
    } else if (a === "--format") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        if (!f.formatError) f.formatError = { kind: "missing" };
      } else {
        i++;
        const normalized = next.trim().toLowerCase();
        if (VALID_FORMATS.has(normalized as OutputFormat)) {
          applyFormat(normalized as OutputFormat, `--format ${next}`);
        } else if (!f.formatError) {
          f.formatError = { kind: "invalid", value: next };
        }
      }
    } else if (a.startsWith("--format=")) {
      const raw = a.slice(9);
      if (!raw.trim()) {
        if (!f.formatError) f.formatError = { kind: "missing" };
      } else {
        const normalized = raw.trim().toLowerCase();
        if (VALID_FORMATS.has(normalized as OutputFormat)) {
          applyFormat(normalized as OutputFormat, a);
        } else if (!f.formatError) {
          f.formatError = { kind: "invalid", value: raw };
        }
      }
    } else if (a === "--no-ioc") {
      f.noIoc = true;
    } else if (a === "--no-progress") {
      f.noProgress = true;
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
  if (flags.formatError) {
    console.error(cliFormatError("check", flags.formatError, CHECK_FORMATS, lang));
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

  const format: OutputFormat = flags.format ?? "text";
  const checker = new Checker({ ...checkerOptionsFromEnv(), ...(flags.noIoc ? { ioc: null } : {}) });
  const progress = new ProgressReporter({ disabled: flags.noProgress });
  progress.update(cliCheckProgress(0, flags.positional.length, flags.positional[0], lang));

  let results: Awaited<ReturnType<Checker["check"]>>[];
  try {
    results = await mapLimited(
      flags.positional,
      4,
      (t) => checker.check(t),
      (result, target, completed, total) => {
        if (format === "jsonl") {
          progress.clear();
          process.stdout.write(`${JSON.stringify(result)}\n`);
          if (completed < total) {
            progress.update(cliCheckProgress(completed, total, target, lang));
          }
        } else {
          progress.update(cliCheckProgress(completed, total, target, lang));
        }
      },
    );
  } finally {
    progress.clear();
  }

  if (format === "json") {
    process.stdout.write(`${JSON.stringify(results.length === 1 ? results[0] : results, null, 2)}\n`);
  } else if (format === "text") {
    const color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
    process.stdout.write(`${formatResults(results, lang, color)}\n`);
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
  if (flags.formatError) {
    console.error(cliFormatError("scan", flags.formatError, SCAN_FORMATS, lang));
    return 1;
  }
  if (flags.format === "jsonl") {
    console.error(cliFormatError("scan", { kind: "invalid", value: "jsonl" }, SCAN_FORMATS, lang));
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

  const format: OutputFormat = flags.format ?? "text";
  const checker = new Checker({ ...checkerOptionsFromEnv(), ...(flags.noIoc ? { ioc: null } : {}) });
  const progress = new ProgressReporter({ disabled: flags.noProgress });
  let report: ScanReport;
  try {
    report = await scanLocalConfigs(checker, {
      paths: flags.positional.length > 0 ? flags.positional : undefined,
      scope,
      onProgress: (ev) => {
        if (ev.phase === "discovering") {
          progress.update(cliScanDiscoverProgress(lang));
        } else {
          progress.update(cliScanProgress(ev.completed, ev.total, ev.target, lang));
        }
      },
    });
  } catch (err) {
    progress.clear();
    if (err instanceof ScanPathError) {
      console.error(`lurecheck scan: ${err.message}`);
      return 1;
    }
    throw err;
  } finally {
    progress.clear();
  }

  if (format === "json") {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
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

async function cmdUpdateIoc(flags: Flags): Promise<number> {
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(cliHelpText(VERSION, lang));
    return 0;
  }
  if (flags.langError) {
    console.error(cliLangError("update-ioc", flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return 1;
  }
  const unsupported = [...flags.unknown];
  if (flags.scope !== null) unsupported.push("--scope");
  if (flags.noIoc) unsupported.push("--no-ioc");
  if (flags.formatSource !== null) unsupported.push(flags.formatSource);
  else if (flags.formatError) unsupported.push("--format");
  if (unsupported.length > 0) {
    console.error(cliUnknownOptionsError("update-ioc", unsupported, lang));
    return 1;
  }

  // ttl 0 forces revalidation against the source.
  const http = new Http({ cacheDir: defaultCacheDir() });
  const progress = new ProgressReporter({ disabled: flags.noProgress });
  let failed = 0;
  try {
    for (let i = 0; i < IOC_SOURCES.length; i++) {
      const src = IOC_SOURCES[i]!;
      progress.update(cliUpdateIocProgress(i + 1, IOC_SOURCES.length, src.id, lang));
      try {
        const { response } = await http.get(src.url, { Accept: "text/plain" }, 0);
        if (response.status !== 200) {
          failed++;
          progress.clear();
          console.error(`✖ ${src.id}: HTTP ${response.status}`);
        }
      } catch (err) {
        failed++;
        progress.clear();
        console.error(`✖ ${src.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    progress.clear();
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
      return cmdUpdateIoc(parseFlags(rest));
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

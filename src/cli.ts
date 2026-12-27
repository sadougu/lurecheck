import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Checker, checkerOptionsFromEnv } from "./check.js";
import { defaultCacheDir, Http } from "./github/http.js";
import {
  cliFileReadError,
  cliFormatConflictError,
  cliHelpText,
  cliInvalidFailOnError,
  cliInvalidFormatError,
  cliInvalidScopeError,
  cliLangError,
  cliMissingFlagValueError,
  cliMissingTargetError,
  cliOutputWriteError,
  cliUnknownOptionsError,
  parseLang,
} from "./i18n.js";
import { extractTargets } from "./parse-command.js";
import { detectLang, formatResult, formatScanReport } from "./report.js";
import { formatSarif, type TargetOrigin } from "./sarif.js";
import { ScanPathError, scanLocalConfigs } from "./scan.js";
import { EXIT_CODES, evaluateExitCode, type FailOnLevel, isFailOnLevel } from "./score.js";
import { IOC_SOURCES, IocStore } from "./sources/ioc.js";
import type { Lang, ScanReport, ScanScope } from "./types.js";
import { mapLimited } from "./util.js";

const VERSION = "0.1.6";

export type OutputFormat = "text" | "json" | "sarif";
const VALID_FORMATS = new Set<OutputFormat>(["text", "json", "sarif"]);

export interface CliIo {
  readStdin?: () => Promise<string>;
}

type LangError = { kind: "missing" } | { kind: "unsupported"; value: string };

interface Flags {
  json: boolean;
  format: string | null;
  formatMissing: boolean;
  output: string | null;
  outputMissing: boolean;
  files: string[];
  fileMissing: boolean;
  failOn: string | null;
  failOnMissing: boolean;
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

export function parseTargetLines(content: string): { target: string; line: number }[] {
  const entries: { target: string; line: number }[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    entries.push({ target: trimmed, line: i + 1 });
  }
  return entries;
}

async function readStdinStream(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseFlags(args: string[]): Flags {
  const f: Flags = {
    json: false,
    format: null,
    formatMissing: false,
    output: null,
    outputMissing: false,
    files: [],
    fileMissing: false,
    failOn: null,
    failOnMissing: false,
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
    } else if (a === "-") {
      f.positional.push(a);
    } else if (a === "--json") {
      f.json = true;
    } else if (a === "--format") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        f.formatMissing = true;
      } else {
        i++;
        f.format = next;
        f.formatMissing = false;
      }
    } else if (a.startsWith("--format=")) {
      const raw = a.slice(9);
      if (!raw.trim()) {
        f.formatMissing = true;
      } else {
        f.format = raw;
        f.formatMissing = false;
      }
    } else if (a === "--output" || a === "-o") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        f.outputMissing = true;
      } else {
        i++;
        f.output = next;
        f.outputMissing = false;
      }
    } else if (a.startsWith("--output=") || a.startsWith("-o=")) {
      const raw = a.slice(a.indexOf("=") + 1);
      if (!raw.trim()) {
        f.outputMissing = true;
      } else {
        f.output = raw;
        f.outputMissing = false;
      }
    } else if (a === "--file") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        f.fileMissing = true;
      } else {
        i++;
        f.files.push(next);
      }
    } else if (a.startsWith("--file=")) {
      const raw = a.slice(7);
      if (!raw.trim()) {
        f.fileMissing = true;
      } else {
        f.files.push(raw);
      }
    } else if (a === "--fail-on") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        f.failOnMissing = true;
      } else {
        i++;
        f.failOn = next;
        f.failOnMissing = false;
      }
    } else if (a.startsWith("--fail-on=")) {
      const raw = a.slice(10);
      if (!raw.trim()) {
        f.failOnMissing = true;
      } else {
        f.failOn = raw;
        f.failOnMissing = false;
      }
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

async function cmdCheck(flags: Flags, io?: CliIo): Promise<number> {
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
  if (flags.formatMissing) {
    console.error(cliMissingFlagValueError("check", "--format", lang));
    return 1;
  }
  if (flags.format !== null && !VALID_FORMATS.has(flags.format as OutputFormat)) {
    console.error(cliInvalidFormatError(flags.format, lang));
    return 1;
  }
  if (flags.json && flags.format !== null && flags.format !== "json") {
    console.error(cliFormatConflictError(flags.format, lang));
    return 1;
  }
  if (flags.failOnMissing) {
    console.error(cliMissingFlagValueError("check", "--fail-on", lang));
    return 1;
  }
  let failOn: FailOnLevel | null = null;
  if (flags.failOn !== null) {
    if (!isFailOnLevel(flags.failOn)) {
      console.error(cliInvalidFailOnError(flags.failOn, lang));
      return 1;
    }
    failOn = flags.failOn;
  }
  if (flags.outputMissing) {
    console.error(cliMissingFlagValueError("check", "--output", lang));
    return 1;
  }
  if (flags.fileMissing) {
    console.error(cliMissingFlagValueError("check", "--file", lang));
    return 1;
  }

  const targets: string[] = [];
  const seen = new Set<string>();
  const targetOrigins = new Map<string, TargetOrigin>();
  const addTarget = (raw: string, origin?: TargetOrigin) => {
    const t = raw.trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    targets.push(t);
    if (origin) targetOrigins.set(t, origin);
  };

  let stdinRead = false;
  let stdinEntries: { target: string; line: number }[] = [];
  for (const arg of flags.positional) {
    if (arg === "-") {
      if (!stdinRead) {
        stdinRead = true;
        const content = await (io?.readStdin ? io.readStdin() : readStdinStream());
        stdinEntries = parseTargetLines(content);
      }
      for (const entry of stdinEntries) addTarget(entry.target);
    } else {
      addTarget(arg);
    }
  }

  for (const filePath of flags.files) {
    let content: string;
    try {
      content = readFileSync(filePath, "utf8");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(cliFileReadError(filePath, msg, lang));
      return 1;
    }
    for (const entry of parseTargetLines(content)) {
      addTarget(entry.target, { file: filePath, line: entry.line });
    }
  }

  if (targets.length === 0) {
    console.error(cliMissingTargetError(lang));
    return 1;
  }

  const checker = new Checker({ ...checkerOptionsFromEnv(), ...(flags.noIoc ? { ioc: null } : {}) });
  const results = await mapLimited(targets, 4, (t) => checker.check(t));

  const format: OutputFormat =
    flags.format !== null ? (flags.format as OutputFormat) : flags.json || !process.stdout.isTTY ? "json" : "text";

  let rendered: string;
  if (format === "sarif") {
    const sarif = formatSarif(results, { version: VERSION, lang, targetOrigins });
    rendered = `${JSON.stringify(sarif, null, 2)}\n`;
  } else if (format === "json") {
    rendered = `${JSON.stringify(results.length === 1 ? results[0] : results, null, 2)}\n`;
  } else {
    const color = flags.output === null && Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
    rendered = `${results.map((r) => formatResult(r, lang, color)).join("\n\n")}\n`;
  }

  if (flags.output !== null) {
    try {
      mkdirSync(dirname(flags.output), { recursive: true });
      writeFileSync(flags.output, rendered, "utf8");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(cliOutputWriteError(flags.output, msg, lang));
      return 1;
    }
  } else {
    process.stdout.write(rendered);
  }

  return evaluateExitCode(results, failOn);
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
  const checkOnlyFlags: string[] = [];
  if (flags.format !== null || flags.formatMissing) checkOnlyFlags.push("--format");
  if (flags.failOn !== null || flags.failOnMissing) checkOnlyFlags.push("--fail-on");
  if (flags.output !== null || flags.outputMissing) checkOnlyFlags.push("--output");
  if (flags.files.length > 0 || flags.fileMissing) checkOnlyFlags.push("--file");
  const unknown = [...flags.unknown, ...checkOnlyFlags];
  if (unknown.length > 0) {
    console.error(cliUnknownOptionsError("scan", unknown, lang));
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

export async function main(argv: string[], io?: CliIo): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "check":
      return cmdCheck(parseFlags(rest), io);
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
    case "-h": {
      const helpFlags = parseFlags(rest);
      console.log(cliHelpText(VERSION, helpFlags.lang ?? detectLang(null)));
      return 0;
    }
    default:
      // `lurecheck owner/repo` is a shortcut for `lurecheck check owner/repo`.
      return cmdCheck(parseFlags(argv), io);
  }
}

export { VERSION };

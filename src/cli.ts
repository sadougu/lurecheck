import { Checker, checkerOptionsFromEnv, parseMinPackageAgeHours } from "./check.js";
import { ConfigError, checkerOptionsFromConfig, loadConfig, type ResolvedConfig } from "./config.js";
import { defaultCacheDir, Http } from "./github/http.js";
import {
  cliHelpText,
  cliInvalidScopeError,
  cliLangError,
  cliMinPackageAgeError,
  cliMissingFlagValueError,
  cliMissingParseCommandError,
  cliMissingTargetError,
  cliUnknownCommandError,
  cliUnknownOptionsError,
  formatUpdateIocSummary,
  parseLang,
} from "./i18n.js";

import { extractTargets, HOOK_EXTRACT_OPTIONS } from "./parse-command.js";
import { detectLang, formatResult, formatScanReport } from "./report.js";
import { ScanPathError, scanLocalConfigs } from "./scan.js";
import { EXIT_CODES, VERDICT_RANK } from "./score.js";
import { IOC_SOURCES, IocStore } from "./sources/ioc.js";

import { isTopLevelTargetShortcut } from "./target.js";
import type { CheckResult, Lang, ScanReport, ScanScope } from "./types.js";
import { levenshtein, mapLimited } from "./util.js";

const VERSION = "0.1.9";

type LangError = { kind: "missing" } | { kind: "unsupported"; value: string };
type MinPackageAgeError = { kind: "missing" } | { kind: "invalid"; value: string };

interface Flags {
  json: boolean;
  lang: Lang | null;
  langError: LangError | null;
  noIoc: boolean;
  minPackageAgeHours: number | null;
  minPackageAgeHoursError: MinPackageAgeError | null;
  configPath: string | null;
  configPathMissing: boolean;
  noRepoConfig: boolean;
  ignoreRules: string[];
  ignoreRuleMissing: boolean;
  scope: string | null;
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

function applyMinPackageAgeValue(f: Flags, raw: string | null): void {
  if (raw === null || !raw.trim()) {
    f.minPackageAgeHoursError = { kind: "missing" };
    return;
  }
  const parsed = parseMinPackageAgeHours(raw);
  if (parsed !== null) {
    f.minPackageAgeHours = parsed;
    f.minPackageAgeHoursError = null;
  } else {
    f.minPackageAgeHoursError = { kind: "invalid", value: raw };
  }
}

function parseFlags(args: string[]): Flags {
  const f: Flags = {
    json: false,
    lang: null,
    langError: null,
    noIoc: false,
    minPackageAgeHours: null,
    minPackageAgeHoursError: null,
    configPath: null,
    configPathMissing: false,
    noRepoConfig: false,
    ignoreRules: [],
    ignoreRuleMissing: false,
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
    } else if (a === "--no-repo-config") {
      f.noRepoConfig = true;
    } else if (a === "--config") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        f.configPathMissing = true;
      } else {
        i++;
        f.configPath = next;
        f.configPathMissing = false;
      }
    } else if (a.startsWith("--config=")) {
      const val = a.slice("--config=".length).trim();
      if (!val) {
        f.configPathMissing = true;
      } else {
        f.configPath = val;
        f.configPathMissing = false;
      }
    } else if (a === "--ignore-rule") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        f.ignoreRuleMissing = true;
      } else {
        i++;
        f.ignoreRules.push(next);
      }
    } else if (a.startsWith("--ignore-rule=")) {
      const val = a.slice("--ignore-rule=".length).trim();
      if (!val) {
        f.ignoreRuleMissing = true;
      } else {
        f.ignoreRules.push(val);
      }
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
    } else if (a === "--min-package-age-hours") {
      const next = args[i + 1];
      if (!next || (next.startsWith("-") && !/^-\d/.test(next))) {
        applyMinPackageAgeValue(f, null);
      } else {
        i++;
        applyMinPackageAgeValue(f, next);
      }
    } else if (a.startsWith("--min-package-age-hours=")) {
      applyMinPackageAgeValue(f, a.slice("--min-package-age-hours=".length));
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

type CommandGuardResult = { ok: true; lang: Lang } | { ok: false; exitCode: number };

function validateCommandFlags(command: "check" | "scan", flags: Flags, allowScope: boolean): CommandGuardResult {
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(cliHelpText(VERSION, lang));
    return { ok: false, exitCode: 0 };
  }
  if (flags.langError) {
    console.error(cliLangError(command, flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return { ok: false, exitCode: 1 };
  }
  if (flags.minPackageAgeHoursError) {
    console.error(
      cliMinPackageAgeError(
        command,
        flags.minPackageAgeHoursError.kind === "missing" ? null : flags.minPackageAgeHoursError.value,
        lang,
      ),
    );
    return { ok: false, exitCode: 1 };
  }
  if (flags.configPathMissing) {
    console.error(cliMissingFlagValueError(command, "--config", lang));
    return { ok: false, exitCode: 1 };
  }
  if (flags.ignoreRuleMissing) {
    console.error(cliMissingFlagValueError(command, "--ignore-rule", lang));
    return { ok: false, exitCode: 1 };
  }
  const unknown = !allowScope && flags.scope !== null ? [...flags.unknown, "--scope"] : flags.unknown;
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
  let config: ResolvedConfig;
  try {
    config = loadConfig({
      configPath: flags.configPath,
      noRepoConfig: flags.noRepoConfig,
      ignoreRules: flags.ignoreRules,
      strict: true,
    });
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`lurecheck check: ${err.message}`);
      return 1;
    }
    throw err;
  }
  for (const warning of config.warnings) {
    process.stderr.write(`${warning}\n`);
  }
  const checker = new Checker({
    ...checkerOptionsFromConfig(config),
    ...checkerOptionsFromEnv(),
    ...(flags.noIoc ? { ioc: null } : {}),
    ...(flags.minPackageAgeHours !== null ? { minPackageAgeHours: flags.minPackageAgeHours } : {}),
  });
  let results: CheckResult[];
  try {
    results = await mapLimited(flags.positional, 4, (t) => checker.check(t));
  } finally {
    checker.dispose();
  }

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
  const guard = validateCommandFlags("scan", flags, true);
  if (!guard.ok) return guard.exitCode;
  const { lang } = guard;
  let scope: ScanScope = "all";
  if (flags.scope !== null) {
    if (!VALID_SCOPES.has(flags.scope as ScanScope)) {
      console.error(cliInvalidScopeError(flags.scope, lang));
      return 1;
    }
    scope = flags.scope as ScanScope;
  }

  let config: ResolvedConfig;
  try {
    config = loadConfig({
      configPath: flags.configPath,
      noRepoConfig: flags.noRepoConfig,
      ignoreRules: flags.ignoreRules,
      strict: true,
    });
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`lurecheck scan: ${err.message}`);
      return 1;
    }
    throw err;
  }
  for (const warning of config.warnings) {
    process.stderr.write(`${warning}\n`);
  }

  const checker = new Checker({
    ...checkerOptionsFromConfig(config),
    ...checkerOptionsFromEnv(),
    ...(flags.noIoc ? { ioc: null } : {}),
    ...(flags.minPackageAgeHours !== null ? { minPackageAgeHours: flags.minPackageAgeHours } : {}),
  });
  let report: ScanReport;
  try {
    report = await scanLocalConfigs(checker, {
      paths: flags.positional.length > 0 ? flags.positional : undefined,
      scope,
    });
  } catch (err) {
    if (err instanceof ScanPathError) {
      console.error(`lurecheck scan: ${err.localized[lang]}`);
      return 1;
    }
    throw err;
  } finally {
    checker.dispose();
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
  if (cmdArgs.length === 0 || cmdArgs.every((a) => !a.trim())) {
    console.error(cliMissingParseCommandError(detectLang(null)));
    return 1;
  }
  const targets =
    mode === "all" ? extractTargets(cmdArgs.join(" ")) : extractTargets(cmdArgs.join(" "), HOOK_EXTRACT_OPTIONS);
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
  const unknown = [
    ...flags.unknown,
    ...(flags.json ? ["--json"] : []),
    ...(flags.noIoc ? ["--no-ioc"] : []),
    ...(flags.noRepoConfig ? ["--no-repo-config"] : []),
    ...(flags.configPath !== null || flags.configPathMissing ? ["--config"] : []),
    ...(flags.ignoreRules.length > 0 || flags.ignoreRuleMissing ? ["--ignore-rule"] : []),
    ...(flags.scope !== null ? ["--scope"] : []),
  ];
  if (unknown.length > 0) {
    console.error(cliUnknownOptionsError("update-ioc", unknown, lang));
    return 1;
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
  console.log(formatUpdateIocSummary(store.size, store.loaded, store.stale, lang));
  for (const src of IOC_SOURCES) console.log(`  · ${src.attribution}`);
  return failed ? 1 : 0;
}

const KNOWN_COMMANDS = ["check", "scan", "parse", "hook", "mcp", "update-ioc", "help", "--version", "--help"] as const;

function suggestCommand(raw: string): string | null {
  const lower = raw.toLowerCase();
  if (lower.length >= 3) {
    const prefixMatch = KNOWN_COMMANDS.find((c) => c.startsWith(`${lower}-`));
    if (prefixMatch) return prefixMatch;
  }
  let best: string | null = null;
  let bestDist = 3;
  for (const candidate of KNOWN_COMMANDS) {
    const d = levenshtein(lower, candidate);
    if (d < bestDist) {
      bestDist = d;
      best = candidate;
    }
  }
  return best;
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
    default: {
      // `lurecheck owner/repo` is a shortcut for `lurecheck check owner/repo`, gated on explicit target syntax.
      // Options may come first: `lurecheck --json owner/repo`.
      const flags = parseFlags(argv);
      const first = flags.positional[0];
      if (first === undefined || isTopLevelTargetShortcut(first)) return cmdCheck(flags);
      console.error(cliUnknownCommandError(first, suggestCommand(first), flags.lang ?? detectLang(null)));
      return 1;
    }
  }
}

export { VERSION };

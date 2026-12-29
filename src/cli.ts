import { canonicalAllowKey, defaultAllowlistFile, readAllowlistFile, writeAllowlistFile } from "./allowlist.js";
import { Checker, checkerOptionsFromEnv } from "./check.js";
import { defaultCacheDir, Http } from "./github/http.js";
import {
  allowHelpText,
  cliAllowInvalidTargetError,
  cliAllowMissingTargetError,
  cliAllowNonInteractiveError,
  cliAllowUnknownActionError,
  cliHelpText,
  cliInvalidScopeError,
  cliLangError,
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

const VERSION = "0.1.8";

type LangError = { kind: "missing" } | { kind: "unsupported"; value: string };

interface Flags {
  json: boolean;
  lang: Lang | null;
  langError: LangError | null;
  noIoc: boolean;
  scope: string | null;
  yes: boolean;
  help: boolean;
  unknown: string[];
  positional: string[];
}

/** Looks like a BCP-47-ish language code (e.g. "en", "zh", "fr", "zh-CN"), not a repo/URL/flag. */
const LANG_TOKEN_RE = /^[a-z]{2,3}(?:[-_][a-z0-9]{2,4})*$/i;

function parseFlags(args: string[], opts: { allowYes?: boolean } = {}): Flags {
  const f: Flags = {
    json: false,
    lang: null,
    langError: null,
    noIoc: false,
    scope: null,
    yes: false,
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
    } else if (opts.allowYes && (a === "--yes" || a === "-y")) {
      f.yes = true;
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

function cmdAllow(args: string[]): number {
  const flags = parseFlags(args, { allowYes: true });
  const lang = flags.lang ?? detectLang(null);
  if (flags.help || (flags.positional.length === 0 && flags.unknown.length === 0 && !flags.langError)) {
    console.log(allowHelpText(lang));
    return 0;
  }
  if (flags.langError) {
    console.error(cliLangError("allow", flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return 1;
  }
  const unknown = [
    ...flags.unknown,
    ...(flags.scope !== null ? ["--scope"] : []),
    ...(flags.noIoc ? ["--no-ioc"] : []),
  ];
  if (unknown.length > 0) {
    console.error(cliUnknownOptionsError("allow", unknown, lang));
    return 1;
  }

  const [action, ...targets] = flags.positional;
  if (action !== "add" && action !== "remove" && action !== "list") {
    console.error(cliAllowUnknownActionError(action ?? "", lang));
    return 1;
  }

  const filePath = defaultAllowlistFile();

  if (action === "list") {
    if (targets.length > 0) {
      console.error(cliUnknownOptionsError("allow list", targets, lang));
      return 1;
    }
    let entries: string[];
    try {
      entries = readAllowlistFile(filePath);
    } catch (err) {
      console.error(`lurecheck allow: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
    if (flags.json) {
      process.stdout.write(`${JSON.stringify({ file: filePath, entries }, null, 2)}\n`);
    } else if (entries.length === 0) {
      console.log(lang === "zh" ? `放行列表为空（${filePath}）。` : `Allowlist is empty (${filePath}).`);
    } else {
      process.stdout.write(`${entries.join("\n")}\n`);
    }
    return 0;
  }

  if (targets.length === 0) {
    console.error(cliAllowMissingTargetError(action, lang));
    return 1;
  }

  const canonical: string[] = [];
  for (const raw of targets) {
    const key = canonicalAllowKey(raw);
    if (!key) {
      console.error(cliAllowInvalidTargetError(raw, lang));
      return 1;
    }
    if (!canonical.includes(key)) canonical.push(key);
  }

  if (action === "add") {
    const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    if (!flags.yes && !interactive) {
      console.error(cliAllowNonInteractiveError(lang));
      return 1;
    }
    try {
      const current = new Set(readAllowlistFile(filePath));
      const added: string[] = [];
      for (const key of canonical) {
        if (!current.has(key)) {
          current.add(key);
          added.push(key);
        }
      }
      writeAllowlistFile([...current], filePath);
      if (flags.json) {
        process.stdout.write(`${JSON.stringify({ file: filePath, added, entries: [...current].sort() }, null, 2)}\n`);
      } else if (added.length > 0) {
        console.log(
          lang === "zh"
            ? `已添加到放行列表（${filePath}）：${added.join("、")}`
            : `Added to allowlist (${filePath}): ${added.join(", ")}`,
        );
      } else {
        console.log(
          lang === "zh"
            ? `目标已在放行列表中（${filePath}）：${canonical.join("、")}`
            : `Already in allowlist (${filePath}): ${canonical.join(", ")}`,
        );
      }
      return 0;
    } catch (err) {
      console.error(`lurecheck allow: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  }

  // action === "remove"
  try {
    const current = new Set(readAllowlistFile(filePath));
    const removed: string[] = [];
    for (const key of canonical) {
      if (current.delete(key)) removed.push(key);
    }
    if (removed.length > 0) {
      writeAllowlistFile([...current], filePath);
    }
    if (flags.json) {
      process.stdout.write(`${JSON.stringify({ file: filePath, removed, entries: [...current].sort() }, null, 2)}\n`);
    } else if (removed.length > 0) {
      console.log(
        lang === "zh"
          ? `已从放行列表移除（${filePath}）：${removed.join("、")}`
          : `Removed from allowlist (${filePath}): ${removed.join(", ")}`,
      );
    } else {
      console.log(
        lang === "zh"
          ? `目标不在放行列表中（${filePath}）：${canonical.join("、")}`
          : `Not in allowlist (${filePath}): ${canonical.join(", ")}`,
      );
    }
    return 0;
  } catch (err) {
    console.error(`lurecheck allow: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "check":
      return cmdCheck(parseFlags(rest));
    case "scan":
      return cmdScan(parseFlags(rest));
    case "allow":
      return cmdAllow(rest);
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

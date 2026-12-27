import { Checker, checkerOptionsFromEnv } from "./check.js";
import { API, discoverTokenWithSourceAsync, type TokenSource } from "./github/client.js";
import {
  type CacheStats,
  clearCache,
  defaultCacheDir,
  Http,
  inspectCache,
  inspectCachedUrl,
  redactSecrets,
} from "./github/http.js";
import {
  cliHelpText,
  cliInvalidScopeError,
  cliLangError,
  cliMissingTargetError,
  cliUnknownOptionsError,
  parseLang,
} from "./i18n.js";
import { extractTargets } from "./parse-command.js";
import { detectLang, formatResetCountdown, formatResult, formatScanReport } from "./report.js";
import { ScanPathError, scanLocalConfigs } from "./scan.js";
import { EXIT_CODES, VERDICT_RANK } from "./score.js";
import { IOC_SOURCES, IOC_TTL_MS, IocStore } from "./sources/ioc.js";
import type { Lang, ScanReport, ScanScope } from "./types.js";
import { mapLimited } from "./util.js";

const VERSION = "0.1.6";

type LangError = { kind: "missing" } | { kind: "unsupported"; value: string };

interface Flags {
  json: boolean;
  lang: Lang | null;
  langError: LangError | null;
  noIoc: boolean;
  noCache: boolean;
  verbose: boolean;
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
    noCache: false,
    verbose: false,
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
    } else if (a === "--no-cache") {
      f.noCache = true;
    } else if (a === "--verbose") {
      f.verbose = true;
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

function writeDebug(msg: string): void {
  process.stderr.write(`[lurecheck] ${redactSecrets(msg)}\n`);
}

function writeWarning(msg: string): void {
  process.stderr.write(`[lurecheck] warning: ${redactSecrets(msg)}\n`);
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
  const checker = new Checker({
    ...checkerOptionsFromEnv(),
    ...(flags.noIoc ? { ioc: null } : {}),
    ...(flags.noCache ? { cacheDir: null } : {}),
    ...(flags.verbose ? { debug: writeDebug } : {}),
    onWarning: writeWarning,
  });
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

  const checker = new Checker({
    ...checkerOptionsFromEnv(),
    ...(flags.noIoc ? { ioc: null } : {}),
    ...(flags.noCache ? { cacheDir: null } : {}),
    ...(flags.verbose ? { debug: writeDebug } : {}),
    onWarning: writeWarning,
  });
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface RateLimitPoolReport {
  limit: number;
  remaining: number;
  used: number;
  resetAt: string | null;
  resetsIn: string | null;
}

export interface DoctorIocSourceReport {
  id: string;
  cached: boolean;
  fetchedAt: string | null;
  ageMs: number | null;
  fresh: boolean;
  ttlMs: number;
}

export interface DoctorReport {
  version: string;
  node: {
    version: string;
    major: number;
    supported: boolean;
  };
  token: {
    source: TokenSource;
    configured: boolean;
    valid: boolean | null;
  };
  rateLimit: {
    core: RateLimitPoolReport | null;
    search: RateLimitPoolReport | null;
    error?: string;
  };
  cache: CacheStats;
  ioc: DoctorIocSourceReport[];
}

function parseRateLimitPool(raw: unknown, nowMs: number, lang: Lang): RateLimitPoolReport | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { limit?: unknown; remaining?: unknown; used?: unknown; reset?: unknown };
  if (typeof r.limit !== "number" || typeof r.remaining !== "number") return null;
  const used = typeof r.used === "number" ? r.used : Math.max(0, r.limit - r.remaining);
  const resetMs = typeof r.reset === "number" && r.reset > 0 ? r.reset * 1000 : null;
  return {
    limit: r.limit,
    remaining: r.remaining,
    used,
    resetAt: resetMs ? new Date(resetMs).toISOString() : null,
    resetsIn: resetMs ? formatResetCountdown(resetMs, nowMs, lang) : null,
  };
}

export function formatDoctorReport(report: DoctorReport, lang: Lang): string {
  const lines: string[] = [];
  lines.push(`lurecheck doctor (${report.version})`);
  lines.push("");

  const nodeStatus = report.node.supported ? "ok" : lang === "zh" ? "需要 >= 20" : "requires >= 20";
  lines.push(
    lang === "zh"
      ? `Node.js: ${report.node.version} (${nodeStatus})`
      : `Node.js: ${report.node.version} (${nodeStatus})`,
  );

  let tokenSummary: string;
  if (!report.token.configured) {
    tokenSummary = lang === "zh" ? "未配置（匿名，每小时 60 次）" : "none (unauthenticated, 60 req/hr)";
  } else if (report.token.valid === true) {
    tokenSummary = lang === "zh" ? `${report.token.source}（有效）` : `${report.token.source} (valid)`;
  } else if (report.token.valid === false) {
    tokenSummary =
      lang === "zh" ? `${report.token.source}（无效，HTTP 401）` : `${report.token.source} (invalid, HTTP 401)`;
  } else {
    tokenSummary = lang === "zh" ? `${report.token.source}（未验证）` : `${report.token.source} (unverified)`;
  }
  lines.push(lang === "zh" ? `GitHub Token: ${tokenSummary}` : `GitHub token: ${tokenSummary}`);

  if (report.rateLimit.core) {
    const c = report.rateLimit.core;
    const resetPart = c.resetAt
      ? c.resetsIn
        ? lang === "zh"
          ? `，将于 ${c.resetsIn} 后重置（${c.resetAt}）`
          : `, resets in ${c.resetsIn} (${c.resetAt})`
        : lang === "zh"
          ? `，重置时间 ${c.resetAt}`
          : `, resets at ${c.resetAt}`
      : "";
    lines.push(
      lang === "zh"
        ? `API 额度（core）: 剩余 ${c.remaining}/${c.limit}${resetPart}`
        : `Rate limit (core): ${c.remaining}/${c.limit} remaining${resetPart}`,
    );
  } else if (report.rateLimit.error) {
    lines.push(
      lang === "zh"
        ? `API 额度: 无法查询（${report.rateLimit.error}）`
        : `Rate limit: unavailable (${report.rateLimit.error})`,
    );
  }

  const cacheStatus = report.cache.exists
    ? lang === "zh"
      ? `${report.cache.path}（${report.cache.files} 个文件，${formatBytes(report.cache.bytes)}，${report.cache.writable ? "可写" : "只读"}）`
      : `${report.cache.path} (${report.cache.files} files, ${formatBytes(report.cache.bytes)}, ${report.cache.writable ? "writable" : "read-only"})`
    : lang === "zh"
      ? `${report.cache.path}（尚未创建）`
      : `${report.cache.path} (not created yet)`;
  lines.push(lang === "zh" ? `缓存目录: ${cacheStatus}` : `Cache: ${cacheStatus}`);

  for (const src of report.ioc) {
    let freshness: string;
    if (!src.cached || !src.fetchedAt) {
      freshness = lang === "zh" ? "未缓存" : "not cached";
    } else if (src.fresh) {
      freshness = lang === "zh" ? `新鲜（缓存于 ${src.fetchedAt}）` : `fresh (cached ${src.fetchedAt})`;
    } else {
      freshness = lang === "zh" ? `已过期（缓存于 ${src.fetchedAt}）` : `stale (cached ${src.fetchedAt})`;
    }
    lines.push(`IOC (${src.id}): ${freshness}`);
  }

  return lines.join("\n");
}

async function cmdDoctor(flags: Flags): Promise<number> {
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(cliHelpText(VERSION, lang));
    return 0;
  }
  if (flags.langError) {
    console.error(cliLangError("doctor", flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return 1;
  }
  const extraUnknown = [
    ...flags.unknown,
    ...(flags.scope !== null ? ["--scope"] : []),
    ...(flags.noIoc ? ["--no-ioc"] : []),
    ...(flags.noCache ? ["--no-cache"] : []),
  ];
  if (extraUnknown.length > 0) {
    console.error(cliUnknownOptionsError("doctor", extraUnknown, lang));
    return 1;
  }

  const nowMs = Date.now();
  const major = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  const discovered = await discoverTokenWithSourceAsync();
  const cacheDir = defaultCacheDir();
  const [cache, ioc] = await Promise.all([
    inspectCache(cacheDir),
    Promise.all(
      IOC_SOURCES.map(async (src): Promise<DoctorIocSourceReport> => {
        const info = await inspectCachedUrl(src.url, "text/plain", cacheDir);
        const ageMs = info.fetchedAt !== null ? Math.max(0, nowMs - info.fetchedAt) : null;
        const fresh = info.cached && info.status === 200 && ageMs !== null && ageMs < IOC_TTL_MS;
        return {
          id: src.id,
          cached: info.cached,
          fetchedAt: info.fetchedAt !== null ? new Date(info.fetchedAt).toISOString() : null,
          ageMs,
          fresh,
          ttlMs: IOC_TTL_MS,
        };
      }),
    ),
  ]);

  let tokenValid: boolean | null = null;
  let core: RateLimitPoolReport | null = null;
  let search: RateLimitPoolReport | null = null;
  let rateLimitError: string | undefined;

  const http = new Http({
    cacheDir: null,
    ...(flags.verbose ? { debug: writeDebug } : {}),
  });
  const baseHeaders: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const fetchRateLimit = async (token: string | null) => {
    const headers = token ? { ...baseHeaders, Authorization: `Bearer ${token}` } : baseHeaders;
    const { response } = await http.get(`${API}/rate_limit`, headers, 0);
    return response;
  };

  try {
    let res = await fetchRateLimit(discovered.token);
    if (res.status === 401 && discovered.token) {
      tokenValid = false;
      res = await fetchRateLimit(null);
    } else if (res.status === 200 && discovered.token) {
      tokenValid = true;
    }

    if (res.status === 200) {
      const parsed = JSON.parse(res.body) as { resources?: { core?: unknown; search?: unknown } };
      core = parseRateLimitPool(parsed.resources?.core, nowMs, lang);
      search = parseRateLimitPool(parsed.resources?.search, nowMs, lang);
    } else {
      rateLimitError = `HTTP ${res.status}`;
    }
  } catch (err) {
    rateLimitError = err instanceof Error ? err.message : String(err);
  }

  const report: DoctorReport = {
    version: VERSION,
    node: {
      version: process.version,
      major,
      supported: major >= 20,
    },
    token: {
      source: discovered.source,
      configured: discovered.token !== null,
      valid: tokenValid,
    },
    rateLimit: {
      core,
      search,
      ...(rateLimitError ? { error: rateLimitError } : {}),
    },
    cache,
    ioc,
  };

  if (flags.json || !process.stdout.isTTY) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatDoctorReport(report, lang)}\n`);
  }
  return 0;
}

async function cmdCache(args: string[]): Promise<number> {
  const flags = parseFlags(args);
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(cliHelpText(VERSION, lang));
    return 0;
  }
  if (flags.langError) {
    console.error(cliLangError("cache", flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return 1;
  }
  const extraUnknown = [
    ...flags.unknown,
    ...(flags.scope !== null ? ["--scope"] : []),
    ...(flags.noIoc ? ["--no-ioc"] : []),
    ...(flags.noCache ? ["--no-cache"] : []),
    ...(flags.verbose ? ["--verbose"] : []),
  ];
  if (extraUnknown.length > 0) {
    console.error(cliUnknownOptionsError("cache", extraUnknown, lang));
    return 1;
  }

  const [action, ...extra] = flags.positional;
  if (action !== "clear" || extra.length > 0) {
    const shown = flags.positional.join(" ") || "(none)";
    console.error(
      lang === "zh"
        ? `lurecheck cache: 未知子命令 "${shown}"（支持：clear）`
        : `lurecheck cache: unknown action "${shown}" (expected: clear)`,
    );
    return 1;
  }

  const result = await clearCache(defaultCacheDir());
  if (flags.json || !process.stdout.isTTY) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (result.errors > 0) {
    console.log(
      lang === "zh"
        ? `已从 ${result.path} 清理 ${result.removedFiles} 个缓存文件（释放 ${formatBytes(result.freedBytes)}），另有 ${result.errors} 项因权限不足未能删除。`
        : `Cleared ${result.removedFiles} cached file(s) (${formatBytes(result.freedBytes)}) from ${result.path}, with ${result.errors} error(s) (check permissions).`,
    );
  } else {
    console.log(
      lang === "zh"
        ? `已从 ${result.path} 清理 ${result.removedFiles} 个缓存文件（释放 ${formatBytes(result.freedBytes)}）。`
        : `Cleared ${result.removedFiles} cached file(s) (${formatBytes(result.freedBytes)}) from ${result.path}.`,
    );
  }
  return result.errors > 0 ? 1 : 0;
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
    case "doctor":
      return cmdDoctor(parseFlags(rest));
    case "cache":
      return cmdCache(rest);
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

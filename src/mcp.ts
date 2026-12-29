import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Checker, checkerOptionsFromEnv } from "./check.js";
import { VERSION } from "./cli.js";
import { cliInvalidScanAgentError, localizeCheckError } from "./i18n.js";
import { extractTargetsDetailed } from "./parse-command.js";
import { detectLang, formatInspectReport, formatResult, formatScanReport, VERDICT_LABEL } from "./report.js";
import {
  inspectLocalConfigs,
  KNOWN_SCAN_AGENTS,
  resolveScanAgentName,
  ScanPathError,
  scanLocalConfigs,
} from "./scan.js";
import { VERDICT_RANK } from "./score.js";
import { formatTargetLabel } from "./target.js";
import type { CheckResult, Evidence, InspectReport, Lang, ScanReport } from "./types.js";
import { mapLimited, sanitizeInlineText } from "./util.js";

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: true,
} as const;

const langSchema = z.enum(["en", "zh"]);

const severitySchema = z.enum(["critical", "signal", "trust"]);

const verdictSchema = z.enum([
  "known-malicious",
  "high",
  "review",
  "no-lure-signals",
  "incomplete",
  "not-found",
  "error",
]);

const failureReasonSchema = z.enum([
  "rate-limit",
  "budget",
  "token-invalid",
  "forbidden",
  "legal-unavailable",
  "network",
  "timeout",
  "server-error",
]);

const coverageReasonSchema = z.enum([
  "fetch-errors",
  "rate-limit",
  "budget",
  "token-invalid",
  "forbidden",
  "legal-unavailable",
  "network",
  "timeout",
  "server-error",
]);

const failureDetailSchema = z.looseObject({
  collector: z.string(),
  reason: failureReasonSchema,
  status: z.number().optional(),
});

// Clients reject a result that does not match its schema, so a field added to `Coverage` later must not break every call.
const coverageSchema = z.looseObject({
  complete: z.boolean(),
  missing: z.array(z.string()),
  reason: coverageReasonSchema.optional(),
  failures: z.array(failureDetailSchema).optional(),
  resetAt: z.string().optional(),
  stale: z.boolean().optional(),
  staleFetchedAt: z.string().optional(),
  iocStale: z.boolean().optional(),
  iocStaleFetchedAt: z.string().optional(),
  tokenInvalid: z.boolean().optional(),
});

const evidenceSchema = z.object({
  ruleId: z.string(),
  severity: severitySchema,
  weight: z.number(),
  title: z.string(),
  detail: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
});

const scoreBreakdownSchema = z.looseObject({
  riskTotal: z.number(),
  trustOffset: z.number(),
  appliedTrustOffset: z.number(),
  trustIgnoredReason: z.string().optional(),
  critical: z.boolean(),
  thresholds: z.looseObject({
    review: z.number(),
    high: z.number(),
  }),
});

const checkResultShape = {
  target: z.string(),
  repo: z.string().nullable(),
  npmPackage: z.string().optional(),
  pypiPackage: z.string().optional(),
  verdict: verdictSchema,
  score: z.number(),
  scoreBreakdown: scoreBreakdownSchema.optional(),
  evidence: z.array(evidenceSchema),
  trust: z.array(evidenceSchema),
  coverage: coverageSchema,
  apiCalls: z.number(),
  checkedAt: z.string(),
  error: z.string().optional(),
  failureReason: failureReasonSchema.optional(),
  resetAt: z.string().optional(),
  stale: z.boolean().optional(),
  tokenInvalid: z.boolean().optional(),
  unauthenticated: z.boolean().optional(),
  repositoryHost: z.string().optional(),
  repositoryUrl: z.string().optional(),
  latestVersion: z.string().nullable().optional(),
  hasProvenance: z.boolean().optional(),
};

const checkResultSchema = z.object(checkResultShape);

const checkInstallCommandOutputShape = {
  results: z.array(checkResultSchema),
  truncated: z.boolean(),
  totalTargets: z.number().int().nonnegative(),
  uncheckedTargets: z.array(z.string()),
};

const rankCandidatesOutputShape = {
  results: z.array(checkResultSchema),
};

const scanReportOutputShape = {
  scope: z.string(),
  scannedAt: z.string(),
  dryRun: z.boolean().optional(),
  summary: z.looseObject({
    sources: z.number(),
    targets: z.number(),
    skipped: z.number(),
    truncated: z.boolean(),
    uncheckedTargets: z.number().int().nonnegative(),
    worstVerdict: verdictSchema.nullable(),
  }),
  results: z.array(
    z.object({ source: z.string(), agent: z.string(), kind: z.string(), name: z.string(), ...checkResultShape }),
  ),
  discoveredTargets: z
    .array(z.object({ source: z.string(), agent: z.string(), kind: z.string(), name: z.string(), target: z.string() }))
    .optional(),
  uniqueTargets: z.array(z.string()).optional(),
  skipped: z.array(
    z.object({ source: z.string(), agent: z.string(), kind: z.string(), name: z.string(), reason: z.string() }),
  ),
  unreadable: z.array(z.object({ source: z.string(), agent: z.string(), error: z.string() })),
  truncated: z.boolean(),
  uncheckedTargets: z.array(z.string()),
};

const MAX_COMMAND_TARGETS = 5;

const MAX_DATA_ITEMS = 10;
const MAX_DATA_DEPTH = 3;

/** Evidence data quotes the repository under review: it needs the same cleaning as the prose, and a size limit. */
function boundedData(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return sanitizeInlineText(value);
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DATA_DEPTH) return "…";
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_DATA_ITEMS).map((v) => boundedData(v, depth + 1));
    return value.length > MAX_DATA_ITEMS ? [...items, `… ${value.length - MAX_DATA_ITEMS} more`] : items;
  }
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, MAX_DATA_ITEMS)
      .map(([k, v]) => [sanitizeInlineText(k), boundedData(v, depth + 1)]),
  );
}

function serializeEvidence(e: Evidence, lang: Lang) {
  return {
    ruleId: e.ruleId,
    severity: e.severity,
    weight: e.weight,
    title: sanitizeInlineText(e.title[lang], 240),
    detail: sanitizeInlineText(e.detail[lang], 600),
    ...(e.data !== undefined ? { data: boundedData(e.data) as Record<string, unknown> } : {}),
  };
}

export function serializeResult(r: CheckResult, lang: Lang = "en") {
  return {
    target: sanitizeInlineText(r.target),
    repo: r.repo ? sanitizeInlineText(r.repo) : r.repo,
    ...(r.npmPackage !== undefined ? { npmPackage: sanitizeInlineText(r.npmPackage) } : {}),
    ...(r.pypiPackage !== undefined ? { pypiPackage: sanitizeInlineText(r.pypiPackage) } : {}),
    verdict: r.verdict,
    score: r.score,
    ...(r.scoreBreakdown !== undefined ? { scoreBreakdown: r.scoreBreakdown } : {}),
    evidence: r.evidence.map((e) => serializeEvidence(e, lang)),
    trust: r.trust.map((e) => serializeEvidence(e, lang)),
    coverage: r.coverage,
    apiCalls: r.apiCalls,
    checkedAt: r.checkedAt,
    ...(r.error !== undefined ? { error: sanitizeInlineText(localizeCheckError(r, lang) ?? "", 300) } : {}),
    ...(r.failureReason !== undefined ? { failureReason: r.failureReason } : {}),
    ...(r.resetAt !== undefined ? { resetAt: sanitizeInlineText(r.resetAt, 80) } : {}),
    ...(r.stale !== undefined ? { stale: r.stale } : {}),
    ...(r.tokenInvalid !== undefined ? { tokenInvalid: r.tokenInvalid } : {}),
    ...(r.unauthenticated !== undefined ? { unauthenticated: r.unauthenticated } : {}),
    ...(r.repositoryHost !== undefined ? { repositoryHost: sanitizeInlineText(r.repositoryHost, 120) } : {}),
    ...(r.repositoryUrl !== undefined ? { repositoryUrl: sanitizeInlineText(r.repositoryUrl, 300) } : {}),
    ...(r.latestVersion !== undefined
      ? { latestVersion: r.latestVersion ? sanitizeInlineText(r.latestVersion, 80) : null }
      : {}),
    ...(r.hasProvenance !== undefined ? { hasProvenance: r.hasProvenance } : {}),
  };
}

function serializeScanReport(report: ScanReport, lang: Lang) {
  return {
    scope: report.scope,
    scannedAt: report.scannedAt,
    summary: { ...report.summary },
    results: report.results.map((entry) => ({
      source: sanitizeInlineText(entry.source, 1000),
      agent: entry.agent,
      kind: entry.kind,
      name: entry.name,
      ...serializeResult(entry.result, lang),
    })),
    skipped: report.skipped.map((entry) => ({ ...entry, source: sanitizeInlineText(entry.source, 1000) })),
    unreadable: report.unreadable.map((entry) => ({ ...entry, source: sanitizeInlineText(entry.source, 1000) })),
    truncated: report.truncated,
    uncheckedTargets: report.uncheckedTargets.map((t) => sanitizeInlineText(t)),
  };
}

function serializeInspectReport(report: InspectReport) {
  return {
    scope: report.scope,
    scannedAt: report.inspectedAt,
    dryRun: true,
    summary: { ...report.summary, worstVerdict: null },
    results: [],
    discoveredTargets: report.entries.map((entry) => ({
      source: sanitizeInlineText(entry.source, 1000),
      agent: entry.agent,
      kind: entry.kind,
      name: entry.name,
      target: sanitizeInlineText(entry.target),
    })),
    uniqueTargets: report.uniqueTargets.map((t) => sanitizeInlineText(t)),
    skipped: report.skipped.map((entry) => ({ ...entry, source: sanitizeInlineText(entry.source, 1000) })),
    unreadable: report.unreadable.map((entry) => ({ ...entry, source: sanitizeInlineText(entry.source, 1000) })),
    truncated: report.truncated,
    uncheckedTargets: report.uncheckedTargets.map((t) => sanitizeInlineText(t)),
  };
}

function resolveLang(lang?: Lang): Lang {
  return lang ?? detectLang(null);
}

function formatEdgeNote(r: CheckResult, lang: Lang): string {
  const label = VERDICT_LABEL[r.verdict][lang];
  const error = localizeCheckError(r, lang);
  if (error) {
    const cleanErr = sanitizeInlineText(error, 300);
    return lang === "zh" ? `${label}（${cleanErr}）` : cleanErr;
  }
  if (r.verdict === "incomplete" && r.coverage.missing.length > 0) {
    const missing = r.coverage.missing.map((m) => sanitizeInlineText(m, 80)).join(", ");
    return lang === "zh" ? `${label}（缺少：${missing}）` : `${label} (missing: ${missing})`;
  }
  return label;
}

const GUIDANCE =
  "Verdicts: known-malicious/high = do not install and tell the user why; review = show the signals and ask the user; " +
  "no-lure-signals = no provenance red flags (lurecheck does not scan code); incomplete = say the check could not finish.";

function trustWeight(r: CheckResult): number {
  return r.trust.reduce((s, e) => s + e.weight, 0);
}

/** Orders candidates from most to least trustworthy: cleaner verdict, lower risk score, stronger trust signals. */
export function compareCandidates(a: CheckResult, b: CheckResult): number {
  return VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict] || a.score - b.score || trustWeight(a) - trustWeight(b);
}

export function createServer(checker = new Checker(checkerOptionsFromEnv())): McpServer {
  const server = new McpServer({ name: "lurecheck", version: VERSION });

  server.registerTool(
    "check_repo",
    {
      title: "Check a repository, skill or MCP server before installing it",
      description:
        "Checks whether a GitHub repository (or the repo behind an npm package) is a lure or an impersonation: " +
        "downloadable-archive READMEs, copied commit history, bought stars, look-alike owners, known-malicious lists, " +
        "plus trust signals such as verified organizations and the official MCP Registry. " +
        "Call this before recommending, cloning or installing any repo, agent skill, plugin or MCP server. " +
        GUIDANCE,
      inputSchema: {
        target: z.string().describe("owner/repo, a GitHub URL, github:owner/repo, npm:<package>, or pypi:<package>"),
        lang: langSchema
          .optional()
          .describe("Response language ('en' or 'zh'). Defaults to LURECHECK_LANG/system locale."),
      },
      outputSchema: checkResultShape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ target, lang }) => {
      const activeLang = resolveLang(lang);
      const r = await checker.check(target);
      return {
        content: [{ type: "text", text: formatResult(r, activeLang, false) }],
        structuredContent: serializeResult(r, activeLang),
      };
    },
  );

  server.registerTool(
    "check_install_command",
    {
      title: "Check what a shell command would install",
      description:
        "Finds every GitHub repo, npm package or PyPI package that a shell command would clone, download or install " +
        "(git clone, gh repo clone, npx, npm -g, uvx/uv/pip/pipx, curl/wget downloads, claude mcp add, brew tap) " +
        "and checks each one. " +
        GUIDANCE,
      inputSchema: {
        command: z.string().describe("The shell command you are about to run"),
        lang: langSchema
          .optional()
          .describe("Response language ('en' or 'zh'). Defaults to LURECHECK_LANG/system locale."),
      },
      outputSchema: checkInstallCommandOutputShape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ command, lang }) => {
      const activeLang = resolveLang(lang);
      const { targets, truncated, depthExceeded, totalCount, uncheckedTargets } = extractTargetsDetailed(command, {
        limit: MAX_COMMAND_TARGETS,
      });
      const depthWarning =
        activeLang === "zh"
          ? "警告：命令的 shell 嵌套层数超出了检查深度限制，部分嵌套子命令未能检查。"
          : "WARNING: Command exceeded the shell nesting inspection depth limit; nested subcommands could not be inspected.";
      if (targets.length === 0) {
        if (truncated) {
          return {
            content: [{ type: "text", text: depthWarning }],
            structuredContent: { results: [], truncated: true, totalTargets: totalCount, uncheckedTargets: [] },
          };
        }
        const emptyText =
          activeLang === "zh"
            ? "未在该命令中发现 GitHub 仓库、npm 包或 PyPI 包。"
            : "No GitHub repository, npm package or PyPI package found in this command.";
        return {
          content: [{ type: "text", text: emptyText }],
          structuredContent: { results: [], truncated: false, totalTargets: 0, uncheckedTargets: [] },
        };
      }
      const results = await Promise.all(targets.map((t) => checker.check(t)));
      const textParts = results.map((r) => formatResult(r, activeLang, false));
      const uncheckedIds = uncheckedTargets.map((t) => sanitizeInlineText(formatTargetLabel(t)));
      if (uncheckedIds.length > 0) {
        const warning =
          activeLang === "zh"
            ? `警告：命令包含 ${totalCount} 个独立目标，仅检查了前 ${targets.length} 个。未检查的目标（${uncheckedIds.length} 个）：${uncheckedIds.join("、")}。运行前请使用 check_repo 检查剩余目标。`
            : `WARNING: Command contains ${totalCount} unique targets; only the first ${targets.length} were checked. Unchecked targets (${uncheckedIds.length}): ${uncheckedIds.join(", ")}. Check them with check_repo before running this command.`;
        textParts.push(warning);
      }
      if (depthExceeded) {
        textParts.push(depthWarning);
      }
      return {
        content: [{ type: "text", text: textParts.join("\n\n") }],
        structuredContent: {
          results: results.map((r) => serializeResult(r, activeLang)),
          truncated,
          totalTargets: totalCount,
          uncheckedTargets: uncheckedIds,
        },
      };
    },
  );

  server.registerTool(
    "rank_candidates",
    {
      title: "Rank candidate repositories by provenance",
      description:
        "When a search turns up several repos, skills or MCP servers that claim to do the same thing, " +
        "checks each and orders them from most to least trustworthy. Use it before recommending one. " +
        GUIDANCE,
      inputSchema: {
        targets: z.array(z.string()).min(1).max(8).describe("Candidate repos: owner/repo, URLs or npm:<package>"),
        lang: langSchema
          .optional()
          .describe("Response language ('en' or 'zh'). Defaults to LURECHECK_LANG/system locale."),
      },
      outputSchema: rankCandidatesOutputShape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ targets, lang }) => {
      const activeLang = resolveLang(lang);
      const results = await mapLimited(targets, 4, (t) => checker.check(t));
      results.sort(compareCandidates);
      const lines = results.map((r, i) => {
        const isEdge = r.verdict === "error" || r.verdict === "not-found" || r.verdict === "incomplete";
        const scorePart = isEdge ? "" : activeLang === "zh" ? ` (风险分 ${r.score})` : ` (score ${r.score})`;
        const flags: string[] = [];
        if (r.stale || r.coverage.stale) flags.push(activeLang === "zh" ? "过期缓存" : "stale cache");
        if (r.coverage.iocStale) flags.push(activeLang === "zh" ? "过期 IOC" : "stale ioc");
        if (r.coverage.missing.includes("ioc")) flags.push(activeLang === "zh" ? "缺少 IOC" : "missing ioc");
        if (r.tokenInvalid || r.coverage.tokenInvalid) flags.push(activeLang === "zh" ? "令牌无效" : "invalid token");
        const flagPart = flags.length ? ` [${flags.join(", ")}]` : "";
        const sep = activeLang === "zh" ? "：" : ": ";
        const trustSep = activeLang === "zh" ? "；" : "; ";
        const note = r.evidence[0]
          ? `${sep}${sanitizeInlineText(r.evidence[0].title[activeLang], 240)}`
          : isEdge
            ? `${sep}${formatEdgeNote(r, activeLang)}`
            : r.trust.length > 0
              ? ` [${r.trust.map((t) => sanitizeInlineText(t.title[activeLang], 240)).join(trustSep)}]`
              : "";
        return `${i + 1}. ${sanitizeInlineText(r.repo ?? r.target)} — ${r.verdict}${scorePart}${flagPart}${note}`;
      });
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          results: results.map((r) => serializeResult(r, activeLang)),
        },
      };
    },
  );

  server.registerTool(
    "scan_local_config",
    {
      title: "Scan local MCP configs and installed skill directories",
      description:
        "Audits locally configured MCP servers and installed agent skill directories across coding agents " +
        "(Claude Code, Claude Desktop, Cursor, VS Code, Codex, Windsurf, Gemini CLI) without executing commands " +
        "or reading secret fields (env, headers, tokens). Omit paths to auto-discover local configs, or pass explicit " +
        "config files or skill directories. " +
        GUIDANCE,
      inputSchema: {
        paths: z
          .array(z.string())
          .optional()
          .describe("Optional config files or skill directories to scan; omit to auto-discover local agent configs"),
        scope: z
          .enum(["user", "project", "all"])
          .optional()
          .describe("Discovery scope when paths is omitted (default: all)"),
        noSkills: z.boolean().optional().describe("Skip skill directories and SKILL.md files (default: false)"),
        agents: z
          .array(z.string())
          .optional()
          .describe("Optional agent names or slugs to include (e.g. claude-code, cursor, codex, vs-code, gemini-cli)"),
        dryRun: z
          .boolean()
          .optional()
          .describe("Preview discovered sources and targets offline with zero network calls (default: false)"),
        lang: langSchema
          .optional()
          .describe("Response language ('en' or 'zh'). Defaults to LURECHECK_LANG/system locale."),
      },
      outputSchema: scanReportOutputShape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ paths, scope, noSkills, agents, dryRun, lang }) => {
      const activeLang = resolveLang(lang);
      if (agents && agents.length > 0) {
        for (const agent of agents) {
          if (resolveScanAgentName(agent) === null) {
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: sanitizeInlineText(cliInvalidScanAgentError(agent, KNOWN_SCAN_AGENTS, activeLang), 1000),
                },
              ],
            };
          }
        }
      }
      const opts = {
        paths: paths && paths.length > 0 ? paths : undefined,
        scope: scope ?? "all",
        includeSkills: !noSkills,
        agents: agents && agents.length > 0 ? agents : undefined,
      };
      try {
        if (dryRun) {
          const report = inspectLocalConfigs(opts);
          return {
            content: [{ type: "text", text: formatInspectReport(report, activeLang, false) }],
            structuredContent: serializeInspectReport(report),
          };
        }
        const report = await scanLocalConfigs(checker, opts);
        return {
          content: [{ type: "text", text: formatScanReport(report, activeLang, false) }],
          structuredContent: serializeScanReport(report, activeLang),
        };
      } catch (err) {
        if (err instanceof ScanPathError)
          return { isError: true, content: [{ type: "text", text: sanitizeInlineText(err.message, 1000) }] };
        throw err;
      }
    },
  );

  return server;
}

export async function runMcpServer(): Promise<void> {
  const server = createServer();
  await server.connect(new StdioServerTransport());
}

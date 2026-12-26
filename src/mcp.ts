import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Checker, checkerOptionsFromEnv } from "./check.js";
import { VERSION } from "./cli.js";
import { extractTargetsWithMeta } from "./parse-command.js";
import { detectLang, formatResult, VERDICT_LABEL } from "./report.js";
import { VERDICT_RANK } from "./score.js";
import type { CheckResult, Evidence, Lang } from "./types.js";
import { mapLimited } from "./util.js";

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

const failureDetailSchema = z.object({
  collector: z.string(),
  reason: failureReasonSchema,
  status: z.number().optional(),
});

const coverageSchema = z.object({
  complete: z.boolean(),
  missing: z.array(z.string()),
  reason: coverageReasonSchema.optional(),
  failures: z.array(failureDetailSchema).optional(),
  resetAt: z.string().optional(),
  stale: z.boolean().optional(),
  staleFetchedAt: z.string().optional(),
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

const checkResultShape = {
  target: z.string(),
  repo: z.string().nullable(),
  npmPackage: z.string().optional(),
  verdict: verdictSchema,
  score: z.number(),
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
};

const checkResultSchema = z.object(checkResultShape);

const checkInstallCommandOutputShape = {
  results: z.array(checkResultSchema),
  truncated: z.boolean(),
  totalTargets: z.number().int().nonnegative(),
};

const rankCandidatesOutputShape = {
  results: z.array(checkResultSchema),
};

const MAX_COMMAND_TARGETS = 5;

function serializeEvidence(e: Evidence, lang: Lang) {
  return {
    ruleId: e.ruleId,
    severity: e.severity,
    weight: e.weight,
    title: e.title[lang],
    detail: e.detail[lang],
    ...(e.data !== undefined ? { data: e.data } : {}),
  };
}

function serializeResult(r: CheckResult, lang: Lang) {
  return {
    target: r.target,
    repo: r.repo,
    ...(r.npmPackage !== undefined ? { npmPackage: r.npmPackage } : {}),
    verdict: r.verdict,
    score: r.score,
    evidence: r.evidence.map((e) => serializeEvidence(e, lang)),
    trust: r.trust.map((e) => serializeEvidence(e, lang)),
    coverage: r.coverage,
    apiCalls: r.apiCalls,
    checkedAt: r.checkedAt,
    ...(r.error !== undefined ? { error: r.error } : {}),
    ...(r.failureReason !== undefined ? { failureReason: r.failureReason } : {}),
    ...(r.resetAt !== undefined ? { resetAt: r.resetAt } : {}),
    ...(r.stale !== undefined ? { stale: r.stale } : {}),
    ...(r.tokenInvalid !== undefined ? { tokenInvalid: r.tokenInvalid } : {}),
    ...(r.unauthenticated !== undefined ? { unauthenticated: r.unauthenticated } : {}),
  };
}

function resolveLang(lang?: Lang): Lang {
  return lang ?? detectLang(null);
}

function formatEdgeNote(r: CheckResult, lang: Lang): string {
  const label = VERDICT_LABEL[r.verdict][lang];
  if (r.error) {
    return lang === "zh" ? `${label}（${r.error}）` : r.error;
  }
  if (r.verdict === "incomplete" && r.coverage.missing.length > 0) {
    const missing = r.coverage.missing.join(", ");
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
  return (
    VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict] ||
    a.score - b.score ||
    trustWeight(a) - trustWeight(b)
  );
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
        target: z.string().describe("owner/repo, a GitHub URL, github:owner/repo, or npm:<package>"),
        lang: langSchema.optional().describe("Response language ('en' or 'zh'). Defaults to LURECHECK_LANG/system locale."),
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
        "Finds every GitHub repo or npm package that a shell command would clone, download or install " +
        "(git clone, gh repo clone, npx, npm -g, uvx/pip git+ URLs, curl/wget downloads, claude mcp add, brew tap) " +
        "and checks each one. " +
        GUIDANCE,
      inputSchema: {
        command: z.string().describe("The shell command you are about to run"),
        lang: langSchema.optional().describe("Response language ('en' or 'zh'). Defaults to LURECHECK_LANG/system locale."),
      },
      outputSchema: checkInstallCommandOutputShape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ command, lang }) => {
      const activeLang = resolveLang(lang);
      const { targets, totalTargets, truncated } = extractTargetsWithMeta(command, { limit: MAX_COMMAND_TARGETS });
      if (targets.length === 0) {
        const emptyText =
          activeLang === "zh"
            ? "未在该命令中发现 GitHub 仓库或 npm 包。"
            : "No GitHub repository or npm package found in this command.";
        return {
          content: [{ type: "text", text: emptyText }],
          structuredContent: { results: [], truncated: false, totalTargets: 0 },
        };
      }
      const results = await Promise.all(targets.map((t) => checker.check(t)));
      const reportText = results.map((r) => formatResult(r, activeLang, false)).join("\n\n");
      const truncationNotice = truncated
        ? activeLang === "zh"
          ? `\n\n注意：共发现 ${totalTargets} 个目标，仅检查了前 ${targets.length} 个。`
          : `\n\nWarning: found ${totalTargets} targets; only checked the first ${targets.length}.`
        : "";
      return {
        content: [{ type: "text", text: `${reportText}${truncationNotice}` }],
        structuredContent: {
          results: results.map((r) => serializeResult(r, activeLang)),
          truncated,
          totalTargets,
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
        lang: langSchema.optional().describe("Response language ('en' or 'zh'). Defaults to LURECHECK_LANG/system locale."),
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
        const scorePart = isEdge
          ? ""
          : activeLang === "zh"
            ? ` (风险分 ${r.score})`
            : ` (score ${r.score})`;
        const flags: string[] = [];
        if (r.stale || r.coverage.stale) flags.push(activeLang === "zh" ? "过期缓存" : "stale cache");
        if (r.tokenInvalid || r.coverage.tokenInvalid) flags.push(activeLang === "zh" ? "令牌无效" : "invalid token");
        const flagPart = flags.length ? ` [${flags.join(", ")}]` : "";
        const sep = activeLang === "zh" ? "：" : ": ";
        const note = r.evidence[0]
          ? `${sep}${r.evidence[0].title[activeLang]}`
          : isEdge
            ? `${sep}${formatEdgeNote(r, activeLang)}`
            : r.trust.length > 0
              ? ` [${r.trust.map((t) => t.ruleId).join(", ")}]`
              : "";
        return `${i + 1}. ${r.repo ?? r.target} — ${r.verdict}${scorePart}${flagPart}${note}`;
      });
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          results: results.map((r) => serializeResult(r, activeLang)),
        },
      };
    },
  );

  return server;
}

export async function runMcpServer(): Promise<void> {
  const server = createServer();
  await server.connect(new StdioServerTransport());
}

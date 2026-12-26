import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Checker, checkerOptionsFromEnv } from "./check.js";
import { VERSION } from "./cli.js";
import { extractTargetsDetailed } from "./parse-command.js";
import { detectLang, formatResult, formatScanReport } from "./report.js";
import { scanLocalConfigs, ScanPathError } from "./scan.js";
import { VERDICT_RANK } from "./score.js";
import type { CheckResult, ScanReport, Target } from "./types.js";
import { mapLimited, sanitizeInlineText } from "./util.js";

function formatTargetId(t: Target): string {
  return t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : `npm:${t.name}`;
}

export function compact(r: CheckResult) {
  return {
    target: sanitizeInlineText(r.target),
    repo: r.repo ? sanitizeInlineText(r.repo) : r.repo,
    npmPackage: r.npmPackage ? sanitizeInlineText(r.npmPackage) : r.npmPackage,
    verdict: r.verdict,
    score: r.score,
    signals: r.evidence.map((e) => ({
      id: e.ruleId,
      severity: e.severity,
      title: sanitizeInlineText(e.title.en, 240),
      detail: sanitizeInlineText(e.detail.en, 600),
    })),
    trust: r.trust.map((e) => ({
      id: e.ruleId,
      title: sanitizeInlineText(e.title.en, 240),
      detail: sanitizeInlineText(e.detail.en, 600),
    })),
    coverage: r.coverage,
    ...(r.failureReason ? { failureReason: r.failureReason } : {}),
    ...(r.resetAt ? { resetAt: sanitizeInlineText(r.resetAt, 80) } : {}),
    ...(r.stale ? { stale: true } : {}),
    ...(r.tokenInvalid ? { tokenInvalid: true } : {}),
    error: r.error ? sanitizeInlineText(r.error, 300) : r.error,
  };
}

function compactScanReport(report: ScanReport) {
  return {
    scope: report.scope,
    scannedAt: report.scannedAt,
    summary: report.summary,
    results: report.results.map((entry) => ({
      source: entry.source,
      agent: entry.agent,
      kind: entry.kind,
      name: entry.name,
      ...compact(entry.result),
    })),
    skipped: report.skipped,
  };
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
  const lang = detectLang(null);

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
      },
    },
    async ({ target }) => {
      const r = await checker.check(target);
      return {
        content: [
          { type: "text", text: formatResult(r, lang, false) },
          { type: "text", text: JSON.stringify(compact(r), null, 2) },
        ],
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
      inputSchema: { command: z.string().describe("The shell command you are about to run") },
    },
    async ({ command }) => {
      const { targets, truncated, totalCount, uncheckedTargets } = extractTargetsDetailed(command, { limit: 5 });
      if (targets.length === 0) {
        return { content: [{ type: "text", text: "No GitHub repository or npm package found in this command." }] };
      }
      const results = await Promise.all(targets.map((t) => checker.check(t)));
      const textParts = results.map((r) => formatResult(r, lang, false));
      const uncheckedIds = uncheckedTargets.map(formatTargetId);
      if (truncated) {
        const warning =
          lang === "zh"
            ? `警告：命令包含 ${totalCount} 个独立目标，仅检查了前 ${targets.length} 个。未检查的目标（${uncheckedIds.length} 个）：${uncheckedIds.join("、")}。运行前请使用 check_repo 检查剩余目标。`
            : `WARNING: Command contains ${totalCount} unique targets; only the first ${targets.length} were checked. Unchecked targets (${uncheckedIds.length}): ${uncheckedIds.join(", ")}. Check them with check_repo before running this command.`;
        textParts.push(warning);
      }
      const jsonPayload = truncated
        ? {
            results: results.map(compact),
            truncated: true,
            totalCount,
            uncheckedTargets: uncheckedIds,
          }
        : results.map(compact);
      return {
        content: [
          { type: "text", text: textParts.join("\n\n") },
          { type: "text", text: JSON.stringify(jsonPayload, null, 2) },
        ],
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
      },
    },
    async ({ targets }) => {
      const results = await mapLimited(targets, 4, (t) => checker.check(t));
      results.sort(compareCandidates);
      const lines = results.map((r, i) => {
        const hideScore = r.verdict === "error" || r.verdict === "not-found" || r.verdict === "incomplete";
        const scorePart = hideScore ? "" : ` (score ${r.score})`;
        const flags: string[] = [];
        if (r.stale || r.coverage.stale) flags.push("stale cache");
        if (r.coverage.iocStale) flags.push("stale ioc");
        if (r.coverage.missing.includes("ioc")) flags.push("missing ioc");
        if (r.tokenInvalid || r.coverage.tokenInvalid) flags.push("invalid token");
        const flagPart = flags.length ? ` [${flags.join(", ")}]` : "";
        const note = r.evidence[0]
          ? `: ${sanitizeInlineText(r.evidence[0].title.en, 240)}`
          : r.trust.length > 0
            ? ` [${r.trust.map((t) => sanitizeInlineText(t.ruleId, 80)).join(", ")}]`
            : "";
        return `${i + 1}. ${sanitizeInlineText(r.repo ?? r.target)} — ${r.verdict}${scorePart}${flagPart}${note}`;
      });
      return {
        content: [
          { type: "text", text: lines.join("\n") },
          { type: "text", text: JSON.stringify(results.map(compact), null, 2) },
        ],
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
      annotations: { readOnlyHint: true },
      inputSchema: {
        paths: z
          .array(z.string())
          .optional()
          .describe("Optional config files or skill directories to scan; omit to auto-discover local agent configs"),
        scope: z
          .enum(["user", "project", "all"])
          .optional()
          .describe("Discovery scope when paths is omitted (default: all)"),
      },
    },
    async ({ paths, scope }) => {
      try {
        const report = await scanLocalConfigs(checker, {
          paths: paths && paths.length > 0 ? paths : undefined,
          scope: scope ?? "all",
        });
        return {
          content: [
            { type: "text", text: formatScanReport(report, lang, false) },
            { type: "text", text: JSON.stringify(compactScanReport(report), null, 2) },
          ],
        };
      } catch (err) {
        if (err instanceof ScanPathError) {
          return {
            isError: true,
            content: [{ type: "text", text: err.message }],
          };
        }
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

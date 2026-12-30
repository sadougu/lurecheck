import { Checker, checkerOptionsFromEnv } from "./check.js";
import {
  checkerOptionsFromConfig,
  isAllowPolicyEmpty,
  type LoadConfigOptions,
  loadConfig,
  matchAllowPolicy,
  mergeAllowPolicy,
  type ResolvedAllowPolicy,
  type ResolvedConfig,
} from "./config.js";

import { cliInvalidAgentError, formatCollectorName, hookExpectedJsonObjectError, hookHelpText } from "./i18n.js";
import { extractTargetsDetailed, extractTargetsFromArgvDetailed, HOOK_EXTRACT_OPTIONS } from "./parse-command.js";

import { detectLang, resultSubject, VERDICT_LABEL } from "./report.js";
import { emptyScoreBreakdown, VERDICT_RANK } from "./score.js";
import { formatTargetLabel, githubWebUrlRef, parseTarget, refKey } from "./target.js";
import type { CheckResult, Lang, Target } from "./types.js";
import { sanitizeInlineText } from "./util.js";

export type Agent = "claude" | "codex" | "cursor" | "copilot";

export const VALID_AGENTS: readonly Agent[] = ["claude", "codex", "cursor", "copilot"];

const CURSOR_ALLOW_JSON = JSON.stringify({ permission: "allow" });
const DEFAULT_HOOK_TIMEOUT_MS = 15000;

export interface HookInput {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: { command?: string | string[]; url?: string; [k: string]: unknown };
  /** Cursor beforeShellExecution */
  command?: string;
  /** Copilot CLI preToolUse; the arguments arrive as an object or as JSON text. */
  toolName?: string;
  toolArgs?: unknown;
  [k: string]: unknown;
}

export interface HookOutput {
  /** What to print on stdout (nothing when null). */
  stdout: string | null;
  /** Optional warning to print on stderr (nothing when null). */
  stderr: string | null;
}

export interface HookDecision {
  /** What to print on stdout (nothing when null). */
  stdout: string | null;
  /** Optional warning to print on stderr (e.g. Codex incomplete notice). */
  stderr?: string | null;
  results: CheckResult[];
}

function detectAgent(input: HookInput): Agent {
  if (input.hook_event_name === "beforeShellExecution") return "cursor";
  return typeof input.toolName === "string" && input.tool_name === undefined ? "copilot" : "claude";
}

function toolArguments(input: HookInput): { command?: unknown; url?: unknown } {
  let args: unknown = input.tool_input ?? input.toolArgs;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return {};
    }
  }
  return args && typeof args === "object" ? args : {};
}

function rawCommandOf(input: HookInput): string | string[] | null {
  const c = toolArguments(input).command ?? input.command;
  if (Array.isArray(c)) return c.filter((x): x is string => typeof x === "string");
  return typeof c === "string" ? c : null;
}

export interface HookTargetsResult {
  targets: Target[];
  mode: "gate" | "context";
  truncated: boolean;
  depthExceeded: boolean;
  totalCount: number;
  uncheckedTargets: Target[];
}

export function hookTargets(
  input: HookInput,
  opts: { extraCommonNpm?: ReadonlySet<string>; extraCommonPypi?: ReadonlySet<string> } = {},
): HookTargetsResult {
  const tool = input.tool_name ?? input.toolName ?? "";
  const { url } = toolArguments(input);
  if (/^(WebFetch|web_fetch|fetch)$/i.test(tool) && typeof url === "string") {
    // Only repository pages, not raw files or API calls.
    const ref = githubWebUrlRef(url);
    const targets: Target[] = ref ? [{ kind: "github", ref, raw: url }] : [];
    return {
      targets,
      mode: "context",
      truncated: false,
      depthExceeded: false,
      totalCount: targets.length,
      uncheckedTargets: [],
    };
  }
  const cmd = rawCommandOf(input);
  if (!cmd || (Array.isArray(cmd) && cmd.length === 0)) {
    return {
      targets: [],
      mode: "gate",
      truncated: false,
      depthExceeded: false,
      totalCount: 0,
      uncheckedTargets: [],
    };
  }
  const extractOpts = {
    ...HOOK_EXTRACT_OPTIONS,
    ...(opts.extraCommonNpm && opts.extraCommonNpm.size > 0 ? { extraCommonNpm: opts.extraCommonNpm } : {}),
    ...(opts.extraCommonPypi && opts.extraCommonPypi.size > 0 ? { extraCommonPypi: opts.extraCommonPypi } : {}),
  };
  const extracted = Array.isArray(cmd)
    ? extractTargetsFromArgvDetailed(cmd, extractOpts)
    : extractTargetsDetailed(cmd, extractOpts);
  return { ...extracted, mode: "gate" };
}

function inspectTarget(r: CheckResult): string {
  if (r.npmPackage) return `npm:${sanitizeInlineText(r.npmPackage)}`;
  if (r.pypiPackage) return `pypi:${sanitizeInlineText(r.pypiPackage)}`;
  return sanitizeInlineText(r.repo ?? r.target);
}

function inspectTail(targets: string[], lang: Lang, plugin?: boolean): string {
  const joined = targets.join(" ");
  return plugin
    ? lang === "zh"
      ? `详情：使用 check_repo MCP 工具或运行 npx lurecheck check ${joined}`
      : `Details: use the check_repo MCP tool or run npx lurecheck check ${joined}`
    : lang === "zh"
      ? `详情：lurecheck check ${joined}`
      : `Details: lurecheck check ${joined}`;
}

function truncationLine(checkedCount: number, uncheckedTargets: Target[], lang: Lang): string {
  const total = checkedCount + uncheckedTargets.length;
  const shown = uncheckedTargets.slice(0, 5).map(formatTargetLabel);
  const extra = uncheckedTargets.length - shown.length;
  const list =
    extra > 0
      ? lang === "zh"
        ? `${shown.join("、")} 等 ${uncheckedTargets.length} 个`
        : `${shown.join(", ")} (+${extra} more)`
      : shown.join(lang === "zh" ? "、" : ", ");
  return lang === "zh"
    ? `命令包含 ${total} 个独立目标，仅检查了前 ${checkedCount} 个。未检查的目标（${uncheckedTargets.length} 个）：${list}。`
    : `Command contains ${total} unique targets; only the first ${checkedCount} were checked. Unchecked targets (${uncheckedTargets.length}): ${list}.`;
}

function depthExceededLine(lang: Lang): string {
  return lang === "zh"
    ? "命令的 shell 嵌套层数超出了检查深度限制，部分嵌套子命令未能检查。"
    : "Command exceeded the shell nesting inspection depth limit; nested subcommands could not be inspected.";
}

function truncationReasonText(
  checkedCount: number,
  uncheckedTargets: Target[],
  lang: Lang,
  opts: { plugin?: boolean; depthExceeded?: boolean; incomplete?: readonly CheckResult[]; timeoutMs?: number } = {},
): string {
  const lines: string[] = [];
  if (uncheckedTargets.length > 0) lines.push(truncationLine(checkedCount, uncheckedTargets, lang));
  if (opts.depthExceeded) lines.push(depthExceededLine(lang));
  if (opts.incomplete && opts.incomplete.length > 0) {
    lines.push(incompleteSiblingLine(opts.incomplete, lang, opts.timeoutMs));
  }
  const tail =
    uncheckedTargets.length > 0
      ? `\n${inspectTail(uncheckedTargets.slice(0, 5).map(formatTargetLabel), lang, opts.plugin)}`
      : "";
  return `[lurecheck]\n${lines.join("\n\n")}${tail}`;
}

function isPluginEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.CLAUDE_PLUGIN_ROOT?.trim());
}

function reasonText(
  results: CheckResult[],
  lang: Lang,
  opts: {
    plugin?: boolean;
    uncheckedTargets?: Target[];
    checkedCount?: number;
    depthExceeded?: boolean;
    timeoutMs?: number;
  } = {},
): string {
  const bad = results.filter((r) => VERDICT_RANK[r.verdict] >= VERDICT_RANK.review);
  const lines = bad.map((r) => {
    const header = `${resultSubject(r)}: ${VERDICT_LABEL[r.verdict][lang]}`;
    const details = r.evidence
      .slice(0, 3)
      .map((e) => `- ${sanitizeInlineText(e.title[lang], 240)}: ${sanitizeInlineText(e.detail[lang], 600)}`);
    return [header, ...details].join("\n");
  });
  const incomplete = results.filter((r) => r.verdict === "incomplete");
  if (incomplete.length > 0) {
    lines.push(incompleteSiblingLine(incomplete, lang, opts.timeoutMs));
  }
  const unchecked = opts.uncheckedTargets ?? [];
  if (unchecked.length > 0) {
    lines.push(truncationLine(opts.checkedCount ?? results.length, unchecked, lang));
  }
  if (opts.depthExceeded) {
    lines.push(depthExceededLine(lang));
  }
  const targets = bad.map(inspectTarget);
  const tail = inspectTail(targets, lang, opts.plugin);
  return `[lurecheck]\n${lines.join("\n\n")}\n${tail}`;
}

function canonicalAllowKey(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = parseTarget(trimmed);
  if (!parsed) return null;
  return parsed.kind === "github" ? refKey(parsed.ref) : `${parsed.kind}:${parsed.name}`;
}

/** Parses `LURECHECK_ALLOW` (comma-separated targets) into canonical lowercase keys. */
export function parseAllowlist(raw: string | undefined): Set<string> {
  const allow = new Set<string>();
  if (!raw) return allow;
  for (const part of raw.split(",")) {
    const key = canonicalAllowKey(part);
    if (key) allow.add(key);
  }
  return allow;
}

function toAllowPolicy(allow: ReadonlySet<string> | ResolvedAllowPolicy | undefined): ResolvedAllowPolicy | undefined {
  if (!allow) return undefined;
  if ("targets" in allow && "orgs" in allow && "scopes" in allow) {
    return allow;
  }
  return { targets: new Set(allow), orgs: new Set(), scopes: new Set() };
}

function isAllowlisted(r: CheckResult, allow: ResolvedAllowPolicy | undefined): boolean {
  return matchAllowPolicy(r, allow) !== null;
}

/**
 * How to relax a hard deny on heuristic `high` verdicts. Only ever sent through user-facing fields:
 * the agent being blocked (possibly by a prompt injection) must not be told how to weaken its own gate.
 */
function overrideHint(allowTargets: string, lang: Lang): string {
  return lang === "zh"
    ? `[lurecheck] 已拦截高风险目标。如需仅放行此目标，请设置 LURECHECK_ALLOW=${allowTargets}；如需改为确认提示而非直接拦截，请设置 LURECHECK_HIGH_ACTION=ask。`
    : `[lurecheck] Blocked a high-risk target. To bypass this target, set LURECHECK_ALLOW=${allowTargets}. To prompt instead of blocking, set LURECHECK_HIGH_ACTION=ask.`;
}

function serializeGateDecision(opts: {
  agent: Agent;
  action: "deny" | "ask";
  reason: string;
  userHint?: string | null;
  codexDeny: boolean;
}): string | null {
  const { agent, action, reason, userHint, codexDeny } = opts;
  if (agent === "cursor") {
    // Cursor reads the snake_case names only; anything else is dropped without a warning.
    const userMessage = userHint ? `${reason}\n${userHint}` : reason;
    return JSON.stringify({ permission: action, user_message: userMessage, agent_message: reason });
  }
  if (agent === "codex") {
    // Codex hooks only support deny; a review result is left to Codex's own approval flow
    // unless targets were truncated and remain unchecked.
    return codexDeny
      ? JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: reason,
          },
        })
      : null;
  }
  if (agent === "copilot") {
    // Copilot shows the reason to the agent and has no field for the user alone, so the override hint is left out.
    return JSON.stringify({ permissionDecision: action, permissionDecisionReason: reason });
  }
  // `permissionDecisionReason` goes to Claude; `systemMessage` is shown to the user only.
  return JSON.stringify({
    ...(userHint ? { systemMessage: userHint } : {}),
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: action, permissionDecisionReason: reason },
  });
}

type IncompleteCauseKind = "rate-limit" | "timeout" | "missing-repository" | "missing-checks" | "fallback";

interface IncompleteCauseInfo {
  kind: IncompleteCauseKind;
  key: string;
  detail: string;
  shortCause: string;
}

function incompleteCause(r: CheckResult, lang: Lang, limitMs: number): IncompleteCauseInfo {
  const reason = r.coverage.reason ?? r.failureReason;
  const missing = r.coverage.missing ?? [];

  if (reason === "rate-limit" || r.failureReason === "rate-limit") {
    const rawResetAt = r.resetAt ?? r.coverage.resetAt;
    const resetAt = rawResetAt ? sanitizeInlineText(rawResetAt, 80) : undefined;
    const detail = resetAt
      ? lang === "zh"
        ? `GitHub API 额度不够（将于 ${resetAt} 重置）。设置 GITHUB_TOKEN 或运行 \`gh auth login\`，额度会从每小时 60 次提高到 5,000 次。`
        : `Ran out of GitHub API quota (resets at ${resetAt}). Set GITHUB_TOKEN or run \`gh auth login\` to go from 60 to 5,000 requests per hour.`
      : lang === "zh"
        ? "GitHub API 额度不够。设置 GITHUB_TOKEN 或运行 `gh auth login`，额度会从每小时 60 次提高到 5,000 次。"
        : "Ran out of GitHub API quota. Set GITHUB_TOKEN or run `gh auth login` to go from 60 to 5,000 requests per hour.";
    const shortCause = resetAt
      ? lang === "zh"
        ? `GitHub API 额度不够（将于 ${resetAt} 重置）`
        : `GitHub API quota exceeded (resets at ${resetAt})`
      : lang === "zh"
        ? "GitHub API 额度不够"
        : "GitHub API quota exceeded";
    return { kind: "rate-limit", key: `rate-limit:${resetAt ?? ""}`, detail, shortCause };
  }

  if (missing.includes("timeout") || reason === "timeout" || r.failureReason === "timeout") {
    const detail =
      lang === "zh"
        ? `钩子检查在 ${limitMs} ms 后超时未能完成。如果网络较慢，可调大 LURECHECK_HOOK_TIMEOUT_MS（当前 ${limitMs} ms）；如果来源不熟悉，请先让用户确认。`
        : `The hook check timed out after ${limitMs} ms. Adjust LURECHECK_HOOK_TIMEOUT_MS (currently ${limitMs} ms) on slow networks, or ask the user before installing unfamiliar sources.`;
    const shortCause = lang === "zh" ? `${limitMs} ms 后超时` : `timed out after ${limitMs} ms`;
    return { kind: "timeout", key: "timeout", detail, shortCause };
  }

  if (missing.includes("repository")) {
    const ecosystem = r.pypiPackage && !r.npmPackage ? "PyPI" : "npm";
    const detail =
      lang === "zh"
        ? `该 ${ecosystem} 包未列出对应的 GitHub 仓库，因此无法核验其来源。安装前请人工检查该包。`
        : `The ${ecosystem} package lists no GitHub repository, so its source could not be verified. Inspect the package manually before installing.`;
    const shortCause =
      lang === "zh" ? `该 ${ecosystem} 包未列出 GitHub 仓库` : `${ecosystem} package lists no GitHub repository`;
    return { kind: "missing-repository", key: `missing-repository:${ecosystem}`, detail, shortCause };
  }

  if (missing.length > 0) {
    const missingNames = missing.map((k) => sanitizeInlineText(formatCollectorName(k, lang), 80));
    const list = missingNames.join(lang === "zh" ? "、" : ", ");
    const detail =
      lang === "zh"
        ? `缺少检查项：${list}。如果来源不熟悉，请先让用户确认。`
        : `Missing checks: ${list}. If the source is unfamiliar, ask the user before installing.`;
    const shortCause = lang === "zh" ? `缺少检查项：${list}` : `missing checks: ${list}`;
    return { kind: "missing-checks", key: `missing-checks:${missing.join(",")}`, detail, shortCause };
  }

  const detail =
    lang === "zh" ? "如果来源不熟悉，请先让用户确认。" : "If the source is unfamiliar, ask the user before installing.";
  const shortCause = lang === "zh" ? "数据不全" : "incomplete data";
  return { kind: "fallback", key: "fallback", detail, shortCause };
}

function incompleteSiblingLine(incomplete: readonly CheckResult[], lang: Lang, timeoutMs?: number): string {
  const limitMs = timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS;
  const items = incomplete.map((r) => {
    const subject = resultSubject(r);
    const cause = incompleteCause(r, lang, limitMs);
    return lang === "zh" ? `${subject}（${cause.shortCause}）` : `${subject} (${cause.shortCause})`;
  });
  const list = items.join(lang === "zh" ? "、" : ", ");
  return lang === "zh"
    ? `未能完整检查的同命令目标（${incomplete.length} 个）：${list}。`
    : `Could not verify ${incomplete.length === 1 ? "sibling target" : `${incomplete.length} sibling targets`}: ${list}.`;
}

/** Shared bilingual fail-open notice for `incomplete` verdicts with cause-specific remediation. */
export function incompleteNotice(
  input: CheckResult | readonly CheckResult[],
  lang: Lang,
  opts: { timeoutMs?: number } = {},
): string {
  const results = Array.isArray(input) ? input : [input];
  if (results.length === 0) return "";
  const limitMs = opts.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS;
  const causes = results.map((r) => incompleteCause(r, lang, limitMs));
  const uniqueKeys = new Set(causes.map((c) => c.key));

  if (results.length === 1 || uniqueKeys.size === 1) {
    const subjects = results.map(resultSubject).join(lang === "zh" ? "、" : ", ");
    const prefix =
      lang === "zh"
        ? `[lurecheck] 未能完整检查 ${subjects}（${VERDICT_LABEL.incomplete.zh}）。`
        : `[lurecheck] Could not fully check ${subjects} (${VERDICT_LABEL.incomplete.en}). `;
    return `${prefix}${causes[0]!.detail}`;
  }

  const items = results.map((r, i) => {
    const subject = resultSubject(r);
    const shortCause = causes[i]!.shortCause;
    return lang === "zh" ? `${subject}（${shortCause}）` : `${subject} (${shortCause})`;
  });
  const kinds = new Set(causes.map((c) => c.kind));
  const hints: string[] = [];
  if (kinds.has("rate-limit")) {
    hints.push(
      lang === "zh"
        ? "设置 GITHUB_TOKEN 或运行 `gh auth login`，额度会从每小时 60 次提高到 5,000 次。"
        : "Set GITHUB_TOKEN or run `gh auth login` to go from 60 to 5,000 requests per hour.",
    );
  }
  if (kinds.has("timeout")) {
    hints.push(
      lang === "zh"
        ? `如果网络较慢，可调大 LURECHECK_HOOK_TIMEOUT_MS（当前 ${limitMs} ms）。`
        : `Adjust LURECHECK_HOOK_TIMEOUT_MS (currently ${limitMs} ms) on slow networks.`,
    );
  }
  hints.push(
    lang === "zh" ? "如果来源不熟悉，请先让用户确认。" : "If any source is unfamiliar, ask the user before installing.",
  );

  if (lang === "zh") {
    return `[lurecheck] 未能完整检查 ${results.length} 个目标（${VERDICT_LABEL.incomplete.zh}）：${items.join("；")}。${hints.join("")}`;
  }
  return `[lurecheck] Could not fully check ${results.length} targets (${VERDICT_LABEL.incomplete.en}): ${items.join("; ")}. ${hints.join(" ")}`;
}

export interface DecideHookOptions {
  agent: Agent;
  mode: "gate" | "context";
  lang: Lang;
  highAction?: "deny" | "ask";
  plugin?: boolean;
  allow?: ReadonlySet<string> | ResolvedAllowPolicy;
  uncheckedTargets?: Target[];
  timeoutMs?: number;
  depthExceeded?: boolean;
}

/** Pure decision logic returning both stdout and optional stderr warning (e.g. Codex incomplete notices). */
export function decideHookWithStderr(results: CheckResult[], opts: DecideHookOptions): HookOutput {
  const unchecked = opts.uncheckedTargets ?? [];
  const depthExceeded = opts.depthExceeded ?? false;
  const isTruncated = unchecked.length > 0 || depthExceeded;
  const allowPolicy = toAllowPolicy(opts.allow);
  const effective =
    opts.mode === "gate" && !isAllowPolicyEmpty(allowPolicy)
      ? results.filter((r) => !(r.verdict === "high" && isAllowlisted(r, allowPolicy)))
      : results;
  // An allowed target clears only itself: targets nobody checked still need an answer.
  if (effective.length === 0 && !isTruncated) {
    return { stdout: opts.agent === "cursor" ? CURSOR_ALLOW_JSON : null, stderr: null };
  }
  const worst =
    effective.length > 0
      ? effective.reduce((w, r) => (VERDICT_RANK[r.verdict] > VERDICT_RANK[w.verdict] ? r : w))
      : null;
  const incompleteResults = effective.filter((r) => r.verdict === "incomplete");
  const v = worst?.verdict;
  const reasonOpts = {
    plugin: opts.plugin,
    uncheckedTargets: unchecked,
    checkedCount: results.length,
    timeoutMs: opts.timeoutMs,
    depthExceeded,
  };
  const lang = opts.lang;
  const isKnownMalicious = v === "known-malicious";
  const isHeuristicHigh = v === "high";
  const isReview = v === "review";

  if (opts.mode === "context") {
    if (!isKnownMalicious && !isHeuristicHigh && !isReview && !isTruncated) return { stdout: null, stderr: null };
    const ctx =
      isKnownMalicious || isHeuristicHigh || isReview
        ? reasonText(effective, lang, reasonOpts)
        : truncationReasonText(results.length, unchecked, lang, {
            plugin: opts.plugin,
            depthExceeded,
            incomplete: incompleteResults,
            timeoutMs: opts.timeoutMs,
          });
    return {
      stdout:
        opts.agent === "claude"
          ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: ctx } })
          : null,
      stderr: null,
    };
  }

  if (isKnownMalicious || isHeuristicHigh || isReview) {
    const action: "deny" | "ask" = isKnownMalicious ? "deny" : isHeuristicHigh ? (opts.highAction ?? "deny") : "ask";
    const reason = reasonText(effective, lang, reasonOpts);
    const allowTargets = isHeuristicHigh
      ? [...new Set(effective.filter((r) => r.verdict === "high").map(inspectTarget))].join(",")
      : "";
    const userHint = isHeuristicHigh && action === "deny" && allowTargets ? overrideHint(allowTargets, lang) : null;
    const codexDeny = isKnownMalicious || isHeuristicHigh || isTruncated;
    return {
      stdout: serializeGateDecision({ agent: opts.agent, action, reason, userHint, codexDeny }),
      // A `review` result leaves Codex's stdout empty, so stderr is the only place for targets that were not checked.
      stderr:
        opts.agent === "codex" && !codexDeny && incompleteResults.length > 0
          ? incompleteNotice(incompleteResults, lang, { timeoutMs: opts.timeoutMs })
          : null,
    };
  }

  if (isTruncated) {
    const reason = truncationReasonText(results.length, unchecked, lang, {
      plugin: opts.plugin,
      depthExceeded,
      incomplete: incompleteResults,
      timeoutMs: opts.timeoutMs,
    });
    return {
      stdout: serializeGateDecision({
        agent: opts.agent,
        action: "ask",
        reason,
        codexDeny: true,
      }),
      stderr: null,
    };
  }

  if (v === "incomplete" && incompleteResults.length > 0) {
    const note = incompleteNotice(incompleteResults, lang, { timeoutMs: opts.timeoutMs });
    if (opts.agent === "claude") {
      return {
        stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: note } }),
        stderr: null,
      };
    }
    if (opts.agent === "cursor") {
      return {
        stdout: JSON.stringify({ permission: "allow", user_message: note, agent_message: note }),
        stderr: null,
      };
    }
    if (opts.agent === "copilot") {
      // An "allow" would also skip Copilot's own prompt; a progress line warns and leaves the decision to it.
      return { stdout: JSON.stringify({ type: "progress", message: note }), stderr: null };
    }
    // Codex PreToolUse stdout is deny-only; emit the fail-open warning on stderr instead.
    return { stdout: null, stderr: note };
  }
  return { stdout: opts.agent === "cursor" ? CURSOR_ALLOW_JSON : null, stderr: null };
}

/** Pure decision logic, shared by the hook entry point and tests. */
export function decideHook(results: CheckResult[], opts: DecideHookOptions): string | null {
  return decideHookWithStderr(results, opts).stdout;
}

async function readStdin(timeoutMs = 3000): Promise<string> {
  if (process.stdin.isTTY) return "";
  return new Promise((resolve) => {
    let buf = "";
    let done = false;
    const onData = (d: string | Buffer) => {
      buf += typeof d === "string" ? d : d.toString("utf8");
    };
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.stdin.off("data", onData);
      process.stdin.off("end", finish);
      process.stdin.off("error", finish);
      process.stdin.pause();
      resolve(buf);
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", onData);
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
  });
}

function parsePositiveMs(raw: string | undefined, fallback: number): number {
  if (!raw?.trim()) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function makeTimeoutResult(t: Target, checkedAt: string): CheckResult {
  return {
    target: t.raw,
    repo: t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : null,
    ...(t.kind === "npm" ? { npmPackage: t.name } : {}),
    ...(t.kind === "pypi" ? { pypiPackage: t.name } : {}),
    verdict: "incomplete",
    score: 0,
    scoreBreakdown: emptyScoreBreakdown(),
    evidence: [],
    trust: [],
    failureReason: "timeout",
    coverage: { complete: false, missing: ["timeout"], reason: "fetch-errors" },
    apiCalls: 0,
    checkedAt,
  };
}

export async function runHookOnInput(
  input: HookInput,
  opts: {
    agent?: Agent;
    checker?: Checker;
    lang?: Lang;
    timeoutMs?: number;
    plugin?: boolean;
    config?: ResolvedConfig;
    configOptions?: LoadConfigOptions;
  } = {},
): Promise<HookDecision> {
  const agent = opts.agent ?? detectAgent(input);
  const lang = opts.lang ?? detectLang(null);
  const plugin = opts.plugin ?? isPluginEnv();
  const config = opts.config ?? loadConfig({ ...opts.configOptions, strict: false });
  const joinStderr = (decisionStderr: string | null): string | null => {
    const parts = [...config.warnings, ...(decisionStderr ? [decisionStderr] : [])];
    return parts.length > 0 ? parts.join("\n") : null;
  };
  const { targets, mode, uncheckedTargets, depthExceeded } = hookTargets(input, {
    extraCommonNpm: config.skipCommon.npm,
    extraCommonPypi: config.skipCommon.pypi,
  });
  if (targets.length === 0 && uncheckedTargets.length === 0 && !depthExceeded) {
    const { stdout, stderr } = decideHookWithStderr([], { agent, mode, lang, plugin });
    const combinedStderr = joinStderr(stderr);
    return { stdout, ...(combinedStderr ? { stderr: combinedStderr } : {}), results: [] };
  }
  if (targets.length === 0) {
    const { stdout, stderr } = decideHookWithStderr([], {
      agent,
      mode,
      lang,
      plugin,
      uncheckedTargets,
      depthExceeded,
    });
    const combinedStderr = joinStderr(stderr);
    return { stdout, ...(combinedStderr ? { stderr: combinedStderr } : {}), results: [] };
  }

  const checker =
    opts.checker ??
    new Checker({
      ...checkerOptionsFromConfig(config),
      ...checkerOptionsFromEnv(),
    });
  const timeoutMs = opts.timeoutMs ?? parsePositiveMs(process.env.LURECHECK_HOOK_TIMEOUT_MS, DEFAULT_HOOK_TIMEOUT_MS);
  const ac = new AbortController();
  const settled: (CheckResult | undefined)[] = new Array(targets.length);
  let didTimeout = false;
  const checkPromises = targets.map((t, i) =>
    checker.check(t, { signal: ac.signal }).then((res) => {
      if (!didTimeout) settled[i] = res;
      return res;
    }),
  );
  const run = Promise.all(checkPromises);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      didTimeout = true;
      // Suppress late rejections from aborted background checks so Node never emits unhandledRejection.
      run.catch(() => {});
      ac.abort();
      resolve("timeout");
    }, timeoutMs);
    timer.unref();
  });
  let outcome: CheckResult[] | "timeout";
  try {
    outcome = await Promise.race([run, timeout]);
  } finally {
    clearTimeout(timer);
    // The hook process ends here; in-flight background loads must not keep it alive. A caller's checker is left alone.
    if (!opts.checker) checker.dispose();
  }
  let results: CheckResult[];
  if (outcome === "timeout") {
    const checkedAt = new Date().toISOString();
    results = targets.map((t, i) => settled[i] ?? makeTimeoutResult(t, checkedAt));
  } else {
    results = outcome;
  }
  const envHighAction = process.env.LURECHECK_HIGH_ACTION?.trim();
  const highAction: "deny" | "ask" =
    envHighAction === "ask" ? "ask" : envHighAction === "deny" ? "deny" : config.hook.highAction;
  const envAllow = parseAllowlist(process.env.LURECHECK_ALLOW);
  const allow = mergeAllowPolicy(config.allow, envAllow);
  const { stdout, stderr } = decideHookWithStderr(results, {
    agent,
    mode,
    lang,
    highAction,
    plugin,
    allow,
    uncheckedTargets,
    timeoutMs,
    depthExceeded,
  });
  const combinedStderr = joinStderr(stderr);
  return { stdout, ...(combinedStderr ? { stderr: combinedStderr } : {}), results };
}

type AgentArgError = { kind: "missing" } | { kind: "invalid"; value: string };

interface ParsedHookArgs {
  agent?: Agent;
  agentError?: AgentArgError;
  plugin: boolean;
  configPath?: string;
  noRepoConfig: boolean;
  ignoreRules: string[];
  flagWarnings: string[];
  help: boolean;
}

function isValidAgent(value: string): value is Agent {
  return (VALID_AGENTS as readonly string[]).includes(value);
}

function parseHookArgs(argv: string[]): ParsedHookArgs {
  const parsed: ParsedHookArgs = { plugin: false, noRepoConfig: false, ignoreRules: [], flagWarnings: [], help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") {
      parsed.help = true;
    } else if (a === "--plugin") {
      parsed.plugin = true;
    } else if (a === "--no-repo-config") {
      parsed.noRepoConfig = true;
    } else if (a === "--config") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        parsed.flagWarnings.push("lurecheck hook: --config requires a file path; using default configuration.");
      } else {
        i++;
        parsed.configPath = next;
      }
    } else if (a.startsWith("--config=")) {
      const val = a.slice("--config=".length).trim();
      if (!val) {
        parsed.flagWarnings.push("lurecheck hook: --config requires a file path; using default configuration.");
      } else {
        parsed.configPath = val;
      }
    } else if (a === "--ignore-rule") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        parsed.flagWarnings.push("lurecheck hook: --ignore-rule requires a rule ID.");
      } else {
        i++;
        parsed.ignoreRules.push(next);
      }
    } else if (a.startsWith("--ignore-rule=")) {
      const val = a.slice("--ignore-rule=".length).trim();
      if (!val) {
        parsed.flagWarnings.push("lurecheck hook: --ignore-rule requires a rule ID.");
      } else {
        parsed.ignoreRules.push(val);
      }
    } else if (a === "--agent") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        parsed.agentError = { kind: "missing" };
      } else {
        i++;
        if (isValidAgent(next)) {
          parsed.agent = next;
          parsed.agentError = undefined;
        } else {
          parsed.agentError = { kind: "invalid", value: next };
        }
      }
    } else if (a.startsWith("--agent=")) {
      const val = a.slice(8);
      if (!val.trim()) {
        parsed.agentError = { kind: "missing" };
      } else if (isValidAgent(val)) {
        parsed.agent = val;
        parsed.agentError = undefined;
      } else {
        parsed.agentError = { kind: "invalid", value: val };
      }
    }
  }
  return parsed;
}

/** `lurecheck hook [--agent claude|codex|cursor|copilot] [--plugin] [--config <path>] [--no-repo-config] [--ignore-rule <ruleId>]`. Never blocks a command because lurecheck itself failed. */
export async function runHook(argv: string[] = process.argv.slice(3)): Promise<number> {
  const args = parseHookArgs(argv);
  const lang = detectLang(null);
  if (args.help) {
    process.stdout.write(`${hookHelpText(lang)}\n`);
    return 0;
  }
  if (args.agentError) {
    const msg = cliInvalidAgentError(
      args.agentError.kind === "missing" ? null : args.agentError.value,
      VALID_AGENTS,
      lang,
    );
    // A typo must not switch the check off: warn, then detect the agent from the input.
    process.stderr.write(`${msg}\n`);
  }
  for (const w of args.flagWarnings) {
    process.stderr.write(`${w}\n`);
  }

  const agent = args.agent;
  const plugin = args.plugin || isPluginEnv();
  let effectiveAgent: Agent | undefined = agent;
  try {
    const raw = await readStdin();
    if (!raw.trim()) {
      if (effectiveAgent === "cursor") process.stdout.write(`${CURSOR_ALLOW_JSON}\n`);
      return 0;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(hookExpectedJsonObjectError(lang));
    }
    const input = parsed as HookInput;
    effectiveAgent ??= detectAgent(input);
    const { stdout, stderr } = await runHookOnInput(input, {
      agent: effectiveAgent,
      plugin,
      configOptions: {
        configPath: args.configPath,
        noRepoConfig: args.noRepoConfig,
        ignoreRules: args.ignoreRules,
        strict: false,
      },
    });
    if (stderr) process.stderr.write(`${stderr}\n`);
    const out = stdout ?? (effectiveAgent === "cursor" ? CURSOR_ALLOW_JSON : null);
    if (out) process.stdout.write(`${out}\n`);
  } catch (err) {
    process.stderr.write(`lurecheck hook: ${err instanceof Error ? err.message : String(err)}\n`);
    if (effectiveAgent === "cursor") process.stdout.write(`${CURSOR_ALLOW_JSON}\n`);
  }
  return 0;
}

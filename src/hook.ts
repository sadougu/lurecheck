import { Checker, checkerOptionsFromEnv } from "./check.js";
import { cliInvalidAgentError, formatCollectorName, hookHelpText } from "./i18n.js";
import { extractTargetsDetailed, extractTargetsFromArgvDetailed } from "./parse-command.js";
import { detectLang, resultSubject, VERDICT_LABEL } from "./report.js";
import { emptyScoreBreakdown, VERDICT_RANK } from "./score.js";
import { githubWebUrlRef, parseTarget, refKey } from "./target.js";
import type { CheckResult, Lang, Target } from "./types.js";
import { sanitizeInlineText } from "./util.js";

export type Agent = "claude" | "codex" | "cursor";

export const VALID_AGENTS: readonly Agent[] = ["claude", "codex", "cursor"];

const CURSOR_ALLOW_JSON = JSON.stringify({ permission: "allow" });

export interface HookInput {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: { command?: string | string[]; url?: string; [k: string]: unknown };
  /** Cursor beforeShellExecution */
  command?: string;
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

function rawCommandOf(input: HookInput): string | string[] | null {
  const c = input.tool_input?.command ?? input.command;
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

export function hookTargets(input: HookInput): HookTargetsResult {
  const tool = input.tool_name ?? "";
  if (/^(WebFetch|web_fetch|fetch)$/i.test(tool) && typeof input.tool_input?.url === "string") {
    const url = input.tool_input.url;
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
  const opts = { skipCommon: true, limit: 3 };
  const extracted = Array.isArray(cmd) ? extractTargetsFromArgvDetailed(cmd, opts) : extractTargetsDetailed(cmd, opts);
  return { ...extracted, mode: "gate" };
}

function inspectTarget(r: CheckResult): string {
  if (r.npmPackage) return `npm:${sanitizeInlineText(r.npmPackage)}`;
  if (r.pypiPackage) return `pypi:${sanitizeInlineText(r.pypiPackage)}`;
  return sanitizeInlineText(r.repo ?? r.target);
}

function formatTargetId(t: Target): string {
  return t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : `${t.kind}:${t.name}`;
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
  const shown = uncheckedTargets.slice(0, 5).map(formatTargetId);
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
  opts: { plugin?: boolean; depthExceeded?: boolean } = {},
): string {
  const lines: string[] = [];
  if (uncheckedTargets.length > 0) {
    lines.push(truncationLine(checkedCount, uncheckedTargets, lang));
  }
  if (opts.depthExceeded) {
    lines.push(depthExceededLine(lang));
  }
  if (uncheckedTargets.length > 0) {
    lines.push(inspectTail(uncheckedTargets.slice(0, 5).map(formatTargetId), lang, opts.plugin));
  }
  return `[lurecheck]\n${lines.join("\n")}`;
}

function isPluginEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.CLAUDE_PLUGIN_ROOT?.trim());
}

function reasonText(
  results: CheckResult[],
  lang: Lang,
  opts: { plugin?: boolean; uncheckedTargets?: Target[]; checkedCount?: number; depthExceeded?: boolean } = {},
): string {
  const bad = results.filter((r) => VERDICT_RANK[r.verdict] >= VERDICT_RANK.review);
  const lines = bad.map((r) => {
    const header = `${resultSubject(r)}: ${VERDICT_LABEL[r.verdict][lang]}`;
    const details = r.evidence
      .slice(0, 3)
      .map((e) => `- ${sanitizeInlineText(e.title[lang], 240)}: ${sanitizeInlineText(e.detail[lang], 600)}`);
    return [header, ...details].join("\n");
  });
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

function isAllowlisted(r: CheckResult, allow: ReadonlySet<string>): boolean {
  if (allow.size === 0) return false;
  if (r.npmPackage) {
    // Go by the package that was checked, not by the command's text: `good@npm:evil` installs `evil`.
    if (allow.has(`npm:${r.npmPackage.toLowerCase()}`)) return true;
    // Any package can claim any repository, so an allowed repository covers only a package shown to belong to it.
    const unproven =
      r.evidence.some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH") ||
      ["readme", "tree"].some((part) => r.coverage.missing.includes(part));
    return r.repo !== null && !unproven && allow.has(r.repo.toLowerCase());
  }
  if (r.pypiPackage) {
    if (allow.has(`pypi:${r.pypiPackage.toLowerCase()}`)) return true;
    const unproven =
      r.evidence.some((e) => e.ruleId === "PYPI_REPOSITORY_MISMATCH") ||
      ["readme", "tree"].some((part) => r.coverage.missing.includes(part));
    return r.repo !== null && !unproven && allow.has(r.repo.toLowerCase());
  }
  if (r.repo && allow.has(r.repo.toLowerCase())) return true;
  // `repo` is the current name; the command and the list may both use one from before a rename.
  const asked = parseTarget(r.target);
  return asked?.kind === "github" && allow.has(refKey(asked.ref));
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

/** Shared bilingual fail-open notice for `incomplete` verdicts with cause-specific remediation. */
export function incompleteNotice(r: CheckResult, lang: Lang): string {
  const subject = resultSubject(r);
  const prefix =
    lang === "zh"
      ? `[lurecheck] 未能完整检查 ${subject}（${VERDICT_LABEL.incomplete.zh}）。`
      : `[lurecheck] Could not fully check ${subject} (${VERDICT_LABEL.incomplete.en}). `;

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
    return `${prefix}${detail}`;
  }

  if (missing.includes("timeout") || reason === "timeout" || r.failureReason === "timeout") {
    const detail =
      lang === "zh"
        ? "钩子检查超时未能完成。如果网络较慢，可调大 LURECHECK_HOOK_TIMEOUT_MS；如果来源不熟悉，请先让用户确认。"
        : "The hook check timed out before completing. Adjust LURECHECK_HOOK_TIMEOUT_MS on slow networks, or ask the user before installing unfamiliar sources.";
    return `${prefix}${detail}`;
  }

  if (missing.includes("repository")) {
    const ecosystem = r.pypiPackage && !r.npmPackage ? "PyPI" : "npm";
    const detail =
      lang === "zh"
        ? `该 ${ecosystem} 包未列出对应的 GitHub 仓库，因此无法核验其来源。安装前请人工检查该包。`
        : `The ${ecosystem} package lists no GitHub repository, so its source could not be verified. Inspect the package manually before installing.`;
    return `${prefix}${detail}`;
  }

  if (missing.length > 0) {
    const missingNames = missing.map((k) => sanitizeInlineText(formatCollectorName(k, lang), 80));
    const list = missingNames.join(lang === "zh" ? "、" : ", ");
    const detail =
      lang === "zh"
        ? `缺少检查项：${list}。如果来源不熟悉，请先让用户确认。`
        : `Missing checks: ${list}. If the source is unfamiliar, ask the user before installing.`;
    return `${prefix}${detail}`;
  }

  const fallback =
    lang === "zh" ? "如果来源不熟悉，请先让用户确认。" : "If the source is unfamiliar, ask the user before installing.";
  return `${prefix}${fallback}`;
}

export interface DecideHookOptions {
  agent: Agent;
  mode: "gate" | "context";
  lang: Lang;
  highAction?: "deny" | "ask";
  plugin?: boolean;
  allow?: ReadonlySet<string>;
  uncheckedTargets?: Target[];
  depthExceeded?: boolean;
}

/** Pure decision logic returning both stdout and optional stderr warning (e.g. Codex incomplete notices). */
export function decideHookWithStderr(results: CheckResult[], opts: DecideHookOptions): HookOutput {
  const unchecked = opts.uncheckedTargets ?? [];
  const depthExceeded = opts.depthExceeded ?? false;
  const isTruncated = unchecked.length > 0 || depthExceeded;
  const allow = opts.allow;
  const effective =
    opts.mode === "gate" && allow && allow.size > 0
      ? results.filter((r) => !(r.verdict === "high" && isAllowlisted(r, allow)))
      : results;
  // An allowed target clears only itself: targets nobody checked still need an answer.
  if (effective.length === 0 && !isTruncated) {
    return { stdout: opts.agent === "cursor" ? CURSOR_ALLOW_JSON : null, stderr: null };
  }
  const worst =
    effective.length > 0
      ? effective.reduce((w, r) => (VERDICT_RANK[r.verdict] > VERDICT_RANK[w.verdict] ? r : w))
      : null;
  const v = worst?.verdict;
  const reasonOpts = {
    plugin: opts.plugin,
    uncheckedTargets: unchecked,
    checkedCount: results.length,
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
        : truncationReasonText(results.length, unchecked, lang, { plugin: opts.plugin, depthExceeded });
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
    if (opts.agent === "cursor") {
      // Cursor reads the snake_case names only; anything else is dropped without a warning.
      const userMessage = userHint ? `${reason}\n${userHint}` : reason;
      return {
        stdout: JSON.stringify({ permission: action, user_message: userMessage, agent_message: reason }),
        stderr: null,
      };
    }
    if (opts.agent === "codex") {
      // Codex hooks only support deny; a review result is left to Codex's own approval flow
      // unless targets were truncated and remain unchecked.
      return {
        stdout:
          isKnownMalicious || isHeuristicHigh || isTruncated
            ? JSON.stringify({
                hookSpecificOutput: {
                  hookEventName: "PreToolUse",
                  permissionDecision: "deny",
                  permissionDecisionReason: reason,
                },
              })
            : null,
        stderr: null,
      };
    }
    // `permissionDecisionReason` goes to Claude; `systemMessage` is shown to the user only.
    return {
      stdout: JSON.stringify({
        ...(userHint ? { systemMessage: userHint } : {}),
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: action,
          permissionDecisionReason: reason,
        },
      }),
      stderr: null,
    };
  }

  if (isTruncated) {
    const reason = truncationReasonText(results.length, unchecked, lang, { plugin: opts.plugin, depthExceeded });
    if (opts.agent === "cursor") {
      return {
        stdout: JSON.stringify({ permission: "ask", user_message: reason, agent_message: reason }),
        stderr: null,
      };
    }
    if (opts.agent === "codex") {
      return {
        stdout: JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: reason,
          },
        }),
        stderr: null,
      };
    }
    return {
      stdout: JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "ask",
          permissionDecisionReason: reason,
        },
      }),
      stderr: null,
    };
  }

  if (v === "incomplete" && worst) {
    const note = incompleteNotice(worst, lang);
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

export async function runHookOnInput(
  input: HookInput,
  opts: { agent?: Agent; checker?: Checker; lang?: Lang; timeoutMs?: number; plugin?: boolean } = {},
): Promise<HookDecision> {
  const agent: Agent = opts.agent ?? (input.hook_event_name === "beforeShellExecution" ? "cursor" : "claude");
  const lang = opts.lang ?? detectLang(null);
  const plugin = opts.plugin ?? isPluginEnv();
  const { targets, mode, uncheckedTargets, depthExceeded } = hookTargets(input);
  if (targets.length === 0 && uncheckedTargets.length === 0 && !depthExceeded) {
    const { stdout, stderr } = decideHookWithStderr([], { agent, mode, lang, plugin });
    return { stdout, ...(stderr ? { stderr } : {}), results: [] };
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
    return { stdout, ...(stderr ? { stderr } : {}), results: [] };
  }

  const checker = opts.checker ?? new Checker(checkerOptionsFromEnv());
  const timeoutMs = opts.timeoutMs ?? parsePositiveMs(process.env.LURECHECK_HOOK_TIMEOUT_MS, 15000);
  const ac = new AbortController();
  const run = Promise.all(targets.map((t) => checker.check(t, { signal: ac.signal })));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      ac.abort();
      resolve(null);
    }, timeoutMs);
    timer.unref();
  });
  let results: CheckResult[] | null;
  try {
    results = await Promise.race([run, timeout]);
  } finally {
    clearTimeout(timer);
  }
  if (!results) {
    // Suppress late rejections from aborted background checks so Node never emits unhandledRejection.
    run.catch(() => {});
    // The hook process ends here; a slow list download must not keep it alive. A caller's checker is left alone.
    if (!opts.checker) checker.dispose();
    const timedOut: CheckResult[] = targets.map((t) => ({
      target: t.raw,
      repo: t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : null,
      ...(t.kind === "npm" ? { npmPackage: t.name } : {}),
      ...(t.kind === "pypi" ? { pypiPackage: t.name } : {}),
      verdict: "incomplete",
      score: 0,
      scoreBreakdown: emptyScoreBreakdown(),
      evidence: [],
      trust: [],
      coverage: { complete: false, missing: ["timeout"], reason: "fetch-errors" },
      apiCalls: 0,
      checkedAt: new Date().toISOString(),
    }));
    const { stdout, stderr } = decideHookWithStderr(timedOut, {
      agent,
      mode,
      lang,
      plugin,
      uncheckedTargets,
      depthExceeded,
    });
    return { stdout, ...(stderr ? { stderr } : {}), results: timedOut };
  }
  const highAction = process.env.LURECHECK_HIGH_ACTION === "ask" ? "ask" : "deny";
  const allow = parseAllowlist(process.env.LURECHECK_ALLOW);
  const { stdout, stderr } = decideHookWithStderr(results, {
    agent,
    mode,
    lang,
    highAction,
    plugin,
    allow,
    uncheckedTargets,
    depthExceeded,
  });
  return { stdout, ...(stderr ? { stderr } : {}), results };
}

type AgentArgError = { kind: "missing" } | { kind: "invalid"; value: string };

interface ParsedHookArgs {
  agent?: Agent;
  agentError?: AgentArgError;
  plugin: boolean;
  help: boolean;
}

function isValidAgent(value: string): value is Agent {
  return value === "claude" || value === "codex" || value === "cursor";
}

function parseHookArgs(argv: string[]): ParsedHookArgs {
  const parsed: ParsedHookArgs = { plugin: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") {
      parsed.help = true;
    } else if (a === "--plugin") {
      parsed.plugin = true;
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

/** `lurecheck hook [--agent claude|codex|cursor] [--plugin]`. Never blocks a command because lurecheck itself failed. */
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
      throw new Error("expected a JSON object on stdin");
    }
    const input = parsed as HookInput;
    if (!effectiveAgent && input.hook_event_name === "beforeShellExecution") {
      effectiveAgent = "cursor";
    }
    const { stdout, stderr } = await runHookOnInput(input, { agent: effectiveAgent, plugin });
    if (stderr) process.stderr.write(`${stderr}\n`);
    const out = stdout ?? (effectiveAgent === "cursor" ? CURSOR_ALLOW_JSON : null);
    if (out) process.stdout.write(`${out}\n`);
  } catch (err) {
    process.stderr.write(`lurecheck hook: ${err instanceof Error ? err.message : String(err)}\n`);
    if (effectiveAgent === "cursor") process.stdout.write(`${CURSOR_ALLOW_JSON}\n`);
  }
  return 0;
}

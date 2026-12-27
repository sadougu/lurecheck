import { Checker, checkerOptionsFromEnv } from "./check.js";
import { extractTargetsDetailed, extractTargetsFromArgvDetailed } from "./parse-command.js";
import { detectLang, resultSubject, VERDICT_LABEL } from "./report.js";
import { emptyScoreBreakdown, VERDICT_RANK } from "./score.js";
import { githubWebUrlRef, parseTarget, refKey } from "./target.js";
import type { CheckResult, Lang, Target } from "./types.js";
import { sanitizeInlineText } from "./util.js";

export type Agent = "claude" | "codex" | "cursor";

export interface HookInput {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: { command?: string | string[]; url?: string; [k: string]: unknown };
  /** Cursor beforeShellExecution */
  command?: string;
  [k: string]: unknown;
}

export interface HookDecision {
  /** What to print on stdout (nothing when null). */
  stdout: string | null;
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

/** Pure decision logic, shared by the hook entry point and tests. */
export function decideHook(
  results: CheckResult[],
  opts: {
    agent: Agent;
    mode: "gate" | "context";
    lang: Lang;
    highAction?: "deny" | "ask";
    plugin?: boolean;
    allow?: ReadonlySet<string>;
    uncheckedTargets?: Target[];
    depthExceeded?: boolean;
  },
): string | null {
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
    return opts.agent === "cursor" ? JSON.stringify({ permission: "allow" }) : null;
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
    if (!isKnownMalicious && !isHeuristicHigh && !isReview && !isTruncated) return null;
    const ctx =
      isKnownMalicious || isHeuristicHigh || isReview
        ? reasonText(effective, lang, reasonOpts)
        : truncationReasonText(results.length, unchecked, lang, { plugin: opts.plugin, depthExceeded });
    return opts.agent === "claude"
      ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: ctx } })
      : null;
  }

  if (isKnownMalicious || isHeuristicHigh || isReview) {
    const action: "deny" | "ask" = isKnownMalicious ? "deny" : isHeuristicHigh ? (opts.highAction ?? "deny") : "ask";
    const reason = reasonText(effective, lang, reasonOpts);
    const allowTargets = isHeuristicHigh
      ? [...new Set(effective.filter((r) => r.verdict === "high").map(inspectTarget))].join(",")
      : "";
    const userHint = isHeuristicHigh && action === "deny" && allowTargets ? overrideHint(allowTargets, lang) : null;
    if (opts.agent === "cursor") {
      const userMessage = userHint ? `${reason}\n${userHint}` : reason;
      return JSON.stringify({ permission: action, userMessage, agentMessage: reason });
    }
    if (opts.agent === "codex") {
      // Codex hooks only support deny; a review result is left to Codex's own approval flow
      // unless targets were truncated and remain unchecked.
      return isKnownMalicious || isHeuristicHigh || isTruncated
        ? JSON.stringify({
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason: reason,
            },
          })
        : null;
    }
    // `permissionDecisionReason` goes to Claude; `systemMessage` is shown to the user only.
    return JSON.stringify({
      ...(userHint ? { systemMessage: userHint } : {}),
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: action, permissionDecisionReason: reason },
    });
  }

  if (isTruncated) {
    const reason = truncationReasonText(results.length, unchecked, lang, { plugin: opts.plugin, depthExceeded });
    if (opts.agent === "cursor") {
      return JSON.stringify({ permission: "ask", userMessage: reason, agentMessage: reason });
    }
    if (opts.agent === "codex") {
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      });
    }
    return JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason },
    });
  }

  if (v === "incomplete" && worst && opts.agent === "claude") {
    const subject = resultSubject(worst);
    const note =
      lang === "zh"
        ? `[lurecheck] 未能完整检查 ${subject}（${VERDICT_LABEL.incomplete.zh}）。如果来源不熟悉，请先让用户确认。`
        : `[lurecheck] Could not fully check ${subject} (${VERDICT_LABEL.incomplete.en}). If the source is unfamiliar, ask the user before installing.`;
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: note } });
  }
  return opts.agent === "cursor" ? JSON.stringify({ permission: "allow" }) : null;
}

async function readStdin(timeoutMs = 3000): Promise<string> {
  if (process.stdin.isTTY) return "";
  return new Promise((resolve) => {
    let buf = "";
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.stdin.pause();
      resolve(buf);
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => (buf += d));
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
    return { stdout: decideHook([], { agent, mode, lang, plugin }), results: [] };
  }
  if (targets.length === 0) {
    return {
      stdout: decideHook([], { agent, mode, lang, plugin, uncheckedTargets, depthExceeded }),
      results: [],
    };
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
    return {
      stdout: decideHook(timedOut, { agent, mode, lang, plugin, uncheckedTargets, depthExceeded }),
      results: timedOut,
    };
  }
  const highAction = process.env.LURECHECK_HIGH_ACTION === "ask" ? "ask" : "deny";
  const allow = parseAllowlist(process.env.LURECHECK_ALLOW);
  return {
    stdout: decideHook(results, { agent, mode, lang, highAction, plugin, allow, uncheckedTargets, depthExceeded }),
    results,
  };
}

function parseAgentArg(argv: string[]): Agent | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const v = a === "--agent" ? argv[i + 1] : a.startsWith("--agent=") ? a.slice(8) : undefined;
    if (v === "codex" || v === "cursor" || v === "claude") return v;
  }
  return undefined;
}

/** `lurecheck hook [--agent claude|codex|cursor] [--plugin]`. Never blocks a command because lurecheck itself failed. */
export async function runHook(argv: string[] = process.argv.slice(3)): Promise<number> {
  const agent = parseAgentArg(argv);
  const plugin = argv.includes("--plugin") || isPluginEnv();
  try {
    const raw = await readStdin();
    if (!raw.trim()) return 0;
    const input = JSON.parse(raw) as HookInput;
    const { stdout } = await runHookOnInput(input, { agent, plugin });
    if (stdout) process.stdout.write(`${stdout}\n`);
  } catch (err) {
    process.stderr.write(`lurecheck hook: ${err instanceof Error ? err.message : String(err)}\n`);
  }
  return 0;
}

import { Checker, checkerOptionsFromEnv } from "./check.js";
import { extractTargets } from "./parse-command.js";
import { detectLang, oneLineReason, VERDICT_LABEL } from "./report.js";
import { VERDICT_RANK } from "./score.js";
import { githubRefFromString } from "./target.js";
import type { CheckResult, Lang, Target } from "./types.js";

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

function commandOf(input: HookInput): string | null {
  const c = input.tool_input?.command ?? input.command;
  if (Array.isArray(c)) return c.join(" ");
  return typeof c === "string" ? c : null;
}

export function hookTargets(input: HookInput): { targets: Target[]; mode: "gate" | "context" } {
  const tool = input.tool_name ?? "";
  if (/^(WebFetch|web_fetch|fetch)$/i.test(tool) && typeof input.tool_input?.url === "string") {
    const url = input.tool_input.url;
    // Only repository pages, not raw files or API calls.
    const ref = /^https?:\/\/(www\.)?github\.com\//i.test(url) ? githubRefFromString(url) : null;
    return { targets: ref ? [{ kind: "github", ref, raw: url }] : [], mode: "context" };
  }
  const cmd = commandOf(input);
  if (!cmd) return { targets: [], mode: "gate" };
  return { targets: extractTargets(cmd, { skipCommon: true, limit: 3 }), mode: "gate" };
}

function reasonText(results: CheckResult[], lang: Lang): string {
  const bad = results.filter((r) => VERDICT_RANK[r.verdict] >= VERDICT_RANK.review);
  const lines = bad.map((r) => {
    const details = r.evidence.slice(0, 3).map((e) => `- ${e.title[lang]}: ${e.detail[lang]}`);
    return [oneLineReason(r, lang), ...details].join("\n");
  });
  const tail =
    lang === "zh"
      ? `详情：lurecheck check ${bad.map((r) => r.repo ?? r.target).join(" ")}`
      : `Details: lurecheck check ${bad.map((r) => r.repo ?? r.target).join(" ")}`;
  return `[lurecheck]\n${lines.join("\n\n")}\n${tail}`;
}

/** Pure decision logic, shared by the hook entry point and tests. */
export function decideHook(results: CheckResult[], opts: { agent: Agent; mode: "gate" | "context"; lang: Lang; highAction?: "deny" | "ask" }): string | null {
  if (results.length === 0) return opts.agent === "cursor" ? JSON.stringify({ permission: "allow" }) : null;
  const worst = results.reduce((w, r) => (VERDICT_RANK[r.verdict] > VERDICT_RANK[w.verdict] ? r : w));
  const v = worst.verdict;
  const lang = opts.lang;
  const isHigh = v === "high" || v === "known-malicious";
  const isReview = v === "review";

  if (opts.mode === "context") {
    if (!isHigh && !isReview) return null;
    const ctx = reasonText(results, lang);
    return opts.agent === "claude"
      ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: ctx } })
      : null;
  }

  if (isHigh || isReview) {
    const reason = reasonText(results, lang);
    const action = isHigh ? (opts.highAction ?? "deny") : "ask";
    if (opts.agent === "cursor") {
      return JSON.stringify({ permission: action, userMessage: reason, agentMessage: reason });
    }
    if (opts.agent === "codex") {
      // Codex hooks only support deny; a review result is left to Codex's own approval flow.
      return isHigh ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }) : null;
    }
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: action, permissionDecisionReason: reason } });
  }

  if (v === "incomplete" && opts.agent === "claude") {
    const note =
      lang === "zh"
        ? `[lurecheck] 未能完整检查 ${worst.repo ?? worst.target}（${VERDICT_LABEL.incomplete.zh}）。如果来源不熟悉，请先让用户确认。`
        : `[lurecheck] Could not fully check ${worst.repo ?? worst.target} (${VERDICT_LABEL.incomplete.en}). If the source is unfamiliar, ask the user before installing.`;
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: note } });
  }
  return opts.agent === "cursor" ? JSON.stringify({ permission: "allow" }) : null;
}

async function readStdin(timeoutMs = 3000): Promise<string> {
  if (process.stdin.isTTY) return "";
  return new Promise((resolve) => {
    let buf = "";
    const timer = setTimeout(() => resolve(buf), timeoutMs);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => (buf += d));
    process.stdin.on("end", () => {
      clearTimeout(timer);
      resolve(buf);
    });
  });
}

export async function runHookOnInput(
  input: HookInput,
  opts: { agent?: Agent; checker?: Checker; lang?: Lang; timeoutMs?: number } = {},
): Promise<HookDecision> {
  const agent: Agent = opts.agent ?? (input.hook_event_name === "beforeShellExecution" ? "cursor" : "claude");
  const lang = opts.lang ?? detectLang(null);
  const { targets, mode } = hookTargets(input);
  if (targets.length === 0) return { stdout: decideHook([], { agent, mode, lang }), results: [] };

  const checker = opts.checker ?? new Checker(checkerOptionsFromEnv());
  const timeoutMs = opts.timeoutMs ?? Number(process.env.LURECHECK_HOOK_TIMEOUT_MS ?? 15000);
  const run = Promise.all(targets.map((t) => checker.check(t)));
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs).unref());
  const results = await Promise.race([run, timeout]);
  if (!results) {
    const timedOut: CheckResult[] = targets.map((t) => ({
      target: t.raw,
      repo: t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : null,
      verdict: "incomplete",
      score: 0,
      evidence: [],
      trust: [],
      coverage: { complete: false, missing: ["timeout"], reason: "fetch-errors" },
      apiCalls: 0,
      checkedAt: new Date().toISOString(),
    }));
    return { stdout: decideHook(timedOut, { agent, mode, lang }), results: timedOut };
  }
  const highAction = process.env.LURECHECK_HIGH_ACTION === "ask" ? "ask" : "deny";
  return { stdout: decideHook(results, { agent, mode, lang, highAction }), results };
}

/** `lurecheck hook [--agent claude|codex|cursor]`. Never blocks a command because lurecheck itself failed. */
export async function runHook(argv: string[] = process.argv.slice(3)): Promise<number> {
  const ai = argv.indexOf("--agent");
  const agentArg = ai !== -1 ? argv[ai + 1] : undefined;
  const agent = agentArg === "codex" || agentArg === "cursor" || agentArg === "claude" ? agentArg : undefined;
  try {
    const raw = await readStdin();
    if (!raw.trim()) return 0;
    const input = JSON.parse(raw) as HookInput;
    const { stdout } = await runHookOnInput(input, { agent });
    if (stdout) process.stdout.write(`${stdout}\n`);
  } catch (err) {
    process.stderr.write(`lurecheck hook: ${err instanceof Error ? err.message : String(err)}\n`);
  }
  return 0;
}

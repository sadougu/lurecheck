#!/usr/bin/env node
import { createRequire as __lcCreateRequire } from 'node:module'; const require = __lcCreateRequire(import.meta.url);
import {
  VERDICT_LABEL,
  detectLang,
  extractTargets,
  oneLineReason
} from "./chunk-4PI7IACE.mjs";
import {
  Checker,
  VERDICT_RANK,
  checkerOptionsFromEnv,
  githubRefFromString
} from "./chunk-VSSPT2R2.mjs";

// src/hook.ts
function commandOf(input) {
  const c = input.tool_input?.command ?? input.command;
  if (Array.isArray(c)) return c.join(" ");
  return typeof c === "string" ? c : null;
}
function hookTargets(input) {
  const tool = input.tool_name ?? "";
  if (/^(WebFetch|web_fetch|fetch)$/i.test(tool) && typeof input.tool_input?.url === "string") {
    const url = input.tool_input.url;
    const ref = /^https?:\/\/(www\.)?github\.com\//i.test(url) ? githubRefFromString(url) : null;
    return { targets: ref ? [{ kind: "github", ref, raw: url }] : [], mode: "context" };
  }
  const cmd = commandOf(input);
  if (!cmd) return { targets: [], mode: "gate" };
  return { targets: extractTargets(cmd, { skipCommon: true, limit: 3 }), mode: "gate" };
}
function reasonText(results, lang) {
  const bad = results.filter((r) => VERDICT_RANK[r.verdict] >= VERDICT_RANK.review);
  const lines = bad.map((r) => {
    const details = r.evidence.slice(0, 3).map((e) => `- ${e.title[lang]}: ${e.detail[lang]}`);
    return [oneLineReason(r, lang), ...details].join("\n");
  });
  const tail = lang === "zh" ? `\u8BE6\u60C5\uFF1Alurecheck check ${bad.map((r) => r.repo ?? r.target).join(" ")}` : `Details: lurecheck check ${bad.map((r) => r.repo ?? r.target).join(" ")}`;
  return `[lurecheck]
${lines.join("\n\n")}
${tail}`;
}
function decideHook(results, opts) {
  if (results.length === 0) return opts.agent === "cursor" ? JSON.stringify({ permission: "allow" }) : null;
  const worst = results.reduce((w, r) => VERDICT_RANK[r.verdict] > VERDICT_RANK[w.verdict] ? r : w);
  const v = worst.verdict;
  const lang = opts.lang;
  const isHigh = v === "high" || v === "known-malicious";
  const isReview = v === "review";
  if (opts.mode === "context") {
    if (!isHigh && !isReview) return null;
    const ctx = reasonText(results, lang);
    return opts.agent === "claude" ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: ctx } }) : null;
  }
  if (isHigh || isReview) {
    const reason = reasonText(results, lang);
    const action = isHigh ? opts.highAction ?? "deny" : "ask";
    if (opts.agent === "cursor") {
      return JSON.stringify({ permission: action, userMessage: reason, agentMessage: reason });
    }
    if (opts.agent === "codex") {
      return isHigh ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }) : null;
    }
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: action, permissionDecisionReason: reason } });
  }
  if (v === "incomplete" && opts.agent === "claude") {
    const note = lang === "zh" ? `[lurecheck] \u672A\u80FD\u5B8C\u6574\u68C0\u67E5 ${worst.repo ?? worst.target}\uFF08${VERDICT_LABEL.incomplete.zh}\uFF09\u3002\u5982\u679C\u6765\u6E90\u4E0D\u719F\u6089\uFF0C\u8BF7\u5148\u8BA9\u7528\u6237\u786E\u8BA4\u3002` : `[lurecheck] Could not fully check ${worst.repo ?? worst.target} (${VERDICT_LABEL.incomplete.en}). If the source is unfamiliar, ask the user before installing.`;
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: note } });
  }
  return opts.agent === "cursor" ? JSON.stringify({ permission: "allow" }) : null;
}
async function readStdin(timeoutMs = 3e3) {
  if (process.stdin.isTTY) return "";
  return new Promise((resolve) => {
    let buf = "";
    const timer = setTimeout(() => resolve(buf), timeoutMs);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => buf += d);
    process.stdin.on("end", () => {
      clearTimeout(timer);
      resolve(buf);
    });
  });
}
async function runHookOnInput(input, opts = {}) {
  const agent = opts.agent ?? (input.hook_event_name === "beforeShellExecution" ? "cursor" : "claude");
  const lang = opts.lang ?? detectLang(null);
  const { targets, mode } = hookTargets(input);
  if (targets.length === 0) return { stdout: decideHook([], { agent, mode, lang }), results: [] };
  const checker = opts.checker ?? new Checker(checkerOptionsFromEnv());
  const timeoutMs = opts.timeoutMs ?? Number(process.env.LURECHECK_HOOK_TIMEOUT_MS ?? 15e3);
  const run = Promise.all(targets.map((t) => checker.check(t)));
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs).unref());
  const results = await Promise.race([run, timeout]);
  if (!results) {
    const timedOut = targets.map((t) => ({
      target: t.raw,
      repo: t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : null,
      verdict: "incomplete",
      score: 0,
      evidence: [],
      trust: [],
      coverage: { complete: false, missing: ["timeout"], reason: "fetch-errors" },
      apiCalls: 0,
      checkedAt: (/* @__PURE__ */ new Date()).toISOString()
    }));
    return { stdout: decideHook(timedOut, { agent, mode, lang }), results: timedOut };
  }
  const highAction = process.env.LURECHECK_HIGH_ACTION === "ask" ? "ask" : "deny";
  return { stdout: decideHook(results, { agent, mode, lang, highAction }), results };
}
async function runHook(argv = process.argv.slice(3)) {
  const ai = argv.indexOf("--agent");
  const agentArg = ai !== -1 ? argv[ai + 1] : void 0;
  const agent = agentArg === "codex" || agentArg === "cursor" || agentArg === "claude" ? agentArg : void 0;
  try {
    const raw = await readStdin();
    if (!raw.trim()) return 0;
    const input = JSON.parse(raw);
    const { stdout } = await runHookOnInput(input, { agent });
    if (stdout) process.stdout.write(`${stdout}
`);
  } catch (err) {
    process.stderr.write(`lurecheck hook: ${err instanceof Error ? err.message : String(err)}
`);
  }
  return 0;
}
export {
  decideHook,
  hookTargets,
  runHook,
  runHookOnInput
};

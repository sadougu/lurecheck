#!/usr/bin/env node
import { createRequire as __lcCreateRequire } from 'node:module'; const require = __lcCreateRequire(import.meta.url);
import {
  VERDICT_LABEL,
  detectLang,
  extractTargets,
  extractTargetsFromArgv,
  resultSubject
} from "./chunk-LUDB67UN.mjs";
import {
  Checker,
  VERDICT_RANK,
  checkerOptionsFromEnv,
  githubRefFromString
} from "./chunk-JPKBT7O7.mjs";

// src/hook.ts
function rawCommandOf(input) {
  const c = input.tool_input?.command ?? input.command;
  if (Array.isArray(c)) return c.filter((x) => typeof x === "string");
  return typeof c === "string" ? c : null;
}
function hookTargets(input) {
  const tool = input.tool_name ?? "";
  if (/^(WebFetch|web_fetch|fetch)$/i.test(tool) && typeof input.tool_input?.url === "string") {
    const url = input.tool_input.url;
    const ref = /^https?:\/\/(www\.)?github\.com\//i.test(url) ? githubRefFromString(url) : null;
    return { targets: ref ? [{ kind: "github", ref, raw: url }] : [], mode: "context" };
  }
  const cmd = rawCommandOf(input);
  if (!cmd || Array.isArray(cmd) && cmd.length === 0) return { targets: [], mode: "gate" };
  const opts = { skipCommon: true, limit: 3 };
  return { targets: Array.isArray(cmd) ? extractTargetsFromArgv(cmd, opts) : extractTargets(cmd, opts), mode: "gate" };
}
function inspectTarget(r) {
  return r.npmPackage ? `npm:${r.npmPackage}` : r.repo ?? r.target;
}
function isPluginEnv(env = process.env) {
  return Boolean(env.CLAUDE_PLUGIN_ROOT?.trim());
}
function reasonText(results, lang, opts = {}) {
  const bad = results.filter((r) => VERDICT_RANK[r.verdict] >= VERDICT_RANK.review);
  const lines = bad.map((r) => {
    const header = `${resultSubject(r)}: ${VERDICT_LABEL[r.verdict][lang]}`;
    const details = r.evidence.slice(0, 3).map((e) => `- ${e.title[lang]}: ${e.detail[lang]}`);
    return [header, ...details].join("\n");
  });
  const targets = bad.map(inspectTarget).join(" ");
  const tail = opts.plugin ? lang === "zh" ? `\u8BE6\u60C5\uFF1A\u4F7F\u7528 check_repo MCP \u5DE5\u5177\u6216\u8FD0\u884C npx lurecheck check ${targets}` : `Details: use the check_repo MCP tool or run npx lurecheck check ${targets}` : lang === "zh" ? `\u8BE6\u60C5\uFF1Alurecheck check ${targets}` : `Details: lurecheck check ${targets}`;
  const footer = [tail];
  if (opts.includeOverrideHint) {
    footer.push(
      lang === "zh" ? "\u5982\u9700\u5BF9\u9AD8\u98CE\u9669\u76EE\u6807\u6539\u4E3A\u786E\u8BA4\u63D0\u793A\u800C\u975E\u76F4\u63A5\u62E6\u622A\uFF0C\u8BF7\u8BBE\u7F6E LURECHECK_HIGH_ACTION=ask\u3002" : "To prompt instead of blocking on high-risk targets, set LURECHECK_HIGH_ACTION=ask."
    );
  }
  return `[lurecheck]
${lines.join("\n\n")}
${footer.join("\n")}`;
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
    const ctx = reasonText(results, lang, { plugin: opts.plugin, includeOverrideHint: false });
    return opts.agent === "claude" ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: ctx } }) : null;
  }
  if (isHigh || isReview) {
    const action = isHigh ? opts.highAction ?? "deny" : "ask";
    const includeOverrideHint = action === "deny" && opts.agent !== "codex";
    const reason = reasonText(results, lang, { plugin: opts.plugin, includeOverrideHint });
    if (opts.agent === "cursor") {
      return JSON.stringify({ permission: action, userMessage: reason, agentMessage: reason });
    }
    if (opts.agent === "codex") {
      return isHigh ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }) : null;
    }
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: action, permissionDecisionReason: reason } });
  }
  if (v === "incomplete" && opts.agent === "claude") {
    const subject = resultSubject(worst);
    const note = lang === "zh" ? `[lurecheck] \u672A\u80FD\u5B8C\u6574\u68C0\u67E5 ${subject}\uFF08${VERDICT_LABEL.incomplete.zh}\uFF09\u3002\u5982\u679C\u6765\u6E90\u4E0D\u719F\u6089\uFF0C\u8BF7\u5148\u8BA9\u7528\u6237\u786E\u8BA4\u3002` : `[lurecheck] Could not fully check ${subject} (${VERDICT_LABEL.incomplete.en}). If the source is unfamiliar, ask the user before installing.`;
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: note } });
  }
  return opts.agent === "cursor" ? JSON.stringify({ permission: "allow" }) : null;
}
async function readStdin(timeoutMs = 3e3) {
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
    process.stdin.on("data", (d) => buf += d);
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
  });
}
function parsePositiveMs(raw, fallback) {
  if (!raw?.trim()) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
async function runHookOnInput(input, opts = {}) {
  const agent = opts.agent ?? (input.hook_event_name === "beforeShellExecution" ? "cursor" : "claude");
  const lang = opts.lang ?? detectLang(null);
  const plugin = opts.plugin ?? isPluginEnv();
  const { targets, mode } = hookTargets(input);
  if (targets.length === 0) return { stdout: decideHook([], { agent, mode, lang, plugin }), results: [] };
  const checker = opts.checker ?? new Checker(checkerOptionsFromEnv());
  const timeoutMs = opts.timeoutMs ?? parsePositiveMs(process.env.LURECHECK_HOOK_TIMEOUT_MS, 15e3);
  const ac = new AbortController();
  const run = Promise.all(targets.map((t) => checker.check(t, { signal: ac.signal })));
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      ac.abort();
      resolve(null);
    }, timeoutMs);
    timer.unref();
  });
  let results;
  try {
    results = await Promise.race([run, timeout]);
  } finally {
    clearTimeout(timer);
  }
  if (!results) {
    run.catch(() => {
    });
    const timedOut = targets.map((t) => ({
      target: t.raw,
      repo: t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : null,
      ...t.kind === "npm" ? { npmPackage: t.name } : {},
      verdict: "incomplete",
      score: 0,
      evidence: [],
      trust: [],
      coverage: { complete: false, missing: ["timeout"], reason: "fetch-errors" },
      apiCalls: 0,
      checkedAt: (/* @__PURE__ */ new Date()).toISOString()
    }));
    return { stdout: decideHook(timedOut, { agent, mode, lang, plugin }), results: timedOut };
  }
  const highAction = process.env.LURECHECK_HIGH_ACTION === "ask" ? "ask" : "deny";
  return { stdout: decideHook(results, { agent, mode, lang, highAction, plugin }), results };
}
function parseAgentArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = a === "--agent" ? argv[i + 1] : a.startsWith("--agent=") ? a.slice(8) : void 0;
    if (v === "codex" || v === "cursor" || v === "claude") return v;
  }
  return void 0;
}
async function runHook(argv = process.argv.slice(3)) {
  const agent = parseAgentArg(argv);
  const plugin = argv.includes("--plugin") || isPluginEnv();
  try {
    const raw = await readStdin();
    if (!raw.trim()) return 0;
    const input = JSON.parse(raw);
    const { stdout } = await runHookOnInput(input, { agent, plugin });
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

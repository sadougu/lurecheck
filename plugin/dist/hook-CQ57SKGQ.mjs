import {
  VERDICT_LABEL,
  detectLang,
  extractTargetsDetailed,
  extractTargetsFromArgvDetailed,
  resultSubject
} from "./chunk-Y6YJLJ7V.mjs";
import {
  Checker,
  VERDICT_RANK,
  checkerOptionsFromEnv,
  emptyScoreBreakdown,
  githubWebUrlRef,
  parseTarget,
  refKey,
  sanitizeInlineText
} from "./chunk-HN4AOXI3.mjs";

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
    const ref = githubWebUrlRef(url);
    const targets = ref ? [{ kind: "github", ref, raw: url }] : [];
    return {
      targets,
      mode: "context",
      truncated: false,
      depthExceeded: false,
      totalCount: targets.length,
      uncheckedTargets: []
    };
  }
  const cmd = rawCommandOf(input);
  if (!cmd || Array.isArray(cmd) && cmd.length === 0) {
    return {
      targets: [],
      mode: "gate",
      truncated: false,
      depthExceeded: false,
      totalCount: 0,
      uncheckedTargets: []
    };
  }
  const opts = { skipCommon: true, limit: 3 };
  const extracted = Array.isArray(cmd) ? extractTargetsFromArgvDetailed(cmd, opts) : extractTargetsDetailed(cmd, opts);
  return { ...extracted, mode: "gate" };
}
function inspectTarget(r) {
  if (r.npmPackage) return `npm:${sanitizeInlineText(r.npmPackage)}`;
  if (r.pypiPackage) return `pypi:${sanitizeInlineText(r.pypiPackage)}`;
  return sanitizeInlineText(r.repo ?? r.target);
}
function formatTargetId(t) {
  return t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : `${t.kind}:${t.name}`;
}
function inspectTail(targets, lang, plugin) {
  const joined = targets.join(" ");
  return plugin ? lang === "zh" ? `\u8BE6\u60C5\uFF1A\u4F7F\u7528 check_repo MCP \u5DE5\u5177\u6216\u8FD0\u884C npx lurecheck check ${joined}` : `Details: use the check_repo MCP tool or run npx lurecheck check ${joined}` : lang === "zh" ? `\u8BE6\u60C5\uFF1Alurecheck check ${joined}` : `Details: lurecheck check ${joined}`;
}
function truncationLine(checkedCount, uncheckedTargets, lang) {
  const total = checkedCount + uncheckedTargets.length;
  const shown = uncheckedTargets.slice(0, 5).map(formatTargetId);
  const extra = uncheckedTargets.length - shown.length;
  const list = extra > 0 ? lang === "zh" ? `${shown.join("\u3001")} \u7B49 ${uncheckedTargets.length} \u4E2A` : `${shown.join(", ")} (+${extra} more)` : shown.join(lang === "zh" ? "\u3001" : ", ");
  return lang === "zh" ? `\u547D\u4EE4\u5305\u542B ${total} \u4E2A\u72EC\u7ACB\u76EE\u6807\uFF0C\u4EC5\u68C0\u67E5\u4E86\u524D ${checkedCount} \u4E2A\u3002\u672A\u68C0\u67E5\u7684\u76EE\u6807\uFF08${uncheckedTargets.length} \u4E2A\uFF09\uFF1A${list}\u3002` : `Command contains ${total} unique targets; only the first ${checkedCount} were checked. Unchecked targets (${uncheckedTargets.length}): ${list}.`;
}
function depthExceededLine(lang) {
  return lang === "zh" ? "\u547D\u4EE4\u7684 shell \u5D4C\u5957\u5C42\u6570\u8D85\u51FA\u4E86\u68C0\u67E5\u6DF1\u5EA6\u9650\u5236\uFF0C\u90E8\u5206\u5D4C\u5957\u5B50\u547D\u4EE4\u672A\u80FD\u68C0\u67E5\u3002" : "Command exceeded the shell nesting inspection depth limit; nested subcommands could not be inspected.";
}
function truncationReasonText(checkedCount, uncheckedTargets, lang, opts = {}) {
  const lines = [];
  if (uncheckedTargets.length > 0) {
    lines.push(truncationLine(checkedCount, uncheckedTargets, lang));
  }
  if (opts.depthExceeded) {
    lines.push(depthExceededLine(lang));
  }
  if (uncheckedTargets.length > 0) {
    lines.push(inspectTail(uncheckedTargets.slice(0, 5).map(formatTargetId), lang, opts.plugin));
  }
  return `[lurecheck]
${lines.join("\n")}`;
}
function isPluginEnv(env = process.env) {
  return Boolean(env.CLAUDE_PLUGIN_ROOT?.trim());
}
function reasonText(results, lang, opts = {}) {
  const bad = results.filter((r) => VERDICT_RANK[r.verdict] >= VERDICT_RANK.review);
  const lines = bad.map((r) => {
    const header = `${resultSubject(r)}: ${VERDICT_LABEL[r.verdict][lang]}`;
    const details = r.evidence.slice(0, 3).map((e) => `- ${sanitizeInlineText(e.title[lang], 240)}: ${sanitizeInlineText(e.detail[lang], 600)}`);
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
  return `[lurecheck]
${lines.join("\n\n")}
${tail}`;
}
function canonicalAllowKey(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = parseTarget(trimmed);
  if (!parsed) return null;
  return parsed.kind === "github" ? refKey(parsed.ref) : `${parsed.kind}:${parsed.name}`;
}
function parseAllowlist(raw) {
  const allow = /* @__PURE__ */ new Set();
  if (!raw) return allow;
  for (const part of raw.split(",")) {
    const key = canonicalAllowKey(part);
    if (key) allow.add(key);
  }
  return allow;
}
function isAllowlisted(r, allow) {
  if (allow.size === 0) return false;
  if (r.npmPackage) {
    if (allow.has(`npm:${r.npmPackage.toLowerCase()}`)) return true;
    const unproven = r.evidence.some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH") || ["readme", "tree"].some((part) => r.coverage.missing.includes(part));
    return r.repo !== null && !unproven && allow.has(r.repo.toLowerCase());
  }
  if (r.pypiPackage) {
    if (allow.has(`pypi:${r.pypiPackage.toLowerCase()}`)) return true;
    const unproven = r.evidence.some((e) => e.ruleId === "PYPI_REPOSITORY_MISMATCH") || ["readme", "tree"].some((part) => r.coverage.missing.includes(part));
    return r.repo !== null && !unproven && allow.has(r.repo.toLowerCase());
  }
  if (r.repo && allow.has(r.repo.toLowerCase())) return true;
  const asked = parseTarget(r.target);
  return asked?.kind === "github" && allow.has(refKey(asked.ref));
}
function overrideHint(allowTargets, lang) {
  return lang === "zh" ? `[lurecheck] \u5DF2\u62E6\u622A\u9AD8\u98CE\u9669\u76EE\u6807\u3002\u5982\u9700\u4EC5\u653E\u884C\u6B64\u76EE\u6807\uFF0C\u8BF7\u8BBE\u7F6E LURECHECK_ALLOW=${allowTargets}\uFF1B\u5982\u9700\u6539\u4E3A\u786E\u8BA4\u63D0\u793A\u800C\u975E\u76F4\u63A5\u62E6\u622A\uFF0C\u8BF7\u8BBE\u7F6E LURECHECK_HIGH_ACTION=ask\u3002` : `[lurecheck] Blocked a high-risk target. To bypass this target, set LURECHECK_ALLOW=${allowTargets}. To prompt instead of blocking, set LURECHECK_HIGH_ACTION=ask.`;
}
function decideHook(results, opts) {
  const unchecked = opts.uncheckedTargets ?? [];
  const depthExceeded = opts.depthExceeded ?? false;
  const isTruncated = unchecked.length > 0 || depthExceeded;
  const allow = opts.allow;
  const effective = opts.mode === "gate" && allow && allow.size > 0 ? results.filter((r) => !(r.verdict === "high" && isAllowlisted(r, allow))) : results;
  if (effective.length === 0 && !isTruncated) {
    return opts.agent === "cursor" ? JSON.stringify({ permission: "allow" }) : null;
  }
  const worst = effective.length > 0 ? effective.reduce((w, r) => VERDICT_RANK[r.verdict] > VERDICT_RANK[w.verdict] ? r : w) : null;
  const v = worst?.verdict;
  const reasonOpts = {
    plugin: opts.plugin,
    uncheckedTargets: unchecked,
    checkedCount: results.length,
    depthExceeded
  };
  const lang = opts.lang;
  const isKnownMalicious = v === "known-malicious";
  const isHeuristicHigh = v === "high";
  const isReview = v === "review";
  if (opts.mode === "context") {
    if (!isKnownMalicious && !isHeuristicHigh && !isReview && !isTruncated) return null;
    const ctx = isKnownMalicious || isHeuristicHigh || isReview ? reasonText(effective, lang, reasonOpts) : truncationReasonText(results.length, unchecked, lang, { plugin: opts.plugin, depthExceeded });
    return opts.agent === "claude" ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: ctx } }) : null;
  }
  if (isKnownMalicious || isHeuristicHigh || isReview) {
    const action = isKnownMalicious ? "deny" : isHeuristicHigh ? opts.highAction ?? "deny" : "ask";
    const reason = reasonText(effective, lang, reasonOpts);
    const allowTargets = isHeuristicHigh ? [...new Set(effective.filter((r) => r.verdict === "high").map(inspectTarget))].join(",") : "";
    const userHint = isHeuristicHigh && action === "deny" && allowTargets ? overrideHint(allowTargets, lang) : null;
    if (opts.agent === "cursor") {
      const userMessage = userHint ? `${reason}
${userHint}` : reason;
      return JSON.stringify({ permission: action, userMessage, agentMessage: reason });
    }
    if (opts.agent === "codex") {
      return isKnownMalicious || isHeuristicHigh || isTruncated ? JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason
        }
      }) : null;
    }
    return JSON.stringify({
      ...userHint ? { systemMessage: userHint } : {},
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: action, permissionDecisionReason: reason }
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
          permissionDecisionReason: reason
        }
      });
    }
    return JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason }
    });
  }
  if (v === "incomplete" && worst && opts.agent === "claude") {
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
  const { targets, mode, uncheckedTargets, depthExceeded } = hookTargets(input);
  if (targets.length === 0 && uncheckedTargets.length === 0 && !depthExceeded) {
    return { stdout: decideHook([], { agent, mode, lang, plugin }), results: [] };
  }
  if (targets.length === 0) {
    return {
      stdout: decideHook([], { agent, mode, lang, plugin, uncheckedTargets, depthExceeded }),
      results: []
    };
  }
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
    if (!opts.checker) checker.dispose();
    const timedOut = targets.map((t) => ({
      target: t.raw,
      repo: t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : null,
      ...t.kind === "npm" ? { npmPackage: t.name } : {},
      ...t.kind === "pypi" ? { pypiPackage: t.name } : {},
      verdict: "incomplete",
      score: 0,
      scoreBreakdown: emptyScoreBreakdown(),
      evidence: [],
      trust: [],
      coverage: { complete: false, missing: ["timeout"], reason: "fetch-errors" },
      apiCalls: 0,
      checkedAt: (/* @__PURE__ */ new Date()).toISOString()
    }));
    return {
      stdout: decideHook(timedOut, { agent, mode, lang, plugin, uncheckedTargets, depthExceeded }),
      results: timedOut
    };
  }
  const highAction = process.env.LURECHECK_HIGH_ACTION === "ask" ? "ask" : "deny";
  const allow = parseAllowlist(process.env.LURECHECK_ALLOW);
  return {
    stdout: decideHook(results, { agent, mode, lang, highAction, plugin, allow, uncheckedTargets, depthExceeded }),
    results
  };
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
  parseAllowlist,
  runHook,
  runHookOnInput
};

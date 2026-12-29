import {
  VERDICT_LABEL,
  detectLang,
  resultSubject,
  scanLocalConfigs
} from "./chunk-5FHDZTXH.mjs";
import {
  Checker,
  HOOK_EXTRACT_OPTIONS,
  VERDICT_RANK,
  checkerOptionsFromEnv,
  cliInvalidAgentError,
  emptyScoreBreakdown,
  extractTargetsDetailed,
  extractTargetsFromArgvDetailed,
  formatCollectorName,
  formatTargetLabel,
  githubWebUrlRef,
  hookHelpText,
  parseTarget,
  refKey,
  sanitizeInlineText
} from "./chunk-Y6EFIH2E.mjs";

// src/hook-adapters.ts
var VALID_AGENTS = ["claude", "codex", "cursor", "copilot", "gemini"];
function isValidAgent(value) {
  return VALID_AGENTS.includes(value);
}
var FETCH_TOOL_RE = /^(WebFetch|web_fetch|fetch)$/i;
var CURSOR_ALLOW_JSON = JSON.stringify({ permission: "allow" });
var COPILOT_ALLOW_JSON = JSON.stringify({ permissionDecision: "allow" });
var GEMINI_ALLOW_JSON = JSON.stringify({ decision: "allow" });
function normalizeCommandValue(value) {
  if (Array.isArray(value)) return value.filter((x) => typeof x === "string");
  return typeof value === "string" ? value : null;
}
function isTruthyEnvFlag(value) {
  const trimmed = value?.trim().toLowerCase();
  return Boolean(trimmed && trimmed !== "0" && trimmed !== "false");
}
function parseCopilotArgs(raw) {
  if (raw === void 0 || raw === null) return null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw;
  }
  return null;
}
function extractStandardCommand(input) {
  return normalizeCommandValue(input.tool_input?.command ?? input.command);
}
function extractStandardFetchUrl(input) {
  const tool = input.tool_name ?? "";
  if (FETCH_TOOL_RE.test(tool) && typeof input.tool_input?.url === "string") {
    return input.tool_input.url;
  }
  return null;
}
function isStandardSessionStart(input) {
  return input.hook_event_name === "SessionStart" || input.hook_event_name === "sessionStart";
}
var claudeAdapter = {
  name: "claude",
  matchesPayload: () => false,
  extractCommand: extractStandardCommand,
  extractFetchUrl: extractStandardFetchUrl,
  isSessionStart: isStandardSessionStart,
  formatAllow: () => ({ stdout: null, stderr: null }),
  formatGate: ({ action, reason, userHint }) => ({
    // `permissionDecisionReason` goes to Claude; `systemMessage` is shown to the user only.
    stdout: JSON.stringify({
      ...userHint ? { systemMessage: userHint } : {},
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: action,
        permissionDecisionReason: reason
      }
    }),
    stderr: null
  }),
  formatTruncated: (reason) => ({
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: reason
      }
    }),
    stderr: null
  }),
  formatContext: (ctx) => ({
    stdout: ctx ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: ctx } }) : null,
    stderr: null
  }),
  formatIncomplete: (notice) => ({
    stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: notice } }),
    stderr: null
  }),
  formatSessionStart: (warning) => ({
    stdout: warning ? JSON.stringify({
      systemMessage: warning,
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: warning }
    }) : null,
    stderr: null
  })
};
var codexAdapter = {
  name: "codex",
  matchesPayload: () => false,
  extractCommand: extractStandardCommand,
  extractFetchUrl: extractStandardFetchUrl,
  isSessionStart: isStandardSessionStart,
  formatAllow: () => ({ stdout: null, stderr: null }),
  formatGate: ({ reason, isKnownMalicious, isHeuristicHigh, isTruncated }) => ({
    // Codex hooks only support deny; a review result is left to Codex's own approval flow
    // unless targets were truncated and remain unchecked.
    stdout: isKnownMalicious || isHeuristicHigh || isTruncated ? JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason
      }
    }) : null,
    stderr: null
  }),
  formatTruncated: (reason) => ({
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason
      }
    }),
    stderr: null
  }),
  formatContext: () => ({ stdout: null, stderr: null }),
  // Codex PreToolUse stdout is deny-only; emit the fail-open warning on stderr instead.
  formatIncomplete: (notice) => ({ stdout: null, stderr: notice }),
  formatSessionStart: (warning) => ({ stdout: null, stderr: warning })
};
var cursorAdapter = {
  name: "cursor",
  matchesPayload: (input) => input.hook_event_name === "beforeShellExecution",
  extractCommand: extractStandardCommand,
  extractFetchUrl: extractStandardFetchUrl,
  isSessionStart: isStandardSessionStart,
  formatAllow: () => ({ stdout: CURSOR_ALLOW_JSON, stderr: null }),
  formatGate: ({ action, reason, userHint }) => {
    const userMessage = userHint ? `${reason}
${userHint}` : reason;
    return {
      stdout: JSON.stringify({ permission: action, user_message: userMessage, agent_message: reason }),
      stderr: null
    };
  },
  formatTruncated: (reason) => ({
    stdout: JSON.stringify({ permission: "ask", user_message: reason, agent_message: reason }),
    stderr: null
  }),
  formatContext: () => ({ stdout: null, stderr: null }),
  formatIncomplete: (notice) => ({
    stdout: JSON.stringify({ permission: "allow", user_message: notice, agent_message: notice }),
    stderr: null
  }),
  formatSessionStart: (warning) => ({ stdout: null, stderr: warning })
};
var copilotAdapter = {
  name: "copilot",
  matchesPayload: (input) => input.hook_event_name === "preToolUse" || input.hook_event_name === "sessionStart" || typeof input.toolName === "string" || input.toolArgs !== void 0,
  matchesEnv: (env) => isTruthyEnvFlag(env.COPILOT_CLI) || /copilot/i.test(env.AI_AGENT ?? ""),
  extractCommand: (input) => {
    const parsedArgs = parseCopilotArgs(input.toolArgs);
    if (parsedArgs && "command" in parsedArgs) {
      return normalizeCommandValue(parsedArgs.command);
    }
    return extractStandardCommand(input);
  },
  extractFetchUrl: (input) => {
    const tool = input.toolName ?? input.tool_name ?? "";
    if (!FETCH_TOOL_RE.test(tool)) return null;
    const parsedArgs = parseCopilotArgs(input.toolArgs);
    if (parsedArgs && typeof parsedArgs.url === "string") {
      return parsedArgs.url;
    }
    return typeof input.tool_input?.url === "string" ? input.tool_input.url : null;
  },
  isSessionStart: isStandardSessionStart,
  formatAllow: () => ({ stdout: COPILOT_ALLOW_JSON, stderr: null }),
  // Copilot uses top-level permissionDecision/permissionDecisionReason without separate user/agent channels;
  // omit userHint so override env vars are never surfaced to the model.
  formatGate: ({ action, reason }) => ({
    stdout: JSON.stringify({ permissionDecision: action, permissionDecisionReason: reason }),
    stderr: null
  }),
  formatTruncated: (reason) => ({
    stdout: JSON.stringify({ permissionDecision: "ask", permissionDecisionReason: reason }),
    stderr: null
  }),
  formatContext: (ctx) => ({
    stdout: ctx ? JSON.stringify({ permissionDecision: "allow", permissionDecisionReason: ctx }) : COPILOT_ALLOW_JSON,
    stderr: null
  }),
  formatIncomplete: (notice) => ({
    stdout: JSON.stringify({ permissionDecision: "allow", permissionDecisionReason: notice }),
    stderr: null
  }),
  formatSessionStart: (warning) => ({
    stdout: warning ? JSON.stringify({ systemMessage: warning }) : null,
    stderr: null
  })
};
var geminiAdapter = {
  name: "gemini",
  matchesPayload: (input) => input.hook_event_name === "BeforeTool",
  matchesEnv: (env) => isTruthyEnvFlag(env.GEMINI_CLI) || /gemini/i.test(env.AI_AGENT ?? ""),
  extractCommand: extractStandardCommand,
  extractFetchUrl: extractStandardFetchUrl,
  isSessionStart: isStandardSessionStart,
  formatAllow: () => ({ stdout: GEMINI_ALLOW_JSON, stderr: null }),
  // Gemini CLI BeforeTool supports top-level decision ("allow" | "deny") and reason.
  // Omit userHint so override env vars are never surfaced to the model.
  formatGate: ({ reason, isKnownMalicious, isHeuristicHigh, isTruncated }) => ({
    stdout: JSON.stringify({
      decision: isKnownMalicious || isHeuristicHigh || isTruncated ? "deny" : "allow",
      reason
    }),
    stderr: null
  }),
  formatTruncated: (reason) => ({
    stdout: JSON.stringify({ decision: "deny", reason }),
    stderr: null
  }),
  formatContext: (ctx) => ({
    stdout: ctx ? JSON.stringify({ decision: "allow", reason: ctx }) : GEMINI_ALLOW_JSON,
    stderr: null
  }),
  formatIncomplete: (notice) => ({
    stdout: JSON.stringify({ decision: "allow", reason: notice }),
    stderr: null
  }),
  formatSessionStart: (warning) => ({
    stdout: warning ? JSON.stringify({
      systemMessage: warning,
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: warning }
    }) : null,
    stderr: null
  })
};
var HOOK_ADAPTERS = {
  claude: claudeAdapter,
  codex: codexAdapter,
  cursor: cursorAdapter,
  copilot: copilotAdapter,
  gemini: geminiAdapter
};
var PAYLOAD_DETECT_ORDER = [cursorAdapter, geminiAdapter, copilotAdapter];
var ENV_DETECT_ORDER = [copilotAdapter, geminiAdapter];
function getHookAdapter(agent) {
  return HOOK_ADAPTERS[agent];
}
function detectHookAgentFromEnv(env = process.env) {
  for (const adapter of ENV_DETECT_ORDER) {
    if (adapter.matchesEnv?.(env)) return adapter.name;
  }
  return void 0;
}
function detectHookAgent(input, env = process.env) {
  for (const adapter of PAYLOAD_DETECT_ORDER) {
    if (adapter.matchesPayload(input)) return adapter.name;
  }
  return detectHookAgentFromEnv(env) ?? "claude";
}

// src/hook.ts
function hookTargets(input, agent) {
  const adapter = getHookAdapter(agent ?? detectHookAgent(input));
  const fetchUrl = adapter.extractFetchUrl(input);
  if (fetchUrl !== null) {
    const ref = githubWebUrlRef(fetchUrl);
    const targets = ref ? [{ kind: "github", ref, raw: fetchUrl }] : [];
    return {
      targets,
      mode: "context",
      truncated: false,
      depthExceeded: false,
      totalCount: targets.length,
      uncheckedTargets: []
    };
  }
  const cmd = adapter.extractCommand(input);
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
  const extracted = Array.isArray(cmd) ? extractTargetsFromArgvDetailed(cmd, HOOK_EXTRACT_OPTIONS) : extractTargetsDetailed(cmd, HOOK_EXTRACT_OPTIONS);
  return { ...extracted, mode: "gate" };
}
function inspectTarget(r) {
  if (r.npmPackage) return `npm:${sanitizeInlineText(r.npmPackage)}`;
  if (r.pypiPackage) return `pypi:${sanitizeInlineText(r.pypiPackage)}`;
  return sanitizeInlineText(r.repo ?? r.target);
}
function inspectTail(targets, lang, plugin) {
  const joined = targets.join(" ");
  return plugin ? lang === "zh" ? `\u8BE6\u60C5\uFF1A\u4F7F\u7528 check_repo MCP \u5DE5\u5177\u6216\u8FD0\u884C npx lurecheck check ${joined}` : `Details: use the check_repo MCP tool or run npx lurecheck check ${joined}` : lang === "zh" ? `\u8BE6\u60C5\uFF1Alurecheck check ${joined}` : `Details: lurecheck check ${joined}`;
}
function truncationLine(checkedCount, uncheckedTargets, lang) {
  const total = checkedCount + uncheckedTargets.length;
  const shown = uncheckedTargets.slice(0, 5).map(formatTargetLabel);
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
    lines.push(inspectTail(uncheckedTargets.slice(0, 5).map(formatTargetLabel), lang, opts.plugin));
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
function incompleteNotice(r, lang) {
  const subject = resultSubject(r);
  const prefix = lang === "zh" ? `[lurecheck] \u672A\u80FD\u5B8C\u6574\u68C0\u67E5 ${subject}\uFF08${VERDICT_LABEL.incomplete.zh}\uFF09\u3002` : `[lurecheck] Could not fully check ${subject} (${VERDICT_LABEL.incomplete.en}). `;
  const reason = r.coverage.reason ?? r.failureReason;
  const missing = r.coverage.missing ?? [];
  if (reason === "rate-limit" || r.failureReason === "rate-limit") {
    const rawResetAt = r.resetAt ?? r.coverage.resetAt;
    const resetAt = rawResetAt ? sanitizeInlineText(rawResetAt, 80) : void 0;
    const detail = resetAt ? lang === "zh" ? `GitHub API \u989D\u5EA6\u4E0D\u591F\uFF08\u5C06\u4E8E ${resetAt} \u91CD\u7F6E\uFF09\u3002\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C \`gh auth login\`\uFF0C\u989D\u5EA6\u4F1A\u4ECE\u6BCF\u5C0F\u65F6 60 \u6B21\u63D0\u9AD8\u5230 5,000 \u6B21\u3002` : `Ran out of GitHub API quota (resets at ${resetAt}). Set GITHUB_TOKEN or run \`gh auth login\` to go from 60 to 5,000 requests per hour.` : lang === "zh" ? "GitHub API \u989D\u5EA6\u4E0D\u591F\u3002\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\uFF0C\u989D\u5EA6\u4F1A\u4ECE\u6BCF\u5C0F\u65F6 60 \u6B21\u63D0\u9AD8\u5230 5,000 \u6B21\u3002" : "Ran out of GitHub API quota. Set GITHUB_TOKEN or run `gh auth login` to go from 60 to 5,000 requests per hour.";
    return `${prefix}${detail}`;
  }
  if (missing.includes("timeout") || reason === "timeout" || r.failureReason === "timeout") {
    const detail = lang === "zh" ? "\u94A9\u5B50\u68C0\u67E5\u8D85\u65F6\u672A\u80FD\u5B8C\u6210\u3002\u5982\u679C\u7F51\u7EDC\u8F83\u6162\uFF0C\u53EF\u8C03\u5927 LURECHECK_HOOK_TIMEOUT_MS\uFF1B\u5982\u679C\u6765\u6E90\u4E0D\u719F\u6089\uFF0C\u8BF7\u5148\u8BA9\u7528\u6237\u786E\u8BA4\u3002" : "The hook check timed out before completing. Adjust LURECHECK_HOOK_TIMEOUT_MS on slow networks, or ask the user before installing unfamiliar sources.";
    return `${prefix}${detail}`;
  }
  if (missing.includes("repository")) {
    const ecosystem = r.pypiPackage && !r.npmPackage ? "PyPI" : "npm";
    const detail = lang === "zh" ? `\u8BE5 ${ecosystem} \u5305\u672A\u5217\u51FA\u5BF9\u5E94\u7684 GitHub \u4ED3\u5E93\uFF0C\u56E0\u6B64\u65E0\u6CD5\u6838\u9A8C\u5176\u6765\u6E90\u3002\u5B89\u88C5\u524D\u8BF7\u4EBA\u5DE5\u68C0\u67E5\u8BE5\u5305\u3002` : `The ${ecosystem} package lists no GitHub repository, so its source could not be verified. Inspect the package manually before installing.`;
    return `${prefix}${detail}`;
  }
  if (missing.length > 0) {
    const missingNames = missing.map((k) => sanitizeInlineText(formatCollectorName(k, lang), 80));
    const list = missingNames.join(lang === "zh" ? "\u3001" : ", ");
    const detail = lang === "zh" ? `\u7F3A\u5C11\u68C0\u67E5\u9879\uFF1A${list}\u3002\u5982\u679C\u6765\u6E90\u4E0D\u719F\u6089\uFF0C\u8BF7\u5148\u8BA9\u7528\u6237\u786E\u8BA4\u3002` : `Missing checks: ${list}. If the source is unfamiliar, ask the user before installing.`;
    return `${prefix}${detail}`;
  }
  const fallback = lang === "zh" ? "\u5982\u679C\u6765\u6E90\u4E0D\u719F\u6089\uFF0C\u8BF7\u5148\u8BA9\u7528\u6237\u786E\u8BA4\u3002" : "If the source is unfamiliar, ask the user before installing.";
  return `${prefix}${fallback}`;
}
function decideHookWithStderr(results, opts) {
  const adapter = getHookAdapter(opts.agent);
  const unchecked = opts.uncheckedTargets ?? [];
  const depthExceeded = opts.depthExceeded ?? false;
  const isTruncated = unchecked.length > 0 || depthExceeded;
  const allow = opts.allow;
  const effective = opts.mode === "gate" && allow && allow.size > 0 ? results.filter((r) => !(r.verdict === "high" && isAllowlisted(r, allow))) : results;
  if (effective.length === 0 && !isTruncated) {
    return adapter.formatAllow();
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
    if (!isKnownMalicious && !isHeuristicHigh && !isReview && !isTruncated) {
      return adapter.formatContext(null);
    }
    const ctx = isKnownMalicious || isHeuristicHigh || isReview ? reasonText(effective, lang, reasonOpts) : truncationReasonText(results.length, unchecked, lang, { plugin: opts.plugin, depthExceeded });
    return adapter.formatContext(ctx);
  }
  if (isKnownMalicious || isHeuristicHigh || isReview) {
    const action = isKnownMalicious ? "deny" : isHeuristicHigh ? opts.highAction ?? "deny" : "ask";
    const reason = reasonText(effective, lang, reasonOpts);
    const allowTargets = isHeuristicHigh ? [...new Set(effective.filter((r) => r.verdict === "high").map(inspectTarget))].join(",") : "";
    const userHint = isHeuristicHigh && action === "deny" && allowTargets ? overrideHint(allowTargets, lang) : null;
    return adapter.formatGate({
      action,
      reason,
      userHint,
      isKnownMalicious,
      isHeuristicHigh,
      isReview,
      isTruncated
    });
  }
  if (isTruncated) {
    const reason = truncationReasonText(results.length, unchecked, lang, { plugin: opts.plugin, depthExceeded });
    return adapter.formatTruncated(reason);
  }
  if (v === "incomplete" && worst) {
    const note = incompleteNotice(worst, lang);
    return adapter.formatIncomplete(note);
  }
  return adapter.formatAllow();
}
function decideHook(results, opts) {
  return decideHookWithStderr(results, opts).stdout;
}
async function readStdin(timeoutMs = 3e3) {
  if (process.stdin.isTTY) return "";
  return new Promise((resolve) => {
    let buf = "";
    let done = false;
    const onData = (d) => {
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
function parsePositiveMs(raw, fallback) {
  if (!raw?.trim()) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
function sessionStartWarning(entries, lang) {
  const shown = entries.slice(0, 5).map((e) => {
    const name = sanitizeInlineText(e.name, 80);
    const subject = resultSubject(e.result);
    const label = VERDICT_LABEL[e.verdict][lang];
    return lang === "zh" ? `${name}\uFF08${subject}\uFF0C${label}\uFF09` : `${name} (${subject}, ${label})`;
  });
  const extra = entries.length - shown.length;
  const list = extra > 0 ? lang === "zh" ? `${shown.join("\u3001")} \u7B49 ${entries.length} \u4E2A` : `${shown.join(", ")} (+${extra} more)` : shown.join(lang === "zh" ? "\u3001" : ", ");
  return lang === "zh" ? `[lurecheck] \u672C\u5730\u914D\u7F6E\u8B66\u544A\uFF1A\u5728 MCP \u914D\u7F6E\u6216 skill \u4E2D\u53D1\u73B0 ${entries.length} \u4E2A\u9AD8\u98CE\u9669\u76EE\u6807\uFF1A${list}\u3002\u8FD0\u884C \`lurecheck scan\` \u67E5\u770B\u8BE6\u60C5\u3002` : `[lurecheck] Local config warning: found ${entries.length} high-risk target(s) in MCP configs/skills: ${list}. Run \`lurecheck scan\` for details.`;
}
async function runSessionStartHook(adapter, input, opts) {
  const checker = opts.checker ?? new Checker(checkerOptionsFromEnv());
  const scanOpts = {
    ...typeof input.cwd === "string" && input.cwd.trim() ? { cwd: input.cwd } : {},
    ...opts.scanOptions
  };
  let timer;
  const run = scanLocalConfigs(checker, scanOpts);
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), opts.timeoutMs);
    timer.unref();
  });
  try {
    const report = await Promise.race([run, timeout]);
    if (!report) {
      run.catch(() => {
      });
      if (!opts.checker) checker.dispose();
      return { stdout: null, results: [] };
    }
    const risky = report.results.filter((e) => e.verdict === "high" || e.verdict === "known-malicious");
    const warning = risky.length > 0 ? sessionStartWarning(risky, opts.lang) : null;
    const { stdout, stderr } = adapter.formatSessionStart(warning);
    return {
      stdout,
      ...stderr ? { stderr } : {},
      results: report.results.map((e) => e.result)
    };
  } catch {
    return { stdout: null, results: [] };
  } finally {
    clearTimeout(timer);
  }
}
async function runHookOnInput(input, opts = {}) {
  const agent = opts.agent ?? detectHookAgent(input, opts.env);
  const adapter = getHookAdapter(agent);
  const lang = opts.lang ?? detectLang(null);
  const plugin = opts.plugin ?? isPluginEnv(opts.env);
  const timeoutMs = opts.timeoutMs ?? parsePositiveMs(process.env.LURECHECK_HOOK_TIMEOUT_MS, 15e3);
  if (adapter.isSessionStart(input)) {
    return runSessionStartHook(adapter, input, {
      checker: opts.checker,
      lang,
      timeoutMs,
      scanOptions: opts.scanOptions
    });
  }
  const { targets, mode, uncheckedTargets, depthExceeded } = hookTargets(input, agent);
  if (targets.length === 0 && uncheckedTargets.length === 0 && !depthExceeded) {
    const { stdout: stdout2, stderr: stderr2 } = decideHookWithStderr([], { agent, mode, lang, plugin });
    return { stdout: stdout2, ...stderr2 ? { stderr: stderr2 } : {}, results: [] };
  }
  if (targets.length === 0) {
    const { stdout: stdout2, stderr: stderr2 } = decideHookWithStderr([], {
      agent,
      mode,
      lang,
      plugin,
      uncheckedTargets,
      depthExceeded
    });
    return { stdout: stdout2, ...stderr2 ? { stderr: stderr2 } : {}, results: [] };
  }
  const checker = opts.checker ?? new Checker(checkerOptionsFromEnv());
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
    const { stdout: stdout2, stderr: stderr2 } = decideHookWithStderr(timedOut, {
      agent,
      mode,
      lang,
      plugin,
      uncheckedTargets,
      depthExceeded
    });
    return { stdout: stdout2, ...stderr2 ? { stderr: stderr2 } : {}, results: timedOut };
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
    depthExceeded
  });
  return { stdout, ...stderr ? { stderr } : {}, results };
}
function parseHookArgs(argv) {
  const parsed = { plugin: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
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
          parsed.agentError = void 0;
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
        parsed.agentError = void 0;
      } else {
        parsed.agentError = { kind: "invalid", value: val };
      }
    }
  }
  return parsed;
}
async function runHook(argv = process.argv.slice(3)) {
  const args = parseHookArgs(argv);
  const lang = detectLang(null);
  if (args.help) {
    process.stdout.write(`${hookHelpText(lang)}
`);
    return 0;
  }
  if (args.agentError) {
    const msg = cliInvalidAgentError(
      args.agentError.kind === "missing" ? null : args.agentError.value,
      VALID_AGENTS,
      lang
    );
    process.stderr.write(`${msg}
`);
  }
  const plugin = args.plugin || isPluginEnv();
  const envAgent = args.agent ?? detectHookAgentFromEnv();
  let effectiveAgent = args.agent;
  const writeFailOpenAllow = (agent) => {
    if (!agent) return;
    const allow = getHookAdapter(agent).formatAllow().stdout;
    if (allow) process.stdout.write(`${allow}
`);
  };
  try {
    const raw = await readStdin();
    if (!raw.trim()) {
      writeFailOpenAllow(envAgent);
      return 0;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("expected a JSON object on stdin");
    }
    const input = parsed;
    effectiveAgent = args.agent ?? detectHookAgent(input);
    const { stdout, stderr } = await runHookOnInput(input, { agent: effectiveAgent, plugin });
    if (stderr) process.stderr.write(`${stderr}
`);
    if (stdout) process.stdout.write(`${stdout}
`);
  } catch (err) {
    process.stderr.write(`lurecheck hook: ${err instanceof Error ? err.message : String(err)}
`);
    writeFailOpenAllow(effectiveAgent ?? envAgent);
  }
  return 0;
}
export {
  HOOK_ADAPTERS,
  VALID_AGENTS,
  decideHook,
  decideHookWithStderr,
  detectHookAgent,
  getHookAdapter,
  hookTargets,
  incompleteNotice,
  isValidAgent,
  parseAllowlist,
  runHook,
  runHookOnInput
};

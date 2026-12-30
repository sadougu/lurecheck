import {
  VERDICT_LABEL,
  detectLang,
  resultSubject
} from "./chunk-BTWOALUM.mjs";
import {
  Checker,
  HOOK_EXTRACT_OPTIONS,
  VERDICT_RANK,
  checkerOptionsFromConfig,
  checkerOptionsFromEnv,
  cliInvalidAgentError,
  emptyScoreBreakdown,
  extractTargetsDetailed,
  extractTargetsFromArgvDetailed,
  formatCollectorName,
  formatTargetLabel,
  githubWebUrlRef,
  hookExpectedJsonObjectError,
  hookHelpText,
  isAllowPolicyEmpty,
  loadConfig,
  matchAllowPolicy,
  mergeAllowPolicy,
  parseTarget,
  refKey,
  sanitizeInlineText
} from "./chunk-6PZNSWA2.mjs";

// src/hook.ts
var VALID_AGENTS = ["claude", "codex", "cursor", "copilot"];
var CURSOR_ALLOW_JSON = JSON.stringify({ permission: "allow" });
var DEFAULT_HOOK_TIMEOUT_MS = 15e3;
function detectAgent(input) {
  if (input.hook_event_name === "beforeShellExecution") return "cursor";
  return typeof input.toolName === "string" && input.tool_name === void 0 ? "copilot" : "claude";
}
function toolArguments(input) {
  let args = input.tool_input ?? input.toolArgs;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return {};
    }
  }
  return args && typeof args === "object" ? args : {};
}
function rawCommandOf(input) {
  const c = toolArguments(input).command ?? input.command;
  if (Array.isArray(c)) return c.filter((x) => typeof x === "string");
  return typeof c === "string" ? c : null;
}
function hookTargets(input, opts = {}) {
  const tool = input.tool_name ?? input.toolName ?? "";
  const { url } = toolArguments(input);
  if (/^(WebFetch|web_fetch|fetch)$/i.test(tool) && typeof url === "string") {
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
  const extractOpts = {
    ...HOOK_EXTRACT_OPTIONS,
    ...opts.extraCommonNpm && opts.extraCommonNpm.size > 0 ? { extraCommonNpm: opts.extraCommonNpm } : {},
    ...opts.extraCommonPypi && opts.extraCommonPypi.size > 0 ? { extraCommonPypi: opts.extraCommonPypi } : {}
  };
  const extracted = Array.isArray(cmd) ? extractTargetsFromArgvDetailed(cmd, extractOpts) : extractTargetsDetailed(cmd, extractOpts);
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
  if (uncheckedTargets.length > 0) lines.push(truncationLine(checkedCount, uncheckedTargets, lang));
  if (opts.depthExceeded) lines.push(depthExceededLine(lang));
  if (opts.incomplete && opts.incomplete.length > 0) {
    lines.push(incompleteSiblingLine(opts.incomplete, lang, opts.timeoutMs));
  }
  const tail = uncheckedTargets.length > 0 ? `
${inspectTail(uncheckedTargets.slice(0, 5).map(formatTargetLabel), lang, opts.plugin)}` : "";
  return `[lurecheck]
${lines.join("\n\n")}${tail}`;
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
function toAllowPolicy(allow) {
  if (!allow) return void 0;
  if ("targets" in allow && "orgs" in allow && "scopes" in allow) {
    return allow;
  }
  return { targets: new Set(allow), orgs: /* @__PURE__ */ new Set(), scopes: /* @__PURE__ */ new Set() };
}
function isAllowlisted(r, allow) {
  return matchAllowPolicy(r, allow) !== null;
}
function overrideHint(allowTargets, lang) {
  return lang === "zh" ? `[lurecheck] \u5DF2\u62E6\u622A\u9AD8\u98CE\u9669\u76EE\u6807\u3002\u5982\u9700\u4EC5\u653E\u884C\u6B64\u76EE\u6807\uFF0C\u8BF7\u8BBE\u7F6E LURECHECK_ALLOW=${allowTargets}\uFF1B\u5982\u9700\u6539\u4E3A\u786E\u8BA4\u63D0\u793A\u800C\u975E\u76F4\u63A5\u62E6\u622A\uFF0C\u8BF7\u8BBE\u7F6E LURECHECK_HIGH_ACTION=ask\u3002` : `[lurecheck] Blocked a high-risk target. To bypass this target, set LURECHECK_ALLOW=${allowTargets}. To prompt instead of blocking, set LURECHECK_HIGH_ACTION=ask.`;
}
function serializeGateDecision(opts) {
  const { agent, action, reason, userHint, codexDeny } = opts;
  if (agent === "cursor") {
    const userMessage = userHint ? `${reason}
${userHint}` : reason;
    return JSON.stringify({ permission: action, user_message: userMessage, agent_message: reason });
  }
  if (agent === "codex") {
    return codexDeny ? JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason
      }
    }) : null;
  }
  if (agent === "copilot") {
    return JSON.stringify({ permissionDecision: action, permissionDecisionReason: reason });
  }
  return JSON.stringify({
    ...userHint ? { systemMessage: userHint } : {},
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: action, permissionDecisionReason: reason }
  });
}
function incompleteCause(r, lang, limitMs) {
  const reason = r.coverage.reason ?? r.failureReason;
  const missing = r.coverage.missing ?? [];
  if (reason === "rate-limit" || r.failureReason === "rate-limit") {
    const rawResetAt = r.resetAt ?? r.coverage.resetAt;
    const resetAt = rawResetAt ? sanitizeInlineText(rawResetAt, 80) : void 0;
    const detail2 = resetAt ? lang === "zh" ? `GitHub API \u989D\u5EA6\u4E0D\u591F\uFF08\u5C06\u4E8E ${resetAt} \u91CD\u7F6E\uFF09\u3002\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C \`gh auth login\`\uFF0C\u989D\u5EA6\u4F1A\u4ECE\u6BCF\u5C0F\u65F6 60 \u6B21\u63D0\u9AD8\u5230 5,000 \u6B21\u3002` : `Ran out of GitHub API quota (resets at ${resetAt}). Set GITHUB_TOKEN or run \`gh auth login\` to go from 60 to 5,000 requests per hour.` : lang === "zh" ? "GitHub API \u989D\u5EA6\u4E0D\u591F\u3002\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\uFF0C\u989D\u5EA6\u4F1A\u4ECE\u6BCF\u5C0F\u65F6 60 \u6B21\u63D0\u9AD8\u5230 5,000 \u6B21\u3002" : "Ran out of GitHub API quota. Set GITHUB_TOKEN or run `gh auth login` to go from 60 to 5,000 requests per hour.";
    const shortCause2 = resetAt ? lang === "zh" ? `GitHub API \u989D\u5EA6\u4E0D\u591F\uFF08\u5C06\u4E8E ${resetAt} \u91CD\u7F6E\uFF09` : `GitHub API quota exceeded (resets at ${resetAt})` : lang === "zh" ? "GitHub API \u989D\u5EA6\u4E0D\u591F" : "GitHub API quota exceeded";
    return { kind: "rate-limit", key: `rate-limit:${resetAt ?? ""}`, detail: detail2, shortCause: shortCause2 };
  }
  if (missing.includes("timeout") || reason === "timeout" || r.failureReason === "timeout") {
    const detail2 = lang === "zh" ? `\u94A9\u5B50\u68C0\u67E5\u5728 ${limitMs} ms \u540E\u8D85\u65F6\u672A\u80FD\u5B8C\u6210\u3002\u5982\u679C\u7F51\u7EDC\u8F83\u6162\uFF0C\u53EF\u8C03\u5927 LURECHECK_HOOK_TIMEOUT_MS\uFF08\u5F53\u524D ${limitMs} ms\uFF09\uFF1B\u5982\u679C\u6765\u6E90\u4E0D\u719F\u6089\uFF0C\u8BF7\u5148\u8BA9\u7528\u6237\u786E\u8BA4\u3002` : `The hook check timed out after ${limitMs} ms. Adjust LURECHECK_HOOK_TIMEOUT_MS (currently ${limitMs} ms) on slow networks, or ask the user before installing unfamiliar sources.`;
    const shortCause2 = lang === "zh" ? `${limitMs} ms \u540E\u8D85\u65F6` : `timed out after ${limitMs} ms`;
    return { kind: "timeout", key: "timeout", detail: detail2, shortCause: shortCause2 };
  }
  if (missing.includes("repository")) {
    const ecosystem = r.pypiPackage && !r.npmPackage ? "PyPI" : "npm";
    const detail2 = lang === "zh" ? `\u8BE5 ${ecosystem} \u5305\u672A\u5217\u51FA\u5BF9\u5E94\u7684 GitHub \u4ED3\u5E93\uFF0C\u56E0\u6B64\u65E0\u6CD5\u6838\u9A8C\u5176\u6765\u6E90\u3002\u5B89\u88C5\u524D\u8BF7\u4EBA\u5DE5\u68C0\u67E5\u8BE5\u5305\u3002` : `The ${ecosystem} package lists no GitHub repository, so its source could not be verified. Inspect the package manually before installing.`;
    const shortCause2 = lang === "zh" ? `\u8BE5 ${ecosystem} \u5305\u672A\u5217\u51FA GitHub \u4ED3\u5E93` : `${ecosystem} package lists no GitHub repository`;
    return { kind: "missing-repository", key: `missing-repository:${ecosystem}`, detail: detail2, shortCause: shortCause2 };
  }
  if (missing.length > 0) {
    const missingNames = missing.map((k) => sanitizeInlineText(formatCollectorName(k, lang), 80));
    const list = missingNames.join(lang === "zh" ? "\u3001" : ", ");
    const detail2 = lang === "zh" ? `\u7F3A\u5C11\u68C0\u67E5\u9879\uFF1A${list}\u3002\u5982\u679C\u6765\u6E90\u4E0D\u719F\u6089\uFF0C\u8BF7\u5148\u8BA9\u7528\u6237\u786E\u8BA4\u3002` : `Missing checks: ${list}. If the source is unfamiliar, ask the user before installing.`;
    const shortCause2 = lang === "zh" ? `\u7F3A\u5C11\u68C0\u67E5\u9879\uFF1A${list}` : `missing checks: ${list}`;
    return { kind: "missing-checks", key: `missing-checks:${missing.join(",")}`, detail: detail2, shortCause: shortCause2 };
  }
  const detail = lang === "zh" ? "\u5982\u679C\u6765\u6E90\u4E0D\u719F\u6089\uFF0C\u8BF7\u5148\u8BA9\u7528\u6237\u786E\u8BA4\u3002" : "If the source is unfamiliar, ask the user before installing.";
  const shortCause = lang === "zh" ? "\u6570\u636E\u4E0D\u5168" : "incomplete data";
  return { kind: "fallback", key: "fallback", detail, shortCause };
}
function incompleteSiblingLine(incomplete, lang, timeoutMs) {
  const limitMs = timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS;
  const items = incomplete.map((r) => {
    const subject = resultSubject(r);
    const cause = incompleteCause(r, lang, limitMs);
    return lang === "zh" ? `${subject}\uFF08${cause.shortCause}\uFF09` : `${subject} (${cause.shortCause})`;
  });
  const list = items.join(lang === "zh" ? "\u3001" : ", ");
  return lang === "zh" ? `\u672A\u80FD\u5B8C\u6574\u68C0\u67E5\u7684\u540C\u547D\u4EE4\u76EE\u6807\uFF08${incomplete.length} \u4E2A\uFF09\uFF1A${list}\u3002` : `Could not verify ${incomplete.length === 1 ? "sibling target" : `${incomplete.length} sibling targets`}: ${list}.`;
}
function incompleteNotice(input, lang, opts = {}) {
  const results = Array.isArray(input) ? input : [input];
  if (results.length === 0) return "";
  const limitMs = opts.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS;
  const causes = results.map((r) => incompleteCause(r, lang, limitMs));
  const uniqueKeys = new Set(causes.map((c) => c.key));
  if (results.length === 1 || uniqueKeys.size === 1) {
    const subjects = results.map(resultSubject).join(lang === "zh" ? "\u3001" : ", ");
    const prefix = lang === "zh" ? `[lurecheck] \u672A\u80FD\u5B8C\u6574\u68C0\u67E5 ${subjects}\uFF08${VERDICT_LABEL.incomplete.zh}\uFF09\u3002` : `[lurecheck] Could not fully check ${subjects} (${VERDICT_LABEL.incomplete.en}). `;
    return `${prefix}${causes[0].detail}`;
  }
  const items = results.map((r, i) => {
    const subject = resultSubject(r);
    const shortCause = causes[i].shortCause;
    return lang === "zh" ? `${subject}\uFF08${shortCause}\uFF09` : `${subject} (${shortCause})`;
  });
  const kinds = new Set(causes.map((c) => c.kind));
  const hints = [];
  if (kinds.has("rate-limit")) {
    hints.push(
      lang === "zh" ? "\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\uFF0C\u989D\u5EA6\u4F1A\u4ECE\u6BCF\u5C0F\u65F6 60 \u6B21\u63D0\u9AD8\u5230 5,000 \u6B21\u3002" : "Set GITHUB_TOKEN or run `gh auth login` to go from 60 to 5,000 requests per hour."
    );
  }
  if (kinds.has("timeout")) {
    hints.push(
      lang === "zh" ? `\u5982\u679C\u7F51\u7EDC\u8F83\u6162\uFF0C\u53EF\u8C03\u5927 LURECHECK_HOOK_TIMEOUT_MS\uFF08\u5F53\u524D ${limitMs} ms\uFF09\u3002` : `Adjust LURECHECK_HOOK_TIMEOUT_MS (currently ${limitMs} ms) on slow networks.`
    );
  }
  hints.push(
    lang === "zh" ? "\u5982\u679C\u6765\u6E90\u4E0D\u719F\u6089\uFF0C\u8BF7\u5148\u8BA9\u7528\u6237\u786E\u8BA4\u3002" : "If any source is unfamiliar, ask the user before installing."
  );
  if (lang === "zh") {
    return `[lurecheck] \u672A\u80FD\u5B8C\u6574\u68C0\u67E5 ${results.length} \u4E2A\u76EE\u6807\uFF08${VERDICT_LABEL.incomplete.zh}\uFF09\uFF1A${items.join("\uFF1B")}\u3002${hints.join("")}`;
  }
  return `[lurecheck] Could not fully check ${results.length} targets (${VERDICT_LABEL.incomplete.en}): ${items.join("; ")}. ${hints.join(" ")}`;
}
function decideHookWithStderr(results, opts) {
  const unchecked = opts.uncheckedTargets ?? [];
  const depthExceeded = opts.depthExceeded ?? false;
  const isTruncated = unchecked.length > 0 || depthExceeded;
  const allowPolicy = toAllowPolicy(opts.allow);
  const effective = opts.mode === "gate" && !isAllowPolicyEmpty(allowPolicy) ? results.filter((r) => !(r.verdict === "high" && isAllowlisted(r, allowPolicy))) : results;
  if (effective.length === 0 && !isTruncated) {
    return { stdout: opts.agent === "cursor" ? CURSOR_ALLOW_JSON : null, stderr: null };
  }
  const worst = effective.length > 0 ? effective.reduce((w, r) => VERDICT_RANK[r.verdict] > VERDICT_RANK[w.verdict] ? r : w) : null;
  const incompleteResults = effective.filter((r) => r.verdict === "incomplete");
  const v = worst?.verdict;
  const reasonOpts = {
    plugin: opts.plugin,
    uncheckedTargets: unchecked,
    checkedCount: results.length,
    timeoutMs: opts.timeoutMs,
    depthExceeded
  };
  const lang = opts.lang;
  const isKnownMalicious = v === "known-malicious";
  const isHeuristicHigh = v === "high";
  const isReview = v === "review";
  if (opts.mode === "context") {
    if (!isKnownMalicious && !isHeuristicHigh && !isReview && !isTruncated) return { stdout: null, stderr: null };
    const ctx = isKnownMalicious || isHeuristicHigh || isReview ? reasonText(effective, lang, reasonOpts) : truncationReasonText(results.length, unchecked, lang, {
      plugin: opts.plugin,
      depthExceeded,
      incomplete: incompleteResults,
      timeoutMs: opts.timeoutMs
    });
    return {
      stdout: opts.agent === "claude" ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: ctx } }) : null,
      stderr: null
    };
  }
  if (isKnownMalicious || isHeuristicHigh || isReview) {
    const action = isKnownMalicious ? "deny" : isHeuristicHigh ? opts.highAction ?? "deny" : "ask";
    const reason = reasonText(effective, lang, reasonOpts);
    const allowTargets = isHeuristicHigh ? [...new Set(effective.filter((r) => r.verdict === "high").map(inspectTarget))].join(",") : "";
    const userHint = isHeuristicHigh && action === "deny" && allowTargets ? overrideHint(allowTargets, lang) : null;
    const codexDeny = isKnownMalicious || isHeuristicHigh || isTruncated;
    return {
      stdout: serializeGateDecision({ agent: opts.agent, action, reason, userHint, codexDeny }),
      // A `review` result leaves Codex's stdout empty, so stderr is the only place for targets that were not checked.
      stderr: opts.agent === "codex" && !codexDeny && incompleteResults.length > 0 ? incompleteNotice(incompleteResults, lang, { timeoutMs: opts.timeoutMs }) : null
    };
  }
  if (isTruncated) {
    const reason = truncationReasonText(results.length, unchecked, lang, {
      plugin: opts.plugin,
      depthExceeded,
      incomplete: incompleteResults,
      timeoutMs: opts.timeoutMs
    });
    return {
      stdout: serializeGateDecision({
        agent: opts.agent,
        action: "ask",
        reason,
        codexDeny: true
      }),
      stderr: null
    };
  }
  if (v === "incomplete" && incompleteResults.length > 0) {
    const note = incompleteNotice(incompleteResults, lang, { timeoutMs: opts.timeoutMs });
    if (opts.agent === "claude") {
      return {
        stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: note } }),
        stderr: null
      };
    }
    if (opts.agent === "cursor") {
      return {
        stdout: JSON.stringify({ permission: "allow", user_message: note, agent_message: note }),
        stderr: null
      };
    }
    if (opts.agent === "copilot") {
      return { stdout: JSON.stringify({ type: "progress", message: note }), stderr: null };
    }
    return { stdout: null, stderr: note };
  }
  return { stdout: opts.agent === "cursor" ? CURSOR_ALLOW_JSON : null, stderr: null };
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
function makeTimeoutResult(t, checkedAt) {
  return {
    target: t.raw,
    repo: t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : null,
    ...t.kind === "npm" ? { npmPackage: t.name } : {},
    ...t.kind === "pypi" ? { pypiPackage: t.name } : {},
    verdict: "incomplete",
    score: 0,
    scoreBreakdown: emptyScoreBreakdown(),
    evidence: [],
    trust: [],
    failureReason: "timeout",
    coverage: { complete: false, missing: ["timeout"], reason: "fetch-errors" },
    apiCalls: 0,
    checkedAt
  };
}
async function runHookOnInput(input, opts = {}) {
  const agent = opts.agent ?? detectAgent(input);
  const lang = opts.lang ?? detectLang(null);
  const plugin = opts.plugin ?? isPluginEnv();
  const config = opts.config ?? loadConfig({ ...opts.configOptions, strict: false });
  const joinStderr = (decisionStderr) => {
    const parts = [...config.warnings, ...decisionStderr ? [decisionStderr] : []];
    return parts.length > 0 ? parts.join("\n") : null;
  };
  const { targets, mode, uncheckedTargets, depthExceeded } = hookTargets(input, {
    extraCommonNpm: config.skipCommon.npm,
    extraCommonPypi: config.skipCommon.pypi
  });
  if (targets.length === 0 && uncheckedTargets.length === 0 && !depthExceeded) {
    const { stdout: stdout2, stderr: stderr2 } = decideHookWithStderr([], { agent, mode, lang, plugin });
    const combinedStderr2 = joinStderr(stderr2);
    return { stdout: stdout2, ...combinedStderr2 ? { stderr: combinedStderr2 } : {}, results: [] };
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
    const combinedStderr2 = joinStderr(stderr2);
    return { stdout: stdout2, ...combinedStderr2 ? { stderr: combinedStderr2 } : {}, results: [] };
  }
  const checker = opts.checker ?? new Checker({
    ...checkerOptionsFromConfig(config),
    ...checkerOptionsFromEnv()
  });
  const timeoutMs = opts.timeoutMs ?? parsePositiveMs(process.env.LURECHECK_HOOK_TIMEOUT_MS, DEFAULT_HOOK_TIMEOUT_MS);
  const ac = new AbortController();
  const settled = new Array(targets.length);
  let didTimeout = false;
  const checkPromises = targets.map(
    (t, i) => checker.check(t, { signal: ac.signal }).then((res) => {
      if (!didTimeout) settled[i] = res;
      return res;
    })
  );
  const run = Promise.all(checkPromises);
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      didTimeout = true;
      run.catch(() => {
      });
      ac.abort();
      resolve("timeout");
    }, timeoutMs);
    timer.unref();
  });
  let outcome;
  try {
    outcome = await Promise.race([run, timeout]);
  } finally {
    clearTimeout(timer);
    if (!opts.checker) checker.dispose();
  }
  let results;
  if (outcome === "timeout") {
    const checkedAt = (/* @__PURE__ */ new Date()).toISOString();
    results = targets.map((t, i) => settled[i] ?? makeTimeoutResult(t, checkedAt));
  } else {
    results = outcome;
  }
  const envHighAction = process.env.LURECHECK_HIGH_ACTION?.trim();
  const highAction = envHighAction === "ask" ? "ask" : envHighAction === "deny" ? "deny" : config.hook.highAction;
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
    depthExceeded
  });
  const combinedStderr = joinStderr(stderr);
  return { stdout, ...combinedStderr ? { stderr: combinedStderr } : {}, results };
}
function isValidAgent(value) {
  return VALID_AGENTS.includes(value);
}
function parseHookArgs(argv) {
  const parsed = { plugin: false, noRepoConfig: false, ignoreRules: [], flagWarnings: [], help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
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
  for (const w of args.flagWarnings) {
    process.stderr.write(`${w}
`);
  }
  const agent = args.agent;
  const plugin = args.plugin || isPluginEnv();
  let effectiveAgent = agent;
  try {
    const raw = await readStdin();
    if (!raw.trim()) {
      if (effectiveAgent === "cursor") process.stdout.write(`${CURSOR_ALLOW_JSON}
`);
      return 0;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(hookExpectedJsonObjectError(lang));
    }
    const input = parsed;
    effectiveAgent ??= detectAgent(input);
    const { stdout, stderr } = await runHookOnInput(input, {
      agent: effectiveAgent,
      plugin,
      configOptions: {
        configPath: args.configPath,
        noRepoConfig: args.noRepoConfig,
        ignoreRules: args.ignoreRules,
        strict: false
      }
    });
    if (stderr) process.stderr.write(`${stderr}
`);
    const out = stdout ?? (effectiveAgent === "cursor" ? CURSOR_ALLOW_JSON : null);
    if (out) process.stdout.write(`${out}
`);
  } catch (err) {
    process.stderr.write(`lurecheck hook: ${err instanceof Error ? err.message : String(err)}
`);
    if (effectiveAgent === "cursor") process.stdout.write(`${CURSOR_ALLOW_JSON}
`);
  }
  return 0;
}
export {
  VALID_AGENTS,
  decideHook,
  decideHookWithStderr,
  hookTargets,
  incompleteNotice,
  parseAllowlist,
  runHook,
  runHookOnInput
};

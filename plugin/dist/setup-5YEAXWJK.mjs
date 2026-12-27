import {
  runHookOnInput
} from "./chunk-7IN5HLDL.mjs";
import {
  ConfigSyntaxError,
  parseJsonConfig
} from "./chunk-XDQDC2GX.mjs";
import "./chunk-RLI22AAR.mjs";
import {
  emptyScoreBreakdown
} from "./chunk-VTQYRZDW.mjs";

// src/setup.ts
import { randomBytes } from "crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "fs";
import { homedir } from "os";
import { basename, dirname, join } from "path";
var SUPPORTED_AGENTS = ["claude", "cursor", "codex"];
var DEFAULT_HOOK_COMMAND = "npx -y lurecheck";
var HOOK_TIMEOUT_SECONDS = 30;
var SetupConfigError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "SetupConfigError";
  }
};
function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}
function resolveAgentConfigPath(agent, scope, opts = {}) {
  const cwd = opts.cwd ?? process.cwd();
  const home = opts.homeDir ?? homedir();
  const env = opts.env ?? process.env;
  if (scope === "project") {
    switch (agent) {
      case "claude":
        return join(cwd, ".claude", "settings.json");
      case "cursor":
        return join(cwd, ".cursor", "hooks.json");
      case "codex":
        return join(cwd, ".codex", "hooks.json");
    }
  }
  switch (agent) {
    case "claude":
      return join(home, ".claude", "settings.json");
    case "cursor":
      return join(home, ".cursor", "hooks.json");
    case "codex": {
      const codexHome = env.CODEX_HOME?.trim() || join(home, ".codex");
      return join(codexHome, "hooks.json");
    }
  }
}
function buildHookCommand(agent, baseCommand) {
  const base = (baseCommand ?? DEFAULT_HOOK_COMMAND).trim();
  if (!base) {
    throw new SetupConfigError("Hook command cannot be empty.");
  }
  if (/\bhook\b/i.test(base)) {
    if (/--agent(?:=|\s+)/i.test(base)) return base;
    return `${base} --agent ${agent}`;
  }
  return `${base} hook --agent ${agent}`;
}
function isLurecheckHookCommand(command, expectedCommand) {
  const trimmed = command.trim();
  if (!trimmed) return false;
  if (expectedCommand && trimmed === expectedCommand.trim()) return true;
  if (/\blurecheck(?:\.[cm]?js|\.exe|\.cmd)?\b[^\r\n]*\bhook\b/i.test(trimmed)) return true;
  if (/\bhook\s+--agent(?:=|\s+)(?:claude|codex|cursor)\b/i.test(trimmed)) return true;
  return false;
}
function isLurecheckHookEntry(entry, expectedCommand) {
  if (!isPlainObject(entry)) return false;
  return typeof entry.command === "string" && isLurecheckHookCommand(entry.command, expectedCommand);
}
function formatBackupTimestamp(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}
function nextBackupPath(filePath, now) {
  const base = `${filePath}.lurecheck.bak`;
  if (!existsSync(base)) return base;
  const stamp = formatBackupTimestamp(now);
  const dated = `${filePath}.lurecheck-${stamp}.bak`;
  if (!existsSync(dated)) return dated;
  for (let i = 1; i < 1e3; i++) {
    const candidate = `${filePath}.lurecheck-${stamp}-${i}.bak`;
    if (!existsSync(candidate)) return candidate;
  }
  return `${filePath}.lurecheck-${stamp}-${randomBytes(4).toString("hex")}.bak`;
}
function atomicWriteFile(filePath, content, mode) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.${basename(filePath)}.lurecheck-${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
  try {
    writeFileSync(tmpPath, content, mode !== void 0 ? { mode } : void 0);
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
    }
    throw err;
  }
}
function atomicBackupFile(filePath, now = /* @__PURE__ */ new Date()) {
  const st = statSync(filePath);
  const original = readFileSync(filePath);
  const backupPath = nextBackupPath(filePath, now);
  atomicWriteFile(backupPath, original, st.mode);
  return backupPath;
}
function parseExistingJsonObject(filePath, raw, action) {
  let parsed;
  try {
    parsed = parseJsonConfig(raw);
  } catch (err) {
    const detail = err instanceof ConfigSyntaxError ? err.message : "invalid JSON syntax";
    throw new SetupConfigError(
      `Malformed config at ${filePath} (${detail}). Fix the JSON syntax (or move the file aside) and re-run \`lurecheck ${action}\`.`
    );
  }
  if (!isPlainObject(parsed)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} (expected a JSON object at the top level). Fix the config file and re-run \`lurecheck ${action}\`.`
    );
  }
  return parsed;
}
function serializeConfig(obj) {
  return `${JSON.stringify(obj, null, 2)}
`;
}
var PRE_TOOL_USE_MATCHERS = {
  claude: ["Bash", "WebFetch"],
  codex: ["Bash"]
};
function mergePreToolUseConfig(root, agent, command, filePath) {
  const next = structuredClone(root);
  if (next.hooks !== void 0 && !isPlainObject(next.hooks)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks" must be a JSON object). Fix the config file and re-run \`lurecheck setup\`.`
    );
  }
  const hooks = isPlainObject(next.hooks) ? next.hooks : {};
  next.hooks = hooks;
  if (hooks.PreToolUse !== void 0 && !Array.isArray(hooks.PreToolUse)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks.PreToolUse" must be an array). Fix the config file and re-run \`lurecheck setup\`.`
    );
  }
  const preToolUse = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];
  const requiredMatchers = PRE_TOOL_USE_MATCHERS[agent];
  const updatedGroups = [];
  const handledMatchers = /* @__PURE__ */ new Set();
  for (const group of preToolUse) {
    if (!isPlainObject(group) || !Array.isArray(group.hooks)) {
      updatedGroups.push(group);
      continue;
    }
    const matcher = typeof group.matcher === "string" ? group.matcher : "";
    const isRequiredMatcher = requiredMatchers.includes(matcher);
    let keptOneInGroup = false;
    let removedAny = false;
    const newHooks = [];
    for (const item of group.hooks) {
      if (isLurecheckHookEntry(item, command)) {
        if (isRequiredMatcher && !handledMatchers.has(matcher) && !keptOneInGroup) {
          handledMatchers.add(matcher);
          keptOneInGroup = true;
          newHooks.push({
            ...item,
            type: "command",
            command,
            timeout: typeof item.timeout === "number" ? item.timeout : HOOK_TIMEOUT_SECONDS
          });
        } else {
          removedAny = true;
        }
      } else {
        newHooks.push(item);
      }
    }
    if (newHooks.length === 0 && removedAny) {
      continue;
    }
    updatedGroups.push({ ...group, hooks: newHooks });
  }
  for (const matcher of requiredMatchers) {
    if (!handledMatchers.has(matcher)) {
      updatedGroups.push({
        matcher,
        hooks: [
          {
            type: "command",
            command,
            timeout: HOOK_TIMEOUT_SECONDS
          }
        ]
      });
    }
  }
  hooks.PreToolUse = updatedGroups;
  return next;
}
function removePreToolUseConfig(root, filePath, expectedCommand) {
  const next = structuredClone(root);
  if (next.hooks === void 0) return { next, removed: false };
  if (!isPlainObject(next.hooks)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks" must be a JSON object). Fix the config file and re-run \`lurecheck uninstall\`.`
    );
  }
  const hooks = next.hooks;
  if (hooks.PreToolUse === void 0) return { next, removed: false };
  if (!Array.isArray(hooks.PreToolUse)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks.PreToolUse" must be an array). Fix the config file and re-run \`lurecheck uninstall\`.`
    );
  }
  let removed = false;
  const remainingGroups = [];
  for (const group of hooks.PreToolUse) {
    if (!isPlainObject(group) || !Array.isArray(group.hooks)) {
      remainingGroups.push(group);
      continue;
    }
    const filtered = group.hooks.filter((item) => !isLurecheckHookEntry(item, expectedCommand));
    if (filtered.length !== group.hooks.length) {
      removed = true;
      if (filtered.length > 0) {
        remainingGroups.push({ ...group, hooks: filtered });
      }
    } else {
      remainingGroups.push(group);
    }
  }
  if (!removed) return { next, removed: false };
  if (remainingGroups.length === 0) {
    delete hooks.PreToolUse;
  } else {
    hooks.PreToolUse = remainingGroups;
  }
  if (Object.keys(hooks).length === 0) {
    delete next.hooks;
  }
  return { next, removed: true };
}
function mergeCursorConfig(root, command, filePath) {
  const next = structuredClone(root);
  if (next.version === void 0) {
    next.version = 1;
  }
  if (next.hooks !== void 0 && !isPlainObject(next.hooks)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks" must be a JSON object). Fix the config file and re-run \`lurecheck setup\`.`
    );
  }
  const hooks = isPlainObject(next.hooks) ? next.hooks : {};
  next.hooks = hooks;
  if (hooks.beforeShellExecution !== void 0 && !Array.isArray(hooks.beforeShellExecution)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks.beforeShellExecution" must be an array). Fix the config file and re-run \`lurecheck setup\`.`
    );
  }
  const entries = Array.isArray(hooks.beforeShellExecution) ? hooks.beforeShellExecution : [];
  let found = false;
  const updated = [];
  for (const item of entries) {
    if (isLurecheckHookEntry(item, command)) {
      if (!found) {
        found = true;
        updated.push({ ...item, command });
      }
    } else {
      updated.push(item);
    }
  }
  if (!found) {
    updated.push({ command });
  }
  hooks.beforeShellExecution = updated;
  return next;
}
function removeCursorConfig(root, filePath, expectedCommand) {
  const next = structuredClone(root);
  if (next.hooks === void 0) return { next, removed: false };
  if (!isPlainObject(next.hooks)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks" must be a JSON object). Fix the config file and re-run \`lurecheck uninstall\`.`
    );
  }
  const hooks = next.hooks;
  if (hooks.beforeShellExecution === void 0) return { next, removed: false };
  if (!Array.isArray(hooks.beforeShellExecution)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks.beforeShellExecution" must be an array). Fix the config file and re-run \`lurecheck uninstall\`.`
    );
  }
  const filtered = hooks.beforeShellExecution.filter((item) => !isLurecheckHookEntry(item, expectedCommand));
  if (filtered.length === hooks.beforeShellExecution.length) {
    return { next, removed: false };
  }
  if (filtered.length === 0) {
    delete hooks.beforeShellExecution;
  } else {
    hooks.beforeShellExecution = filtered;
  }
  if (Object.keys(hooks).length === 0) {
    delete next.hooks;
  }
  return { next, removed: true };
}
function hasConfiguredHook(root, agent, command) {
  if (!isPlainObject(root.hooks)) return false;
  if (agent === "cursor") {
    const list2 = root.hooks.beforeShellExecution;
    return Array.isArray(list2) && list2.some((item) => isPlainObject(item) && item.command === command);
  }
  const list = root.hooks.PreToolUse;
  if (!Array.isArray(list)) return false;
  const required = PRE_TOOL_USE_MATCHERS[agent];
  return required.every(
    (matcher) => list.some(
      (group) => isPlainObject(group) && group.matcher === matcher && Array.isArray(group.hooks) && group.hooks.some((item) => isPlainObject(item) && item.command === command)
    )
  );
}
function computeSimpleDiff(before, after) {
  const oldLines = before === null ? [] : before.replace(/\n$/, "").split("\n");
  const newLines = after.replace(/\n$/, "").split("\n");
  const lines = [];
  if (before === null) {
    for (const l of newLines) lines.push(`+ ${l}`);
    return lines.join("\n");
  }
  const m = oldLines.length;
  const n = newLines.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i2 = m - 1; i2 >= 0; i2--) {
    for (let j2 = n - 1; j2 >= 0; j2--) {
      if (oldLines[i2] === newLines[j2]) {
        dp[i2][j2] = dp[i2 + 1][j2 + 1] + 1;
      } else {
        dp[i2][j2] = Math.max(dp[i2 + 1][j2], dp[i2][j2 + 1]);
      }
    }
  }
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      lines.push(`  ${oldLines[i]}`);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push(`- ${oldLines[i]}`);
      i++;
    } else {
      lines.push(`+ ${newLines[j]}`);
      j++;
    }
  }
  while (i < m) lines.push(`- ${oldLines[i++]}`);
  while (j < n) lines.push(`+ ${newLines[j++]}`);
  return lines.join("\n");
}
function createSyntheticVerifierChecker() {
  const stub = {
    async check(input) {
      const target = typeof input === "string" ? input : input.raw;
      return {
        target,
        repo: "lurecheck-verify/synthetic-lure",
        verdict: "known-malicious",
        score: 100,
        scoreBreakdown: emptyScoreBreakdown(),
        evidence: [
          {
            ruleId: "IOC_KNOWN_MALICIOUS",
            severity: "critical",
            weight: 100,
            title: { en: "Synthetic verification lure", zh: "\u79BB\u7EBF\u9A8C\u8BC1\u6A21\u62DF\u8BF1\u9975" },
            detail: {
              en: "Offline synthetic fixture used by `lurecheck setup --verify`.",
              zh: "\u4F9B `lurecheck setup --verify` \u4F7F\u7528\u7684\u79BB\u7EBF\u6A21\u62DF\u6837\u672C\u3002"
            }
          }
        ],
        trust: [],
        coverage: { complete: true, missing: [] },
        apiCalls: 0,
        checkedAt: "2026-01-01T00:00:00.000Z"
      };
    },
    dispose() {
    }
  };
  return stub;
}
function syntheticBenignInput(agent) {
  if (agent === "cursor") {
    return { hook_event_name: "beforeShellExecution", command: "echo lurecheck-verify" };
  }
  return { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "echo lurecheck-verify" } };
}
function syntheticMaliciousInput(agent) {
  const cmd = "git clone https://github.com/lurecheck-verify/synthetic-lure";
  if (agent === "cursor") {
    return { hook_event_name: "beforeShellExecution", command: cmd };
  }
  return { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: cmd } };
}
async function verifyAgentHook(agent, configPath, command, opts = {}) {
  const checks = [];
  const lang = opts.lang ?? "en";
  try {
    let configObj;
    if (opts.dryRun && opts.plannedConfig) {
      configObj = opts.plannedConfig;
    } else {
      const raw = readFileSync(configPath, "utf8");
      configObj = parseExistingJsonObject(configPath, raw, "setup");
    }
    const present = hasConfiguredHook(configObj, agent, command);
    checks.push({
      name: "config-entry",
      ok: present,
      detail: present ? `Hook entry registered (${command})` : `Expected hook command not found in ${configPath}`
    });
  } catch (err) {
    checks.push({
      name: "config-entry",
      ok: false,
      detail: err instanceof Error ? err.message : String(err)
    });
  }
  try {
    const checker = createSyntheticVerifierChecker();
    const benign = await runHookOnInput(syntheticBenignInput(agent), { agent, checker, lang, plugin: false });
    let benignOk = false;
    if (agent === "cursor") {
      benignOk = benign.stdout !== null && JSON.parse(benign.stdout).permission === "allow";
    } else {
      benignOk = benign.stdout === null;
    }
    checks.push({
      name: "benign-command",
      ok: benignOk,
      detail: benignOk ? "Benign shell command allowed cleanly" : `Unexpected benign hook output: ${benign.stdout}`
    });
  } catch (err) {
    checks.push({
      name: "benign-command",
      ok: false,
      detail: err instanceof Error ? err.message : String(err)
    });
  }
  try {
    const checker = createSyntheticVerifierChecker();
    const malicious = await runHookOnInput(syntheticMaliciousInput(agent), { agent, checker, lang, plugin: false });
    let denyOk = false;
    if (malicious.stdout) {
      const parsed = JSON.parse(malicious.stdout);
      denyOk = agent === "cursor" ? parsed.permission === "deny" : parsed.hookSpecificOutput?.permissionDecision === "deny";
    }
    checks.push({
      name: "synthetic-block",
      ok: denyOk,
      detail: denyOk ? "Synthetic lure command denied as expected" : `Expected deny decision, got: ${malicious.stdout ?? "null"}`
    });
  } catch (err) {
    checks.push({
      name: "synthetic-block",
      ok: false,
      detail: err instanceof Error ? err.message : String(err)
    });
  }
  return {
    ok: checks.every((c) => c.ok),
    checks
  };
}
async function runSetup(opts) {
  const dryRun = Boolean(opts.dryRun);
  const now = opts.now ? opts.now() : /* @__PURE__ */ new Date();
  const plans = [];
  const errors = [];
  for (const agent of opts.agents) {
    const configPath = resolveAgentConfigPath(agent, opts.scope, opts);
    try {
      const command = buildHookCommand(agent, opts.command);
      const exists = existsSync(configPath);
      const beforeRaw = exists ? readFileSync(configPath, "utf8") : null;
      const beforeObj = beforeRaw !== null ? parseExistingJsonObject(configPath, beforeRaw, "setup") : {};
      const afterObj = agent === "cursor" ? mergeCursorConfig(beforeObj, command, configPath) : mergePreToolUseConfig(beforeObj, agent, command, configPath);
      const afterRaw = serializeConfig(afterObj);
      const changed = beforeRaw === null || JSON.stringify(beforeObj) !== JSON.stringify(afterObj);
      plans.push({ agent, configPath, command, exists, beforeRaw, afterObj, afterRaw, changed });
    } catch (err) {
      errors.push({
        agent,
        configPath,
        status: "error",
        dryRun,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }
  if (errors.length > 0) {
    const errorMap = new Map(errors.map((e) => [e.agent, e]));
    const planMap = new Map(plans.map((p) => [p.agent, p]));
    const results2 = opts.agents.map((agent) => {
      const err = errorMap.get(agent);
      if (err) return err;
      const plan = planMap.get(agent);
      return {
        agent,
        configPath: plan.configPath,
        status: "unchanged",
        command: plan.command,
        dryRun
      };
    });
    return { action: "setup", scope: opts.scope, dryRun, ok: false, results: results2 };
  }
  const results = [];
  let allOk = true;
  for (const plan of plans) {
    let backupPath;
    let status = !plan.changed ? "unchanged" : plan.exists ? "updated" : "created";
    let error;
    if (!dryRun && plan.changed) {
      try {
        let mode;
        if (plan.exists) {
          mode = statSync(plan.configPath).mode;
          backupPath = atomicBackupFile(plan.configPath, now);
        }
        atomicWriteFile(plan.configPath, plan.afterRaw, mode);
      } catch (err) {
        status = "error";
        error = err instanceof Error ? err.message : String(err);
        allOk = false;
      }
    }
    const diff = dryRun && plan.changed ? computeSimpleDiff(plan.beforeRaw, plan.afterRaw) : void 0;
    let verify;
    if (opts.verify && status !== "error") {
      verify = await verifyAgentHook(plan.agent, plan.configPath, plan.command, {
        dryRun,
        plannedConfig: plan.afterObj,
        lang: opts.lang
      });
      if (!verify.ok) allOk = false;
    }
    results.push({
      agent: plan.agent,
      configPath: plan.configPath,
      status,
      command: plan.command,
      ...backupPath ? { backupPath } : {},
      dryRun,
      ...diff ? { diff } : {},
      ...error ? { error } : {},
      ...verify ? { verify } : {}
    });
  }
  return { action: "setup", scope: opts.scope, dryRun, ok: allOk, results };
}
async function runUninstall(opts) {
  const dryRun = Boolean(opts.dryRun);
  const now = opts.now ? opts.now() : /* @__PURE__ */ new Date();
  const plans = [];
  const errors = [];
  for (const agent of opts.agents) {
    const configPath = resolveAgentConfigPath(agent, opts.scope, opts);
    try {
      const expectedCommand = opts.command ? buildHookCommand(agent, opts.command) : void 0;
      if (!existsSync(configPath)) {
        plans.push({ agent, configPath, exists: false, beforeRaw: null, afterRaw: null, removed: false });
        continue;
      }
      const beforeRaw = readFileSync(configPath, "utf8");
      const beforeObj = parseExistingJsonObject(configPath, beforeRaw, "uninstall");
      const { next, removed } = agent === "cursor" ? removeCursorConfig(beforeObj, configPath, expectedCommand) : removePreToolUseConfig(beforeObj, configPath, expectedCommand);
      const afterRaw = removed ? serializeConfig(next) : beforeRaw;
      plans.push({ agent, configPath, exists: true, beforeRaw, afterRaw, removed });
    } catch (err) {
      errors.push({
        agent,
        configPath,
        status: "error",
        dryRun,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }
  if (errors.length > 0) {
    const errorMap = new Map(errors.map((e) => [e.agent, e]));
    const planMap = new Map(plans.map((p) => [p.agent, p]));
    const results2 = opts.agents.map((agent) => {
      const err = errorMap.get(agent);
      if (err) return err;
      const plan = planMap.get(agent);
      return {
        agent,
        configPath: plan.configPath,
        status: plan.exists ? "unchanged" : "not-found",
        dryRun
      };
    });
    return { action: "uninstall", scope: opts.scope, dryRun, ok: false, results: results2 };
  }
  const results = [];
  let allOk = true;
  for (const plan of plans) {
    if (!plan.exists) {
      results.push({ agent: plan.agent, configPath: plan.configPath, status: "not-found", dryRun });
      continue;
    }
    if (!plan.removed) {
      results.push({ agent: plan.agent, configPath: plan.configPath, status: "unchanged", dryRun });
      continue;
    }
    let backupPath;
    let status = "removed";
    let error;
    if (!dryRun && plan.afterRaw !== null) {
      try {
        const mode = statSync(plan.configPath).mode;
        backupPath = atomicBackupFile(plan.configPath, now);
        atomicWriteFile(plan.configPath, plan.afterRaw, mode);
      } catch (err) {
        status = "error";
        error = err instanceof Error ? err.message : String(err);
        allOk = false;
      }
    }
    const diff = dryRun && plan.afterRaw !== null ? computeSimpleDiff(plan.beforeRaw, plan.afterRaw) : void 0;
    results.push({
      agent: plan.agent,
      configPath: plan.configPath,
      status,
      ...backupPath ? { backupPath } : {},
      dryRun,
      ...diff ? { diff } : {},
      ...error ? { error } : {}
    });
  }
  return { action: "uninstall", scope: opts.scope, dryRun, ok: allOk, results };
}
var AGENT_LABELS = {
  claude: "Claude Code",
  cursor: "Cursor",
  codex: "Codex CLI"
};
function statusLabel(status, dryRun, lang) {
  if (lang === "zh") {
    switch (status) {
      case "created":
        return dryRun ? "\u5C06\u521B\u5EFA\u914D\u7F6E" : "\u5DF2\u521B\u5EFA\u914D\u7F6E";
      case "updated":
        return dryRun ? "\u5C06\u66F4\u65B0\u914D\u7F6E" : "\u5DF2\u66F4\u65B0\u914D\u7F6E";
      case "removed":
        return dryRun ? "\u5C06\u79FB\u9664 lurecheck \u94A9\u5B50" : "\u5DF2\u79FB\u9664 lurecheck \u94A9\u5B50";
      case "unchanged":
        return "\u65E0\u53D8\u66F4";
      case "not-found":
        return "\u672A\u627E\u5230\u914D\u7F6E\u6587\u4EF6\uFF08\u65E0\u9700\u79FB\u9664\uFF09";
      case "error":
        return "\u5931\u8D25";
    }
  }
  switch (status) {
    case "created":
      return dryRun ? "would create" : "created";
    case "updated":
      return dryRun ? "would update" : "updated";
    case "removed":
      return dryRun ? "would remove lurecheck hooks" : "removed lurecheck hooks";
    case "unchanged":
      return "unchanged";
    case "not-found":
      return "not configured (no file found)";
    case "error":
      return "failed";
  }
}
function formatSetupReport(report, lang) {
  const lines = [];
  const header = lang === "zh" ? `lurecheck ${report.action}\uFF08\u8303\u56F4\uFF1A${report.scope}${report.dryRun ? "\uFF0C\u9884\u89C8\u6A21\u5F0F" : ""}\uFF09` : `lurecheck ${report.action} (scope: ${report.scope}${report.dryRun ? ", dry-run" : ""})`;
  lines.push(header);
  for (const r of report.results) {
    const icon = r.status === "error" || r.verify && !r.verify.ok ? "\u2716" : "\u2713";
    lines.push(`${icon} ${AGENT_LABELS[r.agent]} (${r.agent}): ${statusLabel(r.status, r.dryRun, lang)}`);
    lines.push(`  path: ${r.configPath}`);
    if (r.backupPath) {
      lines.push(`  backup: ${r.backupPath}`);
    }
    if (r.error) {
      lines.push(`  error: ${r.error}`);
    }
    if (r.diff) {
      lines.push("  planned diff:");
      for (const d of r.diff.split("\n")) {
        lines.push(`    ${d}`);
      }
    }
    if (r.verify) {
      const vLabel = r.verify.ok ? lang === "zh" ? "\u901A\u8FC7" : "PASS" : lang === "zh" ? "\u5931\u8D25" : "FAIL";
      lines.push(`  verify: ${vLabel}`);
      for (const c of r.verify.checks) {
        lines.push(`    ${c.ok ? "\u2713" : "\u2716"} ${c.name}: ${c.detail}`);
      }
    }
  }
  return lines.join("\n");
}
export {
  DEFAULT_HOOK_COMMAND,
  SUPPORTED_AGENTS,
  SetupConfigError,
  atomicBackupFile,
  atomicWriteFile,
  buildHookCommand,
  formatSetupReport,
  isLurecheckHookCommand,
  resolveAgentConfigPath,
  runSetup,
  runUninstall,
  verifyAgentHook
};

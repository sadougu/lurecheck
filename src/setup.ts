import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Checker } from "./check.js";
import { ConfigSyntaxError, parseJsonConfig } from "./config-parse.js";
import { type Agent, type HookInput, runHookOnInput } from "./hook.js";
import { emptyScoreBreakdown } from "./score.js";
import type { CheckResult, Lang } from "./types.js";

export const SUPPORTED_AGENTS: readonly Agent[] = ["claude", "cursor", "codex"];
export type SetupScope = "user" | "project";
export type SetupTarget = Agent | "all";

export const DEFAULT_HOOK_COMMAND = "npx -y lurecheck";
const HOOK_TIMEOUT_SECONDS = 30;

export interface SetupOptions {
  agents: Agent[];
  scope: SetupScope;
  command?: string;
  dryRun?: boolean;
  verify?: boolean;
  cwd?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  lang?: Lang;
  now?: () => Date;
}

export interface UninstallOptions {
  agents: Agent[];
  scope: SetupScope;
  command?: string;
  dryRun?: boolean;
  cwd?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  lang?: Lang;
  now?: () => Date;
}

export interface VerifyCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface VerifyResult {
  ok: boolean;
  checks: VerifyCheck[];
}

export type AgentActionStatus = "created" | "updated" | "removed" | "unchanged" | "not-found" | "error";

export interface AgentActionResult {
  agent: Agent;
  configPath: string;
  status: AgentActionStatus;
  command?: string;
  backupPath?: string;
  dryRun: boolean;
  diff?: string;
  error?: string;
  verify?: VerifyResult;
}

export interface SetupReport {
  action: "setup" | "uninstall";
  scope: SetupScope;
  dryRun: boolean;
  ok: boolean;
  results: AgentActionResult[];
}

export class SetupConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SetupConfigError";
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** Resolves the target hook config path for a supported agent and scope. */
export function resolveAgentConfigPath(
  agent: Agent,
  scope: SetupScope,
  opts: { cwd?: string; homeDir?: string; env?: NodeJS.ProcessEnv } = {},
): string {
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

/** Builds the hook command string for an agent from an optional base command override. */
export function buildHookCommand(agent: Agent, baseCommand?: string): string {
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

/**
 * Returns true if a hook command string is managed by `lurecheck`.
 * Recognizes standard `lurecheck ... hook` invocations, `hook --agent claude|codex|cursor`,
 * and any exact expected command supplied via `--command`.
 */
export function isLurecheckHookCommand(command: string, expectedCommand?: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  if (expectedCommand && trimmed === expectedCommand.trim()) return true;
  if (/\blurecheck(?:\.[cm]?js|\.exe|\.cmd)?\b[^\r\n]*\bhook\b/i.test(trimmed)) return true;
  if (/\bhook\s+--agent(?:=|\s+)(?:claude|codex|cursor)\b/i.test(trimmed)) return true;
  return false;
}

function isLurecheckHookEntry(entry: unknown, expectedCommand?: string): boolean {
  if (!isPlainObject(entry)) return false;
  return typeof entry.command === "string" && isLurecheckHookCommand(entry.command, expectedCommand);
}

// ---- Atomic filesystem helpers ---------------------------------------------

function formatBackupTimestamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
}

function nextBackupPath(filePath: string, now: Date): string {
  const base = `${filePath}.lurecheck.bak`;
  if (!existsSync(base)) return base;
  const stamp = formatBackupTimestamp(now);
  const dated = `${filePath}.lurecheck-${stamp}.bak`;
  if (!existsSync(dated)) return dated;
  for (let i = 1; i < 1000; i++) {
    const candidate = `${filePath}.lurecheck-${stamp}-${i}.bak`;
    if (!existsSync(candidate)) return candidate;
  }
  return `${filePath}.lurecheck-${stamp}-${randomBytes(4).toString("hex")}.bak`;
}

/** Writes `content` to `filePath` atomically using a sibling temp file and rename. */
export function atomicWriteFile(filePath: string, content: string | Buffer, mode?: number): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.${basename(filePath)}.lurecheck-${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
  try {
    writeFileSync(tmpPath, content, mode !== undefined ? { mode } : undefined);
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      /* ignore cleanup error */
    }
    throw err;
  }
}

/** Creates an atomic backup copy of `filePath` in the same directory and returns the backup path. */
export function atomicBackupFile(filePath: string, now: Date = new Date()): string {
  const st = statSync(filePath);
  const original = readFileSync(filePath);
  const backupPath = nextBackupPath(filePath, now);
  atomicWriteFile(backupPath, original, st.mode);
  return backupPath;
}

// ---- Config parsing & validation -------------------------------------------

function parseExistingJsonObject(
  filePath: string,
  raw: string,
  action: "setup" | "uninstall",
): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = parseJsonConfig(raw);
  } catch (err) {
    const detail = err instanceof ConfigSyntaxError ? err.message : "invalid JSON syntax";
    throw new SetupConfigError(
      `Malformed config at ${filePath} (${detail}). Fix the JSON syntax (or move the file aside) and re-run \`lurecheck ${action}\`.`,
    );
  }
  if (!isPlainObject(parsed)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} (expected a JSON object at the top level). Fix the config file and re-run \`lurecheck ${action}\`.`,
    );
  }
  return parsed;
}

function serializeConfig(obj: Record<string, unknown>): string {
  return `${JSON.stringify(obj, null, 2)}\n`;
}

// ---- Agent-specific merge & remove logic -----------------------------------

const PRE_TOOL_USE_MATCHERS: Record<"claude" | "codex", readonly string[]> = {
  claude: ["Bash", "WebFetch"],
  codex: ["Bash"],
};

function mergePreToolUseConfig(
  root: Record<string, unknown>,
  agent: "claude" | "codex",
  command: string,
  filePath: string,
): Record<string, unknown> {
  const next: Record<string, unknown> = structuredClone(root);

  if (next.hooks !== undefined && !isPlainObject(next.hooks)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks" must be a JSON object). Fix the config file and re-run \`lurecheck setup\`.`,
    );
  }
  const hooks = isPlainObject(next.hooks) ? next.hooks : {};
  next.hooks = hooks;

  if (hooks.PreToolUse !== undefined && !Array.isArray(hooks.PreToolUse)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks.PreToolUse" must be an array). Fix the config file and re-run \`lurecheck setup\`.`,
    );
  }
  const preToolUse: unknown[] = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];

  const requiredMatchers = PRE_TOOL_USE_MATCHERS[agent];
  const updatedGroups: unknown[] = [];
  const handledMatchers = new Set<string>();

  for (const group of preToolUse) {
    if (!isPlainObject(group) || !Array.isArray(group.hooks)) {
      updatedGroups.push(group);
      continue;
    }

    const matcher = typeof group.matcher === "string" ? group.matcher : "";
    const isRequiredMatcher = requiredMatchers.includes(matcher);
    let keptOneInGroup = false;
    let removedAny = false;
    const newHooks: unknown[] = [];

    for (const item of group.hooks) {
      if (isLurecheckHookEntry(item, command)) {
        if (isRequiredMatcher && !handledMatchers.has(matcher) && !keptOneInGroup) {
          handledMatchers.add(matcher);
          keptOneInGroup = true;
          newHooks.push({
            ...item,
            type: "command",
            command,
            timeout: typeof item.timeout === "number" ? item.timeout : HOOK_TIMEOUT_SECONDS,
          });
        } else {
          removedAny = true;
        }
      } else {
        newHooks.push(item);
      }
    }

    if (newHooks.length === 0 && removedAny) {
      // Drop group that only held duplicate/stale lurecheck hooks.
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
            timeout: HOOK_TIMEOUT_SECONDS,
          },
        ],
      });
    }
  }

  hooks.PreToolUse = updatedGroups;
  return next;
}

function removePreToolUseConfig(
  root: Record<string, unknown>,
  filePath: string,
  expectedCommand?: string,
): { next: Record<string, unknown>; removed: boolean } {
  const next: Record<string, unknown> = structuredClone(root);
  if (next.hooks === undefined) return { next, removed: false };
  if (!isPlainObject(next.hooks)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks" must be a JSON object). Fix the config file and re-run \`lurecheck uninstall\`.`,
    );
  }
  const hooks = next.hooks;
  if (hooks.PreToolUse === undefined) return { next, removed: false };
  if (!Array.isArray(hooks.PreToolUse)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks.PreToolUse" must be an array). Fix the config file and re-run \`lurecheck uninstall\`.`,
    );
  }

  let removed = false;
  const remainingGroups: unknown[] = [];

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

function mergeCursorConfig(root: Record<string, unknown>, command: string, filePath: string): Record<string, unknown> {
  const next: Record<string, unknown> = structuredClone(root);

  if (next.version === undefined) {
    next.version = 1;
  }
  if (next.hooks !== undefined && !isPlainObject(next.hooks)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks" must be a JSON object). Fix the config file and re-run \`lurecheck setup\`.`,
    );
  }
  const hooks = isPlainObject(next.hooks) ? next.hooks : {};
  next.hooks = hooks;

  if (hooks.beforeShellExecution !== undefined && !Array.isArray(hooks.beforeShellExecution)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks.beforeShellExecution" must be an array). Fix the config file and re-run \`lurecheck setup\`.`,
    );
  }
  const entries: unknown[] = Array.isArray(hooks.beforeShellExecution) ? hooks.beforeShellExecution : [];

  let found = false;
  const updated: unknown[] = [];
  for (const item of entries) {
    if (isLurecheckHookEntry(item, command)) {
      if (!found) {
        found = true;
        updated.push({ ...(item as Record<string, unknown>), command });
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

function removeCursorConfig(
  root: Record<string, unknown>,
  filePath: string,
  expectedCommand?: string,
): { next: Record<string, unknown>; removed: boolean } {
  const next: Record<string, unknown> = structuredClone(root);
  if (next.hooks === undefined) return { next, removed: false };
  if (!isPlainObject(next.hooks)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks" must be a JSON object). Fix the config file and re-run \`lurecheck uninstall\`.`,
    );
  }
  const hooks = next.hooks;
  if (hooks.beforeShellExecution === undefined) return { next, removed: false };
  if (!Array.isArray(hooks.beforeShellExecution)) {
    throw new SetupConfigError(
      `Malformed config at ${filePath} ("hooks.beforeShellExecution" must be an array). Fix the config file and re-run \`lurecheck uninstall\`.`,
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

function hasConfiguredHook(root: Record<string, unknown>, agent: Agent, command: string): boolean {
  if (!isPlainObject(root.hooks)) return false;
  if (agent === "cursor") {
    const list = root.hooks.beforeShellExecution;
    return Array.isArray(list) && list.some((item) => isPlainObject(item) && item.command === command);
  }
  const list = root.hooks.PreToolUse;
  if (!Array.isArray(list)) return false;
  const required = PRE_TOOL_USE_MATCHERS[agent];
  return required.every((matcher) =>
    list.some(
      (group) =>
        isPlainObject(group) &&
        group.matcher === matcher &&
        Array.isArray(group.hooks) &&
        group.hooks.some((item) => isPlainObject(item) && item.command === command),
    ),
  );
}

// ---- Simple line diff for --dry-run ----------------------------------------

function computeSimpleDiff(before: string | null, after: string): string {
  const oldLines = before === null ? [] : before.replace(/\n$/, "").split("\n");
  const newLines = after.replace(/\n$/, "").split("\n");
  const lines: string[] = [];
  if (before === null) {
    for (const l of newLines) lines.push(`+ ${l}`);
    return lines.join("\n");
  }
  // LCS-based minimal line diff for small config files.
  const m = oldLines.length;
  const n = newLines.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        dp[i]![j] = dp[i + 1]![j + 1]! + 1;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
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
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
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

// ---- Offline synthetic hook verification -----------------------------------

function createSyntheticVerifierChecker(): Checker {
  const stub = {
    async check(input: string | { raw: string }): Promise<CheckResult> {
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
            title: { en: "Synthetic verification lure", zh: "离线验证模拟诱饵" },
            detail: {
              en: "Offline synthetic fixture used by `lurecheck setup --verify`.",
              zh: "供 `lurecheck setup --verify` 使用的离线模拟样本。",
            },
          },
        ],
        trust: [],
        coverage: { complete: true, missing: [] },
        apiCalls: 0,
        checkedAt: "2026-01-01T00:00:00.000Z",
      };
    },
    dispose(): void {},
  };
  return stub as unknown as Checker;
}

function syntheticBenignInput(agent: Agent): HookInput {
  if (agent === "cursor") {
    return { hook_event_name: "beforeShellExecution", command: "echo lurecheck-verify" };
  }
  return { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "echo lurecheck-verify" } };
}

function syntheticMaliciousInput(agent: Agent): HookInput {
  const cmd = "git clone https://github.com/lurecheck-verify/synthetic-lure";
  if (agent === "cursor") {
    return { hook_event_name: "beforeShellExecution", command: cmd };
  }
  return { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: cmd } };
}

/** Runs fast, offline synthetic checks through `runHookOnInput` and validates the configured entry. */
export async function verifyAgentHook(
  agent: Agent,
  configPath: string,
  command: string,
  opts: { dryRun?: boolean; plannedConfig?: Record<string, unknown>; lang?: Lang } = {},
): Promise<VerifyResult> {
  const checks: VerifyCheck[] = [];
  const lang = opts.lang ?? "en";

  // 1. Validate config contains the expected hook entry.
  try {
    let configObj: Record<string, unknown>;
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
      detail: present ? `Hook entry registered (${command})` : `Expected hook command not found in ${configPath}`,
    });
  } catch (err) {
    checks.push({
      name: "config-entry",
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 2. Benign command check via runHookOnInput (no targets, zero network).
  try {
    const checker = createSyntheticVerifierChecker();
    const benign = await runHookOnInput(syntheticBenignInput(agent), { agent, checker, lang, plugin: false });
    let benignOk = false;
    if (agent === "cursor") {
      benignOk =
        benign.stdout !== null && (JSON.parse(benign.stdout) as { permission?: string }).permission === "allow";
    } else {
      benignOk = benign.stdout === null;
    }
    checks.push({
      name: "benign-command",
      ok: benignOk,
      detail: benignOk ? "Benign shell command allowed cleanly" : `Unexpected benign hook output: ${benign.stdout}`,
    });
  } catch (err) {
    checks.push({
      name: "benign-command",
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 3. Synthetic malicious command check via runHookOnInput with offline stub checker.
  try {
    const checker = createSyntheticVerifierChecker();
    const malicious = await runHookOnInput(syntheticMaliciousInput(agent), { agent, checker, lang, plugin: false });
    let denyOk = false;
    if (malicious.stdout) {
      const parsed = JSON.parse(malicious.stdout) as {
        permission?: string;
        hookSpecificOutput?: { permissionDecision?: string };
      };
      denyOk =
        agent === "cursor" ? parsed.permission === "deny" : parsed.hookSpecificOutput?.permissionDecision === "deny";
    }
    checks.push({
      name: "synthetic-block",
      ok: denyOk,
      detail: denyOk
        ? "Synthetic lure command denied as expected"
        : `Expected deny decision, got: ${malicious.stdout ?? "null"}`,
    });
  } catch (err) {
    checks.push({
      name: "synthetic-block",
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  return {
    ok: checks.every((c) => c.ok),
    checks,
  };
}

// ---- Orchestration: setup & uninstall --------------------------------------

interface PlannedSetup {
  agent: Agent;
  configPath: string;
  command: string;
  exists: boolean;
  beforeRaw: string | null;
  afterObj: Record<string, unknown>;
  afterRaw: string;
  changed: boolean;
}

export async function runSetup(opts: SetupOptions): Promise<SetupReport> {
  const dryRun = Boolean(opts.dryRun);
  const now = opts.now ? opts.now() : new Date();
  const plans: PlannedSetup[] = [];
  const errors: AgentActionResult[] = [];

  // Phase 1: Validate and plan all targets before touching disk.
  for (const agent of opts.agents) {
    const configPath = resolveAgentConfigPath(agent, opts.scope, opts);
    try {
      const command = buildHookCommand(agent, opts.command);
      const exists = existsSync(configPath);
      const beforeRaw = exists ? readFileSync(configPath, "utf8") : null;
      const beforeObj = beforeRaw !== null ? parseExistingJsonObject(configPath, beforeRaw, "setup") : {};
      const afterObj =
        agent === "cursor"
          ? mergeCursorConfig(beforeObj, command, configPath)
          : mergePreToolUseConfig(beforeObj, agent, command, configPath);
      const afterRaw = serializeConfig(afterObj);
      const changed = beforeRaw === null || JSON.stringify(beforeObj) !== JSON.stringify(afterObj);
      plans.push({ agent, configPath, command, exists, beforeRaw, afterObj, afterRaw, changed });
    } catch (err) {
      errors.push({
        agent,
        configPath,
        status: "error",
        dryRun,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Abort before writing anything if any target config failed validation.
  if (errors.length > 0) {
    const errorMap = new Map(errors.map((e) => [e.agent, e]));
    const planMap = new Map(plans.map((p) => [p.agent, p]));
    const results: AgentActionResult[] = opts.agents.map((agent) => {
      const err = errorMap.get(agent);
      if (err) return err;
      const plan = planMap.get(agent)!;
      return {
        agent,
        configPath: plan.configPath,
        status: "unchanged",
        command: plan.command,
        dryRun,
      };
    });
    return { action: "setup", scope: opts.scope, dryRun, ok: false, results };
  }

  // Phase 2: Apply writes (unless dry-run) and optional offline verification.
  const results: AgentActionResult[] = [];
  let allOk = true;

  for (const plan of plans) {
    let backupPath: string | undefined;
    let status: AgentActionStatus = !plan.changed ? "unchanged" : plan.exists ? "updated" : "created";
    let error: string | undefined;

    if (!dryRun && plan.changed) {
      try {
        let mode: number | undefined;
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

    const diff = dryRun && plan.changed ? computeSimpleDiff(plan.beforeRaw, plan.afterRaw) : undefined;
    let verify: VerifyResult | undefined;
    if (opts.verify && status !== "error") {
      verify = await verifyAgentHook(plan.agent, plan.configPath, plan.command, {
        dryRun,
        plannedConfig: plan.afterObj,
        lang: opts.lang,
      });
      if (!verify.ok) allOk = false;
    }

    results.push({
      agent: plan.agent,
      configPath: plan.configPath,
      status,
      command: plan.command,
      ...(backupPath ? { backupPath } : {}),
      dryRun,
      ...(diff ? { diff } : {}),
      ...(error ? { error } : {}),
      ...(verify ? { verify } : {}),
    });
  }

  return { action: "setup", scope: opts.scope, dryRun, ok: allOk, results };
}

interface PlannedUninstall {
  agent: Agent;
  configPath: string;
  exists: boolean;
  beforeRaw: string | null;
  afterRaw: string | null;
  removed: boolean;
}

export async function runUninstall(opts: UninstallOptions): Promise<SetupReport> {
  const dryRun = Boolean(opts.dryRun);
  const now = opts.now ? opts.now() : new Date();
  const plans: PlannedUninstall[] = [];
  const errors: AgentActionResult[] = [];

  for (const agent of opts.agents) {
    const configPath = resolveAgentConfigPath(agent, opts.scope, opts);
    try {
      const expectedCommand = opts.command ? buildHookCommand(agent, opts.command) : undefined;
      if (!existsSync(configPath)) {
        plans.push({ agent, configPath, exists: false, beforeRaw: null, afterRaw: null, removed: false });
        continue;
      }
      const beforeRaw = readFileSync(configPath, "utf8");
      const beforeObj = parseExistingJsonObject(configPath, beforeRaw, "uninstall");
      const { next, removed } =
        agent === "cursor"
          ? removeCursorConfig(beforeObj, configPath, expectedCommand)
          : removePreToolUseConfig(beforeObj, configPath, expectedCommand);
      const afterRaw = removed ? serializeConfig(next) : beforeRaw;
      plans.push({ agent, configPath, exists: true, beforeRaw, afterRaw, removed });
    } catch (err) {
      errors.push({
        agent,
        configPath,
        status: "error",
        dryRun,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (errors.length > 0) {
    const errorMap = new Map(errors.map((e) => [e.agent, e]));
    const planMap = new Map(plans.map((p) => [p.agent, p]));
    const results: AgentActionResult[] = opts.agents.map((agent) => {
      const err = errorMap.get(agent);
      if (err) return err;
      const plan = planMap.get(agent)!;
      return {
        agent,
        configPath: plan.configPath,
        status: plan.exists ? "unchanged" : "not-found",
        dryRun,
      };
    });
    return { action: "uninstall", scope: opts.scope, dryRun, ok: false, results };
  }

  const results: AgentActionResult[] = [];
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

    let backupPath: string | undefined;
    let status: AgentActionStatus = "removed";
    let error: string | undefined;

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

    const diff = dryRun && plan.afterRaw !== null ? computeSimpleDiff(plan.beforeRaw, plan.afterRaw) : undefined;
    results.push({
      agent: plan.agent,
      configPath: plan.configPath,
      status,
      ...(backupPath ? { backupPath } : {}),
      dryRun,
      ...(diff ? { diff } : {}),
      ...(error ? { error } : {}),
    });
  }

  return { action: "uninstall", scope: opts.scope, dryRun, ok: allOk, results };
}

// ---- Human-readable report formatting --------------------------------------

const AGENT_LABELS: Record<Agent, string> = {
  claude: "Claude Code",
  cursor: "Cursor",
  codex: "Codex CLI",
};

function statusLabel(status: AgentActionStatus, dryRun: boolean, lang: Lang): string {
  if (lang === "zh") {
    switch (status) {
      case "created":
        return dryRun ? "将创建配置" : "已创建配置";
      case "updated":
        return dryRun ? "将更新配置" : "已更新配置";
      case "removed":
        return dryRun ? "将移除 lurecheck 钩子" : "已移除 lurecheck 钩子";
      case "unchanged":
        return "无变更";
      case "not-found":
        return "未找到配置文件（无需移除）";
      case "error":
        return "失败";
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

export function formatSetupReport(report: SetupReport, lang: Lang): string {
  const lines: string[] = [];
  const header =
    lang === "zh"
      ? `lurecheck ${report.action}（范围：${report.scope}${report.dryRun ? "，预览模式" : ""}）`
      : `lurecheck ${report.action} (scope: ${report.scope}${report.dryRun ? ", dry-run" : ""})`;
  lines.push(header);

  for (const r of report.results) {
    const icon = r.status === "error" || (r.verify && !r.verify.ok) ? "✖" : "✓";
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
      const vLabel = r.verify.ok ? (lang === "zh" ? "通过" : "PASS") : lang === "zh" ? "失败" : "FAIL";
      lines.push(`  verify: ${vLabel}`);
      for (const c of r.verify.checks) {
        lines.push(`    ${c.ok ? "✓" : "✖"} ${c.name}: ${c.detail}`);
      }
    }
  }

  return lines.join("\n");
}

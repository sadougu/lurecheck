export type Agent = "claude" | "codex" | "cursor" | "copilot" | "gemini";

export const VALID_AGENTS: readonly Agent[] = ["claude", "codex", "cursor", "copilot", "gemini"];

export function isValidAgent(value: string): value is Agent {
  return (VALID_AGENTS as readonly string[]).includes(value);
}

export interface HookInput {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: { command?: string | string[]; url?: string; [k: string]: unknown };
  /** GitHub Copilot CLI camelCase preToolUse fields */
  toolName?: string;
  toolArgs?: string | { command?: string | string[]; url?: string; [k: string]: unknown };
  /** Cursor beforeShellExecution */
  command?: string;
  /** Working directory supplied by agent hooks (used for SessionStart scans). */
  cwd?: string;
  [k: string]: unknown;
}

export interface HookOutput {
  /** What to print on stdout (nothing when null). */
  stdout: string | null;
  /** Optional warning to print on stderr (nothing when null). */
  stderr: string | null;
}

export interface GateDecisionContext {
  action: "deny" | "ask";
  reason: string;
  /** Only ever sent through user-facing fields that are not visible to the model. */
  userHint: string | null;
  isKnownMalicious: boolean;
  isHeuristicHigh: boolean;
  isReview: boolean;
  isTruncated: boolean;
}

export interface HookAdapter {
  readonly name: Agent;
  matchesPayload(input: HookInput): boolean;
  matchesEnv?(env: NodeJS.ProcessEnv): boolean;
  extractCommand(input: HookInput): string | string[] | null;
  extractFetchUrl(input: HookInput): string | null;
  isSessionStart(input: HookInput): boolean;
  formatAllow(): HookOutput;
  formatGate(ctx: GateDecisionContext): HookOutput;
  formatTruncated(reason: string): HookOutput;
  formatContext(ctx: string | null): HookOutput;
  formatIncomplete(notice: string): HookOutput;
  formatSessionStart(warning: string | null): HookOutput;
}

const FETCH_TOOL_RE = /^(WebFetch|web_fetch|fetch)$/i;
const CURSOR_ALLOW_JSON = JSON.stringify({ permission: "allow" });
const COPILOT_ALLOW_JSON = JSON.stringify({ permissionDecision: "allow" });
const GEMINI_ALLOW_JSON = JSON.stringify({ decision: "allow" });

function normalizeCommandValue(value: unknown): string | string[] | null {
  if (Array.isArray(value)) return value.filter((x): x is string => typeof x === "string");
  return typeof value === "string" ? value : null;
}

function isTruthyEnvFlag(value: string | undefined): boolean {
  const trimmed = value?.trim().toLowerCase();
  return Boolean(trimmed && trimmed !== "0" && trimmed !== "false");
}

function parseCopilotArgs(raw: HookInput["toolArgs"]): Record<string, unknown> | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return null;
}

function extractStandardCommand(input: HookInput): string | string[] | null {
  return normalizeCommandValue(input.tool_input?.command ?? input.command);
}

function extractStandardFetchUrl(input: HookInput): string | null {
  const tool = input.tool_name ?? "";
  if (FETCH_TOOL_RE.test(tool) && typeof input.tool_input?.url === "string") {
    return input.tool_input.url;
  }
  return null;
}

function isStandardSessionStart(input: HookInput): boolean {
  return input.hook_event_name === "SessionStart" || input.hook_event_name === "sessionStart";
}

export const claudeAdapter: HookAdapter = {
  name: "claude",
  matchesPayload: () => false,
  extractCommand: extractStandardCommand,
  extractFetchUrl: extractStandardFetchUrl,
  isSessionStart: isStandardSessionStart,
  formatAllow: () => ({ stdout: null, stderr: null }),
  formatGate: ({ action, reason, userHint }) => ({
    // `permissionDecisionReason` goes to Claude; `systemMessage` is shown to the user only.
    stdout: JSON.stringify({
      ...(userHint ? { systemMessage: userHint } : {}),
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: action,
        permissionDecisionReason: reason,
      },
    }),
    stderr: null,
  }),
  formatTruncated: (reason) => ({
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: reason,
      },
    }),
    stderr: null,
  }),
  formatContext: (ctx) => ({
    stdout: ctx
      ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: ctx } })
      : null,
    stderr: null,
  }),
  formatIncomplete: (notice) => ({
    stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: notice } }),
    stderr: null,
  }),
  formatSessionStart: (warning) => ({
    stdout: warning
      ? JSON.stringify({
          systemMessage: warning,
          hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: warning },
        })
      : null,
    stderr: null,
  }),
};

export const codexAdapter: HookAdapter = {
  name: "codex",
  matchesPayload: () => false,
  extractCommand: extractStandardCommand,
  extractFetchUrl: extractStandardFetchUrl,
  isSessionStart: isStandardSessionStart,
  formatAllow: () => ({ stdout: null, stderr: null }),
  formatGate: ({ reason, isKnownMalicious, isHeuristicHigh, isTruncated }) => ({
    // Codex hooks only support deny; a review result is left to Codex's own approval flow
    // unless targets were truncated and remain unchecked.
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
  }),
  formatTruncated: (reason) => ({
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    }),
    stderr: null,
  }),
  formatContext: () => ({ stdout: null, stderr: null }),
  // Codex PreToolUse stdout is deny-only; emit the fail-open warning on stderr instead.
  formatIncomplete: (notice) => ({ stdout: null, stderr: notice }),
  formatSessionStart: (warning) => ({ stdout: null, stderr: warning }),
};

export const cursorAdapter: HookAdapter = {
  name: "cursor",
  matchesPayload: (input) => input.hook_event_name === "beforeShellExecution",
  extractCommand: extractStandardCommand,
  extractFetchUrl: extractStandardFetchUrl,
  isSessionStart: isStandardSessionStart,
  formatAllow: () => ({ stdout: CURSOR_ALLOW_JSON, stderr: null }),
  formatGate: ({ action, reason, userHint }) => {
    // Cursor reads the snake_case names only; anything else is dropped without a warning.
    const userMessage = userHint ? `${reason}\n${userHint}` : reason;
    return {
      stdout: JSON.stringify({ permission: action, user_message: userMessage, agent_message: reason }),
      stderr: null,
    };
  },
  formatTruncated: (reason) => ({
    stdout: JSON.stringify({ permission: "ask", user_message: reason, agent_message: reason }),
    stderr: null,
  }),
  formatContext: () => ({ stdout: null, stderr: null }),
  formatIncomplete: (notice) => ({
    stdout: JSON.stringify({ permission: "allow", user_message: notice, agent_message: notice }),
    stderr: null,
  }),
  formatSessionStart: (warning) => ({ stdout: null, stderr: warning }),
};

export const copilotAdapter: HookAdapter = {
  name: "copilot",
  matchesPayload: (input) =>
    input.hook_event_name === "preToolUse" ||
    input.hook_event_name === "sessionStart" ||
    typeof input.toolName === "string" ||
    input.toolArgs !== undefined,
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
    stderr: null,
  }),
  formatTruncated: (reason) => ({
    stdout: JSON.stringify({ permissionDecision: "ask", permissionDecisionReason: reason }),
    stderr: null,
  }),
  formatContext: (ctx) => ({
    stdout: ctx ? JSON.stringify({ permissionDecision: "allow", permissionDecisionReason: ctx }) : COPILOT_ALLOW_JSON,
    stderr: null,
  }),
  formatIncomplete: (notice) => ({
    stdout: JSON.stringify({ permissionDecision: "allow", permissionDecisionReason: notice }),
    stderr: null,
  }),
  formatSessionStart: (warning) => ({
    stdout: warning ? JSON.stringify({ systemMessage: warning }) : null,
    stderr: null,
  }),
};

export const geminiAdapter: HookAdapter = {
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
      reason,
    }),
    stderr: null,
  }),
  formatTruncated: (reason) => ({
    stdout: JSON.stringify({ decision: "deny", reason }),
    stderr: null,
  }),
  formatContext: (ctx) => ({
    stdout: ctx ? JSON.stringify({ decision: "allow", reason: ctx }) : GEMINI_ALLOW_JSON,
    stderr: null,
  }),
  formatIncomplete: (notice) => ({
    stdout: JSON.stringify({ decision: "allow", reason: notice }),
    stderr: null,
  }),
  formatSessionStart: (warning) => ({
    stdout: warning
      ? JSON.stringify({
          systemMessage: warning,
          hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: warning },
        })
      : null,
    stderr: null,
  }),
};

export const HOOK_ADAPTERS: Readonly<Record<Agent, HookAdapter>> = {
  claude: claudeAdapter,
  codex: codexAdapter,
  cursor: cursorAdapter,
  copilot: copilotAdapter,
  gemini: geminiAdapter,
};

const PAYLOAD_DETECT_ORDER: readonly HookAdapter[] = [cursorAdapter, geminiAdapter, copilotAdapter];
const ENV_DETECT_ORDER: readonly HookAdapter[] = [copilotAdapter, geminiAdapter];

export function getHookAdapter(agent: Agent): HookAdapter {
  return HOOK_ADAPTERS[agent];
}

export function detectHookAgentFromEnv(env: NodeJS.ProcessEnv = process.env): Agent | undefined {
  for (const adapter of ENV_DETECT_ORDER) {
    if (adapter.matchesEnv?.(env)) return adapter.name;
  }
  return undefined;
}

export function detectHookAgent(input: HookInput, env: NodeJS.ProcessEnv = process.env): Agent {
  for (const adapter of PAYLOAD_DETECT_ORDER) {
    if (adapter.matchesPayload(input)) return adapter.name;
  }
  return detectHookAgentFromEnv(env) ?? "claude";
}

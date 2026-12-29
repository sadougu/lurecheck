import {
  accessSync,
  existsSync,
  constants as fsConstants,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { ConfigSyntaxError, parseJsonConfig, parseTomlConfig } from "./config-parse.js";
import type { Lang } from "./types.js";

export type SetupAgent = "cursor" | "codex";
export type SetupTarget = SetupAgent | "all";
export type SetupScope = "user" | "project";

export const VALID_SETUP_TARGETS: readonly SetupTarget[] = ["cursor", "codex", "all"];
export const VALID_SETUP_SCOPES: readonly SetupScope[] = ["user", "project"];

export class SetupConfigError extends Error {
  constructor(
    readonly filePath: string,
    message: string,
  ) {
    super(`${filePath}: ${message}`);
    this.name = "SetupConfigError";
  }
}

export interface DirectCommandInfo {
  /** Shell command prefix to invoke lurecheck hook (without `hook --agent <agent>`). */
  hookCommandFor(agent: SetupAgent): string;
  /** Structured executable + args for MCP server configs. */
  mcpCommand: string;
  mcpArgs: string[];
  /** Strategy used to resolve the local binary. */
  strategy: "path-binary" | "node-script";
  /** Resolved path on disk (for diagnostics and ephemeral cache checks). */
  resolvedPath: string;
  /** True when the resolved binary or script sits inside an ephemeral npx/dlx cache. */
  isEphemeralNpx: boolean;
}

export interface AgentConfigPaths {
  hooksPath: string;
  mcpPath: string;
}

export interface SetupFileChange {
  agent: SetupAgent;
  kind: "hooks" | "mcp";
  path: string;
  action: "create" | "update" | "remove" | "unchanged";
  content?: string;
}

export interface SetupWarning {
  code: "ephemeral-npx-path";
  en: string;
  zh: string;
}

export interface SetupNextStep {
  agent: SetupAgent;
  en: string;
  zh: string;
}

export interface SetupReport {
  target: SetupTarget;
  scope: SetupScope;
  mcp: boolean;
  dryRun: boolean;
  uninstall: boolean;
  command: {
    strategy: DirectCommandInfo["strategy"];
    resolvedPath: string;
    isEphemeralNpx: boolean;
    cursorHook?: string;
    codexHook?: string;
    mcpCommand?: string;
    mcpArgs?: string[];
  };
  changes: SetupFileChange[];
  warnings: SetupWarning[];
  nextSteps: SetupNextStep[];
}

export interface SetupOptions {
  target: SetupTarget;
  scope?: SetupScope;
  mcp?: boolean;
  dryRun?: boolean;
  uninstall?: boolean;
  cwd?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Override resolved CLI script path (mainly for testing). */
  cliPath?: string;
  /** Override PATH lookup (mainly for testing). */
  pathBinary?: string | null;
}

export function resolveCodexHome(homeDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.CODEX_HOME?.trim();
  return raw ? resolve(raw) : join(homeDir, ".codex");
}

export function getAgentConfigPaths(
  agent: SetupAgent,
  scope: SetupScope,
  opts: { cwd?: string; homeDir?: string; env?: NodeJS.ProcessEnv } = {},
): AgentConfigPaths {
  const cwd = opts.cwd ?? process.cwd();
  const home = opts.homeDir ?? homedir();
  const env = opts.env ?? process.env;
  if (agent === "cursor") {
    const base = scope === "project" ? join(cwd, ".cursor") : join(home, ".cursor");
    return { hooksPath: join(base, "hooks.json"), mcpPath: join(base, "mcp.json") };
  }
  const base = scope === "project" ? join(cwd, ".codex") : resolveCodexHome(home, env);
  return { hooksPath: join(base, "hooks.json"), mcpPath: join(base, "config.toml") };
}

const EPHEMERAL_NPX_RE = /(?:^|[\\/])(?:_npx|pnpm[\\/]dlx|yarn[\\/]dlx|bunx)(?:[\\/]|$)/i;

/** Returns true if `p` points inside a temporary npx / dlx cache directory. */
export function isEphemeralNpxPath(p: string): boolean {
  return EPHEMERAL_NPX_RE.test(p);
}

function safeRealpath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function isExecutableFile(p: string, platform: NodeJS.Platform): boolean {
  try {
    const st = statSync(p);
    if (!st.isFile()) return false;
    if (platform === "win32") return true;
    accessSync(p, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Searches `PATH` for an executable binary matching `name`. */
export function findBinaryOnPath(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const pathEnv = env.PATH ?? env.Path ?? "";
  if (!pathEnv) return null;
  const dirs = pathEnv.split(delimiter).filter(Boolean);
  const candidates = platform === "win32" ? [`${name}.cmd`, `${name}.exe`, `${name}.bat`, name] : [name];
  for (const dir of dirs) {
    for (const candidate of candidates) {
      const full = join(dir, candidate);
      if (isExecutableFile(full, platform)) return full;
    }
  }
  return null;
}

function quoteCommandArg(arg: string): string {
  return `"${arg.replace(/["\\]/g, "\\$&")}"`;
}

/**
 * Resolves a direct local invocation for lurecheck hooks and MCP servers without `npx -y`.
 * Prefers a non-ephemeral `lurecheck` binary on `PATH`, falling back to `node "<dist/cli.mjs>"`.
 */
export function resolveDirectCommand(
  opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; cliPath?: string; pathBinary?: string | null } = {},
): DirectCommandInfo {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const pathBin = opts.pathBinary !== undefined ? opts.pathBinary : findBinaryOnPath("lurecheck", env, platform);

  if (pathBin) {
    const realBin = safeRealpath(pathBin);
    const ephemeral = isEphemeralNpxPath(pathBin) || isEphemeralNpxPath(realBin);
    if (!ephemeral) {
      return {
        hookCommandFor: (agent) => `lurecheck hook --agent ${agent}`,
        mcpCommand: "lurecheck",
        mcpArgs: ["mcp"],
        strategy: "path-binary",
        resolvedPath: realBin,
        isEphemeralNpx: false,
      };
    }
  }

  const rawCliPath = opts.cliPath ?? process.argv[1] ?? resolve("dist", "cli.mjs");
  const resolvedCli = safeRealpath(rawCliPath);
  const ephemeral = isEphemeralNpxPath(rawCliPath) || isEphemeralNpxPath(resolvedCli);
  const quoted = quoteCommandArg(resolvedCli);
  return {
    hookCommandFor: (agent) => `node ${quoted} hook --agent ${agent}`,
    mcpCommand: "node",
    mcpArgs: [resolvedCli, "mcp"],
    strategy: "node-script",
    resolvedPath: resolvedCli,
    isEphemeralNpx: ephemeral,
  };
}

/** Splits a shell command string into argv-like tokens, stripping leading KEY=VAL and `env` prefixes. */
export function tokenizeHookCommand(cmd: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!;
    if (quote) {
      if (c === "\\" && quote === '"' && i + 1 < cmd.length) {
        cur += cmd[++i]!;
      } else if (c === quote) {
        quote = null;
      } else {
        cur += c;
      }
    } else if (c === "'" || c === '"') {
      quote = c;
    } else if (/\s/.test(c)) {
      if (cur) {
        tokens.push(cur);
        cur = "";
      }
    } else if (c === "\\" && i + 1 < cmd.length) {
      cur += cmd[++i]!;
    } else {
      cur += c;
    }
  }
  if (cur) tokens.push(cur);

  // Strip leading `env` and `KEY=VALUE` assignments.
  let start = 0;
  while (start < tokens.length) {
    const t = tokens[start]!;
    if (t === "env" && start + 1 < tokens.length) {
      start++;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
      start++;
      continue;
    }
    break;
  }
  return tokens.slice(start);
}

function basenameLower(p: string): string {
  const base = p.split(/[\\/]/).pop() ?? p;
  return base.toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
}

/** Returns true if a hook command string invokes `lurecheck hook` (via direct binary, node script, or npx/dlx). */
export function isLurecheckHookCommand(cmd: string): boolean {
  const tokens = tokenizeHookCommand(cmd);
  if (tokens.length < 2) return false;
  const bin = basenameLower(tokens[0]!);
  if (bin === "lurecheck") {
    return tokens.includes("hook");
  }
  if (bin === "node" || bin === "nodejs") {
    const script = tokens[1] ?? "";
    const scriptNorm = script.replace(/\\/g, "/").toLowerCase();
    const isLurecheckScript =
      scriptNorm.includes("lurecheck") || scriptNorm.endsWith("/cli.mjs") || scriptNorm === "cli.mjs";
    return isLurecheckScript && tokens.slice(2).includes("hook");
  }
  if (bin === "npx" || bin === "bunx" || ((bin === "pnpm" || bin === "yarn") && tokens[1] === "dlx")) {
    const hookIdx = tokens.indexOf("hook");
    if (hookIdx === -1) return false;
    return tokens.slice(1, hookIdx).some((t) => /^lurecheck(?:@.+)?$/i.test(t));
  }
  return false;
}

// ---- JSON helpers ----------------------------------------------------------

function parseJsonObject(content: string | null, filePath: string): Record<string, unknown> {
  if (content === null || !content.trim()) return {};
  let parsed: unknown;
  try {
    parsed = parseJsonConfig(content);
  } catch (err) {
    if (err instanceof ConfigSyntaxError) throw new SetupConfigError(filePath, err.message);
    throw new SetupConfigError(filePath, "invalid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SetupConfigError(filePath, "expected a JSON object at top level");
  }
  return parsed as Record<string, unknown>;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function isCursorLurecheckEntry(entry: unknown): boolean {
  return isPlainObject(entry) && typeof entry.command === "string" && isLurecheckHookCommand(entry.command);
}

export function mergeCursorHooksJson(
  existingContent: string | null,
  command: string,
  filePath = "hooks.json",
): { content: string; changed: boolean; existed: boolean } {
  const existed = existingContent !== null;
  const root = parseJsonObject(existingContent, filePath);
  if (root.version === undefined) root.version = 1;
  const hooks = isPlainObject(root.hooks) ? { ...root.hooks } : {};
  const list = Array.isArray(hooks.beforeShellExecution) ? [...hooks.beforeShellExecution] : [];

  const desired = { command, timeout: 30 };
  const nextList: unknown[] = [];
  let replaced = false;
  for (const item of list) {
    if (isCursorLurecheckEntry(item)) {
      if (!replaced) {
        const existingObj = item as Record<string, unknown>;
        nextList.push({ ...existingObj, command, timeout: existingObj.timeout ?? 30 });
        replaced = true;
      }
      // Drop duplicate lurecheck entries.
      continue;
    }
    nextList.push(item);
  }
  if (!replaced) nextList.push(desired);

  hooks.beforeShellExecution = nextList;
  root.hooks = hooks;
  const nextContent = `${JSON.stringify(root, null, 2)}\n`;
  const changed = !existed || nextContent !== existingContent;
  return { content: nextContent, changed, existed };
}

export function removeCursorHooksJson(
  existingContent: string | null,
  filePath = "hooks.json",
): { content: string | null; changed: boolean } {
  if (existingContent === null) return { content: null, changed: false };
  const root = parseJsonObject(existingContent, filePath);
  if (!isPlainObject(root.hooks) || !Array.isArray(root.hooks.beforeShellExecution)) {
    return { content: existingContent, changed: false };
  }
  const orig = root.hooks.beforeShellExecution;
  const filtered = orig.filter((item) => !isCursorLurecheckEntry(item));
  if (filtered.length === orig.length) return { content: existingContent, changed: false };
  root.hooks = { ...root.hooks, beforeShellExecution: filtered };
  return { content: `${JSON.stringify(root, null, 2)}\n`, changed: true };
}

function isCodexLurecheckSubHook(entry: unknown): boolean {
  return isPlainObject(entry) && typeof entry.command === "string" && isLurecheckHookCommand(entry.command);
}

export function mergeCodexHooksJson(
  existingContent: string | null,
  command: string,
  filePath = "hooks.json",
): { content: string; changed: boolean; existed: boolean } {
  const existed = existingContent !== null;
  const root = parseJsonObject(existingContent, filePath);
  const hooks = isPlainObject(root.hooks) ? { ...root.hooks } : {};
  const preToolUse = Array.isArray(hooks.PreToolUse) ? [...hooks.PreToolUse] : [];

  const desiredSubHook = { type: "command", command, timeout: 30 };
  const nextPreToolUse: unknown[] = [];
  let replaced = false;

  for (const matcherEntry of preToolUse) {
    if (!isPlainObject(matcherEntry) || !Array.isArray(matcherEntry.hooks)) {
      nextPreToolUse.push(matcherEntry);
      continue;
    }
    const subHooks: unknown[] = [];
    let hadLurecheck = false;
    for (const sub of matcherEntry.hooks) {
      if (isCodexLurecheckSubHook(sub)) {
        hadLurecheck = true;
        if (!replaced && matcherEntry.matcher === "Bash") {
          const existingSub = sub as Record<string, unknown>;
          subHooks.push({
            ...existingSub,
            type: "command",
            command,
            timeout: existingSub.timeout ?? 30,
          });
          replaced = true;
        }
        continue;
      }
      subHooks.push(sub);
    }
    if (hadLurecheck && subHooks.length === 0) {
      // Remove duplicate matcher block that only held a duplicate lurecheck hook.
      continue;
    }
    nextPreToolUse.push({ ...matcherEntry, hooks: subHooks });
  }

  if (!replaced) {
    nextPreToolUse.push({
      matcher: "Bash",
      hooks: [desiredSubHook],
    });
  }

  hooks.PreToolUse = nextPreToolUse;
  root.hooks = hooks;
  const nextContent = `${JSON.stringify(root, null, 2)}\n`;
  const changed = !existed || nextContent !== existingContent;
  return { content: nextContent, changed, existed };
}

export function removeCodexHooksJson(
  existingContent: string | null,
  filePath = "hooks.json",
): { content: string | null; changed: boolean } {
  if (existingContent === null) return { content: null, changed: false };
  const root = parseJsonObject(existingContent, filePath);
  if (!isPlainObject(root.hooks) || !Array.isArray(root.hooks.PreToolUse)) {
    return { content: existingContent, changed: false };
  }
  let removedAny = false;
  const nextPreToolUse: unknown[] = [];
  for (const matcherEntry of root.hooks.PreToolUse) {
    if (!isPlainObject(matcherEntry) || !Array.isArray(matcherEntry.hooks)) {
      nextPreToolUse.push(matcherEntry);
      continue;
    }
    const filtered = matcherEntry.hooks.filter((sub) => !isCodexLurecheckSubHook(sub));
    if (filtered.length !== matcherEntry.hooks.length) {
      removedAny = true;
      if (filtered.length === 0) continue; // Drop now-empty matcher block.
      nextPreToolUse.push({ ...matcherEntry, hooks: filtered });
    } else {
      nextPreToolUse.push(matcherEntry);
    }
  }
  if (!removedAny) return { content: existingContent, changed: false };
  root.hooks = { ...root.hooks, PreToolUse: nextPreToolUse };
  return { content: `${JSON.stringify(root, null, 2)}\n`, changed: true };
}

export function mergeCursorMcpJson(
  existingContent: string | null,
  spec: { command: string; args: string[] },
  filePath = "mcp.json",
): { content: string; changed: boolean; existed: boolean } {
  const existed = existingContent !== null;
  const root = parseJsonObject(existingContent, filePath);
  const servers = isPlainObject(root.mcpServers) ? { ...root.mcpServers } : {};
  const existingEntry = isPlainObject(servers.lurecheck) ? servers.lurecheck : {};
  servers.lurecheck = {
    ...existingEntry,
    command: spec.command,
    args: spec.args,
  };
  root.mcpServers = servers;
  const nextContent = `${JSON.stringify(root, null, 2)}\n`;
  const changed = !existed || nextContent !== existingContent;
  return { content: nextContent, changed, existed };
}

export function removeCursorMcpJson(
  existingContent: string | null,
  filePath = "mcp.json",
): { content: string | null; changed: boolean } {
  if (existingContent === null) return { content: null, changed: false };
  const root = parseJsonObject(existingContent, filePath);
  if (!isPlainObject(root.mcpServers) || !Object.hasOwn(root.mcpServers, "lurecheck")) {
    return { content: existingContent, changed: false };
  }
  const servers = { ...root.mcpServers };
  delete servers.lurecheck;
  root.mcpServers = servers;
  return { content: `${JSON.stringify(root, null, 2)}\n`, changed: true };
}

// ---- Surgical comment-preserving TOML helpers ------------------------------

const TOML_TABLE_HEADER_RE = /^\s*\[/;
const CODEX_LURECHECK_HEADER_RE = /^\s*\[\s*mcp_servers\.(?:lurecheck|"lurecheck"|'lurecheck')\s*\](?:\s*#.*)?$/;
const CODEX_LURECHECK_SUBTABLE_RE = /^\s*\[\s*mcp_servers\.(?:lurecheck|"lurecheck"|'lurecheck')\s*\..*\](?:\s*#.*)?$/;

function tomlString(s: string): string {
  return JSON.stringify(s);
}

function tomlStringArray(items: string[]): string {
  return `[${items.map(tomlString).join(", ")}]`;
}

function validateToml(content: string, filePath: string): void {
  try {
    parseTomlConfig(content);
  } catch (err) {
    if (err instanceof ConfigSyntaxError) throw new SetupConfigError(filePath, err.message);
    throw new SetupConfigError(filePath, "invalid TOML");
  }
}

export function mergeCodexMcpToml(
  existingContent: string | null,
  spec: { command: string; args: string[] },
  filePath = "config.toml",
): { content: string; changed: boolean; existed: boolean } {
  const existed = existingContent !== null;
  if (existingContent?.trim()) {
    validateToml(existingContent, filePath);
  }
  const eol = existingContent?.includes("\r\n") ? "\r\n" : "\n";
  const commandLine = `command = ${tomlString(spec.command)}`;
  const argsLine = `args = ${tomlStringArray(spec.args)}`;

  if (existingContent === null || !existingContent.trim()) {
    const content = `[mcp_servers.lurecheck]${eol}${commandLine}${eol}${argsLine}${eol}`;
    return { content, changed: true, existed };
  }

  const lines = existingContent.split(/\r?\n/);
  // Remove trailing empty element produced by final newline for cleaner manipulation.
  const hadTrailingNewline = lines.length > 0 && lines[lines.length - 1] === "";
  if (hadTrailingNewline) lines.pop();

  const headerIdx = lines.findIndex((line) => CODEX_LURECHECK_HEADER_RE.test(line));
  if (headerIdx !== -1) {
    let sectionEnd = lines.length;
    for (let i = headerIdx + 1; i < lines.length; i++) {
      if (TOML_TABLE_HEADER_RE.test(lines[i]!)) {
        sectionEnd = i;
        break;
      }
    }
    let commandIdx = -1;
    let argsIdx = -1;
    for (let i = headerIdx + 1; i < sectionEnd; i++) {
      const trimmed = lines[i]!.trim();
      if (/^command\s*=/.test(trimmed) && commandIdx === -1) commandIdx = i;
      if (/^args\s*=/.test(trimmed) && argsIdx === -1) argsIdx = i;
    }
    if (commandIdx !== -1) {
      lines[commandIdx] = commandLine;
    } else {
      lines.splice(headerIdx + 1, 0, commandLine);
      sectionEnd++;
      if (argsIdx !== -1) argsIdx++;
    }
    if (argsIdx !== -1) {
      lines[argsIdx] = argsLine;
    } else {
      const insertAt = commandIdx !== -1 ? commandIdx + 1 : headerIdx + 2;
      lines.splice(insertAt, 0, argsLine);
    }
    const nextContent = `${lines.join(eol)}${eol}`;
    validateToml(nextContent, filePath);
    return { content: nextContent, changed: nextContent !== existingContent, existed };
  }

  // Append new section preserving all existing content and comments.
  if (lines.length > 0 && lines[lines.length - 1]!.trim() !== "") {
    lines.push("");
  }
  lines.push("[mcp_servers.lurecheck]", commandLine, argsLine);
  const nextContent = `${lines.join(eol)}${eol}`;
  validateToml(nextContent, filePath);
  return { content: nextContent, changed: nextContent !== existingContent, existed };
}

export function removeCodexMcpToml(
  existingContent: string | null,
  filePath = "config.toml",
): { content: string | null; changed: boolean } {
  if (existingContent === null) return { content: null, changed: false };
  if (existingContent.trim()) validateToml(existingContent, filePath);
  const eol = existingContent.includes("\r\n") ? "\r\n" : "\n";
  const lines = existingContent.split(/\r?\n/);
  const hadTrailingNewline = lines.length > 0 && lines[lines.length - 1] === "";
  if (hadTrailingNewline) lines.pop();

  const out: string[] = [];
  let skipping = false;
  let removed = false;

  for (const line of lines) {
    if (TOML_TABLE_HEADER_RE.test(line)) {
      if (CODEX_LURECHECK_HEADER_RE.test(line) || CODEX_LURECHECK_SUBTABLE_RE.test(line)) {
        skipping = true;
        removed = true;
        continue;
      }
      skipping = false;
    }
    if (!skipping) out.push(line);
  }

  if (!removed) return { content: existingContent, changed: false };
  // Trim trailing blank lines introduced by removing the last section.
  while (out.length > 0 && out[out.length - 1]!.trim() === "") out.pop();
  const nextContent = out.length === 0 ? "" : `${out.join(eol)}${eol}`;
  if (nextContent.trim()) validateToml(nextContent, filePath);
  return { content: nextContent, changed: true };
}

// ---- Atomic filesystem helpers ---------------------------------------------

function readFileOrNull(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  return readFileSync(filePath, "utf8");
}

export function writeFileAtomic(filePath: string, content: string): void {
  const dir = dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.${filePath.split(/[\\/]/).pop()}.lurecheck-${process.pid}-${Date.now()}.tmp`);
  try {
    writeFileSync(tmpPath, content, "utf8");
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      /* ignore cleanup error */
    }
    throw err;
  }
}

// ---- Orchestration ---------------------------------------------------------

export function runSetup(opts: SetupOptions): SetupReport {
  const scope: SetupScope = opts.scope ?? "user";
  const mcp = Boolean(opts.mcp);
  const dryRun = Boolean(opts.dryRun);
  const uninstall = Boolean(opts.uninstall);
  const agents: SetupAgent[] = opts.target === "all" ? ["cursor", "codex"] : [opts.target];

  const cmd = resolveDirectCommand({
    env: opts.env,
    platform: opts.platform,
    cliPath: opts.cliPath,
    pathBinary: opts.pathBinary,
  });

  const changes: SetupFileChange[] = [];
  const warnings: SetupWarning[] = [];
  const nextSteps: SetupNextStep[] = [];

  if (!uninstall && cmd.isEphemeralNpx) {
    warnings.push({
      code: "ephemeral-npx-path",
      en: `lurecheck is running from a temporary npx cache (${cmd.resolvedPath}). Install globally (\`npm install -g lurecheck\`) or point to a stable local bundle, then re-run \`lurecheck setup ${opts.target}\` so hooks do not break when the cache is cleared.`,
      zh: `当前 lurecheck 运行在临时 npx 缓存路径（${cmd.resolvedPath}）。建议全局安装（\`npm install -g lurecheck\`）或使用稳定的本地构建路径，然后重新运行 \`lurecheck setup ${opts.target}\`，避免缓存清理后钩子失效。`,
    });
  }

  for (const agent of agents) {
    const paths = getAgentConfigPaths(agent, scope, {
      cwd: opts.cwd,
      homeDir: opts.homeDir,
      env: opts.env,
    });

    // 1. Hooks config
    const existingHooks = readFileOrNull(paths.hooksPath);
    if (uninstall) {
      const res =
        agent === "cursor"
          ? removeCursorHooksJson(existingHooks, paths.hooksPath)
          : removeCodexHooksJson(existingHooks, paths.hooksPath);
      if (res.changed && res.content !== null) {
        if (!dryRun) writeFileAtomic(paths.hooksPath, res.content);
        changes.push({ agent, kind: "hooks", path: paths.hooksPath, action: "remove", content: res.content });
      } else {
        changes.push({ agent, kind: "hooks", path: paths.hooksPath, action: "unchanged" });
      }
    } else {
      const hookCmd = cmd.hookCommandFor(agent);
      const res =
        agent === "cursor"
          ? mergeCursorHooksJson(existingHooks, hookCmd, paths.hooksPath)
          : mergeCodexHooksJson(existingHooks, hookCmd, paths.hooksPath);
      const action = !res.changed ? "unchanged" : res.existed ? "update" : "create";
      if (res.changed && !dryRun) writeFileAtomic(paths.hooksPath, res.content);
      changes.push({
        agent,
        kind: "hooks",
        path: paths.hooksPath,
        action,
        ...(res.changed ? { content: res.content } : {}),
      });
      if (agent === "codex") {
        nextSteps.push({
          agent: "codex",
          en: "Run `/hooks` in Codex and trust the lurecheck hook (Codex skips unreviewed hooks).",
          zh: "在 Codex 中运行 `/hooks` 并信任 lurecheck 钩子（未经确认的钩子会被 Codex 跳过）。",
        });
      }
    }

    // 2. MCP config (optional)
    if (mcp) {
      const existingMcp = readFileOrNull(paths.mcpPath);
      if (uninstall) {
        const res =
          agent === "cursor"
            ? removeCursorMcpJson(existingMcp, paths.mcpPath)
            : removeCodexMcpToml(existingMcp, paths.mcpPath);
        if (res.changed && res.content !== null) {
          if (!dryRun) writeFileAtomic(paths.mcpPath, res.content);
          changes.push({ agent, kind: "mcp", path: paths.mcpPath, action: "remove", content: res.content });
        } else {
          changes.push({ agent, kind: "mcp", path: paths.mcpPath, action: "unchanged" });
        }
      } else {
        const spec = { command: cmd.mcpCommand, args: cmd.mcpArgs };
        const res =
          agent === "cursor"
            ? mergeCursorMcpJson(existingMcp, spec, paths.mcpPath)
            : mergeCodexMcpToml(existingMcp, spec, paths.mcpPath);
        const action = !res.changed ? "unchanged" : res.existed ? "update" : "create";
        if (res.changed && !dryRun) writeFileAtomic(paths.mcpPath, res.content);
        changes.push({
          agent,
          kind: "mcp",
          path: paths.mcpPath,
          action,
          ...(res.changed ? { content: res.content } : {}),
        });
      }
    }
  }

  return {
    target: opts.target,
    scope,
    mcp,
    dryRun,
    uninstall,
    command: {
      strategy: cmd.strategy,
      resolvedPath: cmd.resolvedPath,
      isEphemeralNpx: cmd.isEphemeralNpx,
      ...(agents.includes("cursor") && !uninstall ? { cursorHook: cmd.hookCommandFor("cursor") } : {}),
      ...(agents.includes("codex") && !uninstall ? { codexHook: cmd.hookCommandFor("codex") } : {}),
      ...(mcp && !uninstall ? { mcpCommand: cmd.mcpCommand, mcpArgs: cmd.mcpArgs } : {}),
    },
    changes,
    warnings,
    nextSteps,
  };
}

// ---- Human-readable formatting --------------------------------------------

const COLORS = {
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  dim: "\x1b[2m",
  bold: "\x1b[1m",
  reset: "\x1b[0m",
};

function paint(color: keyof typeof COLORS, text: string, enabled: boolean): string {
  return enabled ? `${COLORS[color]}${text}${COLORS.reset}` : text;
}

function actionLabel(action: SetupFileChange["action"], dryRun: boolean, lang: Lang): string {
  if (lang === "zh") {
    switch (action) {
      case "create":
        return dryRun ? "将创建" : "已创建";
      case "update":
        return dryRun ? "将更新" : "已更新";
      case "remove":
        return dryRun ? "将移除 lurecheck 条目" : "已移除 lurecheck 条目";
      case "unchanged":
        return "无变化";
    }
  }
  switch (action) {
    case "create":
      return dryRun ? "would create" : "created";
    case "update":
      return dryRun ? "would update" : "updated";
    case "remove":
      return dryRun ? "would remove lurecheck entry" : "removed lurecheck entry";
    case "unchanged":
      return "unchanged";
  }
}

export function formatSetupReport(report: SetupReport, lang: Lang, color = false): string {
  const lines: string[] = [];
  const mode = report.uninstall ? (lang === "zh" ? "卸载" : "uninstall") : lang === "zh" ? "配置" : "install";
  const dryTag = report.dryRun ? (lang === "zh" ? " · 演练模式（未写入文件）" : " · dry-run (no files modified)") : "";
  lines.push(paint("bold", `lurecheck setup · ${report.target} (${report.scope}, ${mode})${dryTag}`, color));

  if (!report.uninstall) {
    const label = lang === "zh" ? "本地执行方式" : "Direct command";
    const sample = report.command.cursorHook ?? report.command.codexHook ?? report.command.resolvedPath;
    lines.push(paint("dim", `${label}: ${sample}`, color));
  }

  lines.push("");
  for (const ch of report.changes) {
    const kindLabel = ch.kind === "hooks" ? "hooks" : "mcp";
    const agentLabel = ch.agent === "cursor" ? "Cursor" : "Codex";
    const icon = ch.action === "unchanged" ? paint("dim", "·", color) : paint("green", "✓", color);
    lines.push(`  ${icon} ${agentLabel} (${kindLabel}): ${ch.path} — ${actionLabel(ch.action, report.dryRun, lang)}`);
  }

  if (report.warnings.length > 0) {
    lines.push("");
    for (const w of report.warnings) {
      lines.push(`  ${paint("yellow", "!", color)} ${w[lang]}`);
    }
  }

  if (report.nextSteps.length > 0) {
    lines.push("");
    const heading = lang === "zh" ? "下一步：" : "Next steps:";
    lines.push(paint("bold", heading, color));
    for (const step of report.nextSteps) {
      lines.push(`  • ${step[lang]}`);
    }
  }

  if (!report.uninstall && !report.dryRun) {
    lines.push("");
    const verify =
      lang === "zh"
        ? "运行 `lurecheck doctor` 验证钩子配置与性能。"
        : "Run `lurecheck doctor` to verify your hooks and latency.";
    lines.push(paint("dim", verify, color));
  }

  return lines.join("\n");
}

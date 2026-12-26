import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { Checker } from "./check.js";
import { extractTargets, extractTargetsFromArgv } from "./parse-command.js";
import { VERDICT_RANK } from "./score.js";
import { githubRefFromString, parseTarget, refKey } from "./target.js";
import type {
  CheckResult,
  DiscoveredSource,
  ScanEntryKind,
  ScannedEntry,
  ScanReport,
  ScanScope,
  ScanSourceReport,
  SkippedEntry,
  SkipReason,
  Target,
  Verdict,
} from "./types.js";
import { mapLimited } from "./util.js";

/** Error thrown when a user-supplied explicit scan path is missing, unreadable, or malformed. */
export class ScanPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScanPathError";
  }
}

export interface DiscoverOptions {
  scope?: ScanScope;
  cwd?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

export interface ScanOptions extends DiscoverOptions {
  /** Explicit config files or directories to scan. When non-empty, skips global auto-discovery. */
  paths?: string[];
  /** Maximum concurrent Checker.check calls across unique targets (default: 4). */
  concurrency?: number;
  now?: () => Date;
}

interface CandidatePath {
  path: string;
  agent: string;
  kind: "mcp-config" | "skills-root";
}

interface ExtractedItem {
  source: DiscoveredSource;
  kind: ScanEntryKind;
  name: string;
  targets: Target[];
  skipReason?: SkipReason;
}

function appConfigBase(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  if (platform === "darwin") return join(home, "Library", "Application Support");
  if (platform === "win32") return env.APPDATA || join(home, "AppData", "Roaming");
  return env.XDG_CONFIG_HOME || join(home, ".config");
}

function userCandidates(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): CandidatePath[] {
  const cfgBase = appConfigBase(home, platform, env);
  const codexHome = env.CODEX_HOME || join(home, ".codex");
  return [
    // Claude Code
    { path: join(home, ".claude.json"), agent: "Claude Code", kind: "mcp-config" },
    { path: join(home, ".claude", "mcp.json"), agent: "Claude Code", kind: "mcp-config" },
    { path: join(home, ".claude", "skills"), agent: "Claude Code", kind: "skills-root" },
    // Claude Desktop
    { path: join(cfgBase, "Claude", "claude_desktop_config.json"), agent: "Claude Desktop", kind: "mcp-config" },
    // Cursor
    { path: join(home, ".cursor", "mcp.json"), agent: "Cursor", kind: "mcp-config" },
    { path: join(home, ".cursor", "skills"), agent: "Cursor", kind: "skills-root" },
    // VS Code (Stable & Insiders)
    { path: join(cfgBase, "Code", "User", "mcp.json"), agent: "VS Code", kind: "mcp-config" },
    { path: join(cfgBase, "Code - Insiders", "User", "mcp.json"), agent: "VS Code Insiders", kind: "mcp-config" },
    // Codex
    { path: join(codexHome, "config.toml"), agent: "Codex", kind: "mcp-config" },
    { path: join(codexHome, "skills"), agent: "Codex", kind: "skills-root" },
    // Windsurf
    { path: join(home, ".codeium", "windsurf", "mcp_config.json"), agent: "Windsurf", kind: "mcp-config" },
    { path: join(home, ".codeium", "windsurf", "skills"), agent: "Windsurf", kind: "skills-root" },
    // Gemini CLI
    { path: join(home, ".gemini", "settings.json"), agent: "Gemini CLI", kind: "mcp-config" },
    { path: join(home, ".gemini", "skills"), agent: "Gemini CLI", kind: "skills-root" },
    // Shared cross-agent skills directory
    { path: join(home, ".agents", "skills"), agent: "Agents", kind: "skills-root" },
  ];
}

function projectCandidates(cwd: string): CandidatePath[] {
  return [
    { path: join(cwd, ".mcp.json"), agent: "Claude Code", kind: "mcp-config" },
    { path: join(cwd, ".claude", "skills"), agent: "Claude Code", kind: "skills-root" },
    { path: join(cwd, ".cursor", "mcp.json"), agent: "Cursor", kind: "mcp-config" },
    { path: join(cwd, ".cursor", "skills"), agent: "Cursor", kind: "skills-root" },
    { path: join(cwd, ".vscode", "mcp.json"), agent: "VS Code", kind: "mcp-config" },
    { path: join(cwd, ".codex", "config.toml"), agent: "Codex", kind: "mcp-config" },
    { path: join(cwd, ".codex", "skills"), agent: "Codex", kind: "skills-root" },
    { path: join(cwd, ".windsurf", "mcp.json"), agent: "Windsurf", kind: "mcp-config" },
    { path: join(cwd, ".windsurf", "skills"), agent: "Windsurf", kind: "skills-root" },
    { path: join(cwd, ".gemini", "settings.json"), agent: "Gemini CLI", kind: "mcp-config" },
    { path: join(cwd, ".gemini", "skills"), agent: "Gemini CLI", kind: "skills-root" },
    { path: join(cwd, ".agents", "skills"), agent: "Agents", kind: "skills-root" },
    { path: join(cwd, "skills"), agent: "Project", kind: "skills-root" },
  ];
}

function safeStat(p: string) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}

function canonicalPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function isSkillDirectory(dir: string): boolean {
  return existsSync(join(dir, "SKILL.md")) || existsSync(join(dir, ".git", "config"));
}

function collectSkillDirsFromRoot(rootDir: string, agent: string, seen: Set<string>, out: DiscoveredSource[]): void {
  const st = safeStat(rootDir);
  if (!st?.isDirectory()) return;
  let entries;
  try {
    entries = readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const child = join(rootDir, entry.name);
    const childStat = entry.isSymbolicLink() ? safeStat(child) : null;
    const isDir = entry.isDirectory() || Boolean(childStat?.isDirectory());
    if (!isDir) continue;
    if (!isSkillDirectory(child)) continue;
    const key = canonicalPath(child);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path: child, agent, kind: "skill-dir" });
  }
}

/** Auto-discovers existing local MCP config files and skill directories for the requested scope. */
export function discoverLocalSources(opts: DiscoverOptions = {}): DiscoveredSource[] {
  const scope: ScanScope = opts.scope ?? "all";
  const cwd = opts.cwd ?? process.cwd();
  const home = opts.homeDir ?? homedir();
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;

  const candidates: CandidatePath[] = [];
  if (scope === "user" || scope === "all") candidates.push(...userCandidates(home, platform, env));
  if (scope === "project" || scope === "all") candidates.push(...projectCandidates(cwd));

  const seen = new Set<string>();
  const sources: DiscoveredSource[] = [];
  for (const c of candidates) {
    const st = safeStat(c.path);
    if (!st) continue;
    if (c.kind === "mcp-config") {
      if (!st.isFile()) continue;
      const key = canonicalPath(c.path);
      if (seen.has(key)) continue;
      seen.add(key);
      sources.push({ path: c.path, agent: c.agent, kind: "mcp-config" });
    } else if (st.isDirectory()) {
      collectSkillDirsFromRoot(c.path, c.agent, seen, sources);
    }
  }
  return sources;
}

/** Resolves explicit user-supplied file or directory paths. Throws ScanPathError if any path is missing/unreadable. */
export function resolveExplicitSources(paths: string[], cwd: string = process.cwd()): DiscoveredSource[] {
  const seen = new Set<string>();
  const out: DiscoveredSource[] = [];

  const pushUnique = (src: DiscoveredSource) => {
    const key = canonicalPath(src.path);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(src);
  };

  for (const rawPath of paths) {
    const full = resolve(cwd, rawPath);
    let st;
    try {
      st = statSync(full);
    } catch {
      throw new ScanPathError(`Path does not exist or cannot be accessed: ${rawPath}`);
    }

    if (st.isFile()) {
      const name = basename(full);
      if (name.toLowerCase() === "skill.md") {
        pushUnique({ path: full, agent: "Skill", kind: "skill-file" });
      } else {
        pushUnique({ path: full, agent: inferAgentFromPath(full), kind: "mcp-config" });
      }
      continue;
    }

    if (st.isDirectory()) {
      // If the directory directly contains SKILL.md, treat it as a skill directory.
      if (existsSync(join(full, "SKILL.md"))) {
        pushUnique({ path: full, agent: "Skill", kind: "skill-dir" });
        continue;
      }

      // Check for known project MCP configs & skill roots inside the directory.
      const beforeCount = out.length;
      for (const c of projectCandidates(full)) {
        const cst = safeStat(c.path);
        if (!cst) continue;
        if (c.kind === "mcp-config" && cst.isFile()) {
          pushUnique({ path: c.path, agent: c.agent, kind: "mcp-config" });
        } else if (c.kind === "skills-root" && cst.isDirectory()) {
          collectSkillDirsFromRoot(c.path, c.agent, seen, out);
        }
      }

      // Also treat the directory as a parent skills directory (e.g. `lurecheck scan ./skills`).
      collectSkillDirsFromRoot(full, "Skill", seen, out);

      // Fallback: if nothing else was found and the directory has `.git/config`, treat it as a skill repo.
      if (out.length === beforeCount && existsSync(join(full, ".git", "config"))) {
        pushUnique({ path: full, agent: "Skill", kind: "skill-dir" });
      }
      continue;
    }

    throw new ScanPathError(`Unsupported path type (not a file or directory): ${rawPath}`);
  }

  return out;
}

function inferAgentFromPath(filePath: string): string {
  const lower = filePath.replace(/\\/g, "/").toLowerCase();
  if (lower.includes("claude_desktop_config.json")) return "Claude Desktop";
  if (lower.includes("/.claude") || lower.endsWith("/.mcp.json")) return "Claude Code";
  if (lower.includes("/.cursor/")) return "Cursor";
  if (lower.includes("/.vscode/") || lower.includes("/code/user/") || lower.includes("/code - insiders/user/")) return "VS Code";
  if (lower.includes("/.codex/") || lower.endsWith(".toml")) return "Codex";
  if (lower.includes("windsurf")) return "Windsurf";
  if (lower.includes("/.gemini/")) return "Gemini CLI";
  return "MCP Config";
}

// ---- Target normalization & deduplication ----------------------------------

export function targetKey(t: Target): string {
  return t.kind === "github" ? `gh:${refKey(t.ref)}` : `npm:${t.name}`;
}

export function targetLabel(t: Target): string {
  return t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : `npm:${t.name}`;
}

function sanitizeTarget(t: Target): Target {
  // Never preserve raw URLs with potential credentials or query tokens in scan output.
  if (t.kind === "github") {
    const clean = `${t.ref.owner}/${t.ref.repo}`;
    return { kind: "github", ref: t.ref, raw: clean };
  }
  return { kind: "npm", name: t.name, raw: `npm:${t.name}` };
}

function dedupeTargetList(targets: Target[]): Target[] {
  const seen = new Set<string>();
  const out: Target[] = [];
  for (const t of targets) {
    const clean = sanitizeTarget(t);
    const key = targetKey(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

// ---- MCP server config parsing (JSON & Codex TOML) -------------------------

interface SafeServerSpec {
  command?: string;
  args?: string[];
  url?: string;
}

/**
 * Extracts ONLY non-secret execution/endpoint fields from a raw server object.
 * Deliberately ignores `env`, `headers`, `httpHeaders`, `http_headers`, tokens, and API keys.
 */
function pickSafeServerSpec(raw: unknown): SafeServerSpec | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const spec: SafeServerSpec = {};
  if (typeof obj.command === "string" && obj.command.trim()) {
    spec.command = obj.command.trim();
  }
  if (Array.isArray(obj.args)) {
    spec.args = obj.args.filter((x): x is string => typeof x === "string");
  }
  for (const key of ["url", "serverUrl", "httpUrl", "http_url", "server_url"]) {
    const v = obj[key];
    if (typeof v === "string" && v.trim()) {
      spec.url = v.trim();
      break;
    }
  }
  return spec.command || spec.url ? spec : null;
}

function extractTargetsFromServerSpec(spec: SafeServerSpec): { targets: Target[]; skipReason?: SkipReason } {
  const found: Target[] = [];
  if (spec.command) {
    const argv = [spec.command, ...(spec.args ?? [])];
    found.push(...extractTargetsFromArgv(argv, { skipCommon: false, limit: 10 }));
  }
  if (spec.url) {
    const ref = githubRefFromString(spec.url);
    if (ref) {
      found.push({ kind: "github", ref, raw: `${ref.owner}/${ref.repo}` });
    }
  }
  const unique = dedupeTargetList(found);
  if (unique.length > 0) return { targets: unique };
  return { targets: [], skipReason: spec.url && !spec.command ? "non-github-url" : "local-only" };
}

function collectServerMap(
  map: unknown,
  source: DiscoveredSource,
  out: ExtractedItem[],
  namePrefix = "",
): void {
  if (!map || typeof map !== "object" || Array.isArray(map)) return;
  for (const [name, raw] of Object.entries(map as Record<string, unknown>)) {
    const spec = pickSafeServerSpec(raw);
    const fullName = namePrefix ? `${namePrefix}:${name}` : name;
    if (!spec) {
      out.push({ source, kind: "mcp-server", name: fullName, targets: [], skipReason: "local-only" });
      continue;
    }
    const { targets, skipReason } = extractTargetsFromServerSpec(spec);
    out.push({ source, kind: "mcp-server", name: fullName, targets, ...(skipReason ? { skipReason } : {}) });
  }
}

export function parseMcpJsonContent(content: string, source: DiscoveredSource, strict: boolean): ExtractedItem[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    if (strict) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new ScanPathError(`Invalid JSON in ${source.path}: ${msg}`);
    }
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    if (strict) {
      throw new ScanPathError(`Expected a JSON object in ${source.path}`);
    }
    return [];
  }

  const root = parsed as Record<string, unknown>;
  const items: ExtractedItem[] = [];

  if (root.mcpServers) collectServerMap(root.mcpServers, source, items);
  if (root.servers) collectServerMap(root.servers, source, items);
  if (root.mcp && typeof root.mcp === "object" && !Array.isArray(root.mcp)) {
    const nested = (root.mcp as Record<string, unknown>).servers;
    if (nested) collectServerMap(nested, source, items);
  }
  // Claude Code ~/.claude.json stores per-project MCP servers under `projects["/path"].mcpServers`.
  if (root.projects && typeof root.projects === "object" && !Array.isArray(root.projects)) {
    for (const [projPath, projVal] of Object.entries(root.projects as Record<string, unknown>)) {
      if (projVal && typeof projVal === "object" && !Array.isArray(projVal)) {
        const projServers = (projVal as Record<string, unknown>).mcpServers;
        if (projServers) collectServerMap(projServers, source, items, basename(projPath) || projPath);
      }
    }
  }

  return items;
}

// ---- Lightweight zero-dependency TOML parser for Codex `[mcp_servers.*]` ---

function stripTomlComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === "\\" && quote === '"') {
        i++;
      } else if (c === quote) {
        quote = null;
      }
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlStringToken(raw: string): string | null {
  const s = raw.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return JSON.parse(s) as string;
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1);
  }
  return null;
}

function parseTomlStringArray(raw: string): string[] | null {
  const s = raw.trim();
  if (!s.startsWith("[") || !s.endsWith("]")) return null;
  const inner = s.slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if (quote) {
      cur += c;
      if (c === "\\" && quote === '"' && i + 1 < inner.length) {
        cur += inner[++i]!;
      } else if (c === quote) {
        quote = null;
      }
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === ",") {
      const tok = parseTomlStringToken(cur);
      if (tok !== null) items.push(tok);
      cur = "";
    } else {
      cur += c;
    }
  }
  if (cur.trim()) {
    const tok = parseTomlStringToken(cur);
    if (tok !== null) items.push(tok);
  }
  return items;
}

function parseTomlTablePath(header: string): string[] | null {
  const parts: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < header.length; i++) {
    const c = header[i]!;
    if (quote) {
      if (c === "\\" && quote === '"' && i + 1 < header.length) {
        cur += header[++i]!;
      } else if (c === quote) {
        quote = null;
      } else {
        cur += c;
      }
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === ".") {
      const trimmed = cur.trim();
      if (!trimmed) return null;
      parts.push(trimmed);
      cur = "";
    } else {
      cur += c;
    }
  }
  if (quote) return null;
  const last = cur.trim();
  if (!last) return null;
  parts.push(last);
  return parts;
}

/**
 * Parses Codex `config.toml` `[mcp_servers.<name>]` sections.
 * Deliberately ignores `env`, `http_headers`, `headers`, and nested `[mcp_servers.<name>.env]` subtables.
 */
export function parseCodexTomlContent(content: string, source: DiscoveredSource, strict: boolean): ExtractedItem[] {
  const servers = new Map<string, SafeServerSpec>();
  const lines = content.split(/\r?\n/);
  let currentServer: string | null = null;
  let pendingKey: "args" | null = null;
  let pendingValue = "";

  const flushPending = () => {
    if (!pendingKey || !currentServer) return;
    const arr = parseTomlStringArray(pendingValue);
    if (arr) {
      const spec = servers.get(currentServer) ?? {};
      spec.args = arr;
      servers.set(currentServer, spec);
    }
    pendingKey = null;
    pendingValue = "";
  };

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const cleaned = stripTomlComment(lines[lineIdx]!).trim();
    if (!cleaned) continue;

    if (pendingKey) {
      pendingValue += ` ${cleaned}`;
      if (cleaned.includes("]")) flushPending();
      continue;
    }

    if (cleaned.startsWith("[")) {
      if (!cleaned.endsWith("]")) {
        if (strict) throw new ScanPathError(`Invalid TOML table header in ${source.path} at line ${lineIdx + 1}`);
        currentServer = null;
        continue;
      }
      const isArrayTable = cleaned.startsWith("[[") && cleaned.endsWith("]]");
      const inner = isArrayTable ? cleaned.slice(2, -2).trim() : cleaned.slice(1, -1).trim();
      const parts = parseTomlTablePath(inner);
      if (!parts) {
        if (strict) throw new ScanPathError(`Invalid TOML table path in ${source.path} at line ${lineIdx + 1}`);
        currentServer = null;
        continue;
      }
      // Only handle direct `[mcp_servers.<name>]`; skip subtables like `[mcp_servers.<name>.env]`.
      if (parts.length === 2 && (parts[0] === "mcp_servers" || parts[0] === "mcpServers")) {
        currentServer = parts[1]!;
        if (!servers.has(currentServer)) servers.set(currentServer, {});
      } else {
        currentServer = null;
      }
      continue;
    }

    if (!currentServer) continue;

    const eq = cleaned.indexOf("=");
    if (eq === -1) {
      if (strict) throw new ScanPathError(`Invalid TOML assignment in ${source.path} at line ${lineIdx + 1}`);
      continue;
    }
    const key = cleaned.slice(0, eq).trim().replace(/^["']|["']$/g, "");
    const val = cleaned.slice(eq + 1).trim();

    // Only read safe execution/endpoint keys; skip env, headers, bearer_token_env_var, etc.
    if (key === "command") {
      const str = parseTomlStringToken(val);
      if (str) servers.get(currentServer)!.command = str;
    } else if (key === "url" || key === "http_url" || key === "server_url") {
      const str = parseTomlStringToken(val);
      if (str) servers.get(currentServer)!.url = str;
    } else if (key === "args") {
      if (val.startsWith("[") && !val.endsWith("]")) {
        pendingKey = "args";
        pendingValue = val;
      } else {
        const arr = parseTomlStringArray(val);
        if (arr) servers.get(currentServer)!.args = arr;
      }
    }
  }

  if (pendingKey) {
    if (strict) throw new ScanPathError(`Unterminated TOML array in ${source.path}`);
    flushPending();
  }

  const items: ExtractedItem[] = [];
  for (const [name, spec] of servers) {
    if (!spec.command && !spec.url) {
      items.push({ source, kind: "mcp-server", name, targets: [], skipReason: "local-only" });
      continue;
    }
    const { targets, skipReason } = extractTargetsFromServerSpec(spec);
    items.push({ source, kind: "mcp-server", name, targets, ...(skipReason ? { skipReason } : {}) });
  }
  return items;
}

// ---- Skill directory & SKILL.md parsing ------------------------------------

/** Extracts GitHub remote URLs from a `.git/config` file. */
export function extractTargetsFromGitConfig(content: string): Target[] {
  const out: Target[] = [];
  let inRemote = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      inRemote = /^\[remote\s+"[^"]+"\]/i.test(line);
      continue;
    }
    if (!inRemote) continue;
    const m = /^url\s*=\s*(.+)$/i.exec(line);
    if (m?.[1]) {
      const ref = githubRefFromString(m[1].trim());
      if (ref) out.push({ kind: "github", ref, raw: `${ref.owner}/${ref.repo}` });
    }
  }
  return dedupeTargetList(out);
}

const FRONTMATTER_PROVENANCE_KEYS = new Set([
  "repository",
  "repo",
  "source",
  "homepage",
  "url",
  "github",
  "package",
  "npm",
  "install",
]);

function extractTargetsFromFrontmatter(frontmatter: string): { name?: string; targets: Target[] } {
  const targets: Target[] = [];
  let name: string | undefined;

  for (const rawLine of frontmatter.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const val = m[2]!.trim().replace(/^["']|["']$/g, "");
    if (!val) continue;

    if (key === "name" && !name) {
      name = val;
      continue;
    }

    if (!FRONTMATTER_PROVENANCE_KEYS.has(key)) continue;

    if (key === "install") {
      targets.push(...extractTargets(val, { skipCommon: true, limit: 10 }));
      continue;
    }

    const ref = githubRefFromString(val);
    if (ref) {
      targets.push({ kind: "github", ref, raw: `${ref.owner}/${ref.repo}` });
      continue;
    }

    if (key === "npm" || key === "package") {
      const t = parseTarget(val.startsWith("npm:") ? val : `npm:${val}`);
      if (t) targets.push(t);
      continue;
    }

    if (key === "repository" || key === "repo" || key === "source" || key === "github") {
      const t = parseTarget(val);
      if (t?.kind === "github") targets.push(t);
    }
  }

  return { name, targets: dedupeTargetList(targets) };
}

/** Extracts skill name and GitHub/npm targets from SKILL.md frontmatter and install code blocks. */
export function parseSkillMarkdown(content: string): { name?: string; targets: Target[] } {
  const targets: Target[] = [];
  let name: string | undefined;
  let body = content;

  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (fmMatch?.[1]) {
    const fm = extractTargetsFromFrontmatter(fmMatch[1]);
    name = fm.name;
    targets.push(...fm.targets);
    body = content.slice(fmMatch[0].length);
  }

  // Extract install commands from fenced code blocks (bash/sh/shell/zsh/console/plain).
  const fenceRe = /```([^\r\n`]*)\r?\n([\s\S]*?)```/g;
  for (const m of body.matchAll(fenceRe)) {
    const lang = (m[1] ?? "").trim().toLowerCase();
    if (lang && !["sh", "bash", "shell", "zsh", "console", "pwsh", "powershell", "cmd", "text"].includes(lang)) {
      continue;
    }
    const block = m[2] ?? "";
    // Strip leading `$ ` shell prompts on lines before passing to extractTargets.
    const normalized = block
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*\$\s+/, ""))
      .join("\n");
    targets.push(...extractTargets(normalized, { skipCommon: true, limit: 10 }));
  }

  return { name, targets: dedupeTargetList(targets) };
}

function parseSkillSource(source: DiscoveredSource, strict: boolean): ExtractedItem[] {
  const targets: Target[] = [];
  let skillName: string;

  if (source.kind === "skill-file") {
    let md: string;
    try {
      md = readFileSync(source.path, "utf8");
    } catch (err) {
      if (strict) throw new ScanPathError(`Cannot read ${source.path}: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
    const parsed = parseSkillMarkdown(md);
    skillName = parsed.name ?? basename(dirname(source.path));
    targets.push(...parsed.targets);

    // Also check sibling .git/config if SKILL.md sits inside a git repo.
    const gitCfg = join(dirname(source.path), ".git", "config");
    if (existsSync(gitCfg)) {
      try {
        targets.push(...extractTargetsFromGitConfig(readFileSync(gitCfg, "utf8")));
      } catch {
        /* ignore unreadable .git/config */
      }
    }
  } else {
    skillName = basename(source.path);
    const gitCfg = join(source.path, ".git", "config");
    if (existsSync(gitCfg)) {
      try {
        targets.push(...extractTargetsFromGitConfig(readFileSync(gitCfg, "utf8")));
      } catch {
        /* ignore unreadable .git/config */
      }
    }
    const skillMd = join(source.path, "SKILL.md");
    if (existsSync(skillMd)) {
      try {
        const parsed = parseSkillMarkdown(readFileSync(skillMd, "utf8"));
        if (parsed.name) skillName = parsed.name;
        targets.push(...parsed.targets);
      } catch (err) {
        if (strict) throw new ScanPathError(`Cannot read ${skillMd}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  const unique = dedupeTargetList(targets);
  if (unique.length === 0) {
    return [{ source, kind: "skill", name: skillName, targets: [], skipReason: "local-only" }];
  }
  return [{ source, kind: "skill", name: skillName, targets: unique }];
}

function parseDiscoveredSource(source: DiscoveredSource, strict: boolean): ExtractedItem[] {
  if (source.kind === "skill-dir" || source.kind === "skill-file") {
    return parseSkillSource(source, strict);
  }

  let content: string;
  try {
    content = readFileSync(source.path, "utf8");
  } catch (err) {
    if (strict) {
      throw new ScanPathError(`Cannot read ${source.path}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return [];
  }

  if (extname(source.path).toLowerCase() === ".toml") {
    return parseCodexTomlContent(content, source, strict);
  }
  return parseMcpJsonContent(content, source, strict);
}

// ---- Orchestration ---------------------------------------------------------

/**
 * Discovers (or resolves explicit) local MCP configs and skill directories,
 * deduplicates extracted GitHub/npm targets, and audits them concurrently using `checker`.
 */
export async function scanLocalConfigs(checker: Checker, opts: ScanOptions = {}): Promise<ScanReport> {
  const explicit = Boolean(opts.paths && opts.paths.length > 0);
  const sources = explicit
    ? resolveExplicitSources(opts.paths!, opts.cwd)
    : discoverLocalSources(opts);

  const itemsBySource = new Map<string, { source: DiscoveredSource; items: ExtractedItem[] }>();
  const uniqueTargets = new Map<string, Target>();

  for (const src of sources) {
    const items = parseDiscoveredSource(src, explicit);
    itemsBySource.set(src.path, { source: src, items });
    for (const item of items) {
      for (const t of item.targets) {
        const key = targetKey(t);
        if (!uniqueTargets.has(key)) uniqueTargets.set(key, t);
      }
    }
  }

  const targetEntries = [...uniqueTargets.entries()];
  const concurrency = opts.concurrency ?? 4;
  const checkedList = await mapLimited(targetEntries, concurrency, async ([key, target]) => {
    const result = await checker.check(target);
    return [key, result] as const;
  });
  const resultMap = new Map<string, CheckResult>(checkedList);

  const sourceReports: ScanSourceReport[] = [];
  const allResults: ScannedEntry[] = [];
  const allSkipped: SkippedEntry[] = [];
  const verdictCounts: Partial<Record<Verdict, number>> = {};
  let worstVerdict: Verdict | null = null;
  let totalEntries = 0;

  for (const { source, items } of itemsBySource.values()) {
    const entries: ScannedEntry[] = [];
    const skipped: SkippedEntry[] = [];
    for (const item of items) {
      totalEntries++;
      if (item.targets.length === 0) {
        const sk: SkippedEntry = {
          source: source.path,
          agent: source.agent,
          kind: item.kind,
          name: item.name,
          reason: item.skipReason ?? "no-targets",
        };
        skipped.push(sk);
        allSkipped.push(sk);
        continue;
      }
      for (const t of item.targets) {
        const res = resultMap.get(targetKey(t))!;
        const entry: ScannedEntry = {
          source: source.path,
          agent: source.agent,
          kind: item.kind,
          name: item.name,
          target: targetLabel(t),
          repo: res.repo,
          ...(res.npmPackage ? { npmPackage: res.npmPackage } : {}),
          verdict: res.verdict,
          score: res.score,
          result: res,
        };
        entries.push(entry);
        allResults.push(entry);
        verdictCounts[res.verdict] = (verdictCounts[res.verdict] ?? 0) + 1;
        if (!worstVerdict || VERDICT_RANK[res.verdict] > VERDICT_RANK[worstVerdict]) {
          worstVerdict = res.verdict;
        }
      }
    }
    sourceReports.push({
      path: source.path,
      agent: source.agent,
      kind: source.kind,
      entries,
      skipped,
    });
  }

  return {
    scope: explicit ? "explicit" : (opts.scope ?? "all"),
    scannedAt: (opts.now ? opts.now() : new Date()).toISOString(),
    summary: {
      sources: sourceReports.length,
      entries: totalEntries,
      targets: allResults.length,
      uniqueTargets: uniqueTargets.size,
      skipped: allSkipped.length,
      verdicts: verdictCounts,
      worstVerdict,
    },
    sources: sourceReports,
    results: allResults,
    skipped: allSkipped,
  };
}

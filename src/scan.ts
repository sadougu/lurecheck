import { type Dirent, existsSync, readdirSync, realpathSync, type Stats, statSync } from "node:fs";
import { access, readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { Checker } from "./check.js";
import { ConfigSyntaxError, parseJsonConfig, parseTomlConfig } from "./config-parse.js";
import { extractTargetsDetailed, extractTargetsFromArgvDetailed } from "./parse-command.js";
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
  UnreadableSource,
  Verdict,
} from "./types.js";
import { mapLimited, sanitizeInlineText } from "./util.js";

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
  truncated?: boolean;
  uncheckedTargets?: Target[];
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

/** Bounded concurrency for local filesystem probing and reading to avoid EMFILE errors. */
const FS_CONCURRENCY = 16;

function safeStat(p: string) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}

async function safeStatAsync(p: string): Promise<Stats | null> {
  try {
    return await stat(p);
  } catch {
    return null;
  }
}

async function pathExistsAsync(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

function canonicalPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

async function canonicalPathAsync(p: string): Promise<string> {
  try {
    return await realpath(p);
  } catch {
    return resolve(p);
  }
}

function isSkillDirectory(dir: string): boolean {
  return existsSync(join(dir, "SKILL.md")) || existsSync(join(dir, ".git", "config"));
}

async function isSkillDirectoryAsync(dir: string): Promise<boolean> {
  return (await pathExistsAsync(join(dir, "SKILL.md"))) || (await pathExistsAsync(join(dir, ".git", "config")));
}

function collectSkillDirsFromRoot(rootDir: string, agent: string, seen: Set<string>, out: DiscoveredSource[]): void {
  const st = safeStat(rootDir);
  if (!st?.isDirectory()) return;
  let entries: Dirent[];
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
    let st: Stats;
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

async function collectSkillDirsFromRootAsync(
  rootDir: string,
  agent: string,
): Promise<Array<{ source: DiscoveredSource; key: string }>> {
  let entries: Dirent[];
  try {
    entries = await readdir(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const inspected = await mapLimited(entries, FS_CONCURRENCY, async (entry) => {
    if (entry.name.startsWith(".")) return null;
    const child = join(rootDir, entry.name);
    const childStat = entry.isSymbolicLink() ? await safeStatAsync(child) : null;
    const isDir = entry.isDirectory() || Boolean(childStat?.isDirectory());
    if (!isDir) return null;
    if (!(await isSkillDirectoryAsync(child))) return null;
    const key = await canonicalPathAsync(child);
    return { source: { path: child, agent, kind: "skill-dir" as const }, key };
  });
  return inspected.filter((item): item is NonNullable<typeof item> => item !== null);
}

/** Auto-discovers existing local MCP config files and skill directories asynchronously with bounded concurrency. */
export async function discoverLocalSourcesAsync(opts: DiscoverOptions = {}): Promise<DiscoveredSource[]> {
  const scope: ScanScope = opts.scope ?? "all";
  const cwd = opts.cwd ?? process.cwd();
  const home = opts.homeDir ?? homedir();
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;

  const candidates: CandidatePath[] = [];
  if (scope === "user" || scope === "all") candidates.push(...userCandidates(home, platform, env));
  if (scope === "project" || scope === "all") candidates.push(...projectCandidates(cwd));

  const probed = await mapLimited(candidates, FS_CONCURRENCY, async (c) => {
    const st = await safeStatAsync(c.path);
    if (!st) return null;
    if (c.kind === "mcp-config") {
      if (!st.isFile()) return null;
      return {
        kind: "file" as const,
        source: { path: c.path, agent: c.agent, kind: "mcp-config" as const },
        key: await canonicalPathAsync(c.path),
      };
    }
    if (st.isDirectory()) {
      return { kind: "root" as const, path: c.path, agent: c.agent };
    }
    return null;
  });

  const seen = new Set<string>();
  const sources: DiscoveredSource[] = [];
  for (const item of probed) {
    if (!item) continue;
    if (item.kind === "file") {
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      sources.push(item.source);
    } else {
      const found = await collectSkillDirsFromRootAsync(item.path, item.agent);
      for (const { source, key } of found) {
        if (seen.has(key)) continue;
        seen.add(key);
        sources.push(source);
      }
    }
  }
  return sources;
}

/** Resolves explicit user-supplied file or directory paths asynchronously. Throws ScanPathError if any path is missing/unreadable. */
export async function resolveExplicitSourcesAsync(
  paths: string[],
  cwd: string = process.cwd(),
): Promise<DiscoveredSource[]> {
  const seen = new Set<string>();
  const out: DiscoveredSource[] = [];

  const pushUniqueWithKey = (src: DiscoveredSource, key: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    out.push(src);
  };

  const pushUnique = async (src: DiscoveredSource) => {
    pushUniqueWithKey(src, await canonicalPathAsync(src.path));
  };

  for (const rawPath of paths) {
    const full = resolve(cwd, rawPath);
    let st: Stats;
    try {
      st = await stat(full);
    } catch {
      throw new ScanPathError(`Path does not exist or cannot be accessed: ${rawPath}`);
    }

    if (st.isFile()) {
      const name = basename(full);
      if (name.toLowerCase() === "skill.md") {
        await pushUnique({ path: full, agent: "Skill", kind: "skill-file" });
      } else {
        await pushUnique({ path: full, agent: inferAgentFromPath(full), kind: "mcp-config" });
      }
      continue;
    }

    if (st.isDirectory()) {
      // If the directory directly contains SKILL.md, treat it as a skill directory.
      if (await pathExistsAsync(join(full, "SKILL.md"))) {
        await pushUnique({ path: full, agent: "Skill", kind: "skill-dir" });
        continue;
      }

      // Check for known project MCP configs & skill roots inside the directory.
      const beforeCount = out.length;
      const probed = await mapLimited(projectCandidates(full), FS_CONCURRENCY, async (c) => {
        const cst = await safeStatAsync(c.path);
        if (!cst) return null;
        if (c.kind === "mcp-config" && cst.isFile()) {
          return {
            kind: "file" as const,
            source: { path: c.path, agent: c.agent, kind: "mcp-config" as const },
            key: await canonicalPathAsync(c.path),
          };
        }
        if (c.kind === "skills-root" && cst.isDirectory()) {
          return { kind: "root" as const, path: c.path, agent: c.agent };
        }
        return null;
      });

      for (const item of probed) {
        if (!item) continue;
        if (item.kind === "file") {
          pushUniqueWithKey(item.source, item.key);
        } else {
          const found = await collectSkillDirsFromRootAsync(item.path, item.agent);
          for (const { source, key } of found) {
            pushUniqueWithKey(source, key);
          }
        }
      }

      // Also treat the directory as a parent skills directory (e.g. `lurecheck scan ./skills`).
      const directSkills = await collectSkillDirsFromRootAsync(full, "Skill");
      for (const { source, key } of directSkills) {
        pushUniqueWithKey(source, key);
      }

      // Fallback: if nothing else was found and the directory has `.git/config`, treat it as a skill repo.
      if (out.length === beforeCount && (await pathExistsAsync(join(full, ".git", "config")))) {
        await pushUnique({ path: full, agent: "Skill", kind: "skill-dir" });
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
  if (lower.includes("/.vscode/") || lower.includes("/code/user/") || lower.includes("/code - insiders/user/"))
    return "VS Code";
  if (lower.includes("/.codex/") || lower.endsWith(".toml")) return "Codex";
  if (lower.includes("windsurf")) return "Windsurf";
  if (lower.includes("/.gemini/")) return "Gemini CLI";
  return "MCP Config";
}

// ---- Target normalization & deduplication ----------------------------------

export function targetKey(t: Target): string {
  return t.kind === "github" ? `gh:${refKey(t.ref)}` : `${t.kind}:${t.name}`;
}

export function targetLabel(t: Target): string {
  return t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : `${t.kind}:${t.name}`;
}

function sanitizeTarget(t: Target): Target {
  // Never preserve raw URLs with potential credentials or query tokens in scan output.
  if (t.kind === "github") {
    const clean = `${t.ref.owner}/${t.ref.repo}`;
    return { kind: "github", ref: t.ref, raw: clean };
  }
  return { kind: t.kind, name: t.name, raw: `${t.kind}:${t.name}` };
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

function dedupeUncheckedTargets(unchecked: Target[], checked: Iterable<Target>): Target[] {
  const seen = new Set<string>();
  for (const t of checked) {
    seen.add(targetKey(sanitizeTarget(t)));
  }
  const out: Target[] = [];
  for (const t of unchecked) {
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

/** Launchers that fetch what they run from a place lurecheck has no check for (container registries, .NET tools). */
const UNSUPPORTED_LAUNCHERS: Record<string, RegExp> = {
  docker: /^(run|pull)$/,
  podman: /^(run|pull)$/,
  dnx: /^/,
};

/** True for `uvx x`, `docker run x` and the like, also behind a short wrapper such as `cmd /c` or `bash -lc`. */
function usesUnsupportedLauncher(argv: string[]): boolean {
  const words = argv.flatMap((a) => a.split(/\s+/)).filter(Boolean);
  return words.slice(0, 4).some((w, i) => {
    const name = (w.split(/[\\/]/).pop() ?? w).toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
    const fetches = Object.hasOwn(UNSUPPORTED_LAUNCHERS, name) ? UNSUPPORTED_LAUNCHERS[name] : undefined;
    return fetches !== undefined && words.slice(i + 1).some((arg) => fetches.test(arg));
  });
}

function extractTargetsFromServerSpec(spec: SafeServerSpec): {
  targets: Target[];
  truncated: boolean;
  uncheckedTargets: Target[];
  skipReason?: SkipReason;
} {
  const found: Target[] = [];
  const unchecked: Target[] = [];
  if (spec.command) {
    const argv = [spec.command, ...(spec.args ?? [])];
    const detailed = extractTargetsFromArgvDetailed(argv, { skipCommon: false, limit: 10 });
    found.push(...detailed.targets);
    unchecked.push(...detailed.uncheckedTargets);
  }
  if (spec.url) {
    const ref = githubRefFromString(spec.url);
    if (ref) {
      found.push({ kind: "github", ref, raw: `${ref.owner}/${ref.repo}` });
    }
  }
  const unique = dedupeTargetList(found);
  const uncheckedUnique = dedupeUncheckedTargets(unchecked, unique);
  if (unique.length > 0) {
    return { targets: unique, truncated: uncheckedUnique.length > 0, uncheckedTargets: uncheckedUnique };
  }
  if (spec.command && usesUnsupportedLauncher([spec.command, ...(spec.args ?? [])])) {
    return { targets: [], truncated: false, uncheckedTargets: [], skipReason: "unsupported-source" };
  }
  return {
    targets: [],
    truncated: false,
    uncheckedTargets: [],
    skipReason: spec.url && !spec.command ? "non-github-url" : "local-only",
  };
}

function collectServerMap(map: unknown, source: DiscoveredSource, out: ExtractedItem[], namePrefix = ""): void {
  if (!map || typeof map !== "object" || Array.isArray(map)) return;
  for (const [name, raw] of Object.entries(map as Record<string, unknown>)) {
    const spec = pickSafeServerSpec(raw);
    const fullName = sanitizeInlineText(namePrefix ? `${namePrefix}:${name}` : name);
    if (!spec) {
      out.push({ source, kind: "mcp-server", name: fullName, targets: [], skipReason: "local-only" });
      continue;
    }
    const { targets, truncated, uncheckedTargets, skipReason } = extractTargetsFromServerSpec(spec);
    out.push({
      source,
      kind: "mcp-server",
      name: fullName,
      targets,
      ...(truncated ? { truncated, uncheckedTargets } : {}),
      ...(skipReason ? { skipReason } : {}),
    });
  }
}

function parseMcpConfig(parsed: unknown, source: DiscoveredSource): ExtractedItem[] {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new ScanPathError("expected an object at the top level");

  const root = parsed as Record<string, unknown>;
  const items: ExtractedItem[] = [];

  if (root.mcpServers) collectServerMap(root.mcpServers, source, items);
  if (root.mcp_servers) collectServerMap(root.mcp_servers, source, items); // Codex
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

function extractTargetsFromFrontmatter(frontmatter: string): {
  name?: string;
  targets: Target[];
  truncated: boolean;
  uncheckedTargets: Target[];
} {
  const targets: Target[] = [];
  const unchecked: Target[] = [];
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
      const detailed = extractTargetsDetailed(val, { skipCommon: true, limit: 10 });
      targets.push(...detailed.targets);
      unchecked.push(...detailed.uncheckedTargets);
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

  const unique = dedupeTargetList(targets);
  const uncheckedUnique = dedupeUncheckedTargets(unchecked, unique);
  return { name, targets: unique, truncated: uncheckedUnique.length > 0, uncheckedTargets: uncheckedUnique };
}

const ALLOWED_FENCE_LANGS = new Set(["sh", "bash", "shell", "zsh", "console", "pwsh", "powershell", "cmd", "text"]);
// Any indentation: a fence inside a (nested) list item is indented by more than CommonMark's three top-level spaces.
const OPEN_FENCE_RE = /^[ \t]*(`{3,}|~{3,})(.*)$/;
const CLOSE_FENCE_RE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;

/** Scans Markdown line-by-line for CommonMark fenced code blocks (backtick or tilde, length >= 3). */
function extractFencedCodeBlocks(body: string): Array<{ lang: string; content: string }> {
  const blocks: Array<{ lang: string; content: string }> = [];
  let openChar: "`" | "~" | null = null;
  let openLen = 0;
  let openLang = "";
  let currentLines: string[] = [];

  for (const line of body.split(/\r?\n/)) {
    if (openChar === null) {
      const m = OPEN_FENCE_RE.exec(line);
      if (!m) continue;
      const fence = m[1]!;
      const char = fence[0] as "`" | "~";
      const info = m[2] ?? "";
      // Per CommonMark §4.5, info strings for backtick code blocks cannot contain backtick characters.
      if (char === "`" && info.includes("`")) continue;
      const firstToken = info.trim().split(/\s+/)[0] ?? "";
      openChar = char;
      openLen = fence.length;
      openLang = firstToken.toLowerCase();
      currentLines = [];
      continue;
    }

    const closeMatch = CLOSE_FENCE_RE.exec(line);
    if (closeMatch && closeMatch[1]![0] === openChar && closeMatch[1]!.length >= openLen) {
      blocks.push({ lang: openLang, content: currentLines.join("\n") });
      openChar = null;
      openLen = 0;
      openLang = "";
      currentLines = [];
      continue;
    }

    currentLines.push(line);
  }

  // Per CommonMark §4.5, an unclosed fence extends to EOF.
  if (openChar !== null) {
    blocks.push({ lang: openLang, content: currentLines.join("\n") });
  }

  return blocks;
}

/** Extracts skill name and GitHub/npm targets from SKILL.md frontmatter and install code blocks. */
export function parseSkillMarkdown(content: string): {
  name?: string;
  targets: Target[];
  truncated: boolean;
  uncheckedTargets: Target[];
} {
  const targets: Target[] = [];
  const unchecked: Target[] = [];
  let name: string | undefined;
  let body = content;

  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (fmMatch?.[1]) {
    const fm = extractTargetsFromFrontmatter(fmMatch[1]);
    name = fm.name;
    targets.push(...fm.targets);
    unchecked.push(...fm.uncheckedTargets);
    body = content.slice(fmMatch[0].length);
  }

  // Extract install commands from CommonMark fenced code blocks (bash/sh/shell/zsh/console/plain).
  for (const { lang, content: block } of extractFencedCodeBlocks(body)) {
    if (lang && !ALLOWED_FENCE_LANGS.has(lang)) {
      continue;
    }
    // Strip leading `$ ` shell prompts on lines before passing to extractTargetsDetailed.
    const normalized = block
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*\$\s+/, ""))
      .join("\n");
    const detailed = extractTargetsDetailed(normalized, { skipCommon: true, limit: 10 });
    targets.push(...detailed.targets);
    unchecked.push(...detailed.uncheckedTargets);
  }

  const unique = dedupeTargetList(targets);
  const uncheckedUnique = dedupeUncheckedTargets(unchecked, unique);
  return { name, targets: unique, truncated: uncheckedUnique.length > 0, uncheckedTargets: uncheckedUnique };
}

async function parseSkillSourceAsync(source: DiscoveredSource): Promise<ExtractedItem[]> {
  const targets: Target[] = [];
  const unchecked: Target[] = [];
  let skillName: string;

  if (source.kind === "skill-file") {
    const md = await readFile(source.path, "utf8");
    const parsed = parseSkillMarkdown(md);
    skillName = parsed.name ?? basename(dirname(source.path));
    targets.push(...parsed.targets);
    unchecked.push(...parsed.uncheckedTargets);

    // Also check sibling .git/config if SKILL.md sits inside a git repo.
    const gitCfg = join(dirname(source.path), ".git", "config");
    try {
      targets.push(...extractTargetsFromGitConfig(await readFile(gitCfg, "utf8")));
    } catch {
      /* ignore missing or unreadable .git/config */
    }
  } else {
    skillName = basename(source.path);
    const gitCfg = join(source.path, ".git", "config");
    try {
      targets.push(...extractTargetsFromGitConfig(await readFile(gitCfg, "utf8")));
    } catch {
      /* ignore missing or unreadable .git/config */
    }
    const skillMd = join(source.path, "SKILL.md");
    try {
      const md = await readFile(skillMd, "utf8");
      const parsed = parseSkillMarkdown(md);
      if (parsed.name) skillName = parsed.name;
      targets.push(...parsed.targets);
      unchecked.push(...parsed.uncheckedTargets);
    } catch (err) {
      if ((err as NodeJS.ErrnoException | null)?.code !== "ENOENT") throw err;
    }
  }

  skillName = sanitizeInlineText(skillName);
  const unique = dedupeTargetList(targets);
  const uncheckedUnique = dedupeUncheckedTargets(unchecked, unique);
  if (unique.length === 0) {
    return [{ source, kind: "skill", name: skillName, targets: [], skipReason: "local-only" }];
  }
  return [
    {
      source,
      kind: "skill",
      name: skillName,
      targets: unique,
      ...(uncheckedUnique.length > 0 ? { truncated: true, uncheckedTargets: uncheckedUnique } : {}),
    },
  ];
}

/** Why a file could not be read, without quoting it: configs hold secrets, and the caller may be an agent. */
function readFailure(err: unknown): string {
  if (err instanceof ConfigSyntaxError || err instanceof ScanPathError) return err.message;
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" ? code : "unexpected content";
}

async function parseDiscoveredSourceAsync(source: DiscoveredSource): Promise<ExtractedItem[]> {
  if (source.kind === "skill-dir" || source.kind === "skill-file") return parseSkillSourceAsync(source);
  const content = await readFile(source.path, "utf8");
  const toml = extname(source.path).toLowerCase() === ".toml";
  return parseMcpConfig(toml ? parseTomlConfig(content) : parseJsonConfig(content), source);
}

// ---- Orchestration ---------------------------------------------------------

/**
 * Discovers (or resolves explicit) local MCP configs and skill directories,
 * deduplicates extracted GitHub/npm targets, and audits them concurrently using `checker`.
 */
export async function scanLocalConfigs(checker: Checker, opts: ScanOptions = {}): Promise<ScanReport> {
  const explicit = Boolean(opts.paths && opts.paths.length > 0);
  const sources = explicit
    ? await resolveExplicitSourcesAsync(opts.paths!, opts.cwd)
    : await discoverLocalSourcesAsync(opts);

  const parsedResults = await mapLimited(sources, FS_CONCURRENCY, async (src) => {
    try {
      return { ok: true as const, source: src, items: await parseDiscoveredSourceAsync(src) };
    } catch (err) {
      return { ok: false as const, source: src, error: readFailure(err) };
    }
  });

  const itemsBySource = new Map<string, { source: DiscoveredSource; items: ExtractedItem[] }>();
  const uniqueTargets = new Map<string, Target>();
  const rawUnchecked: Target[] = [];

  const unreadable: UnreadableSource[] = [];

  for (const res of parsedResults) {
    if (!res.ok) {
      if (explicit) throw new ScanPathError(`Cannot read ${res.source.path}: ${res.error}`);
      // An audit must not look clean because a file was skipped.
      unreadable.push({ source: res.source.path, agent: res.source.agent, error: res.error });
      continue;
    }
    itemsBySource.set(res.source.path, { source: res.source, items: res.items });
    for (const item of res.items) {
      for (const t of item.targets) {
        const key = targetKey(t);
        if (!uniqueTargets.has(key)) uniqueTargets.set(key, t);
      }
      if (item.uncheckedTargets && item.uncheckedTargets.length > 0) {
        rawUnchecked.push(...item.uncheckedTargets);
      }
    }
  }

  const uncheckedTargets = dedupeUncheckedTargets(rawUnchecked, uniqueTargets.values()).map((t) => targetLabel(t));
  const truncated = uncheckedTargets.length > 0;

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
          ...(res.pypiPackage ? { pypiPackage: res.pypiPackage } : {}),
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
      unreadable: unreadable.length,
      entries: totalEntries,
      targets: allResults.length,
      uniqueTargets: uniqueTargets.size,
      skipped: allSkipped.length,
      truncated,
      uncheckedTargets: uncheckedTargets.length,
      verdicts: verdictCounts,
      worstVerdict,
    },
    sources: sourceReports,
    results: allResults,
    skipped: allSkipped,
    unreadable,
    truncated,
    uncheckedTargets,
  };
}

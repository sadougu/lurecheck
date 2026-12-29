import { type Dirent, existsSync, readdirSync, readFileSync, realpathSync, type Stats, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { Checker } from "./check.js";
import { ConfigSyntaxError, parseJsonConfig, parseTomlConfig } from "./config-parse.js";
import { extractTargetsDetailed, extractTargetsFromArgvDetailed } from "./parse-command.js";
import { AGENT_REGISTRY, candidatesForScope, inferAgentFromPath, projectCandidatesForDir } from "./scan-registry.js";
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

export { AGENT_REGISTRY, inferAgentFromPath };

export interface DiscoverOptions {
  scope?: ScanScope;
  cwd?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Optional root directory override for system-scope paths (primarily for cross-platform tests). */
  systemRoot?: string;
}

export interface ScanOptions extends DiscoverOptions {
  /** Explicit config files or directories to scan. When non-empty, skips global auto-discovery. */
  paths?: string[];
  /** Maximum concurrent Checker.check calls across unique targets (default: 4). */
  concurrency?: number;
  now?: () => Date;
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

const MAX_PLUGIN_DEPTH = 5;
const PLUGIN_MANIFEST_SUBPATHS = [
  ["plugin.json"],
  [".claude-plugin", "plugin.json"],
  [".github", "plugin.json"],
] as const;
const PLUGIN_MCP_FILES = [".mcp.json", "mcp.json", "mcp-config.json"] as const;

type StatOutcome = { ok: true; stat: Stats } | { ok: false; code?: string };

function statWithCode(p: string): StatOutcome {
  try {
    return { ok: true, stat: statSync(p) };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    return { ok: false, code: typeof code === "string" ? code : undefined };
  }
}

function safeStat(p: string): Stats | null {
  const res = statWithCode(p);
  return res.ok ? res.stat : null;
}

function isPermissionError(code?: string): boolean {
  return code === "EACCES" || code === "EPERM";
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

function pushUniqueSource(src: DiscoveredSource, seen: Set<string>, out: DiscoveredSource[]): void {
  const key = canonicalPath(src.path);
  if (seen.has(key)) return;
  seen.add(key);
  out.push(src);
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
    pushUniqueSource({ path: child, agent, kind: "skill-dir" }, seen, out);
  }
}

function findPluginManifestInDir(dir: string): string | null {
  for (const parts of PLUGIN_MANIFEST_SUBPATHS) {
    const candidate = join(dir, ...parts);
    const outcome = statWithCode(candidate);
    if ((outcome.ok && outcome.stat.isFile()) || (!outcome.ok && isPermissionError(outcome.code))) {
      return candidate;
    }
  }
  return null;
}

function collectBundledPluginAssets(
  bundleRoot: string,
  agent: string,
  seen: Set<string>,
  out: DiscoveredSource[],
): void {
  for (const mcpFile of PLUGIN_MCP_FILES) {
    const candidate = join(bundleRoot, mcpFile);
    const outcome = statWithCode(candidate);
    if ((outcome.ok && outcome.stat.isFile()) || (!outcome.ok && isPermissionError(outcome.code))) {
      pushUniqueSource({ path: candidate, agent, kind: "mcp-config" }, seen, out);
    }
  }
  const skillsDir = join(bundleRoot, "skills");
  if (safeStat(skillsDir)?.isDirectory()) {
    collectSkillDirsFromRoot(skillsDir, agent, seen, out);
  }
}

function collectPluginSourcesFromRoot(
  rootDir: string,
  agent: string,
  seen: Set<string>,
  out: DiscoveredSource[],
): void {
  const rootStat = safeStat(rootDir);
  if (!rootStat?.isDirectory()) return;

  const visitedDirs = new Set<string>();

  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_PLUGIN_DEPTH) return;
    const dirKey = canonicalPath(dir);
    if (visitedDirs.has(dirKey)) return;
    visitedDirs.add(dirKey);

    const manifestPath = findPluginManifestInDir(dir);
    if (manifestPath) {
      pushUniqueSource({ path: manifestPath, agent, kind: "plugin-manifest" }, seen, out);
      collectBundledPluginAssets(dir, agent, seen, out);
      return;
    }

    if (depth > 0) {
      collectBundledPluginAssets(dir, agent, seen, out);
    }

    if (depth === MAX_PLUGIN_DEPTH) return;

    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name.startsWith(".")) continue;
      const child = join(dir, entry.name);
      const childStat = entry.isSymbolicLink() ? safeStat(child) : null;
      const isDir = entry.isDirectory() || Boolean(childStat?.isDirectory());
      if (!isDir) continue;
      walk(child, depth + 1);
    }
  };

  walk(rootDir, 0);
}

/** Auto-discovers existing local MCP config files, skill directories, and plugin bundles for the requested scope. */
export function discoverLocalSources(opts: DiscoverOptions = {}): DiscoveredSource[] {
  const scope: ScanScope = opts.scope ?? "all";
  const cwd = opts.cwd ?? process.cwd();
  const home = opts.homeDir ?? homedir();
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;

  const candidates = candidatesForScope(scope, {
    home,
    cwd,
    platform,
    env,
    systemRoot: opts.systemRoot,
  });

  const seen = new Set<string>();
  const sources: DiscoveredSource[] = [];
  for (const c of candidates) {
    const outcome = statWithCode(c.path);
    if (!outcome.ok) {
      // Surface permission errors (e.g. unreadable system configs) instead of silently skipping them.
      if (c.kind === "mcp-config" && isPermissionError(outcome.code)) {
        pushUniqueSource({ path: c.path, agent: c.agent, kind: "mcp-config" }, seen, sources);
      }
      continue;
    }
    const st = outcome.stat;
    if (c.kind === "mcp-config") {
      if (!st.isFile()) continue;
      pushUniqueSource({ path: c.path, agent: c.agent, kind: "mcp-config" }, seen, sources);
    } else if (c.kind === "skills-root" && st.isDirectory()) {
      collectSkillDirsFromRoot(c.path, c.agent, seen, sources);
    } else if (c.kind === "plugin-root" && st.isDirectory()) {
      collectPluginSourcesFromRoot(c.path, c.agent, seen, sources);
    }
  }
  return sources;
}

/** Resolves explicit user-supplied file or directory paths. Throws ScanPathError if any path is missing/unreadable. */
export function resolveExplicitSources(paths: string[], cwd: string = process.cwd()): DiscoveredSource[] {
  const seen = new Set<string>();
  const out: DiscoveredSource[] = [];

  const pushUnique = (src: DiscoveredSource) => pushUniqueSource(src, seen, out);

  for (const rawPath of paths) {
    const full = resolve(cwd, rawPath);
    let st: Stats;
    try {
      st = statSync(full);
    } catch {
      throw new ScanPathError(`Path does not exist or cannot be accessed: ${rawPath}`);
    }

    if (st.isFile()) {
      const name = basename(full).toLowerCase();
      if (name === "skill.md") {
        pushUnique({ path: full, agent: "Skill", kind: "skill-file" });
      } else if (name === "plugin.json") {
        pushUnique({ path: full, agent: inferAgentFromPath(full, "Plugin"), kind: "plugin-manifest" });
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

      const beforeCount = out.length;

      // If the directory is a plugin bundle, include its plugin.json and bundled assets.
      const manifestPath = findPluginManifestInDir(full);
      if (manifestPath) {
        const pluginAgent = inferAgentFromPath(manifestPath, "Plugin");
        pushUnique({ path: manifestPath, agent: pluginAgent, kind: "plugin-manifest" });
        collectBundledPluginAssets(full, pluginAgent, seen, out);
      }

      // Check for known project MCP configs & skill roots inside the directory.
      for (const c of projectCandidatesForDir(full)) {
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
  } else if (Array.isArray(obj.command)) {
    const parts = obj.command.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
    if (parts.length > 0) {
      spec.command = parts[0]!.trim();
      if (parts.length > 1) spec.args = parts.slice(1);
    }
  }
  if (Array.isArray(obj.args)) {
    const extraArgs = obj.args.filter((x): x is string => typeof x === "string");
    spec.args = spec.args ? [...spec.args, ...extraArgs] : extraArgs;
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

function looksLikeServerEntry(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  return (
    obj.command !== undefined ||
    obj.url !== undefined ||
    obj.serverUrl !== undefined ||
    obj.httpUrl !== undefined ||
    obj.http_url !== undefined ||
    obj.server_url !== undefined ||
    obj.type === "local" ||
    obj.type === "remote"
  );
}

function parseMcpConfig(parsed: unknown, source: DiscoveredSource): ExtractedItem[] {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new ScanPathError("expected an object at the top level");

  const root = parsed as Record<string, unknown>;
  const items: ExtractedItem[] = [];

  if (root.mcpServers) collectServerMap(root.mcpServers, source, items);
  if (root["amp.mcpServers"]) collectServerMap(root["amp.mcpServers"], source, items); // Amp
  if (root.mcp_servers) collectServerMap(root.mcp_servers, source, items); // Codex
  if (root.servers) collectServerMap(root.servers, source, items);
  if (root.mcp && typeof root.mcp === "object" && !Array.isArray(root.mcp)) {
    const mcpObj = root.mcp as Record<string, unknown>;
    if (mcpObj.servers && typeof mcpObj.servers === "object" && !Array.isArray(mcpObj.servers)) {
      collectServerMap(mcpObj.servers, source, items);
    } else {
      // OpenCode stores servers directly under `mcp.<serverName>`.
      const directServers: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(mcpObj)) {
        if (looksLikeServerEntry(v)) directServers[k] = v;
      }
      if (Object.keys(directServers).length > 0) collectServerMap(directServers, source, items);
    }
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

function parseSkillSource(source: DiscoveredSource): ExtractedItem[] {
  const targets: Target[] = [];
  const unchecked: Target[] = [];
  let skillName: string;

  if (source.kind === "skill-file") {
    const md = readFileSync(source.path, "utf8");
    const parsed = parseSkillMarkdown(md);
    skillName = parsed.name ?? basename(dirname(source.path));
    targets.push(...parsed.targets);
    unchecked.push(...parsed.uncheckedTargets);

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
      const parsed = parseSkillMarkdown(readFileSync(skillMd, "utf8"));
      if (parsed.name) skillName = parsed.name;
      targets.push(...parsed.targets);
      unchecked.push(...parsed.uncheckedTargets);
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

function stringFromField(val: unknown): string | null {
  if (typeof val === "string" && val.trim()) return val.trim();
  if (val && typeof val === "object" && !Array.isArray(val)) {
    const url = (val as Record<string, unknown>).url;
    if (typeof url === "string" && url.trim()) return url.trim();
  }
  return null;
}

function pluginBundleRoot(manifestPath: string): string {
  const parent = dirname(manifestPath);
  const parentName = basename(parent).toLowerCase();
  if (parentName === ".claude-plugin" || parentName === ".github") return dirname(parent);
  return parent;
}

/**
 * Parses a `plugin.json` manifest using an allowlist of non-secret provenance fields
 * and inline MCP server specs. Never reads `env`, `headers`, `httpHeaders`, or tokens.
 */
function parsePluginManifest(source: DiscoveredSource): ExtractedItem[] {
  const content = readFileSync(source.path, "utf8");
  const parsed = parseJsonConfig(content);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ScanPathError("expected an object at the top level");
  }

  const root = parsed as Record<string, unknown>;
  const bundleRoot = pluginBundleRoot(source.path);
  const rawName = typeof root.name === "string" && root.name.trim() ? root.name.trim() : basename(bundleRoot);
  const pluginName = sanitizeInlineText(rawName);

  const targets: Target[] = [];
  const unchecked: Target[] = [];

  for (const key of ["repository", "repo", "source", "github", "homepage", "url", "bugs"]) {
    const val = stringFromField(root[key]);
    if (!val) continue;
    const ref = githubRefFromString(val);
    if (ref) {
      targets.push({ kind: "github", ref, raw: `${ref.owner}/${ref.repo}` });
      continue;
    }
    if (key === "repository" || key === "repo" || key === "source" || key === "github") {
      const t = parseTarget(val);
      if (t?.kind === "github") targets.push(t);
    }
  }

  for (const key of ["npm", "package"]) {
    const val = root[key];
    if (typeof val === "string" && val.trim()) {
      const trimmed = val.trim();
      const t = parseTarget(trimmed.startsWith("npm:") ? trimmed : `npm:${trimmed}`);
      if (t) targets.push(t);
    }
  }

  if (typeof root.install === "string" && root.install.trim()) {
    const detailed = extractTargetsDetailed(root.install, { skipCommon: true, limit: 10 });
    targets.push(...detailed.targets);
    unchecked.push(...detailed.uncheckedTargets);
  }

  const gitCfg = join(bundleRoot, ".git", "config");
  if (existsSync(gitCfg)) {
    try {
      targets.push(...extractTargetsFromGitConfig(readFileSync(gitCfg, "utf8")));
    } catch {
      /* ignore unreadable .git/config */
    }
  }

  const inlineServers: ExtractedItem[] = [];
  if (root.mcpServers && typeof root.mcpServers === "object" && !Array.isArray(root.mcpServers)) {
    collectServerMap(root.mcpServers, source, inlineServers);
  }
  if (root.servers && typeof root.servers === "object" && !Array.isArray(root.servers)) {
    collectServerMap(root.servers, source, inlineServers);
  }
  if (root.mcp && typeof root.mcp === "object" && !Array.isArray(root.mcp)) {
    const nested = (root.mcp as Record<string, unknown>).servers;
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      collectServerMap(nested, source, inlineServers);
    }
  }

  const unique = dedupeTargetList(targets);
  const uncheckedUnique = dedupeUncheckedTargets(unchecked, unique);
  const items: ExtractedItem[] = [];

  if (unique.length > 0) {
    items.push({
      source,
      kind: "plugin",
      name: pluginName,
      targets: unique,
      ...(uncheckedUnique.length > 0 ? { truncated: true, uncheckedTargets: uncheckedUnique } : {}),
    });
  } else if (inlineServers.length === 0) {
    items.push({ source, kind: "plugin", name: pluginName, targets: [], skipReason: "local-only" });
  }

  items.push(...inlineServers);
  return items;
}

function parseDiscoveredSource(source: DiscoveredSource): ExtractedItem[] {
  if (source.kind === "skill-dir" || source.kind === "skill-file") return parseSkillSource(source);
  if (source.kind === "plugin-manifest") return parsePluginManifest(source);
  const content = readFileSync(source.path, "utf8");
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
  const sources = explicit ? resolveExplicitSources(opts.paths!, opts.cwd) : discoverLocalSources(opts);

  const itemsBySource = new Map<string, { source: DiscoveredSource; items: ExtractedItem[] }>();
  const uniqueTargets = new Map<string, Target>();
  const rawUnchecked: Target[] = [];

  const unreadable: UnreadableSource[] = [];

  for (const src of sources) {
    let items: ExtractedItem[];
    try {
      items = parseDiscoveredSource(src);
    } catch (err) {
      const error = readFailure(err);
      if (explicit) throw new ScanPathError(`Cannot read ${src.path}: ${error}`);
      // An audit must not look clean because a file was skipped.
      unreadable.push({ source: src.path, agent: src.agent, error });
      continue;
    }
    itemsBySource.set(src.path, { source: src, items });
    for (const item of items) {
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

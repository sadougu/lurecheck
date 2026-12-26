import {
  detectLang,
  extractTargets,
  extractTargetsFromArgv,
  formatResult,
  formatScanReport
} from "./chunk-A3J6TJ3S.mjs";
import {
  Checker,
  EXIT_CODES,
  Http,
  IOC_SOURCES,
  IocStore,
  VERDICT_RANK,
  checkerOptionsFromEnv,
  defaultCacheDir,
  githubRefFromString,
  mapLimited,
  parseTarget,
  refKey
} from "./chunk-EJUCMQON.mjs";

// src/scan.ts
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "fs";
import { homedir } from "os";
import { basename, dirname, extname, join, resolve } from "path";
var ScanPathError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "ScanPathError";
  }
};
function appConfigBase(home, platform, env) {
  if (platform === "darwin") return join(home, "Library", "Application Support");
  if (platform === "win32") return env.APPDATA || join(home, "AppData", "Roaming");
  return env.XDG_CONFIG_HOME || join(home, ".config");
}
function userCandidates(home, platform, env) {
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
    { path: join(home, ".agents", "skills"), agent: "Agents", kind: "skills-root" }
  ];
}
function projectCandidates(cwd) {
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
    { path: join(cwd, "skills"), agent: "Project", kind: "skills-root" }
  ];
}
function safeStat(p) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}
function canonicalPath(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}
function isSkillDirectory(dir) {
  return existsSync(join(dir, "SKILL.md")) || existsSync(join(dir, ".git", "config"));
}
function collectSkillDirsFromRoot(rootDir, agent, seen, out) {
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
function discoverLocalSources(opts = {}) {
  const scope = opts.scope ?? "all";
  const cwd = opts.cwd ?? process.cwd();
  const home = opts.homeDir ?? homedir();
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const candidates = [];
  if (scope === "user" || scope === "all") candidates.push(...userCandidates(home, platform, env));
  if (scope === "project" || scope === "all") candidates.push(...projectCandidates(cwd));
  const seen = /* @__PURE__ */ new Set();
  const sources = [];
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
function resolveExplicitSources(paths, cwd = process.cwd()) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  const pushUnique = (src) => {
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
      if (existsSync(join(full, "SKILL.md"))) {
        pushUnique({ path: full, agent: "Skill", kind: "skill-dir" });
        continue;
      }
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
      collectSkillDirsFromRoot(full, "Skill", seen, out);
      if (out.length === beforeCount && existsSync(join(full, ".git", "config"))) {
        pushUnique({ path: full, agent: "Skill", kind: "skill-dir" });
      }
      continue;
    }
    throw new ScanPathError(`Unsupported path type (not a file or directory): ${rawPath}`);
  }
  return out;
}
function inferAgentFromPath(filePath) {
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
function targetKey(t) {
  return t.kind === "github" ? `gh:${refKey(t.ref)}` : `npm:${t.name}`;
}
function targetLabel(t) {
  return t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : `npm:${t.name}`;
}
function sanitizeTarget(t) {
  if (t.kind === "github") {
    const clean = `${t.ref.owner}/${t.ref.repo}`;
    return { kind: "github", ref: t.ref, raw: clean };
  }
  return { kind: "npm", name: t.name, raw: `npm:${t.name}` };
}
function dedupeTargetList(targets) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const t of targets) {
    const clean = sanitizeTarget(t);
    const key = targetKey(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}
function pickSafeServerSpec(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw;
  const spec = {};
  if (typeof obj.command === "string" && obj.command.trim()) {
    spec.command = obj.command.trim();
  }
  if (Array.isArray(obj.args)) {
    spec.args = obj.args.filter((x) => typeof x === "string");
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
function extractTargetsFromServerSpec(spec) {
  const found = [];
  if (spec.command) {
    const argv = [spec.command, ...spec.args ?? []];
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
function collectServerMap(map, source, out, namePrefix = "") {
  if (!map || typeof map !== "object" || Array.isArray(map)) return;
  for (const [name, raw] of Object.entries(map)) {
    const spec = pickSafeServerSpec(raw);
    const fullName = namePrefix ? `${namePrefix}:${name}` : name;
    if (!spec) {
      out.push({ source, kind: "mcp-server", name: fullName, targets: [], skipReason: "local-only" });
      continue;
    }
    const { targets, skipReason } = extractTargetsFromServerSpec(spec);
    out.push({ source, kind: "mcp-server", name: fullName, targets, ...skipReason ? { skipReason } : {} });
  }
}
function parseMcpJsonContent(content, source, strict) {
  let parsed;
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
  const root = parsed;
  const items = [];
  if (root.mcpServers) collectServerMap(root.mcpServers, source, items);
  if (root.servers) collectServerMap(root.servers, source, items);
  if (root.mcp && typeof root.mcp === "object" && !Array.isArray(root.mcp)) {
    const nested = root.mcp.servers;
    if (nested) collectServerMap(nested, source, items);
  }
  if (root.projects && typeof root.projects === "object" && !Array.isArray(root.projects)) {
    for (const [projPath, projVal] of Object.entries(root.projects)) {
      if (projVal && typeof projVal === "object" && !Array.isArray(projVal)) {
        const projServers = projVal.mcpServers;
        if (projServers) collectServerMap(projServers, source, items, basename(projPath) || projPath);
      }
    }
  }
  return items;
}
function stripTomlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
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
function parseTomlStringToken(raw) {
  const s = raw.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1);
  }
  return null;
}
function parseTomlStringArray(raw) {
  const s = raw.trim();
  if (!s.startsWith("[") || !s.endsWith("]")) return null;
  const inner = s.slice(1, -1).trim();
  if (!inner) return [];
  const items = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      cur += c;
      if (c === "\\" && quote === '"' && i + 1 < inner.length) {
        cur += inner[++i];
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
function parseTomlTablePath(header) {
  const parts = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < header.length; i++) {
    const c = header[i];
    if (quote) {
      if (c === "\\" && quote === '"' && i + 1 < header.length) {
        cur += header[++i];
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
function parseCodexTomlContent(content, source, strict) {
  const servers = /* @__PURE__ */ new Map();
  const lines = content.split(/\r?\n/);
  let currentServer = null;
  let pendingKey = null;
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
    const cleaned = stripTomlComment(lines[lineIdx]).trim();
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
      if (parts.length === 2 && (parts[0] === "mcp_servers" || parts[0] === "mcpServers")) {
        currentServer = parts[1];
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
    if (key === "command") {
      const str = parseTomlStringToken(val);
      if (str) servers.get(currentServer).command = str;
    } else if (key === "url" || key === "http_url" || key === "server_url") {
      const str = parseTomlStringToken(val);
      if (str) servers.get(currentServer).url = str;
    } else if (key === "args") {
      if (val.startsWith("[") && !val.endsWith("]")) {
        pendingKey = "args";
        pendingValue = val;
      } else {
        const arr = parseTomlStringArray(val);
        if (arr) servers.get(currentServer).args = arr;
      }
    }
  }
  if (pendingKey) {
    if (strict) throw new ScanPathError(`Unterminated TOML array in ${source.path}`);
    flushPending();
  }
  const items = [];
  for (const [name, spec] of servers) {
    if (!spec.command && !spec.url) {
      items.push({ source, kind: "mcp-server", name, targets: [], skipReason: "local-only" });
      continue;
    }
    const { targets, skipReason } = extractTargetsFromServerSpec(spec);
    items.push({ source, kind: "mcp-server", name, targets, ...skipReason ? { skipReason } : {} });
  }
  return items;
}
function extractTargetsFromGitConfig(content) {
  const out = [];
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
var FRONTMATTER_PROVENANCE_KEYS = /* @__PURE__ */ new Set([
  "repository",
  "repo",
  "source",
  "homepage",
  "url",
  "github",
  "package",
  "npm",
  "install"
]);
function extractTargetsFromFrontmatter(frontmatter) {
  const targets = [];
  let name;
  for (const rawLine of frontmatter.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim().replace(/^["']|["']$/g, "");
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
function parseSkillMarkdown(content) {
  const targets = [];
  let name;
  let body = content;
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (fmMatch?.[1]) {
    const fm = extractTargetsFromFrontmatter(fmMatch[1]);
    name = fm.name;
    targets.push(...fm.targets);
    body = content.slice(fmMatch[0].length);
  }
  const fenceRe = /```([^\r\n`]*)\r?\n([\s\S]*?)```/g;
  for (const m of body.matchAll(fenceRe)) {
    const lang = (m[1] ?? "").trim().toLowerCase();
    if (lang && !["sh", "bash", "shell", "zsh", "console", "pwsh", "powershell", "cmd", "text"].includes(lang)) {
      continue;
    }
    const block = m[2] ?? "";
    const normalized = block.split(/\r?\n/).map((l) => l.replace(/^\s*\$\s+/, "")).join("\n");
    targets.push(...extractTargets(normalized, { skipCommon: true, limit: 10 }));
  }
  return { name, targets: dedupeTargetList(targets) };
}
function parseSkillSource(source, strict) {
  const targets = [];
  let skillName;
  if (source.kind === "skill-file") {
    let md;
    try {
      md = readFileSync(source.path, "utf8");
    } catch (err) {
      if (strict) throw new ScanPathError(`Cannot read ${source.path}: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
    const parsed = parseSkillMarkdown(md);
    skillName = parsed.name ?? basename(dirname(source.path));
    targets.push(...parsed.targets);
    const gitCfg = join(dirname(source.path), ".git", "config");
    if (existsSync(gitCfg)) {
      try {
        targets.push(...extractTargetsFromGitConfig(readFileSync(gitCfg, "utf8")));
      } catch {
      }
    }
  } else {
    skillName = basename(source.path);
    const gitCfg = join(source.path, ".git", "config");
    if (existsSync(gitCfg)) {
      try {
        targets.push(...extractTargetsFromGitConfig(readFileSync(gitCfg, "utf8")));
      } catch {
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
function parseDiscoveredSource(source, strict) {
  if (source.kind === "skill-dir" || source.kind === "skill-file") {
    return parseSkillSource(source, strict);
  }
  let content;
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
async function scanLocalConfigs(checker, opts = {}) {
  const explicit = Boolean(opts.paths && opts.paths.length > 0);
  const sources = explicit ? resolveExplicitSources(opts.paths, opts.cwd) : discoverLocalSources(opts);
  const itemsBySource = /* @__PURE__ */ new Map();
  const uniqueTargets = /* @__PURE__ */ new Map();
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
    return [key, result];
  });
  const resultMap = new Map(checkedList);
  const sourceReports = [];
  const allResults = [];
  const allSkipped = [];
  const verdictCounts = {};
  let worstVerdict = null;
  let totalEntries = 0;
  for (const { source, items } of itemsBySource.values()) {
    const entries = [];
    const skipped = [];
    for (const item of items) {
      totalEntries++;
      if (item.targets.length === 0) {
        const sk = {
          source: source.path,
          agent: source.agent,
          kind: item.kind,
          name: item.name,
          reason: item.skipReason ?? "no-targets"
        };
        skipped.push(sk);
        allSkipped.push(sk);
        continue;
      }
      for (const t of item.targets) {
        const res = resultMap.get(targetKey(t));
        const entry = {
          source: source.path,
          agent: source.agent,
          kind: item.kind,
          name: item.name,
          target: targetLabel(t),
          repo: res.repo,
          ...res.npmPackage ? { npmPackage: res.npmPackage } : {},
          verdict: res.verdict,
          score: res.score,
          result: res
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
      skipped
    });
  }
  return {
    scope: explicit ? "explicit" : opts.scope ?? "all",
    scannedAt: (opts.now ? opts.now() : /* @__PURE__ */ new Date()).toISOString(),
    summary: {
      sources: sourceReports.length,
      entries: totalEntries,
      targets: allResults.length,
      uniqueTargets: uniqueTargets.size,
      skipped: allSkipped.length,
      verdicts: verdictCounts,
      worstVerdict
    },
    sources: sourceReports,
    results: allResults,
    skipped: allSkipped
  };
}

// src/cli.ts
var VERSION = "0.1.4";
var HELP = `lurecheck ${VERSION} \u2014 is this repo, skill or MCP server what it claims to be?

Usage
  lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc]
      target: owner/repo, a GitHub URL, github:owner/repo, npm:<package> or a package name
  lurecheck scan [path...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc]
      audit local MCP configs and skill directories (auto-discovers when no paths are given)
  lurecheck parse "<shell command>"     show which repos/packages a command would install
  lurecheck hook                        agent hook: reads the hook JSON on stdin
  lurecheck mcp                         run the MCP server (stdio)
  lurecheck update-ioc                  refresh the public malicious-repo lists

Exit codes: 0 no lure signals \xB7 1 error/not found \xB7 2 review \xB7 3 high risk \xB7 4 incomplete
GitHub token: GITHUB_TOKEN, GH_TOKEN or \`gh auth login\` (60 \u2192 5,000 requests/hour).`;
function parseFlags(args) {
  const f = { json: false, lang: null, noIoc: false, scope: null, help: false, unknown: [], positional: [] };
  let restPositional = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (restPositional) {
      f.positional.push(a);
    } else if (a === "--") {
      restPositional = true;
    } else if (a === "--json") {
      f.json = true;
    } else if (a === "--no-ioc") {
      f.noIoc = true;
    } else if (a === "--help" || a === "-h") {
      f.help = true;
    } else if (a === "--lang") {
      f.lang = args[++i] ?? null;
    } else if (a.startsWith("--lang=")) {
      f.lang = a.slice(7);
    } else if (a === "--scope") {
      f.scope = args[++i] ?? "";
    } else if (a.startsWith("--scope=")) {
      f.scope = a.slice(8);
    } else if (a.startsWith("-")) {
      f.unknown.push(a);
    } else {
      f.positional.push(a);
    }
  }
  return f;
}
async function cmdCheck(flags) {
  if (flags.help) {
    console.log(HELP);
    return 0;
  }
  const unknown = flags.scope !== null ? [...flags.unknown, "--scope"] : flags.unknown;
  if (unknown.length > 0) {
    console.error(`lurecheck check: unknown option(s): ${unknown.join(", ")}`);
    return 1;
  }
  if (flags.positional.length === 0) {
    console.error("lurecheck check: give at least one target, e.g. lurecheck check owner/repo");
    return 1;
  }
  const lang = detectLang(flags.lang);
  const checker = new Checker({ ...checkerOptionsFromEnv(), ...flags.noIoc ? { ioc: null } : {} });
  const results = await mapLimited(flags.positional, 4, (t) => checker.check(t));
  if (flags.json || !process.stdout.isTTY) {
    process.stdout.write(`${JSON.stringify(results.length === 1 ? results[0] : results, null, 2)}
`);
  } else {
    const color = !process.env.NO_COLOR;
    process.stdout.write(`${results.map((r) => formatResult(r, lang, color)).join("\n\n")}
`);
  }
  const worst = results.reduce((w, r) => VERDICT_RANK[r.verdict] > VERDICT_RANK[w.verdict] ? r : w);
  return EXIT_CODES[worst.verdict];
}
var VALID_SCOPES = /* @__PURE__ */ new Set(["user", "project", "all"]);
async function cmdScan(flags) {
  if (flags.help) {
    console.log(HELP);
    return 0;
  }
  if (flags.unknown.length > 0) {
    console.error(`lurecheck scan: unknown option(s): ${flags.unknown.join(", ")}`);
    return 1;
  }
  let scope = "all";
  if (flags.scope !== null) {
    if (!VALID_SCOPES.has(flags.scope)) {
      console.error(`lurecheck scan: invalid --scope "${flags.scope}" (expected user, project, or all)`);
      return 1;
    }
    scope = flags.scope;
  }
  const lang = detectLang(flags.lang);
  const checker = new Checker({ ...checkerOptionsFromEnv(), ...flags.noIoc ? { ioc: null } : {} });
  let report;
  try {
    report = await scanLocalConfigs(checker, {
      paths: flags.positional.length > 0 ? flags.positional : void 0,
      scope
    });
  } catch (err) {
    if (err instanceof ScanPathError) {
      console.error(`lurecheck scan: ${err.message}`);
      return 1;
    }
    throw err;
  }
  if (flags.json || !process.stdout.isTTY) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}
`);
  } else {
    const color = !process.env.NO_COLOR;
    process.stdout.write(`${formatScanReport(report, lang, color)}
`);
  }
  return report.summary.worstVerdict ? EXIT_CODES[report.summary.worstVerdict] : 0;
}
function cmdParse(args) {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log(HELP);
    return 0;
  }
  const cmdArgs = args[0] === "--" ? args.slice(1) : args;
  const targets = extractTargets(cmdArgs.join(" "));
  process.stdout.write(`${JSON.stringify(targets, null, 2)}
`);
  return 0;
}
async function cmdUpdateIoc(args) {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return 0;
  }
  const http = new Http({ cacheDir: defaultCacheDir() });
  let failed = 0;
  for (const src of IOC_SOURCES) {
    try {
      const { response } = await http.get(src.url, { Accept: "text/plain" }, 0);
      if (response.status !== 200) {
        failed++;
        console.error(`\u2716 ${src.id}: HTTP ${response.status}`);
      }
    } catch (err) {
      failed++;
      console.error(`\u2716 ${src.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const store = await IocStore.load(http);
  const sources = [...store.loaded, ...store.stale.map((id) => `${id} (stale)`)];
  console.log(`IOC entries: ${store.size.toLocaleString("en")} from ${sources.join(", ") || "none"}`);
  for (const src of IOC_SOURCES) console.log(`  \xB7 ${src.attribution}`);
  return failed ? 1 : 0;
}
async function main(argv) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "check":
      return cmdCheck(parseFlags(rest));
    case "scan":
      return cmdScan(parseFlags(rest));
    case "parse":
      return cmdParse(rest);
    case "hook": {
      const { runHook } = await import("./hook-XLDJTDVY.mjs");
      return runHook(rest);
    }
    case "mcp": {
      const { runMcpServer } = await import("./mcp-7I5QEB6N.mjs");
      await runMcpServer();
      return -1;
    }
    case "update-ioc":
      return cmdUpdateIoc(rest);
    case "--version":
    case "-v":
      console.log(VERSION);
      return 0;
    case void 0:
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return 0;
    default:
      return cmdCheck(parseFlags(argv));
  }
}

export {
  ScanPathError,
  scanLocalConfigs,
  VERSION,
  main
};

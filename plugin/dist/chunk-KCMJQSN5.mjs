import {
  detectLang,
  formatResult,
  formatScanReport
} from "./chunk-BTWOALUM.mjs";
import {
  Checker,
  ConfigError,
  EXIT_CODES,
  HOOK_EXTRACT_OPTIONS,
  Http,
  IOC_SOURCES,
  IocStore,
  VERDICT_RANK,
  checkerOptionsFromConfig,
  checkerOptionsFromEnv,
  cliHelpText,
  cliInvalidScopeError,
  cliLangError,
  cliMinPackageAgeError,
  cliMissingFlagValueError,
  cliMissingParseCommandError,
  cliMissingTargetError,
  cliUnknownCommandError,
  cliUnknownOptionsError,
  decideLocal,
  defaultCacheDir,
  extractTargets,
  extractTargetsDetailed,
  extractTargetsFromArgvDetailed,
  formatTargetLabel,
  formatUpdateIocSummary,
  githubRefFromString,
  isTopLevelTargetShortcut,
  levenshtein,
  loadConfig,
  localizedConfigSyntaxError,
  localizedConfigTopLevelObjectError,
  localizedScanCwdEmpty,
  localizedScanCwdNotDirectory,
  localizedScanCwdNotFound,
  localizedScanPathNotFound,
  localizedScanUnsupportedPathType,
  localizedUnexpectedContentError,
  mapLimited,
  parseLang,
  parseMinPackageAgeHours,
  parseTarget,
  refKey,
  runLocalMarkdownRules,
  sanitizeInlineText
} from "./chunk-6PZNSWA2.mjs";

// src/scan.ts
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "fs";
import { homedir } from "os";
import { basename, dirname, extname, join, resolve } from "path";

// src/config-parse.ts
var ConfigSyntaxError = class extends Error {
  constructor(line) {
    const localized = localizedConfigSyntaxError(line);
    super(localized.en);
    this.line = line;
    this.name = "ConfigSyntaxError";
    this.localized = localized;
  }
  line;
  localized;
};
function stripJsonExtras(s) {
  const out = s.split("");
  let last = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      for (i++; i < s.length && s[i] !== '"'; i++) if (s[i] === "\\") i++;
      last = i;
    } else if (c === "/" && (s[i + 1] === "/" || s[i + 1] === "*")) {
      const line = s[i + 1] === "/";
      const found = s.indexOf(line ? "\n" : "*/", i + 2);
      const end = found === -1 ? s.length : line ? found : found + 2;
      for (; i < end; i++) if (s[i] !== "\n") out[i] = " ";
      i--;
    } else if (!/\s/.test(c)) {
      if ((c === "]" || c === "}") && out[last] === ",") out[last] = " ";
      last = i;
    }
  }
  return out.join("");
}
function parseJsonConfig(content) {
  const text = content.replace(/^\ufeff/, "");
  try {
    return JSON.parse(text);
  } catch {
    try {
      return JSON.parse(stripJsonExtras(text));
    } catch (err) {
      const at = /position (\d+)/.exec(err instanceof Error ? err.message : "")?.[1];
      throw new ConfigSyntaxError(at ? text.slice(0, Number(at)).split("\n").length : null);
    }
  }
}
var TOML_ESCAPES = {
  b: "\b",
  t: "	",
  n: "\n",
  f: "\f",
  r: "\r",
  e: "\x1B",
  '"': '"',
  "\\": "\\"
};
var TOML_MAX_DEPTH = 50;
var TomlReader = class {
  constructor(s) {
    this.s = s;
  }
  s;
  i = 0;
  read() {
    const root = /* @__PURE__ */ Object.create(null);
    let table = root;
    for (this.skipBlank(); this.i < this.s.length; this.skipBlank()) {
      if (this.take("[[")) {
        const path = this.key();
        this.expect("]]");
        const parent = this.descend(root, path.slice(0, -1));
        const name = path[path.length - 1];
        if (!Array.isArray(parent[name])) parent[name] = [];
        table = /* @__PURE__ */ Object.create(null);
        parent[name].push(table);
      } else if (this.take("[")) {
        const path = this.key();
        this.expect("]");
        table = this.descend(root, path);
      } else {
        this.pair(table, 0);
      }
      this.skipSpace();
      if (this.i < this.s.length && !/[\r\n#]/.test(this.s[this.i])) this.fail();
    }
    return root;
  }
  fail() {
    throw new ConfigSyntaxError(this.s.slice(0, this.i).split("\n").length);
  }
  take(token) {
    if (!this.s.startsWith(token, this.i)) return false;
    this.i += token.length;
    return true;
  }
  expect(token) {
    this.skipSpace();
    if (!this.take(token)) this.fail();
  }
  skipSpace() {
    while (this.s[this.i] === " " || this.s[this.i] === "	") this.i++;
  }
  skipBlank() {
    for (; this.i < this.s.length; this.i++) {
      if (this.s[this.i] === "#") {
        const end = this.s.indexOf("\n", this.i);
        this.i = end === -1 ? this.s.length : end;
      }
      if (this.i < this.s.length && !/\s/.test(this.s[this.i])) return;
    }
  }
  descend(from, path) {
    let t = from;
    for (const part of path) {
      let next = t[part];
      if (Array.isArray(next)) next = next[next.length - 1];
      if (next === void 0) next = t[part] = /* @__PURE__ */ Object.create(null);
      if (next === null || typeof next !== "object") this.fail();
      t = next;
    }
    return t;
  }
  key() {
    const path = [];
    do {
      this.skipSpace();
      const c = this.s[this.i];
      if (c === '"' || c === "'") {
        path.push(this.string());
      } else {
        const start = this.i;
        while (/[\w-]/.test(this.s[this.i] ?? "")) this.i++;
        if (this.i === start) this.fail();
        path.push(this.s.slice(start, this.i));
      }
      this.skipSpace();
    } while (this.take("."));
    return path;
  }
  pair(table, depth) {
    const path = this.key();
    this.expect("=");
    this.skipSpace();
    this.descend(table, path.slice(0, -1))[path[path.length - 1]] = this.value(depth);
  }
  value(depth) {
    if (depth > TOML_MAX_DEPTH) this.fail();
    const c = this.s[this.i];
    if (c === '"' || c === "'") return this.string();
    if (this.take("[")) {
      const items = [];
      for (this.skipBlank(); !this.take("]"); this.skipBlank()) {
        items.push(this.value(depth + 1));
        this.skipBlank();
        if (!this.take(",") && this.s[this.i] !== "]") this.fail();
      }
      return items;
    }
    if (this.take("{")) {
      const table = /* @__PURE__ */ Object.create(null);
      for (this.skipBlank(); !this.take("}"); this.skipBlank()) {
        this.pair(table, depth + 1);
        this.skipBlank();
        if (!this.take(",") && this.s[this.i] !== "}") this.fail();
      }
      return table;
    }
    const start = this.i;
    while (this.i < this.s.length && !/[,\]}\r\n#]/.test(this.s[this.i])) this.i++;
    const raw = this.s.slice(start, this.i).trim();
    if (!raw) this.fail();
    return raw;
  }
  string() {
    const quote = this.s[this.i];
    const multiline = this.s.startsWith(quote.repeat(3), this.i);
    const close = multiline ? quote.repeat(3) : quote;
    this.i += close.length;
    if (multiline && !this.take("\n")) this.take("\r\n");
    let out = "";
    while (!this.s.startsWith(close, this.i)) {
      const c = this.s[this.i];
      if (c === void 0 || c === "\n" && !multiline) this.fail();
      this.i++;
      out += c === "\\" && quote === '"' ? this.escape() : c;
    }
    this.i += close.length;
    for (; multiline && this.s[this.i] === quote; this.i++) out += quote;
    return out;
  }
  escape() {
    const c = this.s[this.i++] ?? this.fail();
    const known = TOML_ESCAPES[c];
    if (known !== void 0) return known;
    if (c === "u" || c === "U") {
      const start = this.i;
      this.i += c === "u" ? 4 : 8;
      const hex = this.s.slice(start, this.i);
      const code = /^[0-9a-f]+$/i.test(hex) ? parseInt(hex, 16) : Infinity;
      if (code > 1114111) this.fail();
      return String.fromCodePoint(code);
    }
    if (!/\s/.test(c)) this.fail();
    while (/\s/.test(this.s[this.i] ?? "")) this.i++;
    return "";
  }
};
function parseTomlConfig(content) {
  return new TomlReader(content.replace(/^\ufeff/, "")).read();
}

// src/scan.ts
var ScanPathError = class extends Error {
  localized;
  constructor(localized) {
    super(localized.en);
    this.name = "ScanPathError";
    this.localized = localized;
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
      throw new ScanPathError(localizedScanPathNotFound(rawPath));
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
    throw new ScanPathError(localizedScanUnsupportedPathType(rawPath));
  }
  return out;
}
function inferAgentFromPath(filePath) {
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
function targetKey(t) {
  return t.kind === "github" ? `gh:${refKey(t.ref)}` : `${t.kind}:${t.name}`;
}
function sanitizeTarget(t) {
  const raw = formatTargetLabel(t);
  return t.kind === "github" ? { kind: "github", ref: t.ref, raw } : { kind: t.kind, name: t.name, raw };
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
function dedupeUncheckedTargets(unchecked, checked) {
  const seen = /* @__PURE__ */ new Set();
  for (const t of checked) {
    seen.add(targetKey(sanitizeTarget(t)));
  }
  const out = [];
  for (const t of unchecked) {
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
var UNSUPPORTED_LAUNCHERS = {
  docker: /^(run|pull)$/,
  podman: /^(run|pull)$/,
  dnx: /^/
};
function usesUnsupportedLauncher(argv) {
  const words = argv.flatMap((a) => a.split(/\s+/)).filter(Boolean);
  return words.slice(0, 4).some((w, i) => {
    const name = (w.split(/[\\/]/).pop() ?? w).toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
    const fetches = Object.hasOwn(UNSUPPORTED_LAUNCHERS, name) ? UNSUPPORTED_LAUNCHERS[name] : void 0;
    return fetches !== void 0 && words.slice(i + 1).some((arg) => fetches.test(arg));
  });
}
function extractTargetsFromServerSpec(spec) {
  const found = [];
  const unchecked = [];
  if (spec.command) {
    const argv = [spec.command, ...spec.args ?? []];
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
  if (spec.command && usesUnsupportedLauncher([spec.command, ...spec.args ?? []])) {
    return { targets: [], truncated: false, uncheckedTargets: [], skipReason: "unsupported-source" };
  }
  return {
    targets: [],
    truncated: false,
    uncheckedTargets: [],
    skipReason: spec.url && !spec.command ? "non-github-url" : "local-only"
  };
}
function collectServerMap(map, source, out, namePrefix = "") {
  if (!map || typeof map !== "object" || Array.isArray(map)) return;
  for (const [name, raw] of Object.entries(map)) {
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
      ...truncated ? { truncated, uncheckedTargets } : {},
      ...skipReason ? { skipReason } : {}
    });
  }
}
function parseMcpConfig(parsed, source) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new ScanPathError(localizedConfigTopLevelObjectError());
  const root = parsed;
  const items = [];
  if (root.mcpServers) collectServerMap(root.mcpServers, source, items);
  if (root.mcp_servers) collectServerMap(root.mcp_servers, source, items);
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
  const unchecked = [];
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
var ALLOWED_FENCE_LANGS = /* @__PURE__ */ new Set(["sh", "bash", "shell", "zsh", "console", "pwsh", "powershell", "cmd", "text"]);
var OPEN_FENCE_RE = /^[ \t]*(`{3,}|~{3,})(.*)$/;
var CLOSE_FENCE_RE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;
function extractFencedCodeBlocks(body) {
  const blocks = [];
  let openChar = null;
  let openLen = 0;
  let openLang = "";
  let currentLines = [];
  for (const line of body.split(/\r?\n/)) {
    if (openChar === null) {
      const m = OPEN_FENCE_RE.exec(line);
      if (!m) continue;
      const fence = m[1];
      const char = fence[0];
      const info = m[2] ?? "";
      if (char === "`" && info.includes("`")) continue;
      const firstToken = info.trim().split(/\s+/)[0] ?? "";
      openChar = char;
      openLen = fence.length;
      openLang = firstToken.toLowerCase();
      currentLines = [];
      continue;
    }
    const closeMatch = CLOSE_FENCE_RE.exec(line);
    if (closeMatch && closeMatch[1][0] === openChar && closeMatch[1].length >= openLen) {
      blocks.push({ lang: openLang, content: currentLines.join("\n") });
      openChar = null;
      openLen = 0;
      openLang = "";
      currentLines = [];
      continue;
    }
    currentLines.push(line);
  }
  if (openChar !== null) {
    blocks.push({ lang: openLang, content: currentLines.join("\n") });
  }
  return blocks;
}
function parseSkillMarkdown(content) {
  const targets = [];
  const unchecked = [];
  let name;
  let body = content;
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (fmMatch?.[1]) {
    const fm = extractTargetsFromFrontmatter(fmMatch[1]);
    name = fm.name;
    targets.push(...fm.targets);
    unchecked.push(...fm.uncheckedTargets);
    body = content.slice(fmMatch[0].length);
  }
  for (const { lang, content: block } of extractFencedCodeBlocks(body)) {
    if (lang && !ALLOWED_FENCE_LANGS.has(lang)) {
      continue;
    }
    const normalized = block.split(/\r?\n/).map((l) => l.replace(/^\s*\$\s+/, "")).join("\n");
    const detailed = extractTargetsDetailed(normalized, { skipCommon: true, limit: 10 });
    targets.push(...detailed.targets);
    unchecked.push(...detailed.uncheckedTargets);
  }
  const unique = dedupeTargetList(targets);
  const uncheckedUnique = dedupeUncheckedTargets(unchecked, unique);
  return { name, targets: unique, truncated: uncheckedUnique.length > 0, uncheckedTargets: uncheckedUnique };
}
function parseSkillSource(source) {
  const targets = [];
  const unchecked = [];
  let skillName;
  let localMarkdown;
  if (source.kind === "skill-file") {
    const md = readFileSync(source.path, "utf8");
    localMarkdown = md;
    const parsed = parseSkillMarkdown(md);
    skillName = parsed.name ?? basename(dirname(source.path));
    targets.push(...parsed.targets);
    unchecked.push(...parsed.uncheckedTargets);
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
      const md = readFileSync(skillMd, "utf8");
      localMarkdown = md;
      const parsed = parseSkillMarkdown(md);
      if (parsed.name) skillName = parsed.name;
      targets.push(...parsed.targets);
      unchecked.push(...parsed.uncheckedTargets);
    }
  }
  skillName = sanitizeInlineText(skillName);
  const unique = dedupeTargetList(targets);
  const uncheckedUnique = dedupeUncheckedTargets(unchecked, unique);
  if (unique.length === 0) {
    if (localMarkdown !== void 0) {
      return [{ source, kind: "skill", name: skillName, targets: [], localMarkdown }];
    }
    return [{ source, kind: "skill", name: skillName, targets: [], skipReason: "local-only" }];
  }
  return [
    {
      source,
      kind: "skill",
      name: skillName,
      targets: unique,
      ...localMarkdown !== void 0 ? { localMarkdown } : {},
      ...uncheckedUnique.length > 0 ? { truncated: true, uncheckedTargets: uncheckedUnique } : {}
    }
  ];
}
function readFailure(err) {
  if (err instanceof ConfigSyntaxError || err instanceof ScanPathError) return err.localized;
  const code = err?.code;
  if (typeof code === "string") return { en: code, zh: code };
  return localizedUnexpectedContentError();
}
function parseDiscoveredSource(source) {
  if (source.kind === "skill-dir" || source.kind === "skill-file") return parseSkillSource(source);
  const content = readFileSync(source.path, "utf8");
  const toml = extname(source.path).toLowerCase() === ".toml";
  return parseMcpConfig(toml ? parseTomlConfig(content) : parseJsonConfig(content), source);
}
var LOCAL_SKILL_TARGET = "local:SKILL.md";
function checkLocalSkillMarkdown(markdown, checkedAt, ref, checker) {
  const disabledRules = checker?.disabledRules;
  const thresholds = checker?.thresholds;
  const evidence = runLocalMarkdownRules(markdown, ref, { disabledRules });
  const { verdict, score, scoreBreakdown, risk, trust, coverage, apiCalls } = decideLocal(evidence, { thresholds });
  return {
    target: LOCAL_SKILL_TARGET,
    repo: null,
    verdict,
    score,
    scoreBreakdown,
    evidence: risk,
    trust,
    coverage,
    apiCalls,
    checkedAt,
    ...disabledRules && disabledRules.size > 0 ? { suppressedRules: [...disabledRules].sort() } : {}
  };
}
function resolveValidatedCwd(rawCwd) {
  if (!rawCwd.trim()) {
    throw new ScanPathError(localizedScanCwdEmpty());
  }
  const full = resolve(rawCwd);
  let st;
  try {
    st = statSync(full);
  } catch {
    throw new ScanPathError(localizedScanCwdNotFound(rawCwd));
  }
  if (!st.isDirectory()) {
    throw new ScanPathError(localizedScanCwdNotDirectory(rawCwd));
  }
  return full;
}
async function scanLocalConfigs(checker, opts = {}) {
  const explicit = Boolean(opts.paths && opts.paths.length > 0);
  const scope = opts.scope ?? "all";
  const validatedCwd = opts.cwd !== void 0 ? resolveValidatedCwd(opts.cwd) : void 0;
  const effectiveCwd = validatedCwd ?? process.cwd();
  const sources = explicit ? resolveExplicitSources(opts.paths, validatedCwd) : discoverLocalSources({ ...opts, scope, cwd: effectiveCwd });
  const itemsBySource = /* @__PURE__ */ new Map();
  const uniqueTargets = /* @__PURE__ */ new Map();
  const rawUnchecked = [];
  const unreadable = [];
  for (const src of sources) {
    let items;
    try {
      items = parseDiscoveredSource(src);
    } catch (err) {
      const failure = readFailure(err);
      unreadable.push({ source: src.path, agent: src.agent, error: failure.en, errorLocalized: failure });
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
  const uncheckedTargets = dedupeUncheckedTargets(rawUnchecked, uniqueTargets.values()).map(
    (t) => formatTargetLabel(t)
  );
  const truncated = uncheckedTargets.length > 0;
  const targetEntries = [...uniqueTargets.entries()];
  const concurrency = opts.concurrency ?? 4;
  const checkedList = await mapLimited(targetEntries, concurrency, async ([key, target]) => {
    const result = await checker.check(target);
    return [key, result];
  });
  const resultMap = new Map(checkedList);
  const scannedAt = (opts.now ? opts.now() : /* @__PURE__ */ new Date()).toISOString();
  const sourceReports = [];
  const allResults = [];
  const allSkipped = [];
  const verdictCounts = {};
  let worstVerdict = null;
  let totalEntries = 0;
  let localEntryCount = 0;
  const recordEntry = (entries, entry) => {
    entries.push(entry);
    allResults.push(entry);
    verdictCounts[entry.verdict] = (verdictCounts[entry.verdict] ?? 0) + 1;
    if (!worstVerdict || VERDICT_RANK[entry.verdict] > VERDICT_RANK[worstVerdict]) {
      worstVerdict = entry.verdict;
    }
  };
  for (const { source, items } of itemsBySource.values()) {
    const entries = [];
    const skipped = [];
    for (const item of items) {
      totalEntries++;
      if (item.targets.length === 0) {
        if (item.localMarkdown !== void 0) {
          const localRes = checkLocalSkillMarkdown(item.localMarkdown, scannedAt, null, checker);
          recordEntry(entries, {
            source: source.path,
            agent: source.agent,
            kind: item.kind,
            name: item.name,
            target: LOCAL_SKILL_TARGET,
            repo: null,
            verdict: localRes.verdict,
            score: localRes.score,
            result: localRes
          });
          localEntryCount++;
          continue;
        }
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
        recordEntry(entries, {
          source: source.path,
          agent: source.agent,
          kind: item.kind,
          name: item.name,
          target: formatTargetLabel(t),
          repo: res.repo,
          ...res.npmPackage ? { npmPackage: res.npmPackage } : {},
          ...res.pypiPackage ? { pypiPackage: res.pypiPackage } : {},
          verdict: res.verdict,
          score: res.score,
          result: res
        });
      }
      if (item.localMarkdown !== void 0) {
        const githubRef = item.targets.find((t) => t.kind === "github")?.ref ?? null;
        const localRes = checkLocalSkillMarkdown(item.localMarkdown, scannedAt, githubRef, checker);
        if (localRes.evidence.length > 0) {
          recordEntry(entries, {
            source: source.path,
            agent: source.agent,
            kind: item.kind,
            name: item.name,
            target: LOCAL_SKILL_TARGET,
            repo: null,
            verdict: localRes.verdict,
            score: localRes.score,
            result: localRes
          });
          localEntryCount++;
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
    scope: explicit ? "explicit" : scope,
    scannedAt,
    ...!explicit && (scope === "project" || scope === "all") ? { cwd: effectiveCwd } : {},
    summary: {
      sources: sourceReports.length,
      unreadable: unreadable.length,
      entries: totalEntries,
      targets: allResults.length,
      uniqueTargets: uniqueTargets.size + localEntryCount,
      skipped: allSkipped.length,
      truncated,
      uncheckedTargets: uncheckedTargets.length,
      verdicts: verdictCounts,
      worstVerdict
    },
    sources: sourceReports,
    results: allResults,
    skipped: allSkipped,
    unreadable,
    truncated,
    uncheckedTargets
  };
}

// src/cli.ts
var VERSION = "0.1.9";
var LANG_TOKEN_RE = /^[a-z]{2,3}(?:[-_][a-z0-9]{2,4})*$/i;
function applyLangValue(f, raw) {
  if (raw === null || !raw.trim()) {
    f.langError = { kind: "missing" };
    return;
  }
  const parsed = parseLang(raw);
  if (parsed) {
    f.lang = parsed;
    f.langError = null;
  } else {
    f.langError = { kind: "unsupported", value: raw };
  }
}
function applyMinPackageAgeValue(f, raw) {
  if (raw === null || !raw.trim()) {
    f.minPackageAgeHoursError = { kind: "missing" };
    return;
  }
  const parsed = parseMinPackageAgeHours(raw);
  if (parsed !== null) {
    f.minPackageAgeHours = parsed;
    f.minPackageAgeHoursError = null;
  } else {
    f.minPackageAgeHoursError = { kind: "invalid", value: raw };
  }
}
function parseFlags(args) {
  const f = {
    json: false,
    lang: null,
    langError: null,
    noIoc: false,
    minPackageAgeHours: null,
    minPackageAgeHoursError: null,
    configPath: null,
    configPathMissing: false,
    noRepoConfig: false,
    ignoreRules: [],
    ignoreRuleMissing: false,
    scope: null,
    help: false,
    unknown: [],
    positional: []
  };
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
    } else if (a === "--no-repo-config") {
      f.noRepoConfig = true;
    } else if (a === "--config") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        f.configPathMissing = true;
      } else {
        i++;
        f.configPath = next;
        f.configPathMissing = false;
      }
    } else if (a.startsWith("--config=")) {
      const val = a.slice("--config=".length).trim();
      if (!val) {
        f.configPathMissing = true;
      } else {
        f.configPath = val;
        f.configPathMissing = false;
      }
    } else if (a === "--ignore-rule") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        f.ignoreRuleMissing = true;
      } else {
        i++;
        f.ignoreRules.push(next);
      }
    } else if (a.startsWith("--ignore-rule=")) {
      const val = a.slice("--ignore-rule=".length).trim();
      if (!val) {
        f.ignoreRuleMissing = true;
      } else {
        f.ignoreRules.push(val);
      }
    } else if (a === "--help" || a === "-h") {
      f.help = true;
    } else if (a === "--lang") {
      const next = args[i + 1];
      if (!next || next.startsWith("-") || !LANG_TOKEN_RE.test(next)) {
        applyLangValue(f, null);
      } else {
        i++;
        applyLangValue(f, next);
      }
    } else if (a.startsWith("--lang=")) {
      applyLangValue(f, a.slice(7));
    } else if (a === "--min-package-age-hours") {
      const next = args[i + 1];
      if (!next || next.startsWith("-") && !/^-\d/.test(next)) {
        applyMinPackageAgeValue(f, null);
      } else {
        i++;
        applyMinPackageAgeValue(f, next);
      }
    } else if (a.startsWith("--min-package-age-hours=")) {
      applyMinPackageAgeValue(f, a.slice("--min-package-age-hours=".length));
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
function validateCommandFlags(command, flags, allowScope) {
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(cliHelpText(VERSION, lang));
    return { ok: false, exitCode: 0 };
  }
  if (flags.langError) {
    console.error(cliLangError(command, flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return { ok: false, exitCode: 1 };
  }
  if (flags.minPackageAgeHoursError) {
    console.error(
      cliMinPackageAgeError(
        command,
        flags.minPackageAgeHoursError.kind === "missing" ? null : flags.minPackageAgeHoursError.value,
        lang
      )
    );
    return { ok: false, exitCode: 1 };
  }
  if (flags.configPathMissing) {
    console.error(cliMissingFlagValueError(command, "--config", lang));
    return { ok: false, exitCode: 1 };
  }
  if (flags.ignoreRuleMissing) {
    console.error(cliMissingFlagValueError(command, "--ignore-rule", lang));
    return { ok: false, exitCode: 1 };
  }
  const unknown = !allowScope && flags.scope !== null ? [...flags.unknown, "--scope"] : flags.unknown;
  if (unknown.length > 0) {
    console.error(cliUnknownOptionsError(command, unknown, lang));
    return { ok: false, exitCode: 1 };
  }
  return { ok: true, lang };
}
async function cmdCheck(flags) {
  const guard = validateCommandFlags("check", flags, false);
  if (!guard.ok) return guard.exitCode;
  const { lang } = guard;
  if (flags.positional.length === 0) {
    console.error(cliMissingTargetError(lang));
    return 1;
  }
  let config;
  try {
    config = loadConfig({
      configPath: flags.configPath,
      noRepoConfig: flags.noRepoConfig,
      ignoreRules: flags.ignoreRules,
      strict: true
    });
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`lurecheck check: ${err.message}`);
      return 1;
    }
    throw err;
  }
  for (const warning of config.warnings) {
    process.stderr.write(`${warning}
`);
  }
  const checker = new Checker({
    ...checkerOptionsFromConfig(config),
    ...checkerOptionsFromEnv(),
    ...flags.noIoc ? { ioc: null } : {},
    ...flags.minPackageAgeHours !== null ? { minPackageAgeHours: flags.minPackageAgeHours } : {}
  });
  let results;
  try {
    results = await mapLimited(flags.positional, 4, (t) => checker.check(t));
  } finally {
    checker.dispose();
  }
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
  const guard = validateCommandFlags("scan", flags, true);
  if (!guard.ok) return guard.exitCode;
  const { lang } = guard;
  let scope = "all";
  if (flags.scope !== null) {
    if (!VALID_SCOPES.has(flags.scope)) {
      console.error(cliInvalidScopeError(flags.scope, lang));
      return 1;
    }
    scope = flags.scope;
  }
  let config;
  try {
    config = loadConfig({
      configPath: flags.configPath,
      noRepoConfig: flags.noRepoConfig,
      ignoreRules: flags.ignoreRules,
      strict: true
    });
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`lurecheck scan: ${err.message}`);
      return 1;
    }
    throw err;
  }
  for (const warning of config.warnings) {
    process.stderr.write(`${warning}
`);
  }
  const checker = new Checker({
    ...checkerOptionsFromConfig(config),
    ...checkerOptionsFromEnv(),
    ...flags.noIoc ? { ioc: null } : {},
    ...flags.minPackageAgeHours !== null ? { minPackageAgeHours: flags.minPackageAgeHours } : {}
  });
  let report;
  try {
    report = await scanLocalConfigs(checker, {
      paths: flags.positional.length > 0 ? flags.positional : void 0,
      scope
    });
  } catch (err) {
    if (err instanceof ScanPathError) {
      console.error(`lurecheck scan: ${err.localized[lang]}`);
      return 1;
    }
    throw err;
  } finally {
    checker.dispose();
  }
  if (flags.json || !process.stdout.isTTY) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}
`);
  } else {
    const color = !process.env.NO_COLOR;
    process.stdout.write(`${formatScanReport(report, lang, color)}
`);
  }
  const code = report.summary.worstVerdict ? EXIT_CODES[report.summary.worstVerdict] : 0;
  return code === 0 && (report.unreadable.length > 0 || report.truncated) ? EXIT_CODES.incomplete : code;
}
function cmdParse(args) {
  let mode = "hook";
  let sawDoubleDash = false;
  let i = 0;
  while (i < args.length) {
    const a = args[i];
    if (a === "--") {
      sawDoubleDash = true;
      i++;
      break;
    }
    if (a === "--all") {
      mode = "all";
      i++;
    } else if (a === "--hook") {
      mode = "hook";
      i++;
    } else if (i === 0 && args.length === 1 && (a === "--help" || a === "-h")) {
      console.log(cliHelpText(VERSION, detectLang(null)));
      return 0;
    } else {
      break;
    }
  }
  let cmdArgs = args.slice(i);
  if (!sawDoubleDash && cmdArgs.length >= 2 && /\s/.test(cmdArgs[0]) && cmdArgs.slice(1).every((a) => a === "--all" || a === "--hook")) {
    for (const flag of cmdArgs.slice(1)) mode = flag === "--all" ? "all" : "hook";
    cmdArgs = [cmdArgs[0]];
  }
  if (cmdArgs.length === 0 || cmdArgs.every((a) => !a.trim())) {
    console.error(cliMissingParseCommandError(detectLang(null)));
    return 1;
  }
  const targets = mode === "all" ? extractTargets(cmdArgs.join(" ")) : extractTargets(cmdArgs.join(" "), HOOK_EXTRACT_OPTIONS);
  process.stdout.write(`${JSON.stringify(targets, null, 2)}
`);
  return 0;
}
async function cmdUpdateIoc(flags) {
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(cliHelpText(VERSION, lang));
    return 0;
  }
  if (flags.langError) {
    console.error(cliLangError("update-ioc", flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return 1;
  }
  const unknown = [
    ...flags.unknown,
    ...flags.json ? ["--json"] : [],
    ...flags.noIoc ? ["--no-ioc"] : [],
    ...flags.noRepoConfig ? ["--no-repo-config"] : [],
    ...flags.configPath !== null || flags.configPathMissing ? ["--config"] : [],
    ...flags.ignoreRules.length > 0 || flags.ignoreRuleMissing ? ["--ignore-rule"] : [],
    ...flags.scope !== null ? ["--scope"] : []
  ];
  if (unknown.length > 0) {
    console.error(cliUnknownOptionsError("update-ioc", unknown, lang));
    return 1;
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
  console.log(formatUpdateIocSummary(store.size, store.loaded, store.stale, lang));
  for (const src of IOC_SOURCES) console.log(`  \xB7 ${src.attribution}`);
  return failed ? 1 : 0;
}
var KNOWN_COMMANDS = ["check", "scan", "parse", "hook", "mcp", "update-ioc", "help", "--version", "--help"];
function suggestCommand(raw) {
  const lower = raw.toLowerCase();
  if (lower.length >= 3) {
    const prefixMatch = KNOWN_COMMANDS.find((c) => c.startsWith(`${lower}-`));
    if (prefixMatch) return prefixMatch;
  }
  let best = null;
  let bestDist = 3;
  for (const candidate of KNOWN_COMMANDS) {
    const d = levenshtein(lower, candidate);
    if (d < bestDist) {
      bestDist = d;
      best = candidate;
    }
  }
  return best;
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
      const { runHook } = await import("./hook-X2HKKPRD.mjs");
      return runHook(rest);
    }
    case "mcp": {
      const { runMcpServer } = await import("./mcp-MXVPD3P5.mjs");
      await runMcpServer();
      return -1;
    }
    case "update-ioc":
      return cmdUpdateIoc(parseFlags(rest));
    case "--version":
    case "-v":
      console.log(VERSION);
      return 0;
    case void 0:
    case "help":
    case "--help":
    case "-h": {
      const helpFlags = parseFlags(rest);
      console.log(cliHelpText(VERSION, helpFlags.lang ?? detectLang(null)));
      return 0;
    }
    default: {
      const flags = parseFlags(argv);
      const first = flags.positional[0];
      if (first === void 0 || isTopLevelTargetShortcut(first)) return cmdCheck(flags);
      console.error(cliUnknownCommandError(first, suggestCommand(first), flags.lang ?? detectLang(null)));
      return 1;
    }
  }
}

export {
  ScanPathError,
  scanLocalConfigs,
  VERSION,
  main
};

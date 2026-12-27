import {
  detectLang,
  formatResult,
  formatScanReport
} from "./chunk-JVE6DUYY.mjs";
import {
  Checker,
  EXIT_CODES,
  Http,
  IOC_SOURCES,
  IocStore,
  VERDICT_RANK,
  checkerOptionsFromEnv,
  cliFileReadError,
  cliFormatConflictError,
  cliHelpText,
  cliInvalidFailOnError,
  cliInvalidFormatError,
  cliInvalidScopeError,
  cliLangError,
  cliMissingFlagValueError,
  cliMissingTargetError,
  cliOutputWriteError,
  cliUnknownOptionsError,
  defaultCacheDir,
  evaluateExitCode,
  extractTargets,
  extractTargetsDetailed,
  extractTargetsFromArgvDetailed,
  githubRefFromString,
  isFailOnLevel,
  localizeCheckError,
  mapLimited,
  parseLang,
  parseTarget,
  refKey,
  sanitizeInlineText,
  worstResult
} from "./chunk-POJJPLUJ.mjs";

// src/scan.ts
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "fs";
import { homedir } from "os";
import { basename, dirname, extname, join, resolve } from "path";

// src/config-parse.ts
var ConfigSyntaxError = class extends Error {
  constructor(line) {
    super(line === null ? "syntax error" : `syntax error at line ${line}`);
    this.line = line;
    this.name = "ConfigSyntaxError";
  }
  line;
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
function targetLabel(t) {
  return t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : `${t.kind}:${t.name}`;
}
function sanitizeTarget(t) {
  if (t.kind === "github") {
    const clean = `${t.ref.owner}/${t.ref.repo}`;
    return { kind: "github", ref: t.ref, raw: clean };
  }
  return { kind: t.kind, name: t.name, raw: `${t.kind}:${t.name}` };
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
    throw new ScanPathError("expected an object at the top level");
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
  if (source.kind === "skill-file") {
    const md = readFileSync(source.path, "utf8");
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
      ...uncheckedUnique.length > 0 ? { truncated: true, uncheckedTargets: uncheckedUnique } : {}
    }
  ];
}
function readFailure(err) {
  if (err instanceof ConfigSyntaxError || err instanceof ScanPathError) return err.message;
  const code = err?.code;
  return typeof code === "string" ? code : "unexpected content";
}
function parseDiscoveredSource(source) {
  if (source.kind === "skill-dir" || source.kind === "skill-file") return parseSkillSource(source);
  const content = readFileSync(source.path, "utf8");
  const toml = extname(source.path).toLowerCase() === ".toml";
  return parseMcpConfig(toml ? parseTomlConfig(content) : parseJsonConfig(content), source);
}
async function scanLocalConfigs(checker, opts = {}) {
  const explicit = Boolean(opts.paths && opts.paths.length > 0);
  const sources = explicit ? resolveExplicitSources(opts.paths, opts.cwd) : discoverLocalSources(opts);
  const itemsBySource = /* @__PURE__ */ new Map();
  const uniqueTargets = /* @__PURE__ */ new Map();
  const rawUnchecked = [];
  const unreadable = [];
  for (const src of sources) {
    let items;
    try {
      items = parseDiscoveredSource(src);
    } catch (err) {
      const error = readFailure(err);
      if (explicit) throw new ScanPathError(`Cannot read ${src.path}: ${error}`);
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
          ...res.pypiPackage ? { pypiPackage: res.pypiPackage } : {},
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
      unreadable: unreadable.length,
      entries: totalEntries,
      targets: allResults.length,
      uniqueTargets: uniqueTargets.size,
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
import { mkdirSync, readFileSync as readFileSync2, writeFileSync } from "fs";
import { dirname as dirname2 } from "path";

// src/sarif.ts
import { createHash } from "crypto";
var SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";
var SARIF_VERSION = "2.1.0";
var LURECHECK_INFO_URI = "https://github.com/sadougu/lurecheck";
var INFO_RULE_META = {
  incomplete: {
    id: "LURECHECK_INCOMPLETE",
    title: {
      en: "Check incomplete \u2014 not enough data for a verdict",
      zh: "\u68C0\u67E5\u672A\u5B8C\u6210 \u2014\u2014 \u6570\u636E\u4E0D\u5168\uFF0C\u65E0\u6CD5\u7ED9\u51FA\u7ED3\u8BBA"
    }
  },
  "not-found": {
    id: "LURECHECK_NOT_FOUND",
    title: {
      en: "Target repository or package not found",
      zh: "\u627E\u4E0D\u5230\u76EE\u6807\u4ED3\u5E93\u6216\u5305"
    }
  },
  error: {
    id: "LURECHECK_ERROR",
    title: {
      en: "Check failed with an error",
      zh: "\u68C0\u67E5\u8FC7\u7A0B\u4E2D\u51FA\u9519"
    }
  }
};
function evidenceToSarifLevel(e) {
  return e.severity === "critical" ? "error" : "warning";
}
function normalizeArtifactUri(raw) {
  const cleaned = raw.replace(/\\/g, "/").replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "").replace(/^\/+/, "").replace(/\.\.(\/|$)/g, "");
  return cleaned || "lurecheck-target";
}
function buildLocation(result, origin) {
  const canonical = result.repo ?? result.target;
  const logicalKind = result.npmPackage || result.pypiPackage ? "package" : "repository";
  const physicalLocation = origin ? {
    artifactLocation: { uri: normalizeArtifactUri(origin.file) },
    region: { startLine: Math.max(1, origin.line) }
  } : {
    artifactLocation: { uri: normalizeArtifactUri(canonical) },
    region: { startLine: 1 }
  };
  return {
    physicalLocation,
    logicalLocations: [
      {
        name: result.target,
        fullyQualifiedName: canonical,
        kind: logicalKind
      }
    ]
  };
}
function fingerprint(ruleId, canonicalTarget) {
  return createHash("sha256").update(`${ruleId}\0${canonicalTarget}`).digest("hex").slice(0, 32);
}
function formatSarif(results, opts) {
  const lang = opts.lang ?? "en";
  const rulesById = /* @__PURE__ */ new Map();
  const sarifResults = [];
  const verdictCounts = {};
  for (const result of results) {
    verdictCounts[result.verdict] = (verdictCounts[result.verdict] ?? 0) + 1;
    const origin = opts.targetOrigins?.get(result.target);
    const canonical = result.repo ?? result.target;
    const location = buildLocation(result, origin);
    const riskEvidence = result.evidence.filter((e) => e.severity !== "trust");
    for (const ev of riskEvidence) {
      const level = evidenceToSarifLevel(ev);
      const title = sanitizeInlineText(ev.title[lang], 240);
      const detail = sanitizeInlineText(ev.detail[lang], 600);
      if (!rulesById.has(ev.ruleId)) {
        rulesById.set(ev.ruleId, {
          id: ev.ruleId,
          name: ev.ruleId,
          shortDescription: { text: title },
          helpUri: `${LURECHECK_INFO_URI}#detection-rules`,
          defaultConfiguration: { level },
          properties: {
            tags: ["security", "supply-chain"],
            severity: ev.severity,
            weight: ev.weight
          }
        });
      }
      sarifResults.push({
        ruleId: ev.ruleId,
        level,
        message: { text: `${canonical}: ${title}. ${detail}` },
        locations: [location],
        partialFingerprints: {
          primaryLocationLineHash: fingerprint(ev.ruleId, canonical)
        },
        properties: {
          target: result.target,
          repo: result.repo,
          verdict: result.verdict,
          score: result.score,
          severity: ev.severity,
          weight: ev.weight,
          ...ev.data ? { data: ev.data } : {}
        }
      });
    }
    if (riskEvidence.length === 0 && (result.verdict === "incomplete" || result.verdict === "not-found" || result.verdict === "error")) {
      const meta = INFO_RULE_META[result.verdict];
      const title = meta.title[lang];
      if (!rulesById.has(meta.id)) {
        rulesById.set(meta.id, {
          id: meta.id,
          name: meta.id,
          shortDescription: { text: title },
          helpUri: LURECHECK_INFO_URI,
          defaultConfiguration: { level: "note" },
          properties: {
            tags: ["security", "supply-chain"]
          }
        });
      }
      const localizedErr = localizeCheckError(result, lang);
      const missingText = result.verdict === "incomplete" && result.coverage.missing.length > 0 ? `missing: ${result.coverage.missing.join(", ")}` : void 0;
      const detail = localizedErr ?? missingText ?? title;
      sarifResults.push({
        ruleId: meta.id,
        level: "note",
        message: { text: `${canonical}: ${sanitizeInlineText(detail, 600)}` },
        locations: [location],
        partialFingerprints: {
          primaryLocationLineHash: fingerprint(meta.id, canonical)
        },
        properties: {
          target: result.target,
          repo: result.repo,
          verdict: result.verdict,
          score: result.score,
          ...result.failureReason ? { failureReason: result.failureReason } : {}
        }
      });
    }
  }
  const worst = worstResult(results);
  return {
    $schema: SARIF_SCHEMA,
    version: SARIF_VERSION,
    runs: [
      {
        tool: {
          driver: {
            name: "lurecheck",
            version: opts.version,
            informationUri: LURECHECK_INFO_URI,
            rules: [...rulesById.values()]
          }
        },
        results: sarifResults,
        properties: {
          worstVerdict: worst?.verdict ?? null,
          checkedTargets: results.length,
          verdicts: verdictCounts
        }
      }
    ]
  };
}

// src/cli.ts
var VERSION = "0.1.6";
var VALID_FORMATS = /* @__PURE__ */ new Set(["text", "json", "sarif"]);
var LANG_TOKEN_RE = /^[a-z]{2,3}(?:[-_][a-z0-9]{2,4})*$/i;
function parseTargetLines(content) {
  const entries = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    entries.push({ target: trimmed, line: i + 1 });
  }
  return entries;
}
async function readStdinStream() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
function parseFlags(args) {
  const f = {
    json: false,
    format: null,
    formatMissing: false,
    output: null,
    outputMissing: false,
    files: [],
    fileMissing: false,
    failOn: null,
    failOnMissing: false,
    lang: null,
    langError: null,
    noIoc: false,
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
    } else if (a === "-") {
      f.positional.push(a);
    } else if (a === "--json") {
      f.json = true;
    } else if (a === "--format") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        f.formatMissing = true;
      } else {
        i++;
        f.format = next;
        f.formatMissing = false;
      }
    } else if (a.startsWith("--format=")) {
      const raw = a.slice(9);
      if (!raw.trim()) {
        f.formatMissing = true;
      } else {
        f.format = raw;
        f.formatMissing = false;
      }
    } else if (a === "--output" || a === "-o") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        f.outputMissing = true;
      } else {
        i++;
        f.output = next;
        f.outputMissing = false;
      }
    } else if (a.startsWith("--output=") || a.startsWith("-o=")) {
      const raw = a.slice(a.indexOf("=") + 1);
      if (!raw.trim()) {
        f.outputMissing = true;
      } else {
        f.output = raw;
        f.outputMissing = false;
      }
    } else if (a === "--file") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        f.fileMissing = true;
      } else {
        i++;
        f.files.push(next);
      }
    } else if (a.startsWith("--file=")) {
      const raw = a.slice(7);
      if (!raw.trim()) {
        f.fileMissing = true;
      } else {
        f.files.push(raw);
      }
    } else if (a === "--fail-on") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        f.failOnMissing = true;
      } else {
        i++;
        f.failOn = next;
        f.failOnMissing = false;
      }
    } else if (a.startsWith("--fail-on=")) {
      const raw = a.slice(10);
      if (!raw.trim()) {
        f.failOnMissing = true;
      } else {
        f.failOn = raw;
        f.failOnMissing = false;
      }
    } else if (a === "--no-ioc") {
      f.noIoc = true;
    } else if (a === "--help" || a === "-h") {
      f.help = true;
    } else if (a === "--lang") {
      const next = args[i + 1];
      if (!next || next.startsWith("-") || !LANG_TOKEN_RE.test(next)) {
        f.langError = { kind: "missing" };
      } else {
        i++;
        const parsed = parseLang(next);
        if (parsed) {
          f.lang = parsed;
          f.langError = null;
        } else {
          f.langError = { kind: "unsupported", value: next };
        }
      }
    } else if (a.startsWith("--lang=")) {
      const raw = a.slice(7);
      if (!raw.trim()) {
        f.langError = { kind: "missing" };
      } else {
        const parsed = parseLang(raw);
        if (parsed) {
          f.lang = parsed;
          f.langError = null;
        } else {
          f.langError = { kind: "unsupported", value: raw };
        }
      }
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
async function cmdCheck(flags, io) {
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(cliHelpText(VERSION, lang));
    return 0;
  }
  if (flags.langError) {
    console.error(cliLangError("check", flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return 1;
  }
  const unknown = flags.scope !== null ? [...flags.unknown, "--scope"] : flags.unknown;
  if (unknown.length > 0) {
    console.error(cliUnknownOptionsError("check", unknown, lang));
    return 1;
  }
  if (flags.formatMissing) {
    console.error(cliMissingFlagValueError("check", "--format", lang));
    return 1;
  }
  if (flags.format !== null && !VALID_FORMATS.has(flags.format)) {
    console.error(cliInvalidFormatError(flags.format, lang));
    return 1;
  }
  if (flags.json && flags.format !== null && flags.format !== "json") {
    console.error(cliFormatConflictError(flags.format, lang));
    return 1;
  }
  if (flags.failOnMissing) {
    console.error(cliMissingFlagValueError("check", "--fail-on", lang));
    return 1;
  }
  let failOn = null;
  if (flags.failOn !== null) {
    if (!isFailOnLevel(flags.failOn)) {
      console.error(cliInvalidFailOnError(flags.failOn, lang));
      return 1;
    }
    failOn = flags.failOn;
  }
  if (flags.outputMissing) {
    console.error(cliMissingFlagValueError("check", "--output", lang));
    return 1;
  }
  if (flags.fileMissing) {
    console.error(cliMissingFlagValueError("check", "--file", lang));
    return 1;
  }
  const targets = [];
  const seen = /* @__PURE__ */ new Set();
  const targetOrigins = /* @__PURE__ */ new Map();
  const addTarget = (raw, origin) => {
    const t = raw.trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    targets.push(t);
    if (origin) targetOrigins.set(t, origin);
  };
  let stdinRead = false;
  let stdinEntries = [];
  for (const arg of flags.positional) {
    if (arg === "-") {
      if (!stdinRead) {
        stdinRead = true;
        const content = await (io?.readStdin ? io.readStdin() : readStdinStream());
        stdinEntries = parseTargetLines(content);
      }
      for (const entry of stdinEntries) addTarget(entry.target);
    } else {
      addTarget(arg);
    }
  }
  for (const filePath of flags.files) {
    let content;
    try {
      content = readFileSync2(filePath, "utf8");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(cliFileReadError(filePath, msg, lang));
      return 1;
    }
    for (const entry of parseTargetLines(content)) {
      addTarget(entry.target, { file: filePath, line: entry.line });
    }
  }
  if (targets.length === 0) {
    console.error(cliMissingTargetError(lang));
    return 1;
  }
  const checker = new Checker({ ...checkerOptionsFromEnv(), ...flags.noIoc ? { ioc: null } : {} });
  const results = await mapLimited(targets, 4, (t) => checker.check(t));
  const format = flags.format !== null ? flags.format : flags.json || !process.stdout.isTTY ? "json" : "text";
  let rendered;
  if (format === "sarif") {
    const sarif = formatSarif(results, { version: VERSION, lang, targetOrigins });
    rendered = `${JSON.stringify(sarif, null, 2)}
`;
  } else if (format === "json") {
    rendered = `${JSON.stringify(results.length === 1 ? results[0] : results, null, 2)}
`;
  } else {
    const color = flags.output === null && Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
    rendered = `${results.map((r) => formatResult(r, lang, color)).join("\n\n")}
`;
  }
  if (flags.output !== null) {
    try {
      mkdirSync(dirname2(flags.output), { recursive: true });
      writeFileSync(flags.output, rendered, "utf8");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(cliOutputWriteError(flags.output, msg, lang));
      return 1;
    }
  } else {
    process.stdout.write(rendered);
  }
  return evaluateExitCode(results, failOn);
}
var VALID_SCOPES = /* @__PURE__ */ new Set(["user", "project", "all"]);
async function cmdScan(flags) {
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(cliHelpText(VERSION, lang));
    return 0;
  }
  if (flags.langError) {
    console.error(cliLangError("scan", flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return 1;
  }
  const checkOnlyFlags = [];
  if (flags.format !== null || flags.formatMissing) checkOnlyFlags.push("--format");
  if (flags.failOn !== null || flags.failOnMissing) checkOnlyFlags.push("--fail-on");
  if (flags.output !== null || flags.outputMissing) checkOnlyFlags.push("--output");
  if (flags.files.length > 0 || flags.fileMissing) checkOnlyFlags.push("--file");
  const unknown = [...flags.unknown, ...checkOnlyFlags];
  if (unknown.length > 0) {
    console.error(cliUnknownOptionsError("scan", unknown, lang));
    return 1;
  }
  let scope = "all";
  if (flags.scope !== null) {
    if (!VALID_SCOPES.has(flags.scope)) {
      console.error(cliInvalidScopeError(flags.scope, lang));
      return 1;
    }
    scope = flags.scope;
  }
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
  const code = report.summary.worstVerdict ? EXIT_CODES[report.summary.worstVerdict] : 0;
  return code === 0 && (report.unreadable.length > 0 || report.truncated) ? EXIT_CODES.incomplete : code;
}
function cmdParse(args) {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log(cliHelpText(VERSION, detectLang(null)));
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
    console.log(cliHelpText(VERSION, detectLang(null)));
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
async function main(argv, io) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "check":
      return cmdCheck(parseFlags(rest), io);
    case "scan":
      return cmdScan(parseFlags(rest));
    case "parse":
      return cmdParse(rest);
    case "hook": {
      const { runHook } = await import("./hook-LBV5M3DG.mjs");
      return runHook(rest);
    }
    case "mcp": {
      const { runMcpServer } = await import("./mcp-LKWFUSSA.mjs");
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
    case "-h": {
      const helpFlags = parseFlags(rest);
      console.log(cliHelpText(VERSION, helpFlags.lang ?? detectLang(null)));
      return 0;
    }
    default:
      return cmdCheck(parseFlags(argv), io);
  }
}

export {
  ScanPathError,
  scanLocalConfigs,
  VERSION,
  main
};

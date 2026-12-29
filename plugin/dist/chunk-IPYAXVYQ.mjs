import {
  detectLang,
  formatResult,
  formatScanReport,
  runHookOnInput
} from "./chunk-XM2LFNYT.mjs";
import {
  Checker,
  EXIT_CODES,
  Http,
  IOC_SOURCES,
  IocStore,
  VERDICT_RANK,
  checkerOptionsFromEnv,
  cliHelpText,
  cliInvalidScopeError,
  cliInvalidSetupScopeError,
  cliInvalidSetupTargetError,
  cliLangError,
  cliMissingTargetError,
  cliUnknownOptionsError,
  defaultCacheDir,
  discoverTokenAsync,
  doctorHelpText,
  extractTargets,
  extractTargetsDetailed,
  extractTargetsFromArgvDetailed,
  githubRefFromString,
  mapLimited,
  parseLang,
  parseTarget,
  refKey,
  sanitizeInlineText,
  setupHelpText
} from "./chunk-7OPMN5QL.mjs";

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

// src/doctor.ts
import { existsSync as existsSync3, readFileSync as readFileSync3 } from "fs";
import { homedir as homedir3 } from "os";
import { isAbsolute, resolve as resolve3 } from "path";

// src/setup.ts
import {
  accessSync,
  existsSync as existsSync2,
  constants as fsConstants,
  mkdirSync,
  readFileSync as readFileSync2,
  realpathSync as realpathSync2,
  renameSync,
  rmSync,
  statSync as statSync2,
  writeFileSync
} from "fs";
import { homedir as homedir2 } from "os";
import { delimiter, dirname as dirname2, join as join2, resolve as resolve2 } from "path";
var VALID_SETUP_TARGETS = ["cursor", "codex", "all"];
var VALID_SETUP_SCOPES = ["user", "project"];
var SetupConfigError = class extends Error {
  constructor(filePath, message) {
    super(`${filePath}: ${message}`);
    this.filePath = filePath;
    this.name = "SetupConfigError";
  }
  filePath;
};
function resolveCodexHome(homeDir, env = process.env) {
  const raw = env.CODEX_HOME?.trim();
  return raw ? resolve2(raw) : join2(homeDir, ".codex");
}
function getAgentConfigPaths(agent, scope, opts = {}) {
  const cwd = opts.cwd ?? process.cwd();
  const home = opts.homeDir ?? homedir2();
  const env = opts.env ?? process.env;
  if (agent === "cursor") {
    const base2 = scope === "project" ? join2(cwd, ".cursor") : join2(home, ".cursor");
    return { hooksPath: join2(base2, "hooks.json"), mcpPath: join2(base2, "mcp.json") };
  }
  const base = scope === "project" ? join2(cwd, ".codex") : resolveCodexHome(home, env);
  return { hooksPath: join2(base, "hooks.json"), mcpPath: join2(base, "config.toml") };
}
var EPHEMERAL_NPX_RE = /(?:^|[\\/])(?:_npx|pnpm[\\/]dlx|yarn[\\/]dlx|bunx)(?:[\\/]|$)/i;
function isEphemeralNpxPath(p) {
  return EPHEMERAL_NPX_RE.test(p);
}
function safeRealpath(p) {
  try {
    return realpathSync2(p);
  } catch {
    return resolve2(p);
  }
}
function isExecutableFile(p, platform) {
  try {
    const st = statSync2(p);
    if (!st.isFile()) return false;
    if (platform === "win32") return true;
    accessSync(p, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}
function findBinaryOnPath(name, env = process.env, platform = process.platform) {
  const pathEnv = env.PATH ?? env.Path ?? "";
  if (!pathEnv) return null;
  const dirs = pathEnv.split(delimiter).filter(Boolean);
  const candidates = platform === "win32" ? [`${name}.cmd`, `${name}.exe`, `${name}.bat`, name] : [name];
  for (const dir of dirs) {
    for (const candidate of candidates) {
      const full = join2(dir, candidate);
      if (isExecutableFile(full, platform)) return full;
    }
  }
  return null;
}
function quoteCommandArg(arg) {
  return `"${arg.replace(/["\\]/g, "\\$&")}"`;
}
function resolveDirectCommand(opts = {}) {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const pathBin = opts.pathBinary !== void 0 ? opts.pathBinary : findBinaryOnPath("lurecheck", env, platform);
  if (pathBin) {
    const realBin = safeRealpath(pathBin);
    const ephemeral2 = isEphemeralNpxPath(pathBin) || isEphemeralNpxPath(realBin);
    if (!ephemeral2) {
      return {
        hookCommandFor: (agent) => `lurecheck hook --agent ${agent}`,
        mcpCommand: "lurecheck",
        mcpArgs: ["mcp"],
        strategy: "path-binary",
        resolvedPath: realBin,
        isEphemeralNpx: false
      };
    }
  }
  const rawCliPath = opts.cliPath ?? process.argv[1] ?? resolve2("dist", "cli.mjs");
  const resolvedCli = safeRealpath(rawCliPath);
  const ephemeral = isEphemeralNpxPath(rawCliPath) || isEphemeralNpxPath(resolvedCli);
  const quoted = quoteCommandArg(resolvedCli);
  return {
    hookCommandFor: (agent) => `node ${quoted} hook --agent ${agent}`,
    mcpCommand: "node",
    mcpArgs: [resolvedCli, "mcp"],
    strategy: "node-script",
    resolvedPath: resolvedCli,
    isEphemeralNpx: ephemeral
  };
}
function tokenizeHookCommand(cmd) {
  const tokens = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      if (c === "\\" && quote === '"' && i + 1 < cmd.length) {
        cur += cmd[++i];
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
      cur += cmd[++i];
    } else {
      cur += c;
    }
  }
  if (cur) tokens.push(cur);
  let start = 0;
  while (start < tokens.length) {
    const t = tokens[start];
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
function basenameLower(p) {
  const base = p.split(/[\\/]/).pop() ?? p;
  return base.toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
}
function isLurecheckHookCommand(cmd) {
  const tokens = tokenizeHookCommand(cmd);
  if (tokens.length < 2) return false;
  const bin = basenameLower(tokens[0]);
  if (bin === "lurecheck") {
    return tokens.includes("hook");
  }
  if (bin === "node" || bin === "nodejs") {
    const script = tokens[1] ?? "";
    const scriptNorm = script.replace(/\\/g, "/").toLowerCase();
    const isLurecheckScript = scriptNorm.includes("lurecheck") || scriptNorm.endsWith("/cli.mjs") || scriptNorm === "cli.mjs";
    return isLurecheckScript && tokens.slice(2).includes("hook");
  }
  if (bin === "npx" || bin === "bunx" || (bin === "pnpm" || bin === "yarn") && tokens[1] === "dlx") {
    const hookIdx = tokens.indexOf("hook");
    if (hookIdx === -1) return false;
    return tokens.slice(1, hookIdx).some((t) => /^lurecheck(?:@.+)?$/i.test(t));
  }
  return false;
}
function parseJsonObject(content, filePath) {
  if (content === null || !content.trim()) return {};
  let parsed;
  try {
    parsed = parseJsonConfig(content);
  } catch (err) {
    if (err instanceof ConfigSyntaxError) throw new SetupConfigError(filePath, err.message);
    throw new SetupConfigError(filePath, "invalid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SetupConfigError(filePath, "expected a JSON object at top level");
  }
  return parsed;
}
function isPlainObject(v) {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}
function isCursorLurecheckEntry(entry) {
  return isPlainObject(entry) && typeof entry.command === "string" && isLurecheckHookCommand(entry.command);
}
function mergeCursorHooksJson(existingContent, command, filePath = "hooks.json") {
  const existed = existingContent !== null;
  const root = parseJsonObject(existingContent, filePath);
  if (root.version === void 0) root.version = 1;
  const hooks = isPlainObject(root.hooks) ? { ...root.hooks } : {};
  const list = Array.isArray(hooks.beforeShellExecution) ? [...hooks.beforeShellExecution] : [];
  const desired = { command, timeout: 30 };
  const nextList = [];
  let replaced = false;
  for (const item of list) {
    if (isCursorLurecheckEntry(item)) {
      if (!replaced) {
        const existingObj = item;
        nextList.push({ ...existingObj, command, timeout: existingObj.timeout ?? 30 });
        replaced = true;
      }
      continue;
    }
    nextList.push(item);
  }
  if (!replaced) nextList.push(desired);
  hooks.beforeShellExecution = nextList;
  root.hooks = hooks;
  const nextContent = `${JSON.stringify(root, null, 2)}
`;
  const changed = !existed || nextContent !== existingContent;
  return { content: nextContent, changed, existed };
}
function removeCursorHooksJson(existingContent, filePath = "hooks.json") {
  if (existingContent === null) return { content: null, changed: false };
  const root = parseJsonObject(existingContent, filePath);
  if (!isPlainObject(root.hooks) || !Array.isArray(root.hooks.beforeShellExecution)) {
    return { content: existingContent, changed: false };
  }
  const orig = root.hooks.beforeShellExecution;
  const filtered = orig.filter((item) => !isCursorLurecheckEntry(item));
  if (filtered.length === orig.length) return { content: existingContent, changed: false };
  root.hooks = { ...root.hooks, beforeShellExecution: filtered };
  return { content: `${JSON.stringify(root, null, 2)}
`, changed: true };
}
function isCodexLurecheckSubHook(entry) {
  return isPlainObject(entry) && typeof entry.command === "string" && isLurecheckHookCommand(entry.command);
}
function mergeCodexHooksJson(existingContent, command, filePath = "hooks.json") {
  const existed = existingContent !== null;
  const root = parseJsonObject(existingContent, filePath);
  const hooks = isPlainObject(root.hooks) ? { ...root.hooks } : {};
  const preToolUse = Array.isArray(hooks.PreToolUse) ? [...hooks.PreToolUse] : [];
  const desiredSubHook = { type: "command", command, timeout: 30 };
  const nextPreToolUse = [];
  let replaced = false;
  for (const matcherEntry of preToolUse) {
    if (!isPlainObject(matcherEntry) || !Array.isArray(matcherEntry.hooks)) {
      nextPreToolUse.push(matcherEntry);
      continue;
    }
    const subHooks = [];
    let hadLurecheck = false;
    for (const sub of matcherEntry.hooks) {
      if (isCodexLurecheckSubHook(sub)) {
        hadLurecheck = true;
        if (!replaced && matcherEntry.matcher === "Bash") {
          const existingSub = sub;
          subHooks.push({
            ...existingSub,
            type: "command",
            command,
            timeout: existingSub.timeout ?? 30
          });
          replaced = true;
        }
        continue;
      }
      subHooks.push(sub);
    }
    if (hadLurecheck && subHooks.length === 0) {
      continue;
    }
    nextPreToolUse.push({ ...matcherEntry, hooks: subHooks });
  }
  if (!replaced) {
    nextPreToolUse.push({
      matcher: "Bash",
      hooks: [desiredSubHook]
    });
  }
  hooks.PreToolUse = nextPreToolUse;
  root.hooks = hooks;
  const nextContent = `${JSON.stringify(root, null, 2)}
`;
  const changed = !existed || nextContent !== existingContent;
  return { content: nextContent, changed, existed };
}
function removeCodexHooksJson(existingContent, filePath = "hooks.json") {
  if (existingContent === null) return { content: null, changed: false };
  const root = parseJsonObject(existingContent, filePath);
  if (!isPlainObject(root.hooks) || !Array.isArray(root.hooks.PreToolUse)) {
    return { content: existingContent, changed: false };
  }
  let removedAny = false;
  const nextPreToolUse = [];
  for (const matcherEntry of root.hooks.PreToolUse) {
    if (!isPlainObject(matcherEntry) || !Array.isArray(matcherEntry.hooks)) {
      nextPreToolUse.push(matcherEntry);
      continue;
    }
    const filtered = matcherEntry.hooks.filter((sub) => !isCodexLurecheckSubHook(sub));
    if (filtered.length !== matcherEntry.hooks.length) {
      removedAny = true;
      if (filtered.length === 0) continue;
      nextPreToolUse.push({ ...matcherEntry, hooks: filtered });
    } else {
      nextPreToolUse.push(matcherEntry);
    }
  }
  if (!removedAny) return { content: existingContent, changed: false };
  root.hooks = { ...root.hooks, PreToolUse: nextPreToolUse };
  return { content: `${JSON.stringify(root, null, 2)}
`, changed: true };
}
function mergeCursorMcpJson(existingContent, spec, filePath = "mcp.json") {
  const existed = existingContent !== null;
  const root = parseJsonObject(existingContent, filePath);
  const servers = isPlainObject(root.mcpServers) ? { ...root.mcpServers } : {};
  const existingEntry = isPlainObject(servers.lurecheck) ? servers.lurecheck : {};
  servers.lurecheck = {
    ...existingEntry,
    command: spec.command,
    args: spec.args
  };
  root.mcpServers = servers;
  const nextContent = `${JSON.stringify(root, null, 2)}
`;
  const changed = !existed || nextContent !== existingContent;
  return { content: nextContent, changed, existed };
}
function removeCursorMcpJson(existingContent, filePath = "mcp.json") {
  if (existingContent === null) return { content: null, changed: false };
  const root = parseJsonObject(existingContent, filePath);
  if (!isPlainObject(root.mcpServers) || !Object.hasOwn(root.mcpServers, "lurecheck")) {
    return { content: existingContent, changed: false };
  }
  const servers = { ...root.mcpServers };
  delete servers.lurecheck;
  root.mcpServers = servers;
  return { content: `${JSON.stringify(root, null, 2)}
`, changed: true };
}
var TOML_TABLE_HEADER_RE = /^\s*\[/;
var CODEX_LURECHECK_HEADER_RE = /^\s*\[\s*mcp_servers\.(?:lurecheck|"lurecheck"|'lurecheck')\s*\](?:\s*#.*)?$/;
var CODEX_LURECHECK_SUBTABLE_RE = /^\s*\[\s*mcp_servers\.(?:lurecheck|"lurecheck"|'lurecheck')\s*\..*\](?:\s*#.*)?$/;
function tomlString(s) {
  return JSON.stringify(s);
}
function tomlStringArray(items) {
  return `[${items.map(tomlString).join(", ")}]`;
}
function validateToml(content, filePath) {
  try {
    parseTomlConfig(content);
  } catch (err) {
    if (err instanceof ConfigSyntaxError) throw new SetupConfigError(filePath, err.message);
    throw new SetupConfigError(filePath, "invalid TOML");
  }
}
function mergeCodexMcpToml(existingContent, spec, filePath = "config.toml") {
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
  const hadTrailingNewline = lines.length > 0 && lines[lines.length - 1] === "";
  if (hadTrailingNewline) lines.pop();
  const headerIdx = lines.findIndex((line) => CODEX_LURECHECK_HEADER_RE.test(line));
  if (headerIdx !== -1) {
    let sectionEnd = lines.length;
    for (let i = headerIdx + 1; i < lines.length; i++) {
      if (TOML_TABLE_HEADER_RE.test(lines[i])) {
        sectionEnd = i;
        break;
      }
    }
    let commandIdx = -1;
    let argsIdx = -1;
    for (let i = headerIdx + 1; i < sectionEnd; i++) {
      const trimmed = lines[i].trim();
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
    const nextContent2 = `${lines.join(eol)}${eol}`;
    validateToml(nextContent2, filePath);
    return { content: nextContent2, changed: nextContent2 !== existingContent, existed };
  }
  if (lines.length > 0 && lines[lines.length - 1].trim() !== "") {
    lines.push("");
  }
  lines.push("[mcp_servers.lurecheck]", commandLine, argsLine);
  const nextContent = `${lines.join(eol)}${eol}`;
  validateToml(nextContent, filePath);
  return { content: nextContent, changed: nextContent !== existingContent, existed };
}
function removeCodexMcpToml(existingContent, filePath = "config.toml") {
  if (existingContent === null) return { content: null, changed: false };
  if (existingContent.trim()) validateToml(existingContent, filePath);
  const eol = existingContent.includes("\r\n") ? "\r\n" : "\n";
  const lines = existingContent.split(/\r?\n/);
  const hadTrailingNewline = lines.length > 0 && lines[lines.length - 1] === "";
  if (hadTrailingNewline) lines.pop();
  const out = [];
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
  while (out.length > 0 && out[out.length - 1].trim() === "") out.pop();
  const nextContent = out.length === 0 ? "" : `${out.join(eol)}${eol}`;
  if (nextContent.trim()) validateToml(nextContent, filePath);
  return { content: nextContent, changed: true };
}
function readFileOrNull(filePath) {
  if (!existsSync2(filePath)) return null;
  return readFileSync2(filePath, "utf8");
}
function writeFileAtomic(filePath, content) {
  const dir = dirname2(filePath);
  if (!existsSync2(dir)) mkdirSync(dir, { recursive: true });
  const tmpPath = join2(dir, `.${filePath.split(/[\\/]/).pop()}.lurecheck-${process.pid}-${Date.now()}.tmp`);
  try {
    writeFileSync(tmpPath, content, "utf8");
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
    }
    throw err;
  }
}
function runSetup(opts) {
  const scope = opts.scope ?? "user";
  const mcp = Boolean(opts.mcp);
  const dryRun = Boolean(opts.dryRun);
  const uninstall = Boolean(opts.uninstall);
  const agents = opts.target === "all" ? ["cursor", "codex"] : [opts.target];
  const cmd = resolveDirectCommand({
    env: opts.env,
    platform: opts.platform,
    cliPath: opts.cliPath,
    pathBinary: opts.pathBinary
  });
  const changes = [];
  const warnings = [];
  const nextSteps = [];
  if (!uninstall && cmd.isEphemeralNpx) {
    warnings.push({
      code: "ephemeral-npx-path",
      en: `lurecheck is running from a temporary npx cache (${cmd.resolvedPath}). Install globally (\`npm install -g lurecheck\`) or point to a stable local bundle, then re-run \`lurecheck setup ${opts.target}\` so hooks do not break when the cache is cleared.`,
      zh: `\u5F53\u524D lurecheck \u8FD0\u884C\u5728\u4E34\u65F6 npx \u7F13\u5B58\u8DEF\u5F84\uFF08${cmd.resolvedPath}\uFF09\u3002\u5EFA\u8BAE\u5168\u5C40\u5B89\u88C5\uFF08\`npm install -g lurecheck\`\uFF09\u6216\u4F7F\u7528\u7A33\u5B9A\u7684\u672C\u5730\u6784\u5EFA\u8DEF\u5F84\uFF0C\u7136\u540E\u91CD\u65B0\u8FD0\u884C \`lurecheck setup ${opts.target}\`\uFF0C\u907F\u514D\u7F13\u5B58\u6E05\u7406\u540E\u94A9\u5B50\u5931\u6548\u3002`
    });
  }
  for (const agent of agents) {
    const paths = getAgentConfigPaths(agent, scope, {
      cwd: opts.cwd,
      homeDir: opts.homeDir,
      env: opts.env
    });
    const existingHooks = readFileOrNull(paths.hooksPath);
    if (uninstall) {
      const res = agent === "cursor" ? removeCursorHooksJson(existingHooks, paths.hooksPath) : removeCodexHooksJson(existingHooks, paths.hooksPath);
      if (res.changed && res.content !== null) {
        if (!dryRun) writeFileAtomic(paths.hooksPath, res.content);
        changes.push({ agent, kind: "hooks", path: paths.hooksPath, action: "remove", content: res.content });
      } else {
        changes.push({ agent, kind: "hooks", path: paths.hooksPath, action: "unchanged" });
      }
    } else {
      const hookCmd = cmd.hookCommandFor(agent);
      const res = agent === "cursor" ? mergeCursorHooksJson(existingHooks, hookCmd, paths.hooksPath) : mergeCodexHooksJson(existingHooks, hookCmd, paths.hooksPath);
      const action = !res.changed ? "unchanged" : res.existed ? "update" : "create";
      if (res.changed && !dryRun) writeFileAtomic(paths.hooksPath, res.content);
      changes.push({
        agent,
        kind: "hooks",
        path: paths.hooksPath,
        action,
        ...res.changed ? { content: res.content } : {}
      });
      if (agent === "codex") {
        nextSteps.push({
          agent: "codex",
          en: "Run `/hooks` in Codex and trust the lurecheck hook (Codex skips unreviewed hooks).",
          zh: "\u5728 Codex \u4E2D\u8FD0\u884C `/hooks` \u5E76\u4FE1\u4EFB lurecheck \u94A9\u5B50\uFF08\u672A\u7ECF\u786E\u8BA4\u7684\u94A9\u5B50\u4F1A\u88AB Codex \u8DF3\u8FC7\uFF09\u3002"
        });
      }
    }
    if (mcp) {
      const existingMcp = readFileOrNull(paths.mcpPath);
      if (uninstall) {
        const res = agent === "cursor" ? removeCursorMcpJson(existingMcp, paths.mcpPath) : removeCodexMcpToml(existingMcp, paths.mcpPath);
        if (res.changed && res.content !== null) {
          if (!dryRun) writeFileAtomic(paths.mcpPath, res.content);
          changes.push({ agent, kind: "mcp", path: paths.mcpPath, action: "remove", content: res.content });
        } else {
          changes.push({ agent, kind: "mcp", path: paths.mcpPath, action: "unchanged" });
        }
      } else {
        const spec = { command: cmd.mcpCommand, args: cmd.mcpArgs };
        const res = agent === "cursor" ? mergeCursorMcpJson(existingMcp, spec, paths.mcpPath) : mergeCodexMcpToml(existingMcp, spec, paths.mcpPath);
        const action = !res.changed ? "unchanged" : res.existed ? "update" : "create";
        if (res.changed && !dryRun) writeFileAtomic(paths.mcpPath, res.content);
        changes.push({
          agent,
          kind: "mcp",
          path: paths.mcpPath,
          action,
          ...res.changed ? { content: res.content } : {}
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
      ...agents.includes("cursor") && !uninstall ? { cursorHook: cmd.hookCommandFor("cursor") } : {},
      ...agents.includes("codex") && !uninstall ? { codexHook: cmd.hookCommandFor("codex") } : {},
      ...mcp && !uninstall ? { mcpCommand: cmd.mcpCommand, mcpArgs: cmd.mcpArgs } : {}
    },
    changes,
    warnings,
    nextSteps
  };
}
var COLORS = {
  green: "\x1B[32m",
  yellow: "\x1B[33m",
  dim: "\x1B[2m",
  bold: "\x1B[1m",
  reset: "\x1B[0m"
};
function paint(color, text, enabled) {
  return enabled ? `${COLORS[color]}${text}${COLORS.reset}` : text;
}
function actionLabel(action, dryRun, lang) {
  if (lang === "zh") {
    switch (action) {
      case "create":
        return dryRun ? "\u5C06\u521B\u5EFA" : "\u5DF2\u521B\u5EFA";
      case "update":
        return dryRun ? "\u5C06\u66F4\u65B0" : "\u5DF2\u66F4\u65B0";
      case "remove":
        return dryRun ? "\u5C06\u79FB\u9664 lurecheck \u6761\u76EE" : "\u5DF2\u79FB\u9664 lurecheck \u6761\u76EE";
      case "unchanged":
        return "\u65E0\u53D8\u5316";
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
function formatSetupReport(report, lang, color = false) {
  const lines = [];
  const mode = report.uninstall ? lang === "zh" ? "\u5378\u8F7D" : "uninstall" : lang === "zh" ? "\u914D\u7F6E" : "install";
  const dryTag = report.dryRun ? lang === "zh" ? " \xB7 \u6F14\u7EC3\u6A21\u5F0F\uFF08\u672A\u5199\u5165\u6587\u4EF6\uFF09" : " \xB7 dry-run (no files modified)" : "";
  lines.push(paint("bold", `lurecheck setup \xB7 ${report.target} (${report.scope}, ${mode})${dryTag}`, color));
  if (!report.uninstall) {
    const label = lang === "zh" ? "\u672C\u5730\u6267\u884C\u65B9\u5F0F" : "Direct command";
    const sample = report.command.cursorHook ?? report.command.codexHook ?? report.command.resolvedPath;
    lines.push(paint("dim", `${label}: ${sample}`, color));
  }
  lines.push("");
  for (const ch of report.changes) {
    const kindLabel = ch.kind === "hooks" ? "hooks" : "mcp";
    const agentLabel = ch.agent === "cursor" ? "Cursor" : "Codex";
    const icon = ch.action === "unchanged" ? paint("dim", "\xB7", color) : paint("green", "\u2713", color);
    lines.push(`  ${icon} ${agentLabel} (${kindLabel}): ${ch.path} \u2014 ${actionLabel(ch.action, report.dryRun, lang)}`);
  }
  if (report.warnings.length > 0) {
    lines.push("");
    for (const w of report.warnings) {
      lines.push(`  ${paint("yellow", "!", color)} ${w[lang]}`);
    }
  }
  if (report.nextSteps.length > 0) {
    lines.push("");
    const heading = lang === "zh" ? "\u4E0B\u4E00\u6B65\uFF1A" : "Next steps:";
    lines.push(paint("bold", heading, color));
    for (const step of report.nextSteps) {
      lines.push(`  \u2022 ${step[lang]}`);
    }
  }
  if (!report.uninstall && !report.dryRun) {
    lines.push("");
    const verify = lang === "zh" ? "\u8FD0\u884C `lurecheck doctor` \u9A8C\u8BC1\u94A9\u5B50\u914D\u7F6E\u4E0E\u6027\u80FD\u3002" : "Run `lurecheck doctor` to verify your hooks and latency.";
    lines.push(paint("dim", verify, color));
  }
  return lines.join("\n");
}

// src/doctor.ts
function isPlainObject2(v) {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}
function basenameLower2(p) {
  const base = p.split(/[\\/]/).pop() ?? p;
  return base.toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
}
function usesNpxLauncher(tokens) {
  if (tokens.length === 0) return false;
  const bin = basenameLower2(tokens[0]);
  if (bin === "npx" || bin === "bunx") return true;
  if ((bin === "pnpm" || bin === "yarn") && tokens[1] === "dlx") return true;
  return false;
}
function extractHookCommands(agent, parsed) {
  if (!isPlainObject2(parsed) || !isPlainObject2(parsed.hooks)) return [];
  const commands = [];
  if (agent === "cursor") {
    const list = parsed.hooks.beforeShellExecution;
    if (!Array.isArray(list)) return [];
    for (const item of list) {
      if (isPlainObject2(item) && typeof item.command === "string" && isLurecheckHookCommand(item.command)) {
        commands.push(item.command);
      }
    }
    return commands;
  }
  const preToolUse = parsed.hooks.PreToolUse;
  if (!Array.isArray(preToolUse)) return [];
  for (const matcherEntry of preToolUse) {
    if (!isPlainObject2(matcherEntry) || !Array.isArray(matcherEntry.hooks)) continue;
    for (const sub of matcherEntry.hooks) {
      if (isPlainObject2(sub) && typeof sub.command === "string" && isLurecheckHookCommand(sub.command)) {
        commands.push(sub.command);
      }
    }
  }
  return commands;
}
function verifyCommandTarget(tokens, opts) {
  const bin = tokens[0];
  const hasPathSep = bin.includes("/") || bin.includes("\\");
  if (hasPathSep) {
    const fullBin = isAbsolute(bin) ? bin : resolve3(opts.cwd, bin);
    if (!existsSync3(fullBin)) return { ok: false, missingTarget: bin };
  } else {
    const found = findBinaryOnPath(bin, opts.env, opts.platform);
    if (!found) return { ok: false, missingTarget: bin };
    if (isEphemeralNpxPath(found)) return { ok: true, ephemeralPath: found };
  }
  const base = basenameLower2(bin);
  if (base === "node" || base === "nodejs") {
    const script = tokens.slice(1).find((t) => !t.startsWith("-"));
    if (script) {
      const fullScript = isAbsolute(script) ? script : resolve3(opts.cwd, script);
      if (!existsSync3(fullScript)) return { ok: false, missingTarget: script };
      if (isEphemeralNpxPath(fullScript)) return { ok: true, ephemeralPath: fullScript };
    }
  }
  return { ok: true };
}
function inspectHookFile(agent, scopeLabel, filePath, opts) {
  const agentName = agent === "cursor" ? "Cursor" : "Codex";
  const setupCmd = scopeLabel === "project" ? `lurecheck setup ${agent} --scope project` : `lurecheck setup ${agent}`;
  const id = `hook:${agent}:${scopeLabel}`;
  let content;
  try {
    content = readFileSync3(filePath, "utf8");
  } catch (err) {
    const code = err?.code ?? "unreadable";
    return {
      id,
      category: "hook",
      agent,
      path: filePath,
      status: "fail",
      title: { en: `${agentName} hook (${scopeLabel})`, zh: `${agentName} \u94A9\u5B50\uFF08${scopeLabel}\uFF09` },
      detail: {
        en: `Cannot read ${filePath} (${code}).`,
        zh: `\u65E0\u6CD5\u8BFB\u53D6 ${filePath}\uFF08${code}\uFF09\u3002`
      },
      remediation: {
        en: `Check file permissions or re-run \`${setupCmd}\`.`,
        zh: `\u8BF7\u68C0\u67E5\u6587\u4EF6\u6743\u9650\u6216\u91CD\u65B0\u8FD0\u884C \`${setupCmd}\`\u3002`
      }
    };
  }
  let parsed;
  try {
    parsed = parseJsonConfig(content);
  } catch (err) {
    const msg = err instanceof ConfigSyntaxError ? err.message : "syntax error";
    return {
      id,
      category: "hook",
      agent,
      path: filePath,
      status: "fail",
      title: { en: `${agentName} hook (${scopeLabel})`, zh: `${agentName} \u94A9\u5B50\uFF08${scopeLabel}\uFF09` },
      detail: {
        en: `Invalid JSON in ${filePath} (${msg}).`,
        zh: `${filePath} \u7684 JSON \u8BED\u6CD5\u65E0\u6548\uFF08${msg}\uFF09\u3002`
      },
      remediation: {
        en: `Fix the JSON syntax in ${filePath}, then run \`${setupCmd}\`.`,
        zh: `\u8BF7\u4FEE\u590D ${filePath} \u4E2D\u7684 JSON \u8BED\u6CD5\u9519\u8BEF\uFF0C\u7136\u540E\u8FD0\u884C \`${setupCmd}\`\u3002`
      }
    };
  }
  const commands = extractHookCommands(agent, parsed);
  if (commands.length === 0) {
    return {
      id,
      category: "hook",
      agent,
      path: filePath,
      status: "warn",
      title: { en: `${agentName} hook (${scopeLabel})`, zh: `${agentName} \u94A9\u5B50\uFF08${scopeLabel}\uFF09` },
      detail: {
        en: `${filePath} exists, but no lurecheck hook entry was found.`,
        zh: `${filePath} \u5DF2\u5B58\u5728\uFF0C\u4F46\u672A\u627E\u5230 lurecheck \u94A9\u5B50\u6761\u76EE\u3002`
      },
      remediation: {
        en: `Run \`${setupCmd}\` to register the hook.`,
        zh: `\u8FD0\u884C \`${setupCmd}\` \u6CE8\u518C\u94A9\u5B50\u3002`
      }
    };
  }
  for (const cmd of commands) {
    const tokens = tokenizeHookCommand(cmd);
    if (usesNpxLauncher(tokens)) {
      return {
        id,
        category: "hook",
        agent,
        path: filePath,
        status: "warn",
        title: { en: `${agentName} hook (${scopeLabel})`, zh: `${agentName} \u94A9\u5B50\uFF08${scopeLabel}\uFF09` },
        detail: {
          en: `Hook in ${filePath} uses \`npx\` / \`dlx\`, adding ~650ms+ startup overhead per command.`,
          zh: `${filePath} \u4E2D\u7684\u94A9\u5B50\u4F7F\u7528\u4E86 \`npx\` / \`dlx\`\uFF0C\u6BCF\u6B21\u547D\u4EE4\u90FD\u4F1A\u989D\u5916\u589E\u52A0\u7EA6 650ms \u4EE5\u4E0A\u7684\u542F\u52A8\u5EF6\u8FDF\u3002`
        },
        remediation: {
          en: `Run \`${setupCmd}\` to switch to direct local execution.`,
          zh: `\u8FD0\u884C \`${setupCmd}\` \u5207\u6362\u4E3A\u672C\u5730\u76F4\u63A5\u6267\u884C\u3002`
        }
      };
    }
    const verified = verifyCommandTarget(tokens, opts);
    if (!verified.ok) {
      return {
        id,
        category: "hook",
        agent,
        path: filePath,
        status: "fail",
        title: { en: `${agentName} hook (${scopeLabel})`, zh: `${agentName} \u94A9\u5B50\uFF08${scopeLabel}\uFF09` },
        detail: {
          en: `Configured hook target does not exist: ${verified.missingTarget} (in ${filePath}).`,
          zh: `\u94A9\u5B50\u914D\u7F6E\u6307\u5411\u7684\u53EF\u6267\u884C\u6587\u4EF6\u6216\u811A\u672C\u4E0D\u5B58\u5728\uFF1A${verified.missingTarget}\uFF08\u4F4D\u4E8E ${filePath}\uFF09\u3002`
        },
        remediation: {
          en: `Run \`${setupCmd}\` to update the hook to a valid local binary.`,
          zh: `\u8FD0\u884C \`${setupCmd}\` \u5C06\u94A9\u5B50\u66F4\u65B0\u4E3A\u6709\u6548\u7684\u672C\u5730\u53EF\u6267\u884C\u8DEF\u5F84\u3002`
        }
      };
    }
    if (verified.ephemeralPath) {
      return {
        id,
        category: "hook",
        agent,
        path: filePath,
        status: "warn",
        title: { en: `${agentName} hook (${scopeLabel})`, zh: `${agentName} \u94A9\u5B50\uFF08${scopeLabel}\uFF09` },
        detail: {
          en: `Hook points to a temporary npx cache path (${verified.ephemeralPath}) that may be cleared.`,
          zh: `\u94A9\u5B50\u6307\u5411\u4E34\u65F6 npx \u7F13\u5B58\u8DEF\u5F84\uFF08${verified.ephemeralPath}\uFF09\uFF0C\u7F13\u5B58\u6E05\u7406\u540E\u53EF\u80FD\u5931\u6548\u3002`
        },
        remediation: {
          en: `Install globally (\`npm install -g lurecheck\`) and re-run \`${setupCmd}\`.`,
          zh: `\u5168\u5C40\u5B89\u88C5\uFF08\`npm install -g lurecheck\`\uFF09\u540E\u91CD\u65B0\u8FD0\u884C \`${setupCmd}\`\u3002`
        }
      };
    }
  }
  return {
    id,
    category: "hook",
    agent,
    path: filePath,
    status: "pass",
    title: { en: `${agentName} hook (${scopeLabel})`, zh: `${agentName} \u94A9\u5B50\uFF08${scopeLabel}\uFF09` },
    detail: {
      en: `Direct local hook active in ${filePath}.`,
      zh: `\u672C\u5730\u76F4\u63A5\u6267\u884C\u94A9\u5B50\u5DF2\u751F\u6548\uFF08${filePath}\uFF09\u3002`
    }
  };
}
var TOKEN_ENV_KEYS = ["LURECHECK_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"];
async function checkGitHubToken(env, discoverGhToken) {
  for (const key of TOKEN_ENV_KEYS) {
    if (env[key]?.trim()) {
      return {
        id: "token:github",
        category: "token",
        status: "pass",
        title: { en: "GitHub token", zh: "GitHub Token" },
        detail: {
          en: `Resolved via ${key} (5,000 requests/hour).`,
          zh: `\u5DF2\u901A\u8FC7 ${key} \u83B7\u53D6\uFF08\u6BCF\u5C0F\u65F6 5,000 \u6B21\u8BF7\u6C42\u989D\u5EA6\uFF09\u3002`
        }
      };
    }
  }
  if (env.LURECHECK_NO_GH !== "1") {
    const ghToken = await discoverGhToken(env);
    if (ghToken) {
      return {
        id: "token:github",
        category: "token",
        status: "pass",
        title: { en: "GitHub token", zh: "GitHub Token" },
        detail: {
          en: "Resolved via `gh auth token` (5,000 requests/hour).",
          zh: "\u5DF2\u901A\u8FC7 `gh auth token` \u83B7\u53D6\uFF08\u6BCF\u5C0F\u65F6 5,000 \u6B21\u8BF7\u6C42\u989D\u5EA6\uFF09\u3002"
        }
      };
    }
  }
  return {
    id: "token:github",
    category: "token",
    status: "warn",
    title: { en: "GitHub token", zh: "GitHub Token" },
    detail: {
      en: "No GitHub token found; limited to 60 requests/hour.",
      zh: "\u672A\u627E\u5230 GitHub Token\uFF0C\u5F53\u524D\u9650\u989D\u4E3A\u6BCF\u5C0F\u65F6 60 \u6B21\u8BF7\u6C42\u3002"
    },
    remediation: {
      en: "Set GITHUB_TOKEN in your environment or run `gh auth login`.",
      zh: "\u8BF7\u5728\u73AF\u5883\u53D8\u91CF\u4E2D\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\u3002"
    }
  };
}
function checkHookEnvVars(env) {
  const active = [];
  if (env.LURECHECK_ALLOW?.trim()) active.push("LURECHECK_ALLOW");
  if (env.LURECHECK_HIGH_ACTION?.trim()) active.push(`LURECHECK_HIGH_ACTION=${env.LURECHECK_HIGH_ACTION.trim()}`);
  if (env.LURECHECK_HOOK_TIMEOUT_MS?.trim())
    active.push(`LURECHECK_HOOK_TIMEOUT_MS=${env.LURECHECK_HOOK_TIMEOUT_MS.trim()}`);
  if (active.length > 0) {
    return {
      id: "env:hook-vars",
      category: "env",
      status: "pass",
      title: { en: "Hook environment variables", zh: "\u94A9\u5B50\u73AF\u5883\u53D8\u91CF" },
      detail: {
        en: `Active in current shell: ${active.join(", ")}.`,
        zh: `\u5F53\u524D\u73AF\u5883\u5DF2\u8BBE\u7F6E\uFF1A${active.join("\u3001")}\u3002`
      }
    };
  }
  return {
    id: "env:hook-vars",
    category: "env",
    status: "pass",
    title: { en: "Hook environment variables", zh: "\u94A9\u5B50\u73AF\u5883\u53D8\u91CF" },
    detail: {
      en: "Using defaults (LURECHECK_HIGH_ACTION=deny, LURECHECK_HOOK_TIMEOUT_MS=15000).",
      zh: "\u4F7F\u7528\u9ED8\u8BA4\u914D\u7F6E\uFF08LURECHECK_HIGH_ACTION=deny\uFF0CLURECHECK_HOOK_TIMEOUT_MS=15000\uFF09\u3002"
    }
  };
}
async function runOfflineSmokeTest() {
  const start = performance.now();
  try {
    const cursorRes = await runHookOnInput(
      { hook_event_name: "beforeShellExecution", command: "git status" },
      { agent: "cursor" }
    );
    const codexRes = await runHookOnInput(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git status" } },
      { agent: "codex" }
    );
    const elapsedMs = Math.round((performance.now() - start) * 10) / 10;
    const cursorOk = cursorRes.stdout === JSON.stringify({ permission: "allow" }) && cursorRes.results.length === 0;
    const codexOk = codexRes.stdout === null && codexRes.results.length === 0;
    if (!cursorOk || !codexOk) {
      return {
        id: "smoke-test:hook",
        category: "smoke-test",
        status: "fail",
        title: { en: "Offline hook smoke test", zh: "\u79BB\u7EBF\u94A9\u5B50\u5192\u70DF\u6D4B\u8BD5" },
        detail: {
          en: `Unexpected hook response for no-op command (${elapsedMs}ms).`,
          zh: `\u65E0\u5BB3\u547D\u4EE4\u7684\u94A9\u5B50\u8FD4\u56DE\u7ED3\u679C\u5F02\u5E38\uFF08${elapsedMs}ms\uFF09\u3002`
        },
        remediation: {
          en: "Reinstall lurecheck or verify your local build with `npm test`.",
          zh: "\u8BF7\u91CD\u65B0\u5B89\u88C5 lurecheck \u6216\u8FD0\u884C `npm test` \u68C0\u67E5\u672C\u5730\u6784\u5EFA\u3002"
        }
      };
    }
    return {
      id: "smoke-test:hook",
      category: "smoke-test",
      status: "pass",
      title: { en: "Offline hook smoke test", zh: "\u79BB\u7EBF\u94A9\u5B50\u5192\u70DF\u6D4B\u8BD5" },
      detail: {
        en: `Cursor and Codex hook handlers passed offline no-op test in ${elapsedMs}ms.`,
        zh: `Cursor \u4E0E Codex \u94A9\u5B50\u5904\u7406\u51FD\u6570\u5747\u901A\u8FC7\u79BB\u7EBF\u65E0\u5BB3\u547D\u4EE4\u6D4B\u8BD5\uFF08\u8017\u65F6 ${elapsedMs}ms\uFF09\u3002`
      }
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      id: "smoke-test:hook",
      category: "smoke-test",
      status: "fail",
      title: { en: "Offline hook smoke test", zh: "\u79BB\u7EBF\u94A9\u5B50\u5192\u70DF\u6D4B\u8BD5" },
      detail: {
        en: `Hook smoke test threw an error: ${msg}`,
        zh: `\u94A9\u5B50\u5192\u70DF\u6D4B\u8BD5\u53D1\u751F\u9519\u8BEF\uFF1A${msg}`
      },
      remediation: {
        en: "Reinstall lurecheck or check your Node.js runtime (>=20).",
        zh: "\u8BF7\u91CD\u65B0\u5B89\u88C5 lurecheck \u6216\u786E\u8BA4 Node.js \u7248\u672C\uFF08>=20\uFF09\u3002"
      }
    };
  }
}
async function runDoctor(opts = {}) {
  const scope = opts.scope ?? "all";
  const cwd = opts.cwd ?? process.cwd();
  const homeDir = opts.homeDir ?? homedir3();
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const discoverGhToken = opts.discoverGhToken ?? discoverTokenAsync;
  const checks = [];
  const agents = ["cursor", "codex"];
  for (const agent of agents) {
    const agentName = agent === "cursor" ? "Cursor" : "Codex";
    const userPath = getAgentConfigPaths(agent, "user", { cwd, homeDir, env }).hooksPath;
    const projectPath = getAgentConfigPaths(agent, "project", { cwd, homeDir, env }).hooksPath;
    if (scope === "user") {
      if (existsSync3(userPath)) {
        checks.push(inspectHookFile(agent, "user", userPath, { cwd, env, platform }));
      } else {
        checks.push({
          id: `hook:${agent}:user`,
          category: "hook",
          agent,
          path: userPath,
          status: "warn",
          title: { en: `${agentName} hook (user)`, zh: `${agentName} \u94A9\u5B50\uFF08user\uFF09` },
          detail: {
            en: `Hook config not found at ${userPath}.`,
            zh: `\u672A\u5728 ${userPath} \u627E\u5230\u94A9\u5B50\u914D\u7F6E\u6587\u4EF6\u3002`
          },
          remediation: {
            en: `Run \`lurecheck setup ${agent}\` to install the hook.`,
            zh: `\u8FD0\u884C \`lurecheck setup ${agent}\` \u5B89\u88C5\u94A9\u5B50\u3002`
          }
        });
      }
    } else if (scope === "project") {
      if (existsSync3(projectPath)) {
        checks.push(inspectHookFile(agent, "project", projectPath, { cwd, env, platform }));
      } else {
        checks.push({
          id: `hook:${agent}:project`,
          category: "hook",
          agent,
          path: projectPath,
          status: "warn",
          title: { en: `${agentName} hook (project)`, zh: `${agentName} \u94A9\u5B50\uFF08project\uFF09` },
          detail: {
            en: `Hook config not found at ${projectPath}.`,
            zh: `\u672A\u5728 ${projectPath} \u627E\u5230\u94A9\u5B50\u914D\u7F6E\u6587\u4EF6\u3002`
          },
          remediation: {
            en: `Run \`lurecheck setup ${agent} --scope project\` to install the project hook.`,
            zh: `\u8FD0\u884C \`lurecheck setup ${agent} --scope project\` \u5B89\u88C5\u9879\u76EE\u7EA7\u94A9\u5B50\u3002`
          }
        });
      }
    } else {
      const hasUser = existsSync3(userPath);
      const hasProject = existsSync3(projectPath);
      if (hasUser) checks.push(inspectHookFile(agent, "user", userPath, { cwd, env, platform }));
      if (hasProject) checks.push(inspectHookFile(agent, "project", projectPath, { cwd, env, platform }));
      if (!hasUser && !hasProject) {
        checks.push({
          id: `hook:${agent}:missing`,
          category: "hook",
          agent,
          path: userPath,
          status: "warn",
          title: { en: `${agentName} hook`, zh: `${agentName} \u94A9\u5B50` },
          detail: {
            en: `No hook config found at ${userPath} or ${projectPath}.`,
            zh: `\u672A\u5728 ${userPath} \u6216 ${projectPath} \u627E\u5230\u94A9\u5B50\u914D\u7F6E\u3002`
          },
          remediation: {
            en: `Run \`lurecheck setup ${agent}\` to install the hook.`,
            zh: `\u8FD0\u884C \`lurecheck setup ${agent}\` \u5B89\u88C5\u94A9\u5B50\u3002`
          }
        });
      }
    }
  }
  checks.push(await checkGitHubToken(env, discoverGhToken));
  checks.push(checkHookEnvVars(env));
  checks.push(await runOfflineSmokeTest());
  const summary = {
    pass: checks.filter((c) => c.status === "pass").length,
    warn: checks.filter((c) => c.status === "warn").length,
    fail: checks.filter((c) => c.status === "fail").length
  };
  return {
    scope,
    checkedAt: (/* @__PURE__ */ new Date()).toISOString(),
    summary,
    checks
  };
}
var COLORS2 = {
  red: "\x1B[31m",
  yellow: "\x1B[33m",
  green: "\x1B[32m",
  dim: "\x1B[2m",
  bold: "\x1B[1m",
  reset: "\x1B[0m"
};
function paint2(color, text, enabled) {
  return enabled ? `${COLORS2[color]}${text}${COLORS2.reset}` : text;
}
function formatDoctorReport(report, lang, color = false) {
  const lines = [];
  lines.push(paint2("bold", `lurecheck doctor \xB7 ${report.scope}`, color));
  const summaryLine = lang === "zh" ? `${report.summary.pass} \u9879\u901A\u8FC7 \xB7 ${report.summary.warn} \u9879\u8B66\u544A \xB7 ${report.summary.fail} \u9879\u5931\u8D25` : `${report.summary.pass} passed \xB7 ${report.summary.warn} warning(s) \xB7 ${report.summary.fail} failed`;
  lines.push(paint2("dim", summaryLine, color));
  lines.push("");
  for (const check of report.checks) {
    const icon = check.status === "pass" ? paint2("green", "\u2713", color) : check.status === "warn" ? paint2("yellow", "!", color) : paint2("red", "\u2716", color);
    lines.push(`  ${icon} ${paint2("bold", check.title[lang], color)} \u2014 ${check.detail[lang]}`);
    if (check.remediation) {
      const fixLabel = lang === "zh" ? "\u5EFA\u8BAE\uFF1A" : "Fix: ";
      lines.push(`      ${paint2("dim", `${fixLabel}${check.remediation[lang]}`, color)}`);
    }
  }
  return lines.join("\n");
}

// src/cli.ts
var VERSION = "0.1.8";
var LANG_TOKEN_RE = /^[a-z]{2,3}(?:[-_][a-z0-9]{2,4})*$/i;
function parseFlags(args) {
  const f = {
    json: false,
    lang: null,
    langError: null,
    noIoc: false,
    scope: null,
    mcp: false,
    dryRun: false,
    uninstall: false,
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
    } else if (a === "--mcp") {
      f.mcp = true;
    } else if (a === "--dry-run") {
      f.dryRun = true;
    } else if (a === "--uninstall") {
      f.uninstall = true;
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
function extraSetupFlags(flags) {
  const extra = [];
  if (flags.mcp) extra.push("--mcp");
  if (flags.dryRun) extra.push("--dry-run");
  if (flags.uninstall) extra.push("--uninstall");
  return extra;
}
async function cmdCheck(flags) {
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(cliHelpText(VERSION, lang));
    return 0;
  }
  if (flags.langError) {
    console.error(cliLangError("check", flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return 1;
  }
  const unknown = [...flags.unknown, ...flags.scope !== null ? ["--scope"] : [], ...extraSetupFlags(flags)];
  if (unknown.length > 0) {
    console.error(cliUnknownOptionsError("check", unknown, lang));
    return 1;
  }
  if (flags.positional.length === 0) {
    console.error(cliMissingTargetError(lang));
    return 1;
  }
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
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(cliHelpText(VERSION, lang));
    return 0;
  }
  if (flags.langError) {
    console.error(cliLangError("scan", flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return 1;
  }
  const scanUnknown = [...flags.unknown, ...extraSetupFlags(flags)];
  if (scanUnknown.length > 0) {
    console.error(cliUnknownOptionsError("scan", scanUnknown, lang));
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
async function cmdSetup(flags) {
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(setupHelpText(lang));
    return 0;
  }
  if (flags.langError) {
    console.error(cliLangError("setup", flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return 1;
  }
  const unknown = [...flags.unknown, ...flags.noIoc ? ["--no-ioc"] : []];
  if (unknown.length > 0) {
    console.error(cliUnknownOptionsError("setup", unknown, lang));
    return 1;
  }
  if (flags.positional.length !== 1) {
    const first = flags.positional[0] ?? null;
    console.error(cliInvalidSetupTargetError(flags.positional.length > 1 ? flags.positional.join(" ") : first, lang));
    return 1;
  }
  const rawTarget = flags.positional[0].toLowerCase();
  if (!VALID_SETUP_TARGETS.includes(rawTarget)) {
    console.error(cliInvalidSetupTargetError(flags.positional[0], lang));
    return 1;
  }
  let scope = "user";
  if (flags.scope !== null) {
    if (!VALID_SETUP_SCOPES.includes(flags.scope)) {
      console.error(cliInvalidSetupScopeError(flags.scope, lang));
      return 1;
    }
    scope = flags.scope;
  }
  try {
    const report = runSetup({
      target: rawTarget,
      scope,
      mcp: flags.mcp,
      dryRun: flags.dryRun,
      uninstall: flags.uninstall
    });
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}
`);
    } else {
      const color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
      process.stdout.write(`${formatSetupReport(report, lang, color)}
`);
    }
    return 0;
  } catch (err) {
    if (err instanceof SetupConfigError) {
      console.error(`lurecheck setup: ${err.message}`);
      return 1;
    }
    throw err;
  }
}
async function cmdDoctor(flags) {
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(doctorHelpText(lang));
    return 0;
  }
  if (flags.langError) {
    console.error(cliLangError("doctor", flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return 1;
  }
  const unknown = [...flags.unknown, ...flags.noIoc ? ["--no-ioc"] : [], ...extraSetupFlags(flags)];
  if (unknown.length > 0) {
    console.error(cliUnknownOptionsError("doctor", unknown, lang));
    return 1;
  }
  if (flags.positional.length > 0) {
    console.error(cliUnknownOptionsError("doctor", flags.positional, lang));
    return 1;
  }
  let scope = "all";
  if (flags.scope !== null) {
    if (!VALID_SCOPES.has(flags.scope)) {
      console.error(cliInvalidScopeError(flags.scope, lang, "doctor"));
      return 1;
    }
    scope = flags.scope;
  }
  const report = await runDoctor({ scope });
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}
`);
  } else {
    const color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
    process.stdout.write(`${formatDoctorReport(report, lang, color)}
`);
  }
  return report.summary.fail > 0 ? 1 : 0;
}
async function main(argv) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "check":
      return cmdCheck(parseFlags(rest));
    case "scan":
      return cmdScan(parseFlags(rest));
    case "setup":
      return cmdSetup(parseFlags(rest));
    case "doctor":
      return cmdDoctor(parseFlags(rest));
    case "parse":
      return cmdParse(rest);
    case "hook": {
      const { runHook } = await import("./hook-DBJXG3AH.mjs");
      return runHook(rest);
    }
    case "mcp": {
      const { runMcpServer } = await import("./mcp-CVWNG5CN.mjs");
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
      return cmdCheck(parseFlags(argv));
  }
}

export {
  ScanPathError,
  scanLocalConfigs,
  VERSION,
  main
};

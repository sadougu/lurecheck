import {
  detectLang,
  formatInspectReport,
  formatResult,
  formatScanReport
} from "./chunk-BMZZ3AOX.mjs";
import {
  Checker,
  EXIT_CODES,
  HOOK_EXTRACT_OPTIONS,
  Http,
  IOC_SOURCES,
  IocStore,
  VERDICT_RANK,
  checkerOptionsFromEnv,
  cliHelpText,
  cliInvalidScanAgentError,
  cliInvalidScopeError,
  cliLangError,
  cliMissingTargetError,
  cliUnknownOptionsError,
  defaultCacheDir,
  extractTargets,
  extractTargetsDetailed,
  extractTargetsFromArgvDetailed,
  formatTargetLabel,
  githubRefFromString,
  mapLimited,
  parseLang,
  parseTarget,
  refFromMatch,
  refKey,
  sanitizeInlineText
} from "./chunk-HSUIKCS5.mjs";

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
var KNOWN_SCAN_AGENTS = [
  "claude-code",
  "claude-desktop",
  "cursor",
  "vs-code",
  "vs-code-insiders",
  "codex",
  "windsurf",
  "gemini-cli",
  "agents",
  "project"
];
var AGENT_SLUG_TO_CANONICAL = {
  "claude-code": "Claude Code",
  claudecode: "Claude Code",
  claude: "Claude Code",
  "claude-desktop": "Claude Desktop",
  claudedesktop: "Claude Desktop",
  cursor: "Cursor",
  "vs-code": "VS Code",
  vscode: "VS Code",
  code: "VS Code",
  "vs-code-insiders": "VS Code Insiders",
  "vscode-insiders": "VS Code Insiders",
  "code-insiders": "VS Code Insiders",
  codex: "Codex",
  windsurf: "Windsurf",
  "gemini-cli": "Gemini CLI",
  geminicli: "Gemini CLI",
  gemini: "Gemini CLI",
  agents: "Agents",
  project: "Project"
};
function toAgentSlug(raw) {
  return raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
function resolveScanAgentName(raw) {
  const slug = toAgentSlug(raw);
  if (!slug) return null;
  return Object.hasOwn(AGENT_SLUG_TO_CANONICAL, slug) ? AGENT_SLUG_TO_CANONICAL[slug] : null;
}
function normalizeAgentFilters(agents) {
  if (!agents || agents.length === 0) return null;
  const set = /* @__PURE__ */ new Set();
  for (const raw of agents) {
    const canonical = resolveScanAgentName(raw);
    const key = canonical ? canonical.toLowerCase() : toAgentSlug(raw);
    if (key) set.add(key);
  }
  return set.size > 0 ? set : null;
}
function matchesAgentFilter(agentName, filterSet) {
  if (!filterSet) return true;
  const canonical = resolveScanAgentName(agentName);
  const key = canonical ? canonical.toLowerCase() : toAgentSlug(agentName);
  return filterSet.has(key);
}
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
  const includeSkills = opts.includeSkills ?? true;
  const agentFilter = normalizeAgentFilters(opts.agents);
  const candidates = [];
  if (scope === "user" || scope === "all") candidates.push(...userCandidates(home, platform, env));
  if (scope === "project" || scope === "all") candidates.push(...projectCandidates(cwd));
  const seen = /* @__PURE__ */ new Set();
  const sources = [];
  for (const c of candidates) {
    if (!includeSkills && c.kind === "skills-root") continue;
    if (!matchesAgentFilter(c.agent, agentFilter)) continue;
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
function resolveExplicitSources(paths, cwd = process.cwd(), opts = {}) {
  const includeSkills = opts.includeSkills ?? true;
  const agentFilter = normalizeAgentFilters(opts.agents);
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  const pushUnique = (src) => {
    if (!includeSkills && (src.kind === "skill-dir" || src.kind === "skill-file")) return;
    if (!matchesAgentFilter(src.agent, agentFilter)) return;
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
        if (!includeSkills && c.kind === "skills-root") continue;
        if (!matchesAgentFilter(c.agent, agentFilter)) continue;
        const cst = safeStat(c.path);
        if (!cst) continue;
        if (c.kind === "mcp-config" && cst.isFile()) {
          pushUnique({ path: c.path, agent: c.agent, kind: "mcp-config" });
        } else if (c.kind === "skills-root" && cst.isDirectory()) {
          collectSkillDirsFromRoot(c.path, c.agent, seen, out);
        }
      }
      if (includeSkills && matchesAgentFilter("Skill", agentFilter)) {
        collectSkillDirsFromRoot(full, "Skill", seen, out);
      }
      if (includeSkills && out.length === beforeCount && existsSync(join(full, ".git", "config"))) {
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
var CONTAINER_GLOBAL_VALUE_FLAGS = /* @__PURE__ */ new Set([
  "-H",
  "--host",
  "--context",
  "--config",
  "-l",
  "--log-level",
  "--tlscacert",
  "--tlscert",
  "--tlskey",
  "--connection",
  "-c",
  "--url",
  "--identity",
  "--root",
  "--runroot",
  "--tmpdir",
  "--storage-driver",
  "--storage-opt",
  "--runtime"
]);
var CONTAINER_VALUE_FLAGS = /* @__PURE__ */ new Set([
  "-e",
  "--env",
  "-v",
  "--volume",
  "-p",
  "--publish",
  "--name",
  "--network",
  "--net",
  "-w",
  "--workdir",
  "--platform",
  "-u",
  "--user",
  "--mount",
  "--env-file",
  "--entrypoint",
  "-l",
  "--label",
  "--label-file",
  "-h",
  "--hostname",
  "--add-host",
  "--cap-add",
  "--cap-drop",
  "--device",
  "--dns",
  "--dns-option",
  "--dns-search",
  "--expose",
  "--group-add",
  "--ipc",
  "--link",
  "--log-driver",
  "--log-opt",
  "-m",
  "--memory",
  "--memory-reservation",
  "--memory-swap",
  "--cpus",
  "--cpuset-cpus",
  "--cpuset-mems",
  "--pid",
  "--pids-limit",
  "--pull",
  "--restart",
  "--runtime",
  "--security-opt",
  "--shm-size",
  "--stop-signal",
  "--stop-timeout",
  "--tmpfs",
  "--ulimit",
  "--userns",
  "--uts",
  "--volumes-from",
  "--cidfile",
  "-a",
  "--attach",
  "--detach-keys",
  "--gpus",
  "--health-cmd",
  "--health-interval",
  "--health-retries",
  "--health-start-period",
  "--health-timeout",
  "--isolation",
  "--mac-address",
  "--oom-score-adj",
  "--storage-opt",
  "--sysctl",
  "--cgroupns",
  "--cgroup-parent",
  "--domainname",
  "--annotation",
  "--authfile",
  "--cert-dir",
  "--creds",
  "--arch",
  "--os",
  "--variant"
]);
var CONTAINER_SHORT_VALUE_FLAGS = /* @__PURE__ */ new Set(["e", "v", "p", "w", "u", "h", "l", "m", "a"]);
var CONTAINER_SHORT_BOOL_FLAGS = /* @__PURE__ */ new Set(["i", "t", "d", "P", "q"]);
var GHCR_IMAGE_RE = /^(?:docker:\/\/)?ghcr\.io\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})(?:\/[A-Za-z0-9._/-]+)?(?::[A-Za-z0-9._-]+)?(?:@[a-z0-9]+:[a-f0-9]+)?$/i;
function normalizeExeName(token) {
  return (token.split(/[\\/]/).pop() ?? token).toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
}
function tokenizeShellWords(argv) {
  const words = [];
  for (const arg of argv) {
    const matches = arg.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g);
    if (!matches) continue;
    for (const m of matches) {
      if (m.startsWith('"') && m.endsWith('"') || m.startsWith("'") && m.endsWith("'")) {
        words.push(m.slice(1, -1));
      } else {
        words.push(m);
      }
    }
  }
  return words;
}
function shortClusterConsumesValue(token) {
  if (!/^-[a-zA-Z]{2,}$/.test(token)) return false;
  const chars = token.slice(1);
  const last = chars[chars.length - 1];
  if (!CONTAINER_SHORT_VALUE_FLAGS.has(last)) return false;
  for (let i = 0; i < chars.length - 1; i++) {
    if (!CONTAINER_SHORT_BOOL_FLAGS.has(chars[i])) return false;
  }
  return true;
}
function parseGhcrImage(image) {
  const m = GHCR_IMAGE_RE.exec(image.trim());
  if (!m) return null;
  const ref = refFromMatch(m[1], m[2]);
  if (!ref) return null;
  return { kind: "github", ref, raw: `${ref.owner}/${ref.repo}` };
}
function extractGhcrFromTokens(tokens) {
  let binIdx = -1;
  for (let i = 0; i < Math.min(tokens.length, 4); i++) {
    const name = normalizeExeName(tokens[i]);
    if (name === "docker" || name === "podman") {
      binIdx = i;
      break;
    }
  }
  if (binIdx === -1) return [];
  let idx = binIdx + 1;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (!tok.startsWith("-")) break;
    if (CONTAINER_GLOBAL_VALUE_FLAGS.has(tok)) {
      idx += 2;
    } else {
      idx += 1;
    }
  }
  const subcmd = tokens[idx]?.toLowerCase();
  if (subcmd !== "run" && subcmd !== "pull") return [];
  idx += 1;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (tok === "--") {
      idx += 1;
      break;
    }
    if (!tok.startsWith("-") || tok === "-") break;
    if (tok.includes("=")) {
      idx += 1;
    } else if (CONTAINER_VALUE_FLAGS.has(tok) || shortClusterConsumesValue(tok)) {
      idx += 2;
    } else {
      idx += 1;
    }
  }
  const image = tokens[idx];
  if (!image) return [];
  const target = parseGhcrImage(image);
  return target ? [target] : [];
}
function extractGhcrTargetsFromArgv(argv) {
  const direct = extractGhcrFromTokens(argv);
  if (direct.length > 0) return direct;
  if (argv.some((a) => /\s/.test(a))) {
    return extractGhcrFromTokens(tokenizeShellWords(argv));
  }
  return [];
}
function usesUnsupportedLauncher(argv) {
  const words = argv.flatMap((a) => a.split(/\s+/)).filter(Boolean);
  return words.slice(0, 4).some((w, i) => {
    const name = normalizeExeName(w);
    const fetches = Object.hasOwn(UNSUPPORTED_LAUNCHERS, name) ? UNSUPPORTED_LAUNCHERS[name] : void 0;
    return fetches !== void 0 && words.slice(i + 1).some((arg) => fetches.test(arg));
  });
}
function extractTargetsFromServerSpec(spec) {
  const found = [];
  const unchecked = [];
  if (spec.command) {
    const argv = [spec.command, ...spec.args ?? []];
    const ghcrTargets = extractGhcrTargetsFromArgv(argv);
    if (ghcrTargets.length > 0) {
      found.push(...ghcrTargets);
    } else {
      const detailed = extractTargetsFromArgvDetailed(argv, { skipCommon: false, limit: 10 });
      found.push(...detailed.targets);
      unchecked.push(...detailed.uncheckedTargets);
    }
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
function prepareLocalScan(opts) {
  const explicit = Boolean(opts.paths && opts.paths.length > 0);
  const sources = explicit ? resolveExplicitSources(opts.paths, opts.cwd, { includeSkills: opts.includeSkills, agents: opts.agents }) : discoverLocalSources(opts);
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
  const uncheckedTargets = dedupeUncheckedTargets(rawUnchecked, uniqueTargets.values()).map(
    (t) => formatTargetLabel(t)
  );
  const truncated = uncheckedTargets.length > 0;
  return {
    scope: explicit ? "explicit" : opts.scope ?? "all",
    itemsBySource,
    uniqueTargets,
    unreadable,
    uncheckedTargets,
    truncated
  };
}
var ESTIMATED_API_CALLS_MIN_PER_TARGET = 6;
var ESTIMATED_API_CALLS_MAX_PER_TARGET = 10;
function inspectLocalConfigs(opts = {}) {
  const prepared = prepareLocalScan(opts);
  const sourceReports = [];
  const allEntries = [];
  const allSkipped = [];
  let totalEntries = 0;
  for (const { source, items } of prepared.itemsBySource.values()) {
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
        const entry = {
          source: source.path,
          agent: source.agent,
          kind: item.kind,
          name: item.name,
          target: formatTargetLabel(t)
        };
        entries.push(entry);
        allEntries.push(entry);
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
  const uniqueTargetLabels = [...prepared.uniqueTargets.values()].map((t) => formatTargetLabel(t));
  return {
    mode: "inspect",
    scope: prepared.scope,
    inspectedAt: (opts.now ? opts.now() : /* @__PURE__ */ new Date()).toISOString(),
    summary: {
      sources: sourceReports.length,
      unreadable: prepared.unreadable.length,
      entries: totalEntries,
      targets: allEntries.length,
      uniqueTargets: uniqueTargetLabels.length,
      skipped: allSkipped.length,
      truncated: prepared.truncated,
      uncheckedTargets: prepared.uncheckedTargets.length,
      estimatedApiCalls: {
        min: uniqueTargetLabels.length * ESTIMATED_API_CALLS_MIN_PER_TARGET,
        max: uniqueTargetLabels.length * ESTIMATED_API_CALLS_MAX_PER_TARGET
      }
    },
    sources: sourceReports,
    entries: allEntries,
    uniqueTargets: uniqueTargetLabels,
    skipped: allSkipped,
    unreadable: prepared.unreadable,
    truncated: prepared.truncated,
    uncheckedTargets: prepared.uncheckedTargets
  };
}
async function scanLocalConfigs(checker, opts = {}) {
  const prepared = prepareLocalScan(opts);
  const targetEntries = [...prepared.uniqueTargets.entries()];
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
  for (const { source, items } of prepared.itemsBySource.values()) {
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
          target: formatTargetLabel(t),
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
    scope: prepared.scope,
    scannedAt: (opts.now ? opts.now() : /* @__PURE__ */ new Date()).toISOString(),
    summary: {
      sources: sourceReports.length,
      unreadable: prepared.unreadable.length,
      entries: totalEntries,
      targets: allResults.length,
      uniqueTargets: prepared.uniqueTargets.size,
      skipped: allSkipped.length,
      truncated: prepared.truncated,
      uncheckedTargets: prepared.uncheckedTargets.length,
      verdicts: verdictCounts,
      worstVerdict
    },
    sources: sourceReports,
    results: allResults,
    skipped: allSkipped,
    unreadable: prepared.unreadable,
    truncated: prepared.truncated,
    uncheckedTargets: prepared.uncheckedTargets
  };
}

// src/cli.ts
var VERSION = "0.1.8";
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
function parseFlags(args) {
  const f = {
    json: false,
    lang: null,
    langError: null,
    noIoc: false,
    scope: null,
    inspect: false,
    noSkills: false,
    agents: [],
    agentError: false,
    scanOnly: [],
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
    } else if (a === "--scope") {
      f.scope = args[++i] ?? "";
      f.scanOnly.push("--scope");
    } else if (a.startsWith("--scope=")) {
      f.scope = a.slice(8);
      f.scanOnly.push("--scope");
    } else if (a === "--inspect" || a === "--dry-run") {
      f.inspect = true;
      f.scanOnly.push(a);
    } else if (a === "--no-skills") {
      f.noSkills = true;
      f.scanOnly.push("--no-skills");
    } else if (a === "--agent") {
      f.scanOnly.push("--agent");
      const next = args[i + 1];
      if (!next || next.startsWith("-") || !next.trim()) {
        f.agentError = true;
      } else {
        i++;
        f.agents.push(next.trim());
      }
    } else if (a.startsWith("--agent=")) {
      f.scanOnly.push("--agent");
      const raw = a.slice(8).trim();
      if (!raw) {
        f.agentError = true;
      } else {
        f.agents.push(raw);
      }
    } else if (a.startsWith("-")) {
      f.unknown.push(a);
    } else {
      f.positional.push(a);
    }
  }
  return f;
}
function validateCommandFlags(command, flags, allowScanFlags) {
  const lang = flags.lang ?? detectLang(null);
  if (flags.help) {
    console.log(cliHelpText(VERSION, lang));
    return { ok: false, exitCode: 0 };
  }
  if (flags.langError) {
    console.error(cliLangError(command, flags.langError.kind === "missing" ? null : flags.langError.value, lang));
    return { ok: false, exitCode: 1 };
  }
  const unknown = !allowScanFlags && flags.scanOnly.length > 0 ? [...flags.unknown, ...flags.scanOnly] : flags.unknown;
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
async function cmdScan(flags, command = "scan") {
  const guard = validateCommandFlags(command, flags, true);
  if (!guard.ok) return guard.exitCode;
  const { lang } = guard;
  if (flags.agentError) {
    console.error(cliInvalidScanAgentError(null, KNOWN_SCAN_AGENTS, lang, command));
    return 1;
  }
  for (const agent of flags.agents) {
    if (resolveScanAgentName(agent) === null) {
      console.error(cliInvalidScanAgentError(agent, KNOWN_SCAN_AGENTS, lang, command));
      return 1;
    }
  }
  let scope = "all";
  if (flags.scope !== null) {
    if (!VALID_SCOPES.has(flags.scope)) {
      console.error(cliInvalidScopeError(flags.scope, lang, command));
      return 1;
    }
    scope = flags.scope;
  }
  const commonOpts = {
    paths: flags.positional.length > 0 ? flags.positional : void 0,
    scope,
    includeSkills: !flags.noSkills,
    agents: flags.agents.length > 0 ? flags.agents : void 0
  };
  if (flags.inspect) {
    let report2;
    try {
      report2 = inspectLocalConfigs(commonOpts);
    } catch (err) {
      if (err instanceof ScanPathError) {
        console.error(`lurecheck ${command}: ${err.message}`);
        return 1;
      }
      throw err;
    }
    if (flags.json || !process.stdout.isTTY) {
      process.stdout.write(`${JSON.stringify(report2, null, 2)}
`);
    } else {
      const color = !process.env.NO_COLOR;
      process.stdout.write(`${formatInspectReport(report2, lang, color)}
`);
    }
    return report2.unreadable.length > 0 || report2.truncated ? EXIT_CODES.incomplete : 0;
  }
  const checker = new Checker({ ...checkerOptionsFromEnv(), ...flags.noIoc ? { ioc: null } : {} });
  let report;
  try {
    report = await scanLocalConfigs(checker, commonOpts);
  } catch (err) {
    if (err instanceof ScanPathError) {
      console.error(`lurecheck ${command}: ${err.message}`);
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
  const targets = mode === "all" ? extractTargets(cmdArgs.join(" ")) : extractTargets(cmdArgs.join(" "), HOOK_EXTRACT_OPTIONS);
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
async function main(argv) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "check":
      return cmdCheck(parseFlags(rest));
    case "scan":
      return cmdScan(parseFlags(rest), "scan");
    case "inspect":
      return cmdScan({ ...parseFlags(rest), inspect: true }, "inspect");
    case "parse":
      return cmdParse(rest);
    case "hook": {
      const { runHook } = await import("./hook-P2ADPERN.mjs");
      return runHook(rest);
    }
    case "mcp": {
      const { runMcpServer } = await import("./mcp-R4WZSSSA.mjs");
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
  KNOWN_SCAN_AGENTS,
  resolveScanAgentName,
  inspectLocalConfigs,
  scanLocalConfigs,
  VERSION,
  main
};

import {
  detectLang,
  formatResult,
  formatScanReport
} from "./chunk-J4J5VN4T.mjs";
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
  refKey,
  sanitizeInlineText
} from "./chunk-AMSKOCFL.mjs";

// src/scan.ts
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "fs";
import { homedir } from "os";
import { basename, dirname, extname, join as join2, resolve } from "path";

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

// src/scan-registry.ts
import { join } from "path";
function appConfigBase(home, platform, env) {
  if (platform === "darwin") return join(home, "Library", "Application Support");
  if (platform === "win32") return env.APPDATA || join(home, "AppData", "Roaming");
  return env.XDG_CONFIG_HOME || join(home, ".config");
}
function xdgConfigBase(home, env) {
  return env.XDG_CONFIG_HOME || join(home, ".config");
}
function systemAppSupportDir(ctx, ...segments) {
  if (ctx.systemRoot) return join(ctx.systemRoot, "Library", "Application Support", ...segments);
  return join("/Library", "Application Support", ...segments);
}
function systemEtcDir(ctx, ...segments) {
  if (ctx.systemRoot) return join(ctx.systemRoot, "etc", ...segments);
  return join("/etc", ...segments);
}
function systemProgramDataDir(ctx, ...segments) {
  if (ctx.env.PROGRAMDATA) return join(ctx.env.PROGRAMDATA, ...segments);
  if (ctx.systemRoot) return join(ctx.systemRoot, "ProgramData", ...segments);
  return join("C:\\ProgramData", ...segments);
}
function mcp(path, agent) {
  return { path, agent, kind: "mcp-config" };
}
function skills(path, agent) {
  return { path, agent, kind: "skills-root" };
}
function plugins(path, agent) {
  return { path, agent, kind: "plugin-root" };
}
var AGENT_REGISTRY = [
  // 1. Claude Desktop
  {
    id: "claude-desktop",
    name: "Claude Desktop",
    isAgent: true,
    user: ({ home, platform, env }) => {
      const cfg = appConfigBase(home, platform, env);
      return [
        mcp(join(cfg, "Claude", "claude_desktop_config.json"), "Claude Desktop"),
        skills(join(cfg, "Claude", "skills"), "Claude Desktop")
      ];
    },
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [mcp(systemAppSupportDir(ctx, "Claude", "managed-mcp.json"), "Claude Desktop")];
      }
      if (ctx.platform === "win32") {
        return [mcp(systemProgramDataDir(ctx, "Claude", "managed-mcp.json"), "Claude Desktop")];
      }
      return [mcp(systemEtcDir(ctx, "claude", "managed-mcp.json"), "Claude Desktop")];
    },
    plugin: ({ home, platform, env }) => {
      const cfg = appConfigBase(home, platform, env);
      return [
        plugins(join(cfg, "Claude", "plugins"), "Claude Desktop"),
        plugins(join(cfg, "Claude", "Claude Extensions"), "Claude Desktop")
      ];
    },
    matchesPath: (p) => p.includes("claude_desktop_config.json") || p.includes("/claude/managed-mcp.json") || p.includes("/claude/plugins/") || p.includes("/claude/claude extensions/") || p.includes("/claude/skills/")
  },
  // 2. Claude Code
  {
    id: "claude-code",
    name: "Claude Code",
    isAgent: true,
    user: ({ home }) => [
      mcp(join(home, ".claude.json"), "Claude Code"),
      mcp(join(home, ".claude", "mcp.json"), "Claude Code"),
      skills(join(home, ".claude", "skills"), "Claude Code")
    ],
    project: ({ cwd }) => [
      mcp(join(cwd, ".mcp.json"), "Claude Code"),
      mcp(join(cwd, ".claude", "mcp.json"), "Claude Code"),
      skills(join(cwd, ".claude", "skills"), "Claude Code")
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [mcp(systemAppSupportDir(ctx, "ClaudeCode", "managed-mcp.json"), "Claude Code")];
      }
      if (ctx.platform === "win32") {
        return [mcp(systemProgramDataDir(ctx, "ClaudeCode", "managed-mcp.json"), "Claude Code")];
      }
      return [mcp(systemEtcDir(ctx, "claude-code", "managed-mcp.json"), "Claude Code")];
    },
    plugin: ({ home }) => [plugins(join(home, ".claude", "plugins"), "Claude Code")],
    matchesPath: (p) => p.includes("/.claude/") || p.endsWith("/.claude.json") || p.endsWith("/.mcp.json") || p.includes("/claudecode/managed-mcp.json") || p.includes("/claude-code/managed-mcp.json")
  },
  // 3. Cursor
  {
    id: "cursor",
    name: "Cursor",
    isAgent: true,
    user: ({ home }) => [
      mcp(join(home, ".cursor", "mcp.json"), "Cursor"),
      skills(join(home, ".cursor", "skills"), "Cursor")
    ],
    project: ({ cwd }) => [
      mcp(join(cwd, ".cursor", "mcp.json"), "Cursor"),
      skills(join(cwd, ".cursor", "skills"), "Cursor")
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [
          mcp(systemAppSupportDir(ctx, "Cursor", "managed-mcp.json"), "Cursor"),
          mcp(systemEtcDir(ctx, "cursor", "mcp.json"), "Cursor")
        ];
      }
      if (ctx.platform === "win32") {
        return [
          mcp(systemProgramDataDir(ctx, "Cursor", "managed-mcp.json"), "Cursor"),
          mcp(systemProgramDataDir(ctx, "Cursor", "mcp.json"), "Cursor")
        ];
      }
      return [
        mcp(systemEtcDir(ctx, "cursor", "managed-mcp.json"), "Cursor"),
        mcp(systemEtcDir(ctx, "cursor", "mcp.json"), "Cursor")
      ];
    },
    matchesPath: (p) => p.includes("/.cursor/") || p.includes("/cursor/managed-mcp.json") || p.includes("/cursor/mcp.json")
  },
  // 4a. VS Code Insiders (matched before VS Code so Insiders paths resolve accurately)
  {
    id: "vscode-insiders",
    name: "VS Code Insiders",
    isAgent: false,
    // Grouped under VS Code & VS Code Insiders in the 14-agent count
    user: ({ home, platform, env }) => {
      const cfg = appConfigBase(home, platform, env);
      return [
        mcp(join(cfg, "Code - Insiders", "User", "mcp.json"), "VS Code Insiders"),
        mcp(join(cfg, "Code - Insiders", "User", "settings.json"), "VS Code Insiders"),
        skills(join(cfg, "Code - Insiders", "User", "skills"), "VS Code Insiders"),
        skills(join(home, ".vscode-insiders", "skills"), "VS Code Insiders")
      ];
    },
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [mcp(systemAppSupportDir(ctx, "Code - Insiders", "managed-mcp.json"), "VS Code Insiders")];
      }
      if (ctx.platform === "win32") {
        return [mcp(systemProgramDataDir(ctx, "Code - Insiders", "managed-mcp.json"), "VS Code Insiders")];
      }
      return [mcp(systemEtcDir(ctx, "vscode-insiders", "managed-mcp.json"), "VS Code Insiders")];
    },
    matchesPath: (p) => p.includes("/code - insiders/") || p.includes("/.vscode-insiders/") || p.includes("/vscode-insiders/")
  },
  // 4b. VS Code
  {
    id: "vscode",
    name: "VS Code",
    isAgent: true,
    user: ({ home, platform, env }) => {
      const cfg = appConfigBase(home, platform, env);
      return [
        mcp(join(cfg, "Code", "User", "mcp.json"), "VS Code"),
        mcp(join(cfg, "Code", "User", "settings.json"), "VS Code"),
        skills(join(cfg, "Code", "User", "skills"), "VS Code"),
        skills(join(home, ".vscode", "skills"), "VS Code")
      ];
    },
    project: ({ cwd }) => [
      mcp(join(cwd, ".vscode", "mcp.json"), "VS Code"),
      skills(join(cwd, ".vscode", "skills"), "VS Code")
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [mcp(systemAppSupportDir(ctx, "Code", "managed-mcp.json"), "VS Code")];
      }
      if (ctx.platform === "win32") {
        return [mcp(systemProgramDataDir(ctx, "Code", "managed-mcp.json"), "VS Code")];
      }
      return [
        mcp(systemEtcDir(ctx, "vscode", "managed-mcp.json"), "VS Code"),
        mcp(systemEtcDir(ctx, "code", "managed-mcp.json"), "VS Code")
      ];
    },
    matchesPath: (p) => p.includes("/.vscode/") || p.includes("/code/user/") || p.includes("/code/managed-mcp.json") || p.includes("/vscode/managed-mcp.json")
  },
  // 5. GitHub Copilot
  {
    id: "github-copilot",
    name: "GitHub Copilot",
    isAgent: true,
    user: ({ home, env }) => {
      const copilotHome = env.COPILOT_HOME || join(home, ".copilot");
      return [
        mcp(join(copilotHome, "mcp-config.json"), "GitHub Copilot"),
        mcp(join(copilotHome, "mcp.json"), "GitHub Copilot"),
        skills(join(copilotHome, "skills"), "GitHub Copilot")
      ];
    },
    project: ({ cwd }) => [
      mcp(join(cwd, ".github", "mcp.json"), "GitHub Copilot"),
      skills(join(cwd, ".github", "skills"), "GitHub Copilot")
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [mcp(systemAppSupportDir(ctx, "GitHub Copilot", "managed-mcp.json"), "GitHub Copilot")];
      }
      if (ctx.platform === "win32") {
        return [mcp(systemProgramDataDir(ctx, "GitHub Copilot", "managed-mcp.json"), "GitHub Copilot")];
      }
      return [mcp(systemEtcDir(ctx, "github-copilot", "managed-mcp.json"), "GitHub Copilot")];
    },
    plugin: ({ home, env }) => {
      const copilotHome = env.COPILOT_HOME || join(home, ".copilot");
      return [plugins(join(copilotHome, "installed-plugins"), "GitHub Copilot")];
    },
    matchesPath: (p) => p.includes("/.copilot/") || p.includes("/copilot/") || p.endsWith("/.github/mcp.json") || p.includes("/.github/skills/") || p.includes("/github-copilot/") || p.includes("/github copilot/")
  },
  // 6. Windsurf
  {
    id: "windsurf",
    name: "Windsurf",
    isAgent: true,
    user: ({ home }) => [
      mcp(join(home, ".codeium", "windsurf", "mcp_config.json"), "Windsurf"),
      skills(join(home, ".codeium", "windsurf", "skills"), "Windsurf")
    ],
    project: ({ cwd }) => [
      mcp(join(cwd, ".windsurf", "mcp.json"), "Windsurf"),
      skills(join(cwd, ".windsurf", "skills"), "Windsurf")
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [mcp(systemAppSupportDir(ctx, "Windsurf", "managed-mcp.json"), "Windsurf")];
      }
      if (ctx.platform === "win32") {
        return [mcp(systemProgramDataDir(ctx, "Windsurf", "managed-mcp.json"), "Windsurf")];
      }
      return [mcp(systemEtcDir(ctx, "windsurf", "managed-mcp.json"), "Windsurf")];
    },
    matchesPath: (p) => p.includes("windsurf")
  },
  // 7. Antigravity (matched before Gemini CLI because `~/.gemini/antigravity/...` contains `/.gemini/`)
  {
    id: "antigravity",
    name: "Antigravity",
    isAgent: true,
    user: ({ home, platform, env }) => {
      const cfg = appConfigBase(home, platform, env);
      return [
        mcp(join(home, ".gemini", "antigravity", "mcp_config.json"), "Antigravity"),
        mcp(join(cfg, "Antigravity", "User", "mcp.json"), "Antigravity"),
        skills(join(home, ".gemini", "antigravity", "skills"), "Antigravity"),
        skills(join(cfg, "Antigravity", "User", "skills"), "Antigravity")
      ];
    },
    project: ({ cwd }) => [
      mcp(join(cwd, ".antigravity", "mcp.json"), "Antigravity"),
      skills(join(cwd, ".antigravity", "skills"), "Antigravity"),
      skills(join(cwd, ".agent", "skills"), "Antigravity")
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [mcp(systemAppSupportDir(ctx, "Antigravity", "managed-mcp.json"), "Antigravity")];
      }
      if (ctx.platform === "win32") {
        return [mcp(systemProgramDataDir(ctx, "Antigravity", "managed-mcp.json"), "Antigravity")];
      }
      return [mcp(systemEtcDir(ctx, "antigravity", "managed-mcp.json"), "Antigravity")];
    },
    matchesPath: (p) => p.includes("antigravity")
  },
  // 8. Gemini CLI
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    isAgent: true,
    user: ({ home }) => [
      mcp(join(home, ".gemini", "settings.json"), "Gemini CLI"),
      skills(join(home, ".gemini", "skills"), "Gemini CLI")
    ],
    project: ({ cwd }) => [
      mcp(join(cwd, ".gemini", "settings.json"), "Gemini CLI"),
      skills(join(cwd, ".gemini", "skills"), "Gemini CLI")
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [
          mcp(systemAppSupportDir(ctx, "GeminiCli", "settings.json"), "Gemini CLI"),
          mcp(systemAppSupportDir(ctx, "GeminiCli", "managed-mcp.json"), "Gemini CLI")
        ];
      }
      if (ctx.platform === "win32") {
        return [
          mcp(systemProgramDataDir(ctx, "gemini-cli", "settings.json"), "Gemini CLI"),
          mcp(systemProgramDataDir(ctx, "gemini-cli", "managed-mcp.json"), "Gemini CLI")
        ];
      }
      return [
        mcp(systemEtcDir(ctx, "gemini-cli", "settings.json"), "Gemini CLI"),
        mcp(systemEtcDir(ctx, "gemini-cli", "managed-mcp.json"), "Gemini CLI")
      ];
    },
    matchesPath: (p) => p.includes("/.gemini/") || p.includes("/gemini-cli/") || p.includes("/geminicli/")
  },
  // 9. OpenCode
  {
    id: "opencode",
    name: "OpenCode",
    isAgent: true,
    user: ({ home, platform, env }) => {
      const xdg = xdgConfigBase(home, env);
      const list = [
        mcp(join(xdg, "opencode", "opencode.json"), "OpenCode"),
        mcp(join(xdg, "opencode", "opencode.jsonc"), "OpenCode"),
        mcp(join(xdg, "opencode", "config.json"), "OpenCode"),
        skills(join(xdg, "opencode", "skills"), "OpenCode"),
        skills(join(home, ".opencode", "skills"), "OpenCode")
      ];
      if (platform === "win32") {
        const cfg = appConfigBase(home, platform, env);
        list.push(
          mcp(join(cfg, "opencode", "opencode.json"), "OpenCode"),
          mcp(join(cfg, "opencode", "opencode.jsonc"), "OpenCode"),
          skills(join(cfg, "opencode", "skills"), "OpenCode")
        );
      }
      return list;
    },
    project: ({ cwd }) => [
      mcp(join(cwd, "opencode.json"), "OpenCode"),
      mcp(join(cwd, "opencode.jsonc"), "OpenCode"),
      mcp(join(cwd, ".opencode", "opencode.json"), "OpenCode"),
      skills(join(cwd, ".opencode", "skills"), "OpenCode")
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [
          mcp(systemAppSupportDir(ctx, "opencode", "opencode.json"), "OpenCode"),
          mcp(systemEtcDir(ctx, "opencode", "opencode.json"), "OpenCode")
        ];
      }
      if (ctx.platform === "win32") {
        return [mcp(systemProgramDataDir(ctx, "opencode", "opencode.json"), "OpenCode")];
      }
      return [mcp(systemEtcDir(ctx, "opencode", "opencode.json"), "OpenCode")];
    },
    matchesPath: (p) => p.includes("/opencode/") || p.includes("/.opencode/") || p.endsWith("/opencode.json") || p.endsWith("/opencode.jsonc")
  },
  // 10. Kiro
  {
    id: "kiro",
    name: "Kiro",
    isAgent: true,
    user: ({ home, platform, env }) => {
      const cfg = appConfigBase(home, platform, env);
      return [
        mcp(join(home, ".kiro", "settings", "mcp.json"), "Kiro"),
        mcp(join(cfg, "Kiro", "User", "mcp.json"), "Kiro"),
        skills(join(home, ".kiro", "skills"), "Kiro"),
        skills(join(cfg, "Kiro", "User", "skills"), "Kiro")
      ];
    },
    project: ({ cwd }) => [
      mcp(join(cwd, ".kiro", "settings", "mcp.json"), "Kiro"),
      skills(join(cwd, ".kiro", "skills"), "Kiro")
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [mcp(systemAppSupportDir(ctx, "Kiro", "managed-mcp.json"), "Kiro")];
      }
      if (ctx.platform === "win32") {
        return [mcp(systemProgramDataDir(ctx, "Kiro", "managed-mcp.json"), "Kiro")];
      }
      return [mcp(systemEtcDir(ctx, "kiro", "managed-mcp.json"), "Kiro")];
    },
    matchesPath: (p) => p.includes("/.kiro/") || p.includes("/kiro/")
  },
  // 11. Amp
  {
    id: "amp",
    name: "Amp",
    isAgent: true,
    user: ({ home, platform, env }) => {
      const xdg = xdgConfigBase(home, env);
      const list = [
        mcp(join(xdg, "amp", "settings.json"), "Amp"),
        skills(join(xdg, "amp", "skills"), "Amp"),
        skills(join(home, ".amp", "skills"), "Amp")
      ];
      if (platform === "win32") {
        const cfg = appConfigBase(home, platform, env);
        list.push(mcp(join(cfg, "amp", "settings.json"), "Amp"), skills(join(cfg, "amp", "skills"), "Amp"));
      }
      return list;
    },
    project: ({ cwd }) => [
      mcp(join(cwd, ".amp", "settings.json"), "Amp"),
      mcp(join(cwd, ".amp", "mcp.json"), "Amp"),
      skills(join(cwd, ".amp", "skills"), "Amp")
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [
          mcp(systemAppSupportDir(ctx, "amp", "managed-mcp.json"), "Amp"),
          mcp(systemEtcDir(ctx, "amp", "settings.json"), "Amp")
        ];
      }
      if (ctx.platform === "win32") {
        return [
          mcp(systemProgramDataDir(ctx, "amp", "settings.json"), "Amp"),
          mcp(systemProgramDataDir(ctx, "amp", "managed-mcp.json"), "Amp")
        ];
      }
      return [
        mcp(systemEtcDir(ctx, "amp", "settings.json"), "Amp"),
        mcp(systemEtcDir(ctx, "amp", "managed-mcp.json"), "Amp")
      ];
    },
    matchesPath: (p) => p.includes("/.amp/") || p.includes("/amp/")
  },
  // 12. OpenClaw
  {
    id: "openclaw",
    name: "OpenClaw",
    isAgent: true,
    user: ({ home, env }) => {
      const openClawHome = env.OPENCLAW_HOME || join(home, ".openclaw");
      return [
        mcp(join(openClawHome, "openclaw.json"), "OpenClaw"),
        mcp(join(openClawHome, "mcp.json"), "OpenClaw"),
        skills(join(openClawHome, "skills"), "OpenClaw")
      ];
    },
    project: ({ cwd }) => [
      mcp(join(cwd, ".openclaw", "openclaw.json"), "OpenClaw"),
      mcp(join(cwd, ".openclaw", "mcp.json"), "OpenClaw"),
      skills(join(cwd, ".openclaw", "skills"), "OpenClaw")
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [mcp(systemAppSupportDir(ctx, "OpenClaw", "managed-mcp.json"), "OpenClaw")];
      }
      if (ctx.platform === "win32") {
        return [mcp(systemProgramDataDir(ctx, "OpenClaw", "managed-mcp.json"), "OpenClaw")];
      }
      return [mcp(systemEtcDir(ctx, "openclaw", "managed-mcp.json"), "OpenClaw")];
    },
    matchesPath: (p) => p.includes("/.openclaw/") || p.includes("/openclaw/") || p.endsWith("/openclaw.json")
  },
  // 13. Amazon Q
  {
    id: "amazon-q",
    name: "Amazon Q",
    isAgent: true,
    user: ({ home }) => [
      mcp(join(home, ".aws", "amazonq", "mcp.json"), "Amazon Q"),
      mcp(join(home, ".aws", "amazonq", "default.json"), "Amazon Q"),
      skills(join(home, ".aws", "amazonq", "skills"), "Amazon Q")
    ],
    project: ({ cwd }) => [
      mcp(join(cwd, ".amazonq", "mcp.json"), "Amazon Q"),
      skills(join(cwd, ".amazonq", "skills"), "Amazon Q")
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [mcp(systemAppSupportDir(ctx, "AmazonQ", "managed-mcp.json"), "Amazon Q")];
      }
      if (ctx.platform === "win32") {
        return [mcp(systemProgramDataDir(ctx, "AmazonQ", "managed-mcp.json"), "Amazon Q")];
      }
      return [mcp(systemEtcDir(ctx, "amazonq", "managed-mcp.json"), "Amazon Q")];
    },
    matchesPath: (p) => p.includes("/.aws/amazonq/") || p.includes("/.amazonq/") || p.includes("/amazonq/")
  },
  // 14. Codex (kept after JSON-only agents because `.toml` is a broad fallback)
  {
    id: "codex",
    name: "Codex",
    isAgent: true,
    user: ({ home, env }) => {
      const codexHome = env.CODEX_HOME || join(home, ".codex");
      return [mcp(join(codexHome, "config.toml"), "Codex"), skills(join(codexHome, "skills"), "Codex")];
    },
    project: ({ cwd }) => [
      mcp(join(cwd, ".codex", "config.toml"), "Codex"),
      skills(join(cwd, ".codex", "skills"), "Codex")
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [
          mcp(systemEtcDir(ctx, "codex", "config.toml"), "Codex"),
          mcp(systemAppSupportDir(ctx, "Codex", "managed-mcp.json"), "Codex")
        ];
      }
      if (ctx.platform === "win32") {
        return [
          mcp(systemProgramDataDir(ctx, "Codex", "config.toml"), "Codex"),
          mcp(systemProgramDataDir(ctx, "Codex", "managed-mcp.json"), "Codex")
        ];
      }
      return [
        mcp(systemEtcDir(ctx, "codex", "config.toml"), "Codex"),
        mcp(systemEtcDir(ctx, "codex", "managed-mcp.json"), "Codex")
      ];
    },
    matchesPath: (p) => p.includes("/.codex/") || p.includes("/codex/config.toml") || p.includes("/codex/managed-mcp.json") || p.endsWith(".toml")
  },
  // Shared cross-agent skills directory
  {
    id: "agents-shared",
    name: "Agents",
    isAgent: false,
    user: ({ home }) => [skills(join(home, ".agents", "skills"), "Agents")],
    project: ({ cwd }) => [skills(join(cwd, ".agents", "skills"), "Agents")]
  },
  // Project-local generic skills directory
  {
    id: "project-skills",
    name: "Project",
    isAgent: false,
    project: ({ cwd }) => [skills(join(cwd, "skills"), "Project")]
  }
];
function candidatesForScope(scope, ctx) {
  const out = [];
  const includeUser = scope === "user" || scope === "all";
  const includeProject = scope === "project" || scope === "all";
  const includeSystem = scope === "system" || scope === "all";
  const includePlugin = scope === "plugin" || scope === "all";
  for (const manifest of AGENT_REGISTRY) {
    if (includeUser && manifest.user) out.push(...manifest.user(ctx));
    if (includeProject && manifest.project) out.push(...manifest.project(ctx));
    if (includeSystem && manifest.system) out.push(...manifest.system(ctx));
    if (includePlugin && manifest.plugin) out.push(...manifest.plugin(ctx));
  }
  return out;
}
function projectCandidatesForDir(cwd) {
  const ctx = { home: "", cwd, platform: process.platform, env: {} };
  const out = [];
  for (const manifest of AGENT_REGISTRY) {
    if (manifest.project) out.push(...manifest.project(ctx));
  }
  return out;
}
function inferAgentFromPath(filePath, fallback = "MCP Config") {
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  const withLeadingSlash = normalized.startsWith("/") ? normalized : `/${normalized}`;
  for (const manifest of AGENT_REGISTRY) {
    if (manifest.matchesPath?.(withLeadingSlash)) return manifest.name;
  }
  return fallback;
}

// src/scan.ts
var ScanPathError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "ScanPathError";
  }
};
var MAX_PLUGIN_DEPTH = 5;
var PLUGIN_MANIFEST_SUBPATHS = [
  ["plugin.json"],
  [".claude-plugin", "plugin.json"],
  [".github", "plugin.json"]
];
var PLUGIN_MCP_FILES = [".mcp.json", "mcp.json", "mcp-config.json"];
function statWithCode(p) {
  try {
    return { ok: true, stat: statSync(p) };
  } catch (err) {
    const code = err?.code;
    return { ok: false, code: typeof code === "string" ? code : void 0 };
  }
}
function safeStat(p) {
  const res = statWithCode(p);
  return res.ok ? res.stat : null;
}
function isPermissionError(code) {
  return code === "EACCES" || code === "EPERM";
}
function canonicalPath(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}
function isSkillDirectory(dir) {
  return existsSync(join2(dir, "SKILL.md")) || existsSync(join2(dir, ".git", "config"));
}
function pushUniqueSource(src, seen, out) {
  const key = canonicalPath(src.path);
  if (seen.has(key)) return;
  seen.add(key);
  out.push(src);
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
    const child = join2(rootDir, entry.name);
    const childStat = entry.isSymbolicLink() ? safeStat(child) : null;
    const isDir = entry.isDirectory() || Boolean(childStat?.isDirectory());
    if (!isDir) continue;
    if (!isSkillDirectory(child)) continue;
    pushUniqueSource({ path: child, agent, kind: "skill-dir" }, seen, out);
  }
}
function findPluginManifestInDir(dir) {
  for (const parts of PLUGIN_MANIFEST_SUBPATHS) {
    const candidate = join2(dir, ...parts);
    const outcome = statWithCode(candidate);
    if (outcome.ok && outcome.stat.isFile() || !outcome.ok && isPermissionError(outcome.code)) {
      return candidate;
    }
  }
  return null;
}
function collectBundledPluginAssets(bundleRoot, agent, seen, out) {
  for (const mcpFile of PLUGIN_MCP_FILES) {
    const candidate = join2(bundleRoot, mcpFile);
    const outcome = statWithCode(candidate);
    if (outcome.ok && outcome.stat.isFile() || !outcome.ok && isPermissionError(outcome.code)) {
      pushUniqueSource({ path: candidate, agent, kind: "mcp-config" }, seen, out);
    }
  }
  const skillsDir = join2(bundleRoot, "skills");
  if (safeStat(skillsDir)?.isDirectory()) {
    collectSkillDirsFromRoot(skillsDir, agent, seen, out);
  }
}
function collectPluginSourcesFromRoot(rootDir, agent, seen, out) {
  const rootStat = safeStat(rootDir);
  if (!rootStat?.isDirectory()) return;
  const visitedDirs = /* @__PURE__ */ new Set();
  const walk = (dir, depth) => {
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
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name.startsWith(".")) continue;
      const child = join2(dir, entry.name);
      const childStat = entry.isSymbolicLink() ? safeStat(child) : null;
      const isDir = entry.isDirectory() || Boolean(childStat?.isDirectory());
      if (!isDir) continue;
      walk(child, depth + 1);
    }
  };
  walk(rootDir, 0);
}
function discoverLocalSources(opts = {}) {
  const scope = opts.scope ?? "all";
  const cwd = opts.cwd ?? process.cwd();
  const home = opts.homeDir ?? homedir();
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const candidates = candidatesForScope(scope, {
    home,
    cwd,
    platform,
    env,
    systemRoot: opts.systemRoot
  });
  const seen = /* @__PURE__ */ new Set();
  const sources = [];
  for (const c of candidates) {
    const outcome = statWithCode(c.path);
    if (!outcome.ok) {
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
function resolveExplicitSources(paths, cwd = process.cwd()) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  const pushUnique = (src) => pushUniqueSource(src, seen, out);
  for (const rawPath of paths) {
    const full = resolve(cwd, rawPath);
    let st;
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
      if (existsSync(join2(full, "SKILL.md"))) {
        pushUnique({ path: full, agent: "Skill", kind: "skill-dir" });
        continue;
      }
      const beforeCount = out.length;
      const manifestPath = findPluginManifestInDir(full);
      if (manifestPath) {
        const pluginAgent = inferAgentFromPath(manifestPath, "Plugin");
        pushUnique({ path: manifestPath, agent: pluginAgent, kind: "plugin-manifest" });
        collectBundledPluginAssets(full, pluginAgent, seen, out);
      }
      for (const c of projectCandidatesForDir(full)) {
        const cst = safeStat(c.path);
        if (!cst) continue;
        if (c.kind === "mcp-config" && cst.isFile()) {
          pushUnique({ path: c.path, agent: c.agent, kind: "mcp-config" });
        } else if (c.kind === "skills-root" && cst.isDirectory()) {
          collectSkillDirsFromRoot(c.path, c.agent, seen, out);
        }
      }
      collectSkillDirsFromRoot(full, "Skill", seen, out);
      if (out.length === beforeCount && existsSync(join2(full, ".git", "config"))) {
        pushUnique({ path: full, agent: "Skill", kind: "skill-dir" });
      }
      continue;
    }
    throw new ScanPathError(`Unsupported path type (not a file or directory): ${rawPath}`);
  }
  return out;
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
  } else if (Array.isArray(obj.command)) {
    const parts = obj.command.filter((x) => typeof x === "string" && x.trim().length > 0);
    if (parts.length > 0) {
      spec.command = parts[0].trim();
      if (parts.length > 1) spec.args = parts.slice(1);
    }
  }
  if (Array.isArray(obj.args)) {
    const extraArgs = obj.args.filter((x) => typeof x === "string");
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
function looksLikeServerEntry(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw;
  return obj.command !== void 0 || obj.url !== void 0 || obj.serverUrl !== void 0 || obj.httpUrl !== void 0 || obj.http_url !== void 0 || obj.server_url !== void 0 || obj.type === "local" || obj.type === "remote";
}
function parseMcpConfig(parsed, source) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new ScanPathError("expected an object at the top level");
  const root = parsed;
  const items = [];
  if (root.mcpServers) collectServerMap(root.mcpServers, source, items);
  if (root["amp.mcpServers"]) collectServerMap(root["amp.mcpServers"], source, items);
  if (root.mcp_servers) collectServerMap(root.mcp_servers, source, items);
  if (root.servers) collectServerMap(root.servers, source, items);
  if (root.mcp && typeof root.mcp === "object" && !Array.isArray(root.mcp)) {
    const mcpObj = root.mcp;
    if (mcpObj.servers && typeof mcpObj.servers === "object" && !Array.isArray(mcpObj.servers)) {
      collectServerMap(mcpObj.servers, source, items);
    } else {
      const directServers = {};
      for (const [k, v] of Object.entries(mcpObj)) {
        if (looksLikeServerEntry(v)) directServers[k] = v;
      }
      if (Object.keys(directServers).length > 0) collectServerMap(directServers, source, items);
    }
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
    const gitCfg = join2(dirname(source.path), ".git", "config");
    if (existsSync(gitCfg)) {
      try {
        targets.push(...extractTargetsFromGitConfig(readFileSync(gitCfg, "utf8")));
      } catch {
      }
    }
  } else {
    skillName = basename(source.path);
    const gitCfg = join2(source.path, ".git", "config");
    if (existsSync(gitCfg)) {
      try {
        targets.push(...extractTargetsFromGitConfig(readFileSync(gitCfg, "utf8")));
      } catch {
      }
    }
    const skillMd = join2(source.path, "SKILL.md");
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
function stringFromField(val) {
  if (typeof val === "string" && val.trim()) return val.trim();
  if (val && typeof val === "object" && !Array.isArray(val)) {
    const url = val.url;
    if (typeof url === "string" && url.trim()) return url.trim();
  }
  return null;
}
function pluginBundleRoot(manifestPath) {
  const parent = dirname(manifestPath);
  const parentName = basename(parent).toLowerCase();
  if (parentName === ".claude-plugin" || parentName === ".github") return dirname(parent);
  return parent;
}
function parsePluginManifest(source) {
  const content = readFileSync(source.path, "utf8");
  const parsed = parseJsonConfig(content);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ScanPathError("expected an object at the top level");
  }
  const root = parsed;
  const bundleRoot = pluginBundleRoot(source.path);
  const rawName = typeof root.name === "string" && root.name.trim() ? root.name.trim() : basename(bundleRoot);
  const pluginName = sanitizeInlineText(rawName);
  const targets = [];
  const unchecked = [];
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
  const gitCfg = join2(bundleRoot, ".git", "config");
  if (existsSync(gitCfg)) {
    try {
      targets.push(...extractTargetsFromGitConfig(readFileSync(gitCfg, "utf8")));
    } catch {
    }
  }
  const inlineServers = [];
  if (root.mcpServers && typeof root.mcpServers === "object" && !Array.isArray(root.mcpServers)) {
    collectServerMap(root.mcpServers, source, inlineServers);
  }
  if (root.servers && typeof root.servers === "object" && !Array.isArray(root.servers)) {
    collectServerMap(root.servers, source, inlineServers);
  }
  if (root.mcp && typeof root.mcp === "object" && !Array.isArray(root.mcp)) {
    const nested = root.mcp.servers;
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      collectServerMap(nested, source, inlineServers);
    }
  }
  const unique = dedupeTargetList(targets);
  const uncheckedUnique = dedupeUncheckedTargets(unchecked, unique);
  const items = [];
  if (unique.length > 0) {
    items.push({
      source,
      kind: "plugin",
      name: pluginName,
      targets: unique,
      ...uncheckedUnique.length > 0 ? { truncated: true, uncheckedTargets: uncheckedUnique } : {}
    });
  } else if (inlineServers.length === 0) {
    items.push({ source, kind: "plugin", name: pluginName, targets: [], skipReason: "local-only" });
  }
  items.push(...inlineServers);
  return items;
}
function parseDiscoveredSource(source) {
  if (source.kind === "skill-dir" || source.kind === "skill-file") return parseSkillSource(source);
  if (source.kind === "plugin-manifest") return parsePluginManifest(source);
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
var VALID_SCOPES = /* @__PURE__ */ new Set(["user", "project", "system", "plugin", "all"]);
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
      return cmdScan(parseFlags(rest));
    case "parse":
      return cmdParse(rest);
    case "hook": {
      const { runHook } = await import("./hook-IV5WMLQM.mjs");
      return runHook(rest);
    }
    case "mcp": {
      const { runMcpServer } = await import("./mcp-YZXINVEN.mjs");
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

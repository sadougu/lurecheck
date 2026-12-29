import { join } from "node:path";
import type { ScanScope } from "./types.js";

export type CandidateKind = "mcp-config" | "skills-root" | "plugin-root";

export interface CandidatePath {
  path: string;
  agent: string;
  kind: CandidateKind;
}

export interface PathResolveContext {
  home: string;
  cwd: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** Optional root directory override for system-scope paths (primarily for cross-platform tests). */
  systemRoot?: string;
}

export interface AgentManifest {
  /** Stable identifier for the agent or shared root. */
  id: string;
  /** Display name used in scan reports and explicit path inference. */
  name: string;
  /** True for the 14 first-class coding agents (false for shared `.agents/skills` and `Project` roots). */
  isAgent: boolean;
  /** Candidate paths for user-scope discovery. */
  user?: (ctx: PathResolveContext) => CandidatePath[];
  /** Candidate paths for project/workspace-scope discovery. */
  project?: (ctx: PathResolveContext) => CandidatePath[];
  /** Candidate paths for machine-wide system-scope discovery. */
  system?: (ctx: PathResolveContext) => CandidatePath[];
  /** Candidate roots for installed plugin/extension bundle discovery. */
  plugin?: (ctx: PathResolveContext) => CandidatePath[];
  /** Normalized lowercase path matcher used by `inferAgentFromPath`. */
  matchesPath?: (normalizedLowerPath: string) => boolean;
}

export function appConfigBase(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  if (platform === "darwin") return join(home, "Library", "Application Support");
  if (platform === "win32") return env.APPDATA || join(home, "AppData", "Roaming");
  return env.XDG_CONFIG_HOME || join(home, ".config");
}

function xdgConfigBase(home: string, env: NodeJS.ProcessEnv): string {
  return env.XDG_CONFIG_HOME || join(home, ".config");
}

function systemAppSupportDir(ctx: PathResolveContext, ...segments: string[]): string {
  if (ctx.systemRoot) return join(ctx.systemRoot, "Library", "Application Support", ...segments);
  return join("/Library", "Application Support", ...segments);
}

function systemEtcDir(ctx: PathResolveContext, ...segments: string[]): string {
  if (ctx.systemRoot) return join(ctx.systemRoot, "etc", ...segments);
  return join("/etc", ...segments);
}

function systemProgramDataDir(ctx: PathResolveContext, ...segments: string[]): string {
  if (ctx.env.PROGRAMDATA) return join(ctx.env.PROGRAMDATA, ...segments);
  if (ctx.systemRoot) return join(ctx.systemRoot, "ProgramData", ...segments);
  return join("C:\\ProgramData", ...segments);
}

function mcp(path: string, agent: string): CandidatePath {
  return { path, agent, kind: "mcp-config" };
}

function skills(path: string, agent: string): CandidatePath {
  return { path, agent, kind: "skills-root" };
}

function plugins(path: string, agent: string): CandidatePath {
  return { path, agent, kind: "plugin-root" };
}

/**
 * Declarative manifest registry for all 14 auto-discovered coding agents across
 * macOS, Linux, and Windows and four scopes (`user`, `project`, `system`, `plugin`),
 * plus shared cross-agent/project skill roots.
 *
 * Ordering matters for `inferAgentFromPath`: more specific matchers (e.g. Antigravity
 * under `~/.gemini/antigravity` or VS Code Insiders under `Code - Insiders`) appear
 * before broader matchers (`Gemini CLI`, `VS Code`, `.toml` fallback for `Codex`).
 */
export const AGENT_REGISTRY: readonly AgentManifest[] = [
  // 1. Claude Desktop
  {
    id: "claude-desktop",
    name: "Claude Desktop",
    isAgent: true,
    user: ({ home, platform, env }) => {
      const cfg = appConfigBase(home, platform, env);
      return [
        mcp(join(cfg, "Claude", "claude_desktop_config.json"), "Claude Desktop"),
        skills(join(cfg, "Claude", "skills"), "Claude Desktop"),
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
        plugins(join(cfg, "Claude", "Claude Extensions"), "Claude Desktop"),
      ];
    },
    matchesPath: (p) =>
      p.includes("claude_desktop_config.json") ||
      p.includes("/claude/managed-mcp.json") ||
      p.includes("/claude/plugins/") ||
      p.includes("/claude/claude extensions/") ||
      p.includes("/claude/skills/"),
  },

  // 2. Claude Code
  {
    id: "claude-code",
    name: "Claude Code",
    isAgent: true,
    user: ({ home }) => [
      mcp(join(home, ".claude.json"), "Claude Code"),
      mcp(join(home, ".claude", "mcp.json"), "Claude Code"),
      skills(join(home, ".claude", "skills"), "Claude Code"),
    ],
    project: ({ cwd }) => [
      mcp(join(cwd, ".mcp.json"), "Claude Code"),
      mcp(join(cwd, ".claude", "mcp.json"), "Claude Code"),
      skills(join(cwd, ".claude", "skills"), "Claude Code"),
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
    matchesPath: (p) =>
      p.includes("/.claude/") ||
      p.endsWith("/.claude.json") ||
      p.endsWith("/.mcp.json") ||
      p.includes("/claudecode/managed-mcp.json") ||
      p.includes("/claude-code/managed-mcp.json"),
  },

  // 3. Cursor
  {
    id: "cursor",
    name: "Cursor",
    isAgent: true,
    user: ({ home }) => [
      mcp(join(home, ".cursor", "mcp.json"), "Cursor"),
      skills(join(home, ".cursor", "skills"), "Cursor"),
    ],
    project: ({ cwd }) => [
      mcp(join(cwd, ".cursor", "mcp.json"), "Cursor"),
      skills(join(cwd, ".cursor", "skills"), "Cursor"),
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [
          mcp(systemAppSupportDir(ctx, "Cursor", "managed-mcp.json"), "Cursor"),
          mcp(systemEtcDir(ctx, "cursor", "mcp.json"), "Cursor"),
        ];
      }
      if (ctx.platform === "win32") {
        return [
          mcp(systemProgramDataDir(ctx, "Cursor", "managed-mcp.json"), "Cursor"),
          mcp(systemProgramDataDir(ctx, "Cursor", "mcp.json"), "Cursor"),
        ];
      }
      return [
        mcp(systemEtcDir(ctx, "cursor", "managed-mcp.json"), "Cursor"),
        mcp(systemEtcDir(ctx, "cursor", "mcp.json"), "Cursor"),
      ];
    },
    matchesPath: (p) =>
      p.includes("/.cursor/") || p.includes("/cursor/managed-mcp.json") || p.includes("/cursor/mcp.json"),
  },

  // 4a. VS Code Insiders (matched before VS Code so Insiders paths resolve accurately)
  {
    id: "vscode-insiders",
    name: "VS Code Insiders",
    isAgent: false, // Grouped under VS Code & VS Code Insiders in the 14-agent count
    user: ({ home, platform, env }) => {
      const cfg = appConfigBase(home, platform, env);
      return [
        mcp(join(cfg, "Code - Insiders", "User", "mcp.json"), "VS Code Insiders"),
        mcp(join(cfg, "Code - Insiders", "User", "settings.json"), "VS Code Insiders"),
        skills(join(cfg, "Code - Insiders", "User", "skills"), "VS Code Insiders"),
        skills(join(home, ".vscode-insiders", "skills"), "VS Code Insiders"),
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
    matchesPath: (p) =>
      p.includes("/code - insiders/") || p.includes("/.vscode-insiders/") || p.includes("/vscode-insiders/"),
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
        skills(join(home, ".vscode", "skills"), "VS Code"),
      ];
    },
    project: ({ cwd }) => [
      mcp(join(cwd, ".vscode", "mcp.json"), "VS Code"),
      skills(join(cwd, ".vscode", "skills"), "VS Code"),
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
        mcp(systemEtcDir(ctx, "code", "managed-mcp.json"), "VS Code"),
      ];
    },
    matchesPath: (p) =>
      p.includes("/.vscode/") ||
      p.includes("/code/user/") ||
      p.includes("/code/managed-mcp.json") ||
      p.includes("/vscode/managed-mcp.json"),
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
        skills(join(copilotHome, "skills"), "GitHub Copilot"),
      ];
    },
    project: ({ cwd }) => [
      mcp(join(cwd, ".github", "mcp.json"), "GitHub Copilot"),
      skills(join(cwd, ".github", "skills"), "GitHub Copilot"),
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
    matchesPath: (p) =>
      p.includes("/.copilot/") ||
      p.includes("/copilot/") ||
      p.endsWith("/.github/mcp.json") ||
      p.includes("/.github/skills/") ||
      p.includes("/github-copilot/") ||
      p.includes("/github copilot/"),
  },

  // 6. Windsurf
  {
    id: "windsurf",
    name: "Windsurf",
    isAgent: true,
    user: ({ home }) => [
      mcp(join(home, ".codeium", "windsurf", "mcp_config.json"), "Windsurf"),
      skills(join(home, ".codeium", "windsurf", "skills"), "Windsurf"),
    ],
    project: ({ cwd }) => [
      mcp(join(cwd, ".windsurf", "mcp.json"), "Windsurf"),
      skills(join(cwd, ".windsurf", "skills"), "Windsurf"),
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
    matchesPath: (p) => p.includes("windsurf"),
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
        skills(join(cfg, "Antigravity", "User", "skills"), "Antigravity"),
      ];
    },
    project: ({ cwd }) => [
      mcp(join(cwd, ".antigravity", "mcp.json"), "Antigravity"),
      skills(join(cwd, ".antigravity", "skills"), "Antigravity"),
      skills(join(cwd, ".agent", "skills"), "Antigravity"),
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
    matchesPath: (p) => p.includes("antigravity"),
  },

  // 8. Gemini CLI
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    isAgent: true,
    user: ({ home }) => [
      mcp(join(home, ".gemini", "settings.json"), "Gemini CLI"),
      skills(join(home, ".gemini", "skills"), "Gemini CLI"),
    ],
    project: ({ cwd }) => [
      mcp(join(cwd, ".gemini", "settings.json"), "Gemini CLI"),
      skills(join(cwd, ".gemini", "skills"), "Gemini CLI"),
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [
          mcp(systemAppSupportDir(ctx, "GeminiCli", "settings.json"), "Gemini CLI"),
          mcp(systemAppSupportDir(ctx, "GeminiCli", "managed-mcp.json"), "Gemini CLI"),
        ];
      }
      if (ctx.platform === "win32") {
        return [
          mcp(systemProgramDataDir(ctx, "gemini-cli", "settings.json"), "Gemini CLI"),
          mcp(systemProgramDataDir(ctx, "gemini-cli", "managed-mcp.json"), "Gemini CLI"),
        ];
      }
      return [
        mcp(systemEtcDir(ctx, "gemini-cli", "settings.json"), "Gemini CLI"),
        mcp(systemEtcDir(ctx, "gemini-cli", "managed-mcp.json"), "Gemini CLI"),
      ];
    },
    matchesPath: (p) => p.includes("/.gemini/") || p.includes("/gemini-cli/") || p.includes("/geminicli/"),
  },

  // 9. OpenCode
  {
    id: "opencode",
    name: "OpenCode",
    isAgent: true,
    user: ({ home, platform, env }) => {
      const xdg = xdgConfigBase(home, env);
      const list: CandidatePath[] = [
        mcp(join(xdg, "opencode", "opencode.json"), "OpenCode"),
        mcp(join(xdg, "opencode", "opencode.jsonc"), "OpenCode"),
        mcp(join(xdg, "opencode", "config.json"), "OpenCode"),
        skills(join(xdg, "opencode", "skills"), "OpenCode"),
        skills(join(home, ".opencode", "skills"), "OpenCode"),
      ];
      if (platform === "win32") {
        const cfg = appConfigBase(home, platform, env);
        list.push(
          mcp(join(cfg, "opencode", "opencode.json"), "OpenCode"),
          mcp(join(cfg, "opencode", "opencode.jsonc"), "OpenCode"),
          skills(join(cfg, "opencode", "skills"), "OpenCode"),
        );
      }
      return list;
    },
    project: ({ cwd }) => [
      mcp(join(cwd, "opencode.json"), "OpenCode"),
      mcp(join(cwd, "opencode.jsonc"), "OpenCode"),
      mcp(join(cwd, ".opencode", "opencode.json"), "OpenCode"),
      skills(join(cwd, ".opencode", "skills"), "OpenCode"),
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [
          mcp(systemAppSupportDir(ctx, "opencode", "opencode.json"), "OpenCode"),
          mcp(systemEtcDir(ctx, "opencode", "opencode.json"), "OpenCode"),
        ];
      }
      if (ctx.platform === "win32") {
        return [mcp(systemProgramDataDir(ctx, "opencode", "opencode.json"), "OpenCode")];
      }
      return [mcp(systemEtcDir(ctx, "opencode", "opencode.json"), "OpenCode")];
    },
    matchesPath: (p) =>
      p.includes("/opencode/") ||
      p.includes("/.opencode/") ||
      p.endsWith("/opencode.json") ||
      p.endsWith("/opencode.jsonc"),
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
        skills(join(cfg, "Kiro", "User", "skills"), "Kiro"),
      ];
    },
    project: ({ cwd }) => [
      mcp(join(cwd, ".kiro", "settings", "mcp.json"), "Kiro"),
      skills(join(cwd, ".kiro", "skills"), "Kiro"),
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
    matchesPath: (p) => p.includes("/.kiro/") || p.includes("/kiro/"),
  },

  // 11. Amp
  {
    id: "amp",
    name: "Amp",
    isAgent: true,
    user: ({ home, platform, env }) => {
      const xdg = xdgConfigBase(home, env);
      const list: CandidatePath[] = [
        mcp(join(xdg, "amp", "settings.json"), "Amp"),
        skills(join(xdg, "amp", "skills"), "Amp"),
        skills(join(home, ".amp", "skills"), "Amp"),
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
      skills(join(cwd, ".amp", "skills"), "Amp"),
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [
          mcp(systemAppSupportDir(ctx, "amp", "managed-mcp.json"), "Amp"),
          mcp(systemEtcDir(ctx, "amp", "settings.json"), "Amp"),
        ];
      }
      if (ctx.platform === "win32") {
        return [
          mcp(systemProgramDataDir(ctx, "amp", "settings.json"), "Amp"),
          mcp(systemProgramDataDir(ctx, "amp", "managed-mcp.json"), "Amp"),
        ];
      }
      return [
        mcp(systemEtcDir(ctx, "amp", "settings.json"), "Amp"),
        mcp(systemEtcDir(ctx, "amp", "managed-mcp.json"), "Amp"),
      ];
    },
    matchesPath: (p) => p.includes("/.amp/") || p.includes("/amp/"),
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
        skills(join(openClawHome, "skills"), "OpenClaw"),
      ];
    },
    project: ({ cwd }) => [
      mcp(join(cwd, ".openclaw", "openclaw.json"), "OpenClaw"),
      mcp(join(cwd, ".openclaw", "mcp.json"), "OpenClaw"),
      skills(join(cwd, ".openclaw", "skills"), "OpenClaw"),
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
    matchesPath: (p) => p.includes("/.openclaw/") || p.includes("/openclaw/") || p.endsWith("/openclaw.json"),
  },

  // 13. Amazon Q
  {
    id: "amazon-q",
    name: "Amazon Q",
    isAgent: true,
    user: ({ home }) => [
      mcp(join(home, ".aws", "amazonq", "mcp.json"), "Amazon Q"),
      mcp(join(home, ".aws", "amazonq", "default.json"), "Amazon Q"),
      skills(join(home, ".aws", "amazonq", "skills"), "Amazon Q"),
    ],
    project: ({ cwd }) => [
      mcp(join(cwd, ".amazonq", "mcp.json"), "Amazon Q"),
      skills(join(cwd, ".amazonq", "skills"), "Amazon Q"),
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
    matchesPath: (p) => p.includes("/.aws/amazonq/") || p.includes("/.amazonq/") || p.includes("/amazonq/"),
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
      skills(join(cwd, ".codex", "skills"), "Codex"),
    ],
    system: (ctx) => {
      if (ctx.platform === "darwin") {
        return [
          mcp(systemEtcDir(ctx, "codex", "config.toml"), "Codex"),
          mcp(systemAppSupportDir(ctx, "Codex", "managed-mcp.json"), "Codex"),
        ];
      }
      if (ctx.platform === "win32") {
        return [
          mcp(systemProgramDataDir(ctx, "Codex", "config.toml"), "Codex"),
          mcp(systemProgramDataDir(ctx, "Codex", "managed-mcp.json"), "Codex"),
        ];
      }
      return [
        mcp(systemEtcDir(ctx, "codex", "config.toml"), "Codex"),
        mcp(systemEtcDir(ctx, "codex", "managed-mcp.json"), "Codex"),
      ];
    },
    matchesPath: (p) =>
      p.includes("/.codex/") ||
      p.includes("/codex/config.toml") ||
      p.includes("/codex/managed-mcp.json") ||
      p.endsWith(".toml"),
  },

  // Shared cross-agent skills directory
  {
    id: "agents-shared",
    name: "Agents",
    isAgent: false,
    user: ({ home }) => [skills(join(home, ".agents", "skills"), "Agents")],
    project: ({ cwd }) => [skills(join(cwd, ".agents", "skills"), "Agents")],
  },

  // Project-local generic skills directory
  {
    id: "project-skills",
    name: "Project",
    isAgent: false,
    project: ({ cwd }) => [skills(join(cwd, "skills"), "Project")],
  },
];

/** Returns candidate paths for the requested scope and platform context. */
export function candidatesForScope(scope: ScanScope, ctx: PathResolveContext): CandidatePath[] {
  const out: CandidatePath[] = [];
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

/** Returns project-scope candidate paths for an arbitrary directory (used by explicit directory scans). */
export function projectCandidatesForDir(cwd: string): CandidatePath[] {
  const ctx: PathResolveContext = { home: "", cwd, platform: process.platform, env: {} };
  const out: CandidatePath[] = [];
  for (const manifest of AGENT_REGISTRY) {
    if (manifest.project) out.push(...manifest.project(ctx));
  }
  return out;
}

/** Infers the owning agent display name from a file path using the shared agent registry. */
export function inferAgentFromPath(filePath: string, fallback = "MCP Config"): string {
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  const withLeadingSlash = normalized.startsWith("/") ? normalized : `/${normalized}`;
  for (const manifest of AGENT_REGISTRY) {
    if (manifest.matchesPath?.(withLeadingSlash)) return manifest.name;
  }
  return fallback;
}

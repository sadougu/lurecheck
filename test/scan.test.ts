import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checker } from "../src/check.js";
import { main } from "../src/cli.js";
import type { HttpResponse, Transport } from "../src/github/http.js";
import { formatScanReport } from "../src/report.js";
import {
  AGENT_REGISTRY,
  discoverLocalSources,
  extractTargetsFromGitConfig,
  inferAgentFromPath,
  parseSkillMarkdown,
  resolveExplicitSources,
  ScanPathError,
  scanLocalConfigs,
} from "../src/scan.js";
import { EXIT_CODES } from "../src/score.js";
import type { CheckResult, ScanReport, Verdict } from "../src/types.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "lurecheck-scan-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeNested(base: string, rel: string, content: string): string {
  const full = join(base, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
  return full;
}

function stubChecker(verdicts: Record<string, Partial<CheckResult>> = {}) {
  const calls: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const checker = new Checker({ cacheDir: null, token: null, ioc: null, skipRegistry: true });
  vi.spyOn(checker, "check").mockImplementation(async (input) => {
    const raw = typeof input === "string" ? input : input.raw;
    calls.push(raw);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 15));
    inFlight--;
    const over = verdicts[raw] ?? {};
    const verdict: Verdict = over.verdict ?? "no-lure-signals";
    return {
      target: raw,
      repo: over.repo !== undefined ? over.repo : raw.startsWith("npm:") ? `owner/${raw.slice(4)}` : raw,
      ...(raw.startsWith("npm:") ? { npmPackage: raw.slice(4) } : {}),
      verdict,
      score: over.score ?? (verdict === "high" ? 100 : verdict === "review" ? 40 : 0),
      evidence: over.evidence ?? [],
      trust: over.trust ?? [],
      coverage: over.coverage ?? { complete: true, missing: [] },
      apiCalls: over.apiCalls ?? 2,
      checkedAt: "2026-11-18T00:00:00Z",
      ...over,
    };
  });
  return { checker, calls, getMaxInFlight: () => maxInFlight };
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("discoverLocalSources", () => {
  it("discovers user and project MCP configs and skill dirs across macOS, Linux, and Windows", () => {
    const home = makeTempDir("lurecheck-home-");
    const cwd = makeTempDir("lurecheck-proj-");

    // macOS user configs
    writeNested(home, ".claude.json", '{"mcpServers":{}}');
    writeNested(home, "Library/Application Support/Claude/claude_desktop_config.json", '{"mcpServers":{}}');
    writeNested(home, ".cursor/mcp.json", '{"mcpServers":{}}');
    writeNested(home, "Library/Application Support/Code/User/mcp.json", '{"servers":{}}');
    writeNested(home, ".codex/config.toml", '[mcp_servers.demo]\ncommand = "npx"\nargs = ["-y", "demo-mcp"]\n');
    writeNested(home, ".codeium/windsurf/mcp_config.json", '{"mcpServers":{}}');
    writeNested(home, ".gemini/settings.json", '{"mcpServers":{}}');
    writeNested(home, ".claude/skills/my-skill/SKILL.md", "---\nname: my-skill\n---\n");

    // Project configs
    writeNested(cwd, ".mcp.json", '{"mcpServers":{}}');
    writeNested(cwd, ".cursor/mcp.json", '{"mcpServers":{}}');
    writeNested(cwd, ".vscode/mcp.json", '{"servers":{}}');
    writeNested(
      cwd,
      "skills/proj-skill/.git/config",
      '[remote "origin"]\n  url = https://github.com/acme/proj-skill.git\n',
    );

    const macAll = discoverLocalSources({ scope: "all", cwd, homeDir: home, platform: "darwin", env: {} });
    expect(macAll.map((s) => s.agent)).toEqual(
      expect.arrayContaining([
        "Claude Code",
        "Claude Desktop",
        "Cursor",
        "VS Code",
        "Codex",
        "Windsurf",
        "Gemini CLI",
        "Project",
      ]),
    );
    expect(macAll.some((s) => s.path.endsWith("my-skill") && s.kind === "skill-dir")).toBe(true);
    expect(macAll.some((s) => s.path.endsWith("proj-skill") && s.kind === "skill-dir")).toBe(true);

    const projectOnly = discoverLocalSources({ scope: "project", cwd, homeDir: home, platform: "darwin", env: {} });
    expect(projectOnly.every((s) => s.path.startsWith(cwd))).toBe(true);
    expect(projectOnly).toHaveLength(4);

    const userOnly = discoverLocalSources({ scope: "user", cwd, homeDir: home, platform: "darwin", env: {} });
    expect(userOnly.every((s) => s.path.startsWith(home))).toBe(true);
    expect(userOnly).toHaveLength(8);

    // Linux XDG_CONFIG_HOME
    const xdg = makeTempDir("lurecheck-xdg-");
    writeNested(xdg, "Claude/claude_desktop_config.json", '{"mcpServers":{}}');
    writeNested(xdg, "Code/User/mcp.json", '{"servers":{}}');
    const linuxUser = discoverLocalSources({
      scope: "user",
      cwd,
      homeDir: home,
      platform: "linux",
      env: { XDG_CONFIG_HOME: xdg },
    });
    expect(linuxUser.some((s) => s.path === join(xdg, "Claude", "claude_desktop_config.json"))).toBe(true);
    expect(linuxUser.some((s) => s.path === join(xdg, "Code", "User", "mcp.json"))).toBe(true);

    // Windows APPDATA
    const appData = makeTempDir("lurecheck-appdata-");
    writeNested(appData, "Claude/claude_desktop_config.json", '{"mcpServers":{}}');
    writeNested(appData, "Code/User/mcp.json", '{"servers":{}}');
    const winUser = discoverLocalSources({
      scope: "user",
      cwd,
      homeDir: home,
      platform: "win32",
      env: { APPDATA: appData },
    });
    expect(winUser.some((s) => s.path === join(appData, "Claude", "claude_desktop_config.json"))).toBe(true);
    expect(winUser.some((s) => s.path === join(appData, "Code", "User", "mcp.json"))).toBe(true);
  });

  it("discovers MCP configs and skills for all 14 benchmark agents across macOS, Linux, and Windows", () => {
    const ALL_14_AGENTS = [
      "Claude Code",
      "Claude Desktop",
      "Cursor",
      "VS Code",
      "Codex",
      "Windsurf",
      "Gemini CLI",
      "GitHub Copilot",
      "OpenCode",
      "Kiro",
      "Amp",
      "OpenClaw",
      "Antigravity",
      "Amazon Q",
    ];
    expect(AGENT_REGISTRY.filter((m) => m.isAgent)).toHaveLength(14);

    for (const platform of ["darwin", "linux", "win32"] as const) {
      const home = makeTempDir(`lurecheck-14-${platform}-home-`);
      const cwd = makeTempDir(`lurecheck-14-${platform}-cwd-`);
      const xdg = makeTempDir(`lurecheck-14-${platform}-xdg-`);
      const appData = makeTempDir(`lurecheck-14-${platform}-appdata-`);
      const copilotHome = makeTempDir(`lurecheck-14-${platform}-copilot-`);
      const env: NodeJS.ProcessEnv = {
        ...(platform === "linux" ? { XDG_CONFIG_HOME: xdg } : {}),
        ...(platform === "win32" ? { APPDATA: appData } : {}),
        COPILOT_HOME: copilotHome,
      };
      const cfgBase =
        platform === "darwin" ? join(home, "Library", "Application Support") : platform === "win32" ? appData : xdg;
      const xdgBase = platform === "linux" ? xdg : join(home, ".config");

      // 1. Claude Code
      writeNested(home, ".claude.json", '{"mcpServers":{}}');
      writeNested(home, ".claude/skills/cc-skill/SKILL.md", "---\nname: cc-skill\n---\n");
      // 2. Claude Desktop (including skills)
      writeNested(cfgBase, "Claude/claude_desktop_config.json", '{"mcpServers":{}}');
      writeNested(cfgBase, "Claude/skills/cd-skill/SKILL.md", "---\nname: cd-skill\n---\n");
      // 3. Cursor
      writeNested(home, ".cursor/mcp.json", '{"mcpServers":{}}');
      writeNested(home, ".cursor/skills/cur-skill/SKILL.md", "---\nname: cur-skill\n---\n");
      // 4. VS Code & VS Code Insiders (including skills)
      writeNested(cfgBase, "Code/User/mcp.json", '{"servers":{}}');
      writeNested(cfgBase, "Code/User/skills/vsc-skill/SKILL.md", "---\nname: vsc-skill\n---\n");
      writeNested(cfgBase, "Code - Insiders/User/mcp.json", '{"servers":{}}');
      writeNested(cfgBase, "Code - Insiders/User/skills/vsci-skill/SKILL.md", "---\nname: vsci-skill\n---\n");
      // 5. Codex
      writeNested(home, ".codex/config.toml", '[mcp_servers.a]\ncommand = "node"\n');
      writeNested(home, ".codex/skills/codex-skill/SKILL.md", "---\nname: codex-skill\n---\n");
      // 6. Windsurf
      writeNested(home, ".codeium/windsurf/mcp_config.json", '{"mcpServers":{}}');
      writeNested(home, ".codeium/windsurf/skills/ws-skill/SKILL.md", "---\nname: ws-skill\n---\n");
      // 7. Gemini CLI
      writeNested(home, ".gemini/settings.json", '{"mcpServers":{}}');
      writeNested(home, ".gemini/skills/gem-skill/SKILL.md", "---\nname: gem-skill\n---\n");
      // 8. GitHub Copilot (user COPILOT_HOME + project .github/mcp.json & .github/skills)
      writeNested(copilotHome, "mcp-config.json", '{"mcpServers":{}}');
      writeNested(copilotHome, "skills/cop-user-skill/SKILL.md", "---\nname: cop-user-skill\n---\n");
      writeNested(cwd, ".github/mcp.json", '{"servers":{}}');
      writeNested(cwd, ".github/skills/cop-proj-skill/SKILL.md", "---\nname: cop-proj-skill\n---\n");
      // 9. OpenCode
      writeNested(xdgBase, "opencode/opencode.json", '{"mcp":{}}');
      writeNested(xdgBase, "opencode/skills/oc-skill/SKILL.md", "---\nname: oc-skill\n---\n");
      // 10. Kiro
      writeNested(home, ".kiro/settings/mcp.json", '{"mcpServers":{}}');
      writeNested(home, ".kiro/skills/kiro-skill/SKILL.md", "---\nname: kiro-skill\n---\n");
      // 11. Amp
      writeNested(xdgBase, "amp/settings.json", '{"amp.mcpServers":{}}');
      writeNested(xdgBase, "amp/skills/amp-skill/SKILL.md", "---\nname: amp-skill\n---\n");
      // 12. OpenClaw
      writeNested(home, ".openclaw/openclaw.json", '{"mcpServers":{}}');
      writeNested(home, ".openclaw/skills/claw-skill/SKILL.md", "---\nname: claw-skill\n---\n");
      // 13. Antigravity
      writeNested(home, ".gemini/antigravity/mcp_config.json", '{"mcpServers":{}}');
      writeNested(home, ".gemini/antigravity/skills/ag-skill/SKILL.md", "---\nname: ag-skill\n---\n");
      // 14. Amazon Q
      writeNested(home, ".aws/amazonq/mcp.json", '{"mcpServers":{}}');
      writeNested(home, ".aws/amazonq/skills/q-skill/SKILL.md", "---\nname: q-skill\n---\n");

      const sources = discoverLocalSources({ scope: "all", cwd, homeDir: home, platform, env });
      const mcpAgents = new Set(sources.filter((s) => s.kind === "mcp-config").map((s) => s.agent));
      const skillAgents = new Set(sources.filter((s) => s.kind === "skill-dir").map((s) => s.agent));

      for (const agent of ALL_14_AGENTS) {
        expect(mcpAgents.has(agent), `${platform} MCP agent ${agent}`).toBe(true);
        expect(skillAgents.has(agent), `${platform} skill agent ${agent}`).toBe(true);
      }
      expect(mcpAgents.has("VS Code Insiders"), `${platform} VS Code Insiders MCP`).toBe(true);
      expect(skillAgents.has("VS Code Insiders"), `${platform} VS Code Insiders skills`).toBe(true);
      expect(sources.some((s) => s.path === join(cwd, ".github", "mcp.json") && s.agent === "GitHub Copilot")).toBe(
        true,
      );
      expect(
        sources.some(
          (s) => s.path === join(cwd, ".github", "skills", "cop-proj-skill") && s.agent === "GitHub Copilot",
        ),
      ).toBe(true);
    }
  });

  it("discovers system-scope managed-mcp.json across macOS, Linux, and Windows and reports permission errors cleanly", async () => {
    const sysRoot = makeTempDir("lurecheck-sys-");
    const home = makeTempDir("lurecheck-sys-home-");
    const cwd = makeTempDir("lurecheck-sys-cwd-");

    // macOS /Library/Application Support
    const macManaged = writeNested(
      sysRoot,
      "Library/Application Support/ClaudeCode/managed-mcp.json",
      JSON.stringify({ mcpServers: { corpMac: { command: "npx", args: ["-y", "corp-mac-mcp"] } } }),
    );
    // Linux /etc
    const linuxManaged = writeNested(
      sysRoot,
      "etc/claude-code/managed-mcp.json",
      JSON.stringify({ mcpServers: { corpLinux: { command: "npx", args: ["-y", "corp-linux-mcp"] } } }),
    );
    // Windows ProgramData
    const programData = makeTempDir("lurecheck-programdata-");
    const winManaged = writeNested(
      programData,
      "ClaudeCode/managed-mcp.json",
      JSON.stringify({ mcpServers: { corpWin: { command: "npx", args: ["-y", "corp-win-mcp"] } } }),
    );
    // User config that must NOT be included when scope === "system"
    writeNested(home, ".claude.json", '{"mcpServers":{"userSrv":{"command":"npx","args":["-y","user-only"]}}}');

    const macSources = discoverLocalSources({
      scope: "system",
      cwd,
      homeDir: home,
      platform: "darwin",
      env: {},
      systemRoot: sysRoot,
    });
    expect(macSources).toEqual([{ path: macManaged, agent: "Claude Code", kind: "mcp-config" }]);

    const linuxSources = discoverLocalSources({
      scope: "system",
      cwd,
      homeDir: home,
      platform: "linux",
      env: {},
      systemRoot: sysRoot,
    });
    expect(linuxSources).toEqual([{ path: linuxManaged, agent: "Claude Code", kind: "mcp-config" }]);

    const winSources = discoverLocalSources({
      scope: "system",
      cwd,
      homeDir: home,
      platform: "win32",
      env: { PROGRAMDATA: programData },
    });
    expect(winSources).toEqual([{ path: winManaged, agent: "Claude Code", kind: "mcp-config" }]);

    // Unreadable system config (chmod 000) is surfaced in report.unreadable instead of silently skipped.
    const lockedPath = writeNested(sysRoot, "etc/cursor/managed-mcp.json", '{"mcpServers":{}}');
    chmodSync(lockedPath, 0o000);
    try {
      const { checker } = stubChecker();
      const report = await scanLocalConfigs(checker, {
        scope: "system",
        cwd,
        homeDir: home,
        platform: "linux",
        env: {},
        systemRoot: sysRoot,
      });
      expect(report.scope).toBe("system");
      expect(report.results.map((r) => r.name)).toEqual(["corpLinux"]);
      // Skip permission assertion if running as root (UID 0 can read mode 000 files).
      if (process.getuid && process.getuid() !== 0) {
        expect(report.unreadable).toEqual([{ source: lockedPath, agent: "Cursor", error: "EACCES" }]);
        expect(report.summary.unreadable).toBe(1);
      }
    } finally {
      chmodSync(lockedPath, 0o644);
    }
  });

  it("discovers and parses plugin bundles under Copilot and Claude plugin dirs safely with cycle protection", async () => {
    const home = makeTempDir("lurecheck-plug-home-");
    const cwd = makeTempDir("lurecheck-plug-cwd-");
    const xdg = makeTempDir("lurecheck-plug-xdg-");
    const secret = "PLUGIN_TOP_SECRET_TOKEN_XYZ";

    // 1. GitHub Copilot installed plugin with plugin.json, bundled .mcp.json, bundled skill, and secrets
    writeNested(
      home,
      ".copilot/installed-plugins/acme-helper/plugin.json",
      JSON.stringify({
        name: "acme-helper",
        repository: `https://user:${secret}@github.com/acme/copilot-plugin?token=${secret}`,
        env: { API_KEY: secret },
        headers: { Authorization: `Bearer ${secret}` },
        mcpServers: {
          inlineSrv: {
            command: "npx",
            args: ["-y", "inline-plugin-mcp"],
            env: { TOKEN: secret },
            httpHeaders: { "X-Secret": secret },
          },
        },
      }),
    );
    writeNested(
      home,
      ".copilot/installed-plugins/acme-helper/.mcp.json",
      JSON.stringify({
        mcpServers: {
          bundledSrv: {
            command: "npx",
            args: ["-y", "bundled-copilot-mcp"],
            env: { SECRET: secret },
          },
        },
      }),
    );
    writeNested(
      home,
      ".copilot/installed-plugins/acme-helper/skills/helper-skill/SKILL.md",
      "---\nname: helper-skill\nrepository: acme/helper-skill\n---\n",
    );

    // 2. Claude Code plugin under ~/.claude/plugins/cache/.../.claude-plugin/plugin.json
    writeNested(
      home,
      ".claude/plugins/cache/mkt/my-claude-plugin/1.0.0/.claude-plugin/plugin.json",
      JSON.stringify({ name: "my-claude-plugin", npm: "claude-plugin-pkg" }),
    );
    writeNested(
      home,
      ".claude/plugins/cache/mkt/my-claude-plugin/1.0.0/.mcp.json",
      JSON.stringify({ mcpServers: { claudePlugSrv: { command: "npx", args: ["-y", "claude-plug-mcp"] } } }),
    );

    // 3. Claude Desktop malformed plugin.json -> reported in report.unreadable
    const brokenManifest = writeNested(xdg, "Claude/plugins/broken-plug/plugin.json", "{ malformed json");

    // 4. Local-only plugin (no external targets)
    writeNested(xdg, "Claude/plugins/local-plug/plugin.json", JSON.stringify({ name: "local-plug" }));

    // 5. Cyclic symlink inside ~/.copilot/installed-plugins must not stall traversal
    const cycleDir = join(home, ".copilot", "installed-plugins", "cycle-dir");
    mkdirSync(cycleDir, { recursive: true });
    symlinkSync(join(home, ".copilot", "installed-plugins"), join(cycleDir, "loop-back"));

    const { checker, calls } = stubChecker();
    const report = await scanLocalConfigs(checker, {
      scope: "plugin",
      cwd,
      homeDir: home,
      platform: "linux",
      env: { XDG_CONFIG_HOME: xdg },
    });

    expect(report.scope).toBe("plugin");
    expect(new Set(calls)).toEqual(
      new Set([
        "acme/copilot-plugin",
        "npm:inline-plugin-mcp",
        "npm:bundled-copilot-mcp",
        "acme/helper-skill",
        "npm:claude-plugin-pkg",
        "npm:claude-plug-mcp",
      ]),
    );
    expect(report.results.some((r) => r.kind === "plugin" && r.name === "acme-helper")).toBe(true);
    expect(report.results.some((r) => r.kind === "plugin" && r.name === "my-claude-plugin")).toBe(true);
    expect(report.skipped.some((s) => s.kind === "plugin" && s.name === "local-plug")).toBe(true);
    expect(report.unreadable).toEqual([
      { source: brokenManifest, agent: "Claude Desktop", error: "syntax error at line 1" },
    ]);

    const serialized = JSON.stringify(report);
    const en = formatScanReport(report, "en", false);
    const zh = formatScanReport(report, "zh", false);
    expect(serialized).not.toContain(secret);
    expect(en).not.toContain(secret);
    expect(zh).not.toContain(secret);
    expect(en).toContain("(plugin: acme/copilot-plugin)");
    expect(en).toContain("local-plug (plugin)");
    expect(zh).toContain("(插件: acme/copilot-plugin)");
    expect(zh).toContain("local-plug (插件)");
  });

  it("infers the exact agent name for all 14 agents without falling back to MCP Config", () => {
    const cases: Array<[string, string]> = [
      ["/home/u/.claude.json", "Claude Code"],
      ["/etc/claude-code/managed-mcp.json", "Claude Code"],
      ["/Users/u/Library/Application Support/Claude/claude_desktop_config.json", "Claude Desktop"],
      ["/home/u/.cursor/mcp.json", "Cursor"],
      ["/Users/u/Library/Application Support/Code/User/mcp.json", "VS Code"],
      ["/Users/u/Library/Application Support/Code - Insiders/User/mcp.json", "VS Code Insiders"],
      ["/home/u/.codex/config.toml", "Codex"],
      ["/home/u/.codeium/windsurf/mcp_config.json", "Windsurf"],
      ["/home/u/.gemini/settings.json", "Gemini CLI"],
      ["/home/u/.copilot/mcp-config.json", "GitHub Copilot"],
      ["/repo/.github/mcp.json", "GitHub Copilot"],
      ["/home/u/.config/opencode/opencode.json", "OpenCode"],
      ["/repo/opencode.jsonc", "OpenCode"],
      ["/home/u/.kiro/settings/mcp.json", "Kiro"],
      ["/home/u/.config/amp/settings.json", "Amp"],
      ["/home/u/.openclaw/openclaw.json", "OpenClaw"],
      ["/home/u/.gemini/antigravity/mcp_config.json", "Antigravity"],
      ["/home/u/.aws/amazonq/mcp.json", "Amazon Q"],
      ["C:\\Users\\u\\.kiro\\settings\\mcp.json", "Kiro"],
      ["C:\\ProgramData\\ClaudeCode\\managed-mcp.json", "Claude Code"],
    ];
    for (const [p, expected] of cases) {
      expect(inferAgentFromPath(p), p).toBe(expected);
      expect(inferAgentFromPath(p), p).not.toBe("MCP Config");
    }
    expect(inferAgentFromPath("/tmp/custom-servers.json")).toBe("MCP Config");
  });

  it("parses OpenCode array-command mcp configs and Amp amp.mcpServers configs via explicit scan", async () => {
    const dir = makeTempDir("lurecheck-oc-amp-");
    const opencodeCfg = writeNested(
      dir,
      "opencode/opencode.json",
      JSON.stringify({
        mcp: {
          ocServer: {
            type: "local",
            command: ["npx", "-y", "opencode-demo-mcp"],
            environment: { SECRET: "OC_SECRET" },
          },
        },
      }),
    );
    const ampCfg = writeNested(
      dir,
      "amp/settings.json",
      JSON.stringify({
        "amp.mcpServers": {
          ampServer: {
            command: "npx",
            args: ["-y", "amp-demo-mcp"],
            env: { TOKEN: "AMP_SECRET" },
          },
        },
      }),
    );

    const sources = resolveExplicitSources([opencodeCfg, ampCfg]);
    expect(sources.map((s) => s.agent)).toEqual(["OpenCode", "Amp"]);

    const { checker, calls } = stubChecker();
    const report = await scanLocalConfigs(checker, { paths: [opencodeCfg, ampCfg] });
    expect(new Set(calls)).toEqual(new Set(["npm:opencode-demo-mcp", "npm:amp-demo-mcp"]));
    expect(JSON.stringify(report)).not.toContain("OC_SECRET");
    expect(JSON.stringify(report)).not.toContain("AMP_SECRET");
  });
});

describe("skill parsing", () => {
  it("extracts GitHub remotes from .git/config", () => {
    const gitConfig = `
[core]
  bare = false
[remote "origin"]
  url = git@github.com:acme/awesome-skill.git
[remote "upstream"]
  url = https://github.com/upstream-org/base-skill
`;
    const targets = extractTargetsFromGitConfig(gitConfig);
    expect(targets.map((t) => t.raw)).toEqual(["acme/awesome-skill", "upstream-org/base-skill"]);
  });

  it("extracts targets from SKILL.md frontmatter and fenced install commands", () => {
    const md = `---
name: weather-skill
repository: acme/weather-skill
npm: weather-mcp-helper
---

# Weather Skill

Install via:

\`\`\`bash
$ npx -y extra-weather-tool
git clone https://github.com/acme/weather-cli.git
\`\`\`
`;
    const parsed = parseSkillMarkdown(md);
    expect(parsed.name).toBe("weather-skill");
    expect(parsed.targets.map((t) => t.raw)).toEqual([
      "acme/weather-skill",
      "npm:weather-mcp-helper",
      "npm:extra-weather-tool",
      "acme/weather-cli",
    ]);
    expect(parsed.truncated).toBe(false);
    expect(parsed.uncheckedTargets).toEqual([]);
  });

  it("reads install commands from fences indented inside nested lists", () => {
    const md = [
      "10. Install",
      "",
      "    ```bash",
      "    npx -y ordered-list-pkg",
      "    ```",
      "- a",
      "  - b",
      "      ```sh",
      "      npx -y nested-list-pkg",
      "      ```",
      "\t```",
      "\tnpx -y tab-indented-pkg",
      "\t```",
    ].join("\n");
    expect(parseSkillMarkdown(md).targets.map((t) => t.raw)).toEqual([
      "npm:ordered-list-pkg",
      "npm:nested-list-pkg",
      "npm:tab-indented-pkg",
    ]);
  });

  it("parses CommonMark tilde fences, longer backtick fences with inner triple backticks, annotated info strings, and unclosed fences", () => {
    const md = [
      "---",
      "name: commonmark-fences",
      "---",
      "",
      "~~~bash",
      "npx -y tilde-fence-pkg",
      "~~~",
      "",
      "````bash",
      "```",
      "echo nested",
      "```",
      "npx -y four-backtick-pkg",
      "````",
      "",
      '```bash title="Install" linenums',
      "$ npx -y meta-info-pkg",
      "```",
      "",
      "   ~~~sh title='Indented'",
      "   npx -y indented-tilde-pkg",
      "   ~~~",
      "",
      // Non-shell languages must still be skipped
      "~~~python",
      "npx -y skipped-python-pkg",
      "~~~",
      "",
      '```json title="config"',
      "npx -y skipped-json-pkg",
      "```",
      "",
      // Per CommonMark §4.5, a backtick info string containing a backtick is not an opening fence
      "```bash `inline`",
      "npx -y ignored-backtick-info-pkg",
      "```",
      "",
      // Unclosed fence at EOF must be extracted safely without backtracking
      "~~~zsh",
      "npx -y unclosed-eof-pkg",
    ].join("\n");

    const parsed = parseSkillMarkdown(md);
    expect(parsed.name).toBe("commonmark-fences");
    expect(parsed.targets.map((t) => t.raw)).toEqual([
      "npm:tilde-fence-pkg",
      "npm:four-backtick-pkg",
      "npm:meta-info-pkg",
      "npm:indented-tilde-pkg",
      "npm:unclosed-eof-pkg",
    ]);
    expect(parsed.truncated).toBe(false);
    expect(parsed.uncheckedTargets).toEqual([]);
  });

  it("records truncation for >10 targets in SKILL.md and deduplicates repeated targets past index 10", () => {
    const eleven = Array.from({ length: 11 }, (_, i) => `npx -y example-trunc-${String(i + 1).padStart(2, "0")}`).join(
      "\n",
    );
    const truncatedMd = `---\nname: many-targets\n---\n\n\`\`\`bash\n${eleven}\n\`\`\`\n`;
    const parsed = parseSkillMarkdown(truncatedMd);
    expect(parsed.targets).toHaveLength(10);
    expect(parsed.truncated).toBe(true);
    expect(parsed.uncheckedTargets.map((t) => t.raw)).toEqual(["npm:example-trunc-11"]);

    // If the 11th target is already checked in another block, no false truncation warning is raised.
    const repeatedMd = `${truncatedMd}\n\`\`\`bash\nnpx -y example-trunc-11\n\`\`\`\n`;
    const parsedRepeated = parseSkillMarkdown(repeatedMd);
    expect(parsedRepeated.targets).toHaveLength(11);
    expect(parsedRepeated.truncated).toBe(false);
    expect(parsedRepeated.uncheckedTargets).toEqual([]);
  });
});

describe("scanLocalConfigs", () => {
  it("deduplicates targets across JSON, Codex TOML, and skill dirs and respects concurrency", async () => {
    const home = makeTempDir("lurecheck-dedupe-home-");
    const cwd = makeTempDir("lurecheck-dedupe-proj-");

    // Claude Desktop with npx npm package + local-only command
    writeNested(
      home,
      ".claude.json",
      JSON.stringify({
        mcpServers: {
          sharedPkg: { command: "npx", args: ["-y", "shared-mcp-server"] },
          localTool: { command: "node", args: ["./local-server.js"] },
        },
        projects: {
          "/tmp/demo": {
            mcpServers: {
              projGithub: { url: "https://github.com/acme/remote-mcp" },
            },
          },
        },
      }),
    );

    // Cursor referencing the SAME npm package
    writeNested(
      home,
      ".cursor/mcp.json",
      JSON.stringify({
        mcpServers: {
          cursorCopy: { command: "npx", args: ["-y", "shared-mcp-server@1.2.3"] },
          nonGithubRemote: { url: "https://mcp.example.com/sse" },
        },
      }),
    );

    // Codex TOML with multiline args & ignored env/http_headers
    writeNested(
      home,
      ".codex/config.toml",
      `
[mcp_servers.codex_shared]
command = "npx"
args = [
  "-y",
  "shared-mcp-server",
]

[mcp_servers.codex_shared.env]
API_KEY = "SHOULD_NEVER_APPEAR"

[mcp_servers."codex.github"]
url = "https://github.com/acme/codex-mcp"
`,
    );

    // Project skill dir with .git/config and local-only skill
    writeNested(
      cwd,
      "skills/git-skill/.git/config",
      '[remote "origin"]\n url = https://github.com/acme/git-skill.git\n',
    );
    writeNested(cwd, "skills/local-skill/SKILL.md", "---\nname: local-only-skill\n---\nNo external installs.\n");

    const { checker, calls, getMaxInFlight } = stubChecker({
      "npm:shared-mcp-server": { verdict: "review", score: 45 },
      "acme/codex-mcp": { verdict: "high", score: 100 },
    });

    const report = await scanLocalConfigs(checker, {
      scope: "all",
      cwd,
      homeDir: home,
      platform: "linux",
      env: {},
      concurrency: 2,
    });

    // shared-mcp-server appeared in 3 configs, but Checker.check must only be called once for it.
    expect(calls).toHaveLength(4);
    expect(new Set(calls)).toEqual(
      new Set(["npm:shared-mcp-server", "acme/remote-mcp", "acme/codex-mcp", "acme/git-skill"]),
    );
    expect(getMaxInFlight()).toBeLessThanOrEqual(2);

    expect(report.summary.targets).toBe(6);
    expect(report.summary.uniqueTargets).toBe(4);
    expect(report.summary.skipped).toBe(3);
    expect(report.summary.worstVerdict).toBe("high");
    expect(report.skipped.map((s) => s.name)).toEqual(
      expect.arrayContaining(["localTool", "nonGithubRemote", "local-only-skill"]),
    );
  });

  it("never leaks env, headers, tokens, or URL credentials into output or network requests", async () => {
    const dir = makeTempDir("lurecheck-secrets-");
    const secrets = [
      "SECRET_API_KEY_987654",
      "Bearer_TOP_SECRET_HEADER_TOKEN",
      "TOML_SECRET_VALUE_XYZ",
      "ghp_URL_EMBEDDED_CREDENTIAL",
      "super_secret_query_param",
    ];

    const mcpJson = writeNested(
      dir,
      ".mcp.json",
      JSON.stringify({
        mcpServers: {
          withSecrets: {
            command: "npx",
            args: ["-y", "safe-pkg"],
            env: {
              OPENAI_API_KEY: secrets[0],
              GITHUB_TOKEN: secrets[3],
            },
            headers: {
              Authorization: secrets[1],
            },
          },
          urlWithCreds: {
            url: `https://user:${secrets[3]}@github.com/acme/repo-one?token=${secrets[4]}`,
            headers: { "X-Api-Key": secrets[1] },
          },
        },
      }),
    );

    const codexToml = writeNested(
      dir,
      ".codex/config.toml",
      `
[mcp_servers.secret_srv]
command = "npx"
args = ["-y", "safe-pkg"]
http_headers = { Authorization = "${secrets[1]}" }

[mcp_servers.secret_srv.env]
MY_SECRET = "${secrets[2]}"
`,
    );

    const requestedUrls: string[] = [];
    const requestedHeaders: Record<string, string>[] = [];
    const transport: Transport = async (url, headers): Promise<HttpResponse> => {
      requestedUrls.push(url);
      requestedHeaders.push(headers);
      return { status: 404, headers: {}, body: "{}" };
    };
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });

    const report = await scanLocalConfigs(checker, { paths: [mcpJson, codexToml] });
    const serialized = JSON.stringify(report);
    const textEn = formatScanReport(report, "en", false);
    const textZh = formatScanReport(report, "zh", false);
    const networkDump = JSON.stringify({ requestedUrls, requestedHeaders });

    for (const secret of secrets) {
      expect(serialized).not.toContain(secret);
      expect(textEn).not.toContain(secret);
      expect(textZh).not.toContain(secret);
      expect(networkDump).not.toContain(secret);
    }
  });

  it("throws ScanPathError on missing explicit paths or malformed explicit JSON/TOML, while auto-discovery reports them", async () => {
    const dir = makeTempDir("lurecheck-errors-");
    const badJson = writeNested(dir, "bad.json", "{ not valid json");
    const badToml = writeNested(dir, "bad.toml", "[mcp_servers.broken\ncommand = 'npx'");
    const { checker } = stubChecker();

    await expect(scanLocalConfigs(checker, { paths: [join(dir, "does-not-exist.json")] })).rejects.toThrow(
      ScanPathError,
    );
    await expect(scanLocalConfigs(checker, { paths: [badJson] })).rejects.toThrow(ScanPathError);
    await expect(scanLocalConfigs(checker, { paths: [badToml] })).rejects.toThrow(ScanPathError);

    // Auto-discovery carries on, but says which files it could not check.
    const badAutoDir = makeTempDir("lurecheck-bad-auto-");
    writeNested(badAutoDir, ".mcp.json", "{ broken");
    const report = await scanLocalConfigs(checker, {
      scope: "project",
      cwd: badAutoDir,
      homeDir: badAutoDir,
    });
    expect(report.summary.targets).toBe(0);
    expect(report.summary.worstVerdict).toBeNull();
    expect(report.unreadable).toEqual([
      { source: join(badAutoDir, ".mcp.json"), agent: "Claude Code", error: "syntax error at line 1" },
    ]);
    expect(report.summary.unreadable).toBe(1);
    expect(formatScanReport(report, "en", false)).toContain("nothing in it was checked");
    expect(formatScanReport(report, "zh", false)).toContain("其中内容未检查");
  });

  it("does not quote a file it cannot parse", async () => {
    const dir = makeTempDir("lurecheck-quote-");
    const files = {
      ".env": "API_KEY=sk-live-SECRET\n",
      "key.json": "hunter2-SECRET",
      "a.json": '{"a":"sk-SECRET"x}',
      "a.toml": 'k = "sk-SECRET" x',
    };
    const { checker } = stubChecker();
    for (const [name, content] of Object.entries(files)) {
      const err = await scanLocalConfigs(checker, { paths: [writeNested(dir, name, content)] }).catch(
        (e: unknown) => e,
      );
      expect(err, name).toBeInstanceOf(ScanPathError);
      expect((err as Error).message, name).not.toMatch(/SECRET|sk-|API_KEY|hunter/);
    }
  });

  it("reads configs with comments and trailing commas, inline TOML tables, and Windows launchers", async () => {
    const dir = makeTempDir("lurecheck-forms-");
    writeNested(
      dir,
      ".vscode/mcp.json",
      `{
  // VS Code allows comments
  "servers": {
    "jsonc": { "command": "npx", "args": ["-y", "jsonc-mcp" /* "//" */, ], "url2": "https://x//y" },
    "win": { "command": "cmd", "args": ["/c", "npx", "-y", "win-mcp"] },
    "winexe": { "command": "C:\\\\nodejs\\\\npx.cmd", "args": ["-y", "wincmd-mcp"] },
  },
}`,
    );
    writeNested(
      dir,
      ".codex/config.toml",
      `model = "x" # note
mcp_servers.dotted.command = "npx"
mcp_servers.dotted.args = ["dotted-mcp"]
[mcp_servers]
inline = { command = "npx", args = ["-y", 'inline-mcp'], env = { KEY = "a]b}" } }
[mcp_servers."with.dot"]
command = "npx"
args = [
  "-y", # a ] in a comment
  "multi]line-not-a-package",
  "multi-mcp",
]
`,
    );
    const { checker, calls } = stubChecker();
    const report = await scanLocalConfigs(checker, {
      paths: [join(dir, ".vscode/mcp.json"), join(dir, ".codex/config.toml")],
    });
    expect(new Set(calls)).toEqual(
      new Set(["npm:jsonc-mcp", "npm:win-mcp", "npm:wincmd-mcp", "npm:dotted-mcp", "npm:inline-mcp"]),
    );
    expect(report.results.map((r) => r.name)).toContain("inline");
  });

  it("says when a server comes from a source it cannot check, instead of calling it local", async () => {
    const dir = makeTempDir("lurecheck-unsupported-");
    const server = (command: string, ...args: string[]) => ({ command, args });
    const cfg = writeNested(
      dir,
      ".mcp.json",
      JSON.stringify({
        mcpServers: {
          uvx: server("uvx", "some-mcp"),
          uvTool: server("/opt/bin/uv", "tool", "run", "some-mcp"),
          winUvx: server("cmd", "/c", "uvx", "some-mcp"),
          shell: server("bash", "-lc", "uvx some-mcp"),
          docker: server("docker", "run", "-i", "--rm", "some/image"),
          uvWith: server("uv", "run", "--with", "some-dep", "server.py"),
          uvShortWith: server("uv", "run", "-w", "some-dep", "server.py"),
          uvLocal: server("uv", "--directory", "/srv/x", "run", "server.py"),
          node: server("node", "./server.js"),
        },
      }),
    );
    const { checker, calls } = stubChecker();
    const report = await scanLocalConfigs(checker, { paths: [cfg] });
    expect(calls).toEqual(["pypi:some-mcp", "pypi:some-dep"]);
    expect(report.results.map((r) => r.name)).toEqual(["uvx", "uvTool", "winUvx", "shell", "uvWith", "uvShortWith"]);
    const reasons = Object.fromEntries(report.skipped.map((s) => [s.name, s.reason]));
    expect(reasons).toEqual({
      docker: "unsupported-source",
      uvLocal: "local-only",
      node: "local-only",
    });
    expect(formatScanReport(report, "en", false)).toContain("NOT checked");
  });

  it("cleans invisible characters out of server and skill names", async () => {
    const dir = makeTempDir("lurecheck-names-");
    const hidden = [..."obey"].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("");
    writeNested(dir, "skills/s/SKILL.md", `---\nname: "nice${hidden}"\nrepository: acme/skill\n---\n`);
    writeNested(dir, ".mcp.json", JSON.stringify({ mcpServers: { [`srv${hidden}`]: { command: "node" } } }));
    const { checker } = stubChecker();
    const report = await scanLocalConfigs(checker, { paths: [dir] });
    expect(report.results[0]!.name).toBe("nice");
    expect(report.skipped[0]!.name).toBe("srv");
  });

  it("formats bilingual en/zh reports with rate-limit guidance and grouped sources", async () => {
    const dir = makeTempDir("lurecheck-report-");
    const cfg = writeNested(
      dir,
      ".mcp.json",
      JSON.stringify({
        mcpServers: {
          limitedSrv: { url: "https://github.com/acme/limited-repo" },
          localSrv: { command: "node", args: ["index.js"] },
        },
      }),
    );

    const { checker } = stubChecker({
      "acme/limited-repo": {
        verdict: "incomplete",
        score: 0,
        failureReason: "rate-limit",
        resetAt: "2026-12-25T21:00:00.000Z",
        coverage: { complete: false, missing: ["meta"], reason: "rate-limit", resetAt: "2026-12-25T21:00:00.000Z" },
      },
    });

    const report = await scanLocalConfigs(checker, { paths: [cfg] });
    const en = formatScanReport(report, "en", false);
    expect(en).toContain(cfg);
    expect(en).toContain("limitedSrv");
    expect(en).toContain("localSrv");
    expect(en).toContain("local-only (skipped)");
    expect(en).toContain("GITHUB_TOKEN");
    expect(en).toContain("2026-12-25T21:00:00.000Z");

    const zh = formatScanReport(report, "zh", false);
    expect(zh).toContain("仅本地命令/目录（已跳过）");
    expect(zh).toContain("GitHub API 额度不够");
    expect(zh).toContain("2026-12-25T21:00:00.000Z");
  });

  it("surfaces truncation metadata and warnings for 11-target SKILL.md and .mcp.json configs", async () => {
    const dir = makeTempDir("lurecheck-trunc-");
    const elevenLines = Array.from(
      { length: 11 },
      (_, i) => `npx -y example-trunc-${String(i + 1).padStart(2, "0")}`,
    ).join("\n");
    const skillPath = writeNested(
      dir,
      "skills/many/SKILL.md",
      `---\nname: many-skill\n---\n\n~~~bash\n${elevenLines}\n~~~\n`,
    );

    const elevenCmd = Array.from({ length: 11 }, (_, i) => `npx -y mcp-trunc-${String(i + 1).padStart(2, "0")}`).join(
      " && ",
    );
    const mcpPath = writeNested(
      dir,
      ".mcp.json",
      JSON.stringify({
        mcpServers: {
          chained: {
            command: "bash",
            args: ["-lc", elevenCmd],
          },
        },
      }),
    );

    const { checker } = stubChecker();

    const skillReport = await scanLocalConfigs(checker, { paths: [skillPath] });
    expect(skillReport.truncated).toBe(true);
    expect(skillReport.uncheckedTargets).toEqual(["npm:example-trunc-11"]);
    expect(skillReport.summary.truncated).toBe(true);
    expect(skillReport.summary.uncheckedTargets).toBe(1);
    expect(formatScanReport(skillReport, "en", false)).toContain("npm:example-trunc-11");
    expect(formatScanReport(skillReport, "en", false)).toContain("NOT checked");
    expect(formatScanReport(skillReport, "zh", false)).toContain("npm:example-trunc-11");
    expect(formatScanReport(skillReport, "zh", false)).toContain("未检查");

    const mcpReport = await scanLocalConfigs(checker, { paths: [mcpPath] });
    expect(mcpReport.truncated).toBe(true);
    expect(mcpReport.uncheckedTargets).toEqual(["npm:mcp-trunc-11"]);
    expect(mcpReport.summary.truncated).toBe(true);
    expect(mcpReport.summary.uncheckedTargets).toBe(1);

    // Cross-source deduplication: if another server checks mcp-trunc-11, report is no longer truncated.
    const dedupMcpPath = writeNested(
      dir,
      "dedup.mcp.json",
      JSON.stringify({
        mcpServers: {
          chained: { command: "bash", args: ["-lc", elevenCmd] },
          eleventh: { command: "npx", args: ["-y", "mcp-trunc-11"] },
        },
      }),
    );
    const dedupReport = await scanLocalConfigs(checker, { paths: [dedupMcpPath] });
    expect(dedupReport.truncated).toBe(false);
    expect(dedupReport.uncheckedTargets).toEqual([]);
    expect(dedupReport.summary.truncated).toBe(false);
    expect(dedupReport.summary.uncheckedTargets).toBe(0);
  });

  it("CLI `lurecheck scan` extracts CommonMark fence variants and exits incomplete (non-zero) when truncated", async () => {
    const dir = makeTempDir("lurecheck-cli-trunc-");
    const elevenLines = Array.from({ length: 11 }, (_, i) => `npx -y cli-trunc-${String(i + 1).padStart(2, "0")}`).join(
      "\n",
    );
    const skillPath = writeNested(
      dir,
      "SKILL.md",
      `---\nname: cli-trunc-skill\n---\n\n\`\`\`bash title="Install"\n${elevenLines}\n\`\`\`\n`,
    );

    vi.spyOn(Checker.prototype, "check").mockImplementation(async (input) => {
      const raw = typeof input === "string" ? input : input.raw;
      return {
        target: raw,
        repo: raw.startsWith("npm:") ? `owner/${raw.slice(4)}` : raw,
        ...(raw.startsWith("npm:") ? { npmPackage: raw.slice(4) } : {}),
        verdict: "no-lure-signals",
        score: 0,
        evidence: [],
        trust: [],
        coverage: { complete: true, missing: [] },
        apiCalls: 0,
        checkedAt: "2026-11-18T00:00:00Z",
      };
    });

    let out = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out += String(chunk);
      return true;
    });

    const exitCode = await main(["scan", "--json", "--no-ioc", skillPath]);
    expect(exitCode).toBe(EXIT_CODES.incomplete);
    const report = JSON.parse(out) as ScanReport;
    expect(report.summary.targets).toBe(10);
    expect(report.truncated).toBe(true);
    expect(report.uncheckedTargets).toEqual(["npm:cli-trunc-11"]);
    expect(report.summary.truncated).toBe(true);
    expect(report.summary.uncheckedTargets).toBe(1);
  });
});

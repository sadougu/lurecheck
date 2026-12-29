import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseTomlConfig } from "../src/config-parse.js";
import {
  formatSetupReport,
  isEphemeralNpxPath,
  isLurecheckHookCommand,
  mergeCodexHooksJson,
  mergeCodexMcpToml,
  mergeCursorHooksJson,
  mergeCursorMcpJson,
  removeCodexHooksJson,
  removeCodexMcpToml,
  removeCursorHooksJson,
  removeCursorMcpJson,
  resolveDirectCommand,
  runSetup,
  SetupConfigError,
} from "../src/setup.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "lurecheck-setup-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("direct command resolution", () => {
  it("prefers a non-ephemeral lurecheck binary on PATH", () => {
    const binDir = makeTempDir("lurecheck-bin-");
    const fakeBin = join(binDir, "lurecheck");
    writeFileSync(fakeBin, "#!/usr/bin/env node\n");
    chmodSync(fakeBin, 0o755);

    const info = resolveDirectCommand({
      env: { PATH: binDir },
      platform: "linux",
      cliPath: "/fallback/dist/cli.mjs",
    });

    expect(info.strategy).toBe("path-binary");
    expect(info.isEphemeralNpx).toBe(false);
    expect(info.hookCommandFor("cursor")).toBe("lurecheck hook --agent cursor");
    expect(info.hookCommandFor("codex")).toBe("lurecheck hook --agent codex");
    expect(info.mcpCommand).toBe("lurecheck");
    expect(info.mcpArgs).toEqual(["mcp"]);
  });

  it("falls back to direct node invocation when lurecheck is not on PATH", () => {
    const dir = makeTempDir("lurecheck-dist-");
    const cliFile = join(dir, "cli.mjs");
    writeFileSync(cliFile, "// cli\n");

    const info = resolveDirectCommand({
      env: { PATH: "" },
      platform: "linux",
      cliPath: cliFile,
      pathBinary: null,
    });

    expect(info.strategy).toBe("node-script");
    expect(info.isEphemeralNpx).toBe(false);
    expect(info.hookCommandFor("cursor")).toBe(`node "${info.resolvedPath}" hook --agent cursor`);
    expect(info.hookCommandFor("codex")).toBe(`node "${info.resolvedPath}" hook --agent codex`);
    expect(info.mcpCommand).toBe("node");
    expect(info.mcpArgs).toEqual([info.resolvedPath, "mcp"]);
  });

  it("warns when running from a temporary npx cache path", () => {
    const npxPath = "/home/user/.npm/_npx/123456/node_modules/lurecheck/dist/cli.mjs";
    expect(isEphemeralNpxPath(npxPath)).toBe(true);
    expect(isEphemeralNpxPath("/usr/local/lib/node_modules/lurecheck/dist/cli.mjs")).toBe(false);

    const home = makeTempDir("lurecheck-home-");
    const report = runSetup({
      target: "cursor",
      scope: "user",
      homeDir: home,
      pathBinary: null,
      cliPath: npxPath,
    });
    expect(report.command.isEphemeralNpx).toBe(true);
    expect(report.warnings.some((w) => w.code === "ephemeral-npx-path")).toBe(true);
    expect(formatSetupReport(report, "en")).toContain("npm install -g lurecheck");
    expect(formatSetupReport(report, "zh")).toContain("临时 npx 缓存路径");
  });
});

describe("hook command identification", () => {
  it("recognizes npx, direct binary, node bundle, and env-prefixed lurecheck hook commands", () => {
    expect(isLurecheckHookCommand("npx -y lurecheck hook --agent cursor")).toBe(true);
    expect(isLurecheckHookCommand("lurecheck hook --agent codex")).toBe(true);
    expect(isLurecheckHookCommand('node "/opt/lurecheck/dist/cli.mjs" hook --agent cursor')).toBe(true);
    expect(isLurecheckHookCommand("GITHUB_TOKEN=abc LURECHECK_HIGH_ACTION=ask lurecheck hook --agent cursor")).toBe(
      true,
    );
    expect(isLurecheckHookCommand("env GITHUB_TOKEN=abc node /path/to/lurecheck/dist/cli.mjs hook --agent codex")).toBe(
      true,
    );
    expect(isLurecheckHookCommand("echo lurecheck hook")).toBe(false);
    expect(isLurecheckHookCommand("my-linter --fix")).toBe(false);
  });
});

describe("JSON and TOML merge preservation", () => {
  it("merges Cursor hooks.json idempotently, upgrades npx entries, and preserves unrelated hooks", () => {
    const existing = JSON.stringify(
      {
        version: 1,
        customFlag: true,
        hooks: {
          afterFileEdit: [{ command: "prettier --write" }],
          beforeShellExecution: [
            { command: "my-custom-guard --check", timeout: 10 },
            { command: "npx -y lurecheck hook --agent cursor", timeout: 45 },
          ],
        },
      },
      null,
      2,
    );

    const first = mergeCursorHooksJson(existing, "lurecheck hook --agent cursor");
    expect(first.changed).toBe(true);
    const parsed = JSON.parse(first.content);
    expect(parsed.customFlag).toBe(true);
    expect(parsed.hooks.afterFileEdit).toEqual([{ command: "prettier --write" }]);
    expect(parsed.hooks.beforeShellExecution).toEqual([
      { command: "my-custom-guard --check", timeout: 10 },
      { command: "lurecheck hook --agent cursor", timeout: 45 },
    ]);

    // Running twice produces no changes and no duplicates.
    const second = mergeCursorHooksJson(first.content, "lurecheck hook --agent cursor");
    expect(second.changed).toBe(false);
    expect(JSON.parse(second.content).hooks.beforeShellExecution).toHaveLength(2);

    // Uninstall removes only lurecheck entry.
    const removed = removeCursorHooksJson(first.content);
    expect(removed.changed).toBe(true);
    const afterRemove = JSON.parse(removed.content!);
    expect(afterRemove.hooks.beforeShellExecution).toEqual([{ command: "my-custom-guard --check", timeout: 10 }]);
    expect(afterRemove.hooks.afterFileEdit).toEqual([{ command: "prettier --write" }]);
  });

  it("merges Codex hooks.json idempotently and removes only lurecheck entries on uninstall", () => {
    const existing = JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [
                { type: "command", command: "other-guard", timeout: 15 },
                { type: "command", command: "npx -y lurecheck hook --agent codex", timeout: 30 },
              ],
            },
            {
              matcher: "Write",
              hooks: [{ type: "command", command: "format-on-write", timeout: 20 }],
            },
          ],
        },
      },
      null,
      2,
    );

    const first = mergeCodexHooksJson(existing, "lurecheck hook --agent codex");
    expect(first.changed).toBe(true);
    const parsed = JSON.parse(first.content);
    expect(parsed.hooks.PreToolUse).toHaveLength(2);
    expect(parsed.hooks.PreToolUse[0].hooks).toEqual([
      { type: "command", command: "other-guard", timeout: 15 },
      { type: "command", command: "lurecheck hook --agent codex", timeout: 30 },
    ]);
    expect(parsed.hooks.PreToolUse[1]).toEqual({
      matcher: "Write",
      hooks: [{ type: "command", command: "format-on-write", timeout: 20 }],
    });

    // Idempotent second run.
    const second = mergeCodexHooksJson(first.content, "lurecheck hook --agent codex");
    expect(second.changed).toBe(false);

    // Uninstall preserves other-guard and Write matcher.
    const removed = removeCodexHooksJson(first.content);
    expect(removed.changed).toBe(true);
    const afterRemove = JSON.parse(removed.content!);
    expect(afterRemove.hooks.PreToolUse).toEqual([
      { matcher: "Bash", hooks: [{ type: "command", command: "other-guard", timeout: 15 }] },
      { matcher: "Write", hooks: [{ type: "command", command: "format-on-write", timeout: 20 }] },
    ]);
  });

  it("drops an empty Codex Bash matcher block when uninstalling a lurecheck-only matcher", () => {
    const created = mergeCodexHooksJson(null, "lurecheck hook --agent codex");
    const removed = removeCodexHooksJson(created.content);
    expect(removed.changed).toBe(true);
    expect(JSON.parse(removed.content!).hooks.PreToolUse).toEqual([]);
  });

  it("merges and removes Cursor mcp.json while preserving unrelated MCP servers", () => {
    const existing = JSON.stringify(
      {
        mcpServers: {
          github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] },
        },
      },
      null,
      2,
    );
    const merged = mergeCursorMcpJson(existing, { command: "lurecheck", args: ["mcp"] });
    expect(merged.changed).toBe(true);
    const parsed = JSON.parse(merged.content);
    expect(parsed.mcpServers.github).toBeDefined();
    expect(parsed.mcpServers.lurecheck).toEqual({ command: "lurecheck", args: ["mcp"] });

    const removed = removeCursorMcpJson(merged.content);
    expect(removed.changed).toBe(true);
    const afterRemove = JSON.parse(removed.content!);
    expect(afterRemove.mcpServers.github).toBeDefined();
    expect(afterRemove.mcpServers.lurecheck).toBeUndefined();
  });

  it("merges and removes Codex config.toml while preserving comments, formatting, and unrelated tables", () => {
    const existing = [
      "# Codex user configuration",
      'model = "o4-mini"',
      "",
      "# Keep my existing MCP server",
      "[mcp_servers.playwright]",
      'command = "npx"',
      'args = ["-y", "@playwright/mcp"]',
      "",
    ].join("\n");

    const first = mergeCodexMcpToml(existing, { command: "lurecheck", args: ["mcp"] });
    expect(first.changed).toBe(true);
    expect(first.content).toContain("# Codex user configuration");
    expect(first.content).toContain("# Keep my existing MCP server");
    expect(first.content).toContain("[mcp_servers.playwright]");
    expect(first.content).toContain("[mcp_servers.lurecheck]");

    const parsed = parseTomlConfig(first.content) as Record<string, unknown>;
    expect((parsed.mcp_servers as Record<string, unknown>).playwright).toEqual({
      command: "npx",
      args: ["-y", "@playwright/mcp"],
    });
    expect((parsed.mcp_servers as Record<string, unknown>).lurecheck).toEqual({
      command: "lurecheck",
      args: ["mcp"],
    });

    // Idempotent second run.
    const second = mergeCodexMcpToml(first.content, { command: "lurecheck", args: ["mcp"] });
    expect(second.changed).toBe(false);

    // Updating command in-place preserves extra keys in [mcp_servers.lurecheck].
    const withEnv = `${first.content}[mcp_servers.lurecheck.env]\nGITHUB_TOKEN = "placeholder"\n`;
    const updated = mergeCodexMcpToml(withEnv, { command: "node", args: ["/opt/lurecheck/dist/cli.mjs", "mcp"] });
    expect(updated.changed).toBe(true);
    expect(updated.content).toContain("[mcp_servers.lurecheck.env]");
    expect(updated.content).toContain('command = "node"');

    // Uninstall removes only lurecheck sections and preserves all comments & other tables.
    const removed = removeCodexMcpToml(updated.content);
    expect(removed.changed).toBe(true);
    expect(removed.content).toContain("# Codex user configuration");
    expect(removed.content).toContain("# Keep my existing MCP server");
    expect(removed.content).toContain("[mcp_servers.playwright]");
    expect(removed.content).not.toContain("[mcp_servers.lurecheck]");
    expect(removed.content).not.toContain("[mcp_servers.lurecheck.env]");
  });

  it("throws SetupConfigError on malformed existing JSON or TOML without overwriting", () => {
    expect(() => mergeCursorHooksJson("{ invalid json", "lurecheck hook --agent cursor", "/tmp/hooks.json")).toThrow(
      SetupConfigError,
    );
    expect(() => mergeCodexMcpToml("[unclosed", { command: "lurecheck", args: ["mcp"] }, "/tmp/config.toml")).toThrow(
      SetupConfigError,
    );
  });
});

describe("runSetup end-to-end", () => {
  it("supports --dry-run without creating directories or writing files", () => {
    const home = makeTempDir("lurecheck-dry-home-");
    const codexHome = join(home, "custom-codex");
    const report = runSetup({
      target: "all",
      scope: "user",
      mcp: true,
      dryRun: true,
      homeDir: home,
      env: { CODEX_HOME: codexHome },
      pathBinary: "/usr/local/bin/lurecheck",
    });

    expect(report.dryRun).toBe(true);
    expect(report.changes).toHaveLength(4);
    expect(report.changes.every((c) => c.action === "create")).toBe(true);
    expect(existsSync(join(home, ".cursor"))).toBe(false);
    expect(existsSync(codexHome)).toBe(false);
  });

  it("respects CODEX_HOME for user scope and writes to .cursor/.codex for project scope", () => {
    const home = makeTempDir("lurecheck-home-");
    const cwd = makeTempDir("lurecheck-proj-");
    const codexHome = join(home, "my-codex-home");

    const userReport = runSetup({
      target: "codex",
      scope: "user",
      mcp: true,
      homeDir: home,
      cwd,
      env: { CODEX_HOME: codexHome },
      pathBinary: "/usr/local/bin/lurecheck",
    });

    expect(userReport.nextSteps.some((s) => s.agent === "codex")).toBe(true);
    expect(existsSync(join(codexHome, "hooks.json"))).toBe(true);
    expect(existsSync(join(codexHome, "config.toml"))).toBe(true);
    expect(readFileSync(join(codexHome, "hooks.json"), "utf8")).toContain("lurecheck hook --agent codex");

    const projReport = runSetup({
      target: "all",
      scope: "project",
      mcp: true,
      homeDir: home,
      cwd,
      env: {},
      pathBinary: "/usr/local/bin/lurecheck",
    });

    expect(projReport.changes.map((c) => c.path)).toEqual([
      join(cwd, ".cursor", "hooks.json"),
      join(cwd, ".cursor", "mcp.json"),
      join(cwd, ".codex", "hooks.json"),
      join(cwd, ".codex", "config.toml"),
    ]);
    for (const ch of projReport.changes) {
      expect(existsSync(ch.path)).toBe(true);
    }

    // Re-running setup is idempotent.
    const secondRun = runSetup({
      target: "all",
      scope: "project",
      mcp: true,
      homeDir: home,
      cwd,
      env: {},
      pathBinary: "/usr/local/bin/lurecheck",
    });
    expect(secondRun.changes.every((c) => c.action === "unchanged")).toBe(true);

    // Uninstall removes only lurecheck entries.
    const uninstallRun = runSetup({
      target: "all",
      scope: "project",
      mcp: true,
      uninstall: true,
      homeDir: home,
      cwd,
      env: {},
      pathBinary: "/usr/local/bin/lurecheck",
    });
    expect(uninstallRun.changes.every((c) => c.action === "remove")).toBe(true);
  });

  it("preserves existing files when CODEX_HOME directory already exists", () => {
    const home = makeTempDir("lurecheck-home-");
    const codexHome = join(home, ".codex");
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(join(codexHome, "config.toml"), '# top comment\nmodel = "gpt-5"\n');

    runSetup({
      target: "codex",
      scope: "user",
      mcp: true,
      homeDir: home,
      env: {},
      pathBinary: "/usr/local/bin/lurecheck",
    });

    const content = readFileSync(join(codexHome, "config.toml"), "utf8");
    expect(content).toContain("# top comment");
    expect(content).toContain('model = "gpt-5"');
    expect(content).toContain("[mcp_servers.lurecheck]");
  });
});

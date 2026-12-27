import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildHookCommand,
  formatSetupReport,
  isLurecheckHookCommand,
  resolveAgentConfigPath,
  runSetup,
  runUninstall,
  SUPPORTED_AGENTS,
  verifyAgentHook,
} from "../src/setup.js";

function makeTempDirs(): { root: string; homeDir: string; cwd: string } {
  const root = mkdtempSync(join(tmpdir(), "lurecheck-setup-test-"));
  const homeDir = join(root, "home");
  const cwd = join(root, "project");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  return { root, homeDir, cwd };
}

describe("setup helpers", () => {
  it("resolves user and project config paths for all supported agents", () => {
    const homeDir = "/tmp/fake-home";
    const cwd = "/tmp/fake-project";

    expect(resolveAgentConfigPath("claude", "user", { homeDir, cwd, env: {} })).toBe(
      join(homeDir, ".claude", "settings.json"),
    );
    expect(resolveAgentConfigPath("cursor", "user", { homeDir, cwd, env: {} })).toBe(
      join(homeDir, ".cursor", "hooks.json"),
    );
    expect(resolveAgentConfigPath("codex", "user", { homeDir, cwd, env: {} })).toBe(
      join(homeDir, ".codex", "hooks.json"),
    );
    expect(resolveAgentConfigPath("codex", "user", { homeDir, cwd, env: { CODEX_HOME: "/custom/codex" } })).toBe(
      join("/custom/codex", "hooks.json"),
    );

    expect(resolveAgentConfigPath("claude", "project", { homeDir, cwd, env: {} })).toBe(
      join(cwd, ".claude", "settings.json"),
    );
    expect(resolveAgentConfigPath("cursor", "project", { homeDir, cwd, env: {} })).toBe(
      join(cwd, ".cursor", "hooks.json"),
    );
    expect(resolveAgentConfigPath("codex", "project", { homeDir, cwd, env: {} })).toBe(
      join(cwd, ".codex", "hooks.json"),
    );
  });

  it("builds hook commands cleanly with default and custom --command overrides", () => {
    expect(buildHookCommand("cursor")).toBe("npx -y lurecheck hook --agent cursor");
    expect(buildHookCommand("codex", "lurecheck")).toBe("lurecheck hook --agent codex");
    expect(buildHookCommand("claude", "node /opt/lurecheck/dist/cli.mjs")).toBe(
      "node /opt/lurecheck/dist/cli.mjs hook --agent claude",
    );
    expect(buildHookCommand("cursor", "lurecheck hook")).toBe("lurecheck hook --agent cursor");
    expect(buildHookCommand("cursor", "lurecheck hook --agent cursor")).toBe("lurecheck hook --agent cursor");
    expect(() => buildHookCommand("cursor", "   ")).toThrow("cannot be empty");
  });

  it("identifies lurecheck-managed hook commands without matching unrelated hooks", () => {
    expect(isLurecheckHookCommand("npx -y lurecheck hook --agent cursor")).toBe(true);
    expect(isLurecheckHookCommand("lurecheck hook --agent claude")).toBe(true);
    expect(isLurecheckHookCommand("node /path/to/cli.mjs hook --agent codex")).toBe(true);
    expect(isLurecheckHookCommand("/usr/local/bin/custom-wrapper", "/usr/local/bin/custom-wrapper")).toBe(true);

    expect(isLurecheckHookCommand("echo hello")).toBe(false);
    expect(isLurecheckHookCommand("npx -y other-security-tool guard")).toBe(false);
    expect(isLurecheckHookCommand("python3 /scripts/lint-hook.py")).toBe(false);
  });
});

describe("runSetup and runUninstall", () => {
  const dirsToClean: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    while (dirsToClean.length > 0) {
      rmSync(dirsToClean.pop()!, { recursive: true, force: true });
    }
  });

  it("creates valid hook configs for claude, cursor, and codex across user and project scopes", async () => {
    const { root, homeDir, cwd } = makeTempDirs();
    dirsToClean.push(root);

    const userReport = await runSetup({
      agents: [...SUPPORTED_AGENTS],
      scope: "user",
      homeDir,
      cwd,
      env: {},
    });
    expect(userReport.ok).toBe(true);
    expect(userReport.results.map((r) => [r.agent, r.status])).toEqual([
      ["claude", "created"],
      ["cursor", "created"],
      ["codex", "created"],
    ]);

    const claudeCfg = JSON.parse(readFileSync(join(homeDir, ".claude", "settings.json"), "utf8"));
    expect(claudeCfg).toEqual({
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [{ type: "command", command: "npx -y lurecheck hook --agent claude", timeout: 30 }],
          },
          {
            matcher: "WebFetch",
            hooks: [{ type: "command", command: "npx -y lurecheck hook --agent claude", timeout: 30 }],
          },
        ],
      },
    });

    const cursorCfg = JSON.parse(readFileSync(join(homeDir, ".cursor", "hooks.json"), "utf8"));
    expect(cursorCfg).toEqual({
      version: 1,
      hooks: {
        beforeShellExecution: [{ command: "npx -y lurecheck hook --agent cursor" }],
      },
    });

    const codexCfg = JSON.parse(readFileSync(join(homeDir, ".codex", "hooks.json"), "utf8"));
    expect(codexCfg).toEqual({
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [{ type: "command", command: "npx -y lurecheck hook --agent codex", timeout: 30 }],
          },
        ],
      },
    });

    // Project scope writes repository-local configs
    const projReport = await runSetup({
      agents: ["cursor"],
      scope: "project",
      homeDir,
      cwd,
      env: {},
    });
    expect(projReport.ok).toBe(true);
    expect(projReport.results[0]!.configPath).toBe(join(cwd, ".cursor", "hooks.json"));
    expect(existsSync(join(cwd, ".cursor", "hooks.json"))).toBe(true);
  });

  it("is idempotent on repeated setup runs and leaves no duplicate entries or stray temp files", async () => {
    const { root, homeDir, cwd } = makeTempDirs();
    dirsToClean.push(root);

    const first = await runSetup({ agents: [...SUPPORTED_AGENTS], scope: "project", homeDir, cwd, env: {} });
    expect(first.ok).toBe(true);
    const beforeContents = new Map(first.results.map((r) => [r.agent, readFileSync(r.configPath, "utf8")]));

    const second = await runSetup({ agents: [...SUPPORTED_AGENTS], scope: "project", homeDir, cwd, env: {} });
    expect(second.ok).toBe(true);
    for (const r of second.results) {
      expect(r.status).toBe("unchanged");
      expect(r.backupPath).toBeUndefined();
      expect(readFileSync(r.configPath, "utf8")).toBe(beforeContents.get(r.agent));
      // No stray .tmp files in parent directory
      const dirFiles = readdirSync(join(cwd, `.${r.agent}`));
      expect(dirFiles.filter((f) => f.endsWith(".tmp"))).toEqual([]);
    }
  });

  it("creates an atomic backup before modifying existing configs and preserves all unrelated keys and hooks", async () => {
    const { root, homeDir, cwd } = makeTempDirs();
    dirsToClean.push(root);

    // Seed existing Claude, Cursor, and Codex configs with unrelated settings and custom hooks
    mkdirSync(join(cwd, ".claude"), { recursive: true });
    const claudePath = join(cwd, ".claude", "settings.json");
    const claudeOriginal = `${JSON.stringify(
      {
        theme: "dark",
        permissions: { allow: ["Read"] },
        hooks: {
          Notification: [{ hooks: [{ type: "command", command: "notify-send done" }] }],
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [{ type: "command", command: "my-custom-bash-guard" }],
            },
          ],
        },
      },
      null,
      2,
    )}\n`;
    writeFileSync(claudePath, claudeOriginal);

    mkdirSync(join(cwd, ".cursor"), { recursive: true });
    const cursorPath = join(cwd, ".cursor", "hooks.json");
    const cursorOriginal = `${JSON.stringify(
      {
        version: 1,
        customKey: true,
        hooks: {
          afterFileEdit: [{ command: "prettier --write" }],
          beforeShellExecution: [{ command: "my-cursor-guard" }],
        },
      },
      null,
      2,
    )}\n`;
    writeFileSync(cursorPath, cursorOriginal);

    mkdirSync(join(cwd, ".codex"), { recursive: true });
    const codexPath = join(cwd, ".codex", "hooks.json");
    const codexOriginal = `${JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [{ type: "command", command: "my-codex-guard" }],
            },
          ],
        },
      },
      null,
      2,
    )}\n`;
    writeFileSync(codexPath, codexOriginal);

    const report = await runSetup({
      agents: [...SUPPORTED_AGENTS],
      scope: "project",
      homeDir,
      cwd,
      env: {},
      now: () => new Date("2026-12-26T12:00:00Z"),
    });
    expect(report.ok).toBe(true);

    // Verify backups exist and match originals byte-for-byte
    for (const r of report.results) {
      expect(r.status).toBe("updated");
      expect(r.backupPath).toBeTruthy();
      expect(existsSync(r.backupPath!)).toBe(true);
    }
    expect(readFileSync(report.results[0]!.backupPath!, "utf8")).toBe(claudeOriginal);
    expect(readFileSync(report.results[1]!.backupPath!, "utf8")).toBe(cursorOriginal);
    expect(readFileSync(report.results[2]!.backupPath!, "utf8")).toBe(codexOriginal);

    // Verify unrelated keys and user hooks are preserved
    const claudeUpdated = JSON.parse(readFileSync(claudePath, "utf8"));
    expect(claudeUpdated.theme).toBe("dark");
    expect(claudeUpdated.permissions).toEqual({ allow: ["Read"] });
    expect(claudeUpdated.hooks.Notification).toEqual([{ hooks: [{ type: "command", command: "notify-send done" }] }]);
    expect(claudeUpdated.hooks.PreToolUse).toHaveLength(3);
    expect(claudeUpdated.hooks.PreToolUse[0]).toEqual({
      matcher: "Bash",
      hooks: [{ type: "command", command: "my-custom-bash-guard" }],
    });

    const cursorUpdated = JSON.parse(readFileSync(cursorPath, "utf8"));
    expect(cursorUpdated.customKey).toBe(true);
    expect(cursorUpdated.hooks.afterFileEdit).toEqual([{ command: "prettier --write" }]);
    expect(cursorUpdated.hooks.beforeShellExecution).toEqual([
      { command: "my-cursor-guard" },
      { command: "npx -y lurecheck hook --agent cursor" },
    ]);

    const codexUpdated = JSON.parse(readFileSync(codexPath, "utf8"));
    expect(codexUpdated.hooks.PreToolUse).toHaveLength(2);
    expect(codexUpdated.hooks.PreToolUse[0]).toEqual({
      matcher: "Bash",
      hooks: [{ type: "command", command: "my-codex-guard" }],
    });

    // Updating with --command creates a second timestamped backup without clobbering the first
    const overrideReport = await runSetup({
      agents: ["cursor"],
      scope: "project",
      command: "/usr/local/bin/lurecheck",
      homeDir,
      cwd,
      env: {},
      now: () => new Date("2026-12-26T12:05:00Z"),
    });
    expect(overrideReport.ok).toBe(true);
    expect(overrideReport.results[0]!.status).toBe("updated");
    expect(overrideReport.results[0]!.backupPath).not.toBe(report.results[1]!.backupPath);
    const cursorOverridden = JSON.parse(readFileSync(cursorPath, "utf8"));
    expect(cursorOverridden.hooks.beforeShellExecution).toEqual([
      { command: "my-cursor-guard" },
      { command: "/usr/local/bin/lurecheck hook --agent cursor" },
    ]);

    // Uninstall removes ONLY lurecheck entries and restores clean user hooks
    const uninstallReport = await runUninstall({
      agents: [...SUPPORTED_AGENTS],
      scope: "project",
      homeDir,
      cwd,
      env: {},
    });
    expect(uninstallReport.ok).toBe(true);
    expect(uninstallReport.results.map((r) => r.status)).toEqual(["removed", "removed", "removed"]);

    expect(JSON.parse(readFileSync(claudePath, "utf8"))).toEqual(JSON.parse(claudeOriginal));
    expect(JSON.parse(readFileSync(cursorPath, "utf8"))).toEqual(JSON.parse(cursorOriginal));
    expect(JSON.parse(readFileSync(codexPath, "utf8"))).toEqual(JSON.parse(codexOriginal));
  });

  it("supports --dry-run on both setup and uninstall without touching disk", async () => {
    const { root, homeDir, cwd } = makeTempDirs();
    dirsToClean.push(root);

    const drySetup = await runSetup({
      agents: ["cursor", "codex", "claude"],
      scope: "project",
      dryRun: true,
      homeDir,
      cwd,
      env: {},
    });
    expect(drySetup.ok).toBe(true);
    for (const r of drySetup.results) {
      expect(r.status).toBe("created");
      expect(r.diff).toContain("lurecheck hook");
      expect(existsSync(r.configPath)).toBe(false);
    }

    // Now actually write cursor config, then dry-run uninstall
    await runSetup({ agents: ["cursor"], scope: "project", homeDir, cwd, env: {} });
    const cursorPath = join(cwd, ".cursor", "hooks.json");
    const beforeUninstall = readFileSync(cursorPath, "utf8");

    const dryUninstall = await runUninstall({
      agents: ["cursor"],
      scope: "project",
      dryRun: true,
      homeDir,
      cwd,
      env: {},
    });
    expect(dryUninstall.ok).toBe(true);
    expect(dryUninstall.results[0]!.status).toBe("removed");
    expect(dryUninstall.results[0]!.diff).toContain("- ");
    expect(readFileSync(cursorPath, "utf8")).toBe(beforeUninstall);
    expect(readdirSync(join(cwd, ".cursor"))).toEqual(["hooks.json"]);
  });

  it("runs fast offline synthetic verification via runHookOnInput with zero network access", async () => {
    const { root, homeDir, cwd } = makeTempDirs();
    dirsToClean.push(root);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("Network access must not occur during setup --verify");
    });

    const report = await runSetup({
      agents: [...SUPPORTED_AGENTS],
      scope: "project",
      verify: true,
      homeDir,
      cwd,
      env: {},
    });
    expect(report.ok).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    for (const r of report.results) {
      expect(r.verify).toBeDefined();
      expect(r.verify!.ok).toBe(true);
      expect(r.verify!.checks.map((c) => [c.name, c.ok])).toEqual([
        ["config-entry", true],
        ["benign-command", true],
        ["synthetic-block", true],
      ]);
    }

    // Verification detects missing hook entry when config file does not contain expected command
    const cursorPath = join(cwd, ".cursor", "hooks.json");
    writeFileSync(cursorPath, JSON.stringify({ version: 1, hooks: {} }));
    const failedVerify = await verifyAgentHook("cursor", cursorPath, "npx -y lurecheck hook --agent cursor");
    expect(failedVerify.ok).toBe(false);
    expect(failedVerify.checks.find((c) => c.name === "config-entry")?.ok).toBe(false);
  });

  it("succeeds on uninstall when no config file or no lurecheck entry exists", async () => {
    const { root, homeDir, cwd } = makeTempDirs();
    dirsToClean.push(root);

    // No files at all
    const emptyReport = await runUninstall({
      agents: [...SUPPORTED_AGENTS],
      scope: "project",
      homeDir,
      cwd,
      env: {},
    });
    expect(emptyReport.ok).toBe(true);
    expect(emptyReport.results.map((r) => r.status)).toEqual(["not-found", "not-found", "not-found"]);

    // File exists without lurecheck entries
    mkdirSync(join(cwd, ".cursor"), { recursive: true });
    const cursorPath = join(cwd, ".cursor", "hooks.json");
    const original = `${JSON.stringify({ version: 1, hooks: { beforeShellExecution: [{ command: "other-tool" }] } }, null, 2)}\n`;
    writeFileSync(cursorPath, original);

    const noopReport = await runUninstall({ agents: ["cursor"], scope: "project", homeDir, cwd, env: {} });
    expect(noopReport.ok).toBe(true);
    expect(noopReport.results[0]!.status).toBe("unchanged");
    expect(noopReport.results[0]!.backupPath).toBeUndefined();
    expect(readFileSync(cursorPath, "utf8")).toBe(original);
  });

  it("aborts before writing and preserves the original file when config JSON is malformed", async () => {
    const { root, homeDir, cwd } = makeTempDirs();
    dirsToClean.push(root);

    mkdirSync(join(cwd, ".cursor"), { recursive: true });
    const cursorPath = join(cwd, ".cursor", "hooks.json");
    const broken = '{ invalid json\n  "hooks": [';
    writeFileSync(cursorPath, broken);

    const report = await runSetup({
      agents: [...SUPPORTED_AGENTS],
      scope: "project",
      homeDir,
      cwd,
      env: {},
    });
    expect(report.ok).toBe(false);
    // Malformed cursor config aborted setup for all agents before touching disk
    expect(readFileSync(cursorPath, "utf8")).toBe(broken);
    expect(existsSync(join(cwd, ".claude", "settings.json"))).toBe(false);
    expect(existsSync(join(cwd, ".codex", "hooks.json"))).toBe(false);
    const cursorRes = report.results.find((r) => r.agent === "cursor")!;
    expect(cursorRes.status).toBe("error");
    expect(cursorRes.error).toContain("Malformed config");
    expect(cursorRes.error).toContain(cursorPath);

    // Invalid top-level JSON type (array instead of object) also fails cleanly
    const arrayJson = "[1, 2, 3]";
    writeFileSync(cursorPath, arrayJson);
    const arrReport = await runSetup({ agents: ["cursor"], scope: "project", homeDir, cwd, env: {} });
    expect(arrReport.ok).toBe(false);
    expect(readFileSync(cursorPath, "utf8")).toBe(arrayJson);
    expect(arrReport.results[0]!.error).toContain("JSON object");

    // Invalid hooks field type also fails cleanly on uninstall
    const badHooks = JSON.stringify({ version: 1, hooks: "not-an-object" });
    writeFileSync(cursorPath, badHooks);
    const badUninstall = await runUninstall({ agents: ["cursor"], scope: "project", homeDir, cwd, env: {} });
    expect(badUninstall.ok).toBe(false);
    expect(readFileSync(cursorPath, "utf8")).toBe(badHooks);
    expect(badUninstall.results[0]!.error).toContain('"hooks" must be a JSON object');
  });

  it("formats setup reports in English and Chinese", async () => {
    const { root, homeDir, cwd } = makeTempDirs();
    dirsToClean.push(root);

    const report = await runSetup({
      agents: ["cursor"],
      scope: "project",
      dryRun: true,
      verify: true,
      homeDir,
      cwd,
      env: {},
    });
    const en = formatSetupReport(report, "en");
    expect(en).toContain("lurecheck setup (scope: project, dry-run)");
    expect(en).toContain("Cursor (cursor): would create");
    expect(en).toContain("verify: PASS");

    const zh = formatSetupReport(report, "zh");
    expect(zh).toContain("lurecheck setup");
    expect(zh).toContain("预览模式");
    expect(zh).toContain("通过");
  });
});

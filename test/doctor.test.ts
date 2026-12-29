import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatDoctorReport, runDoctor } from "../src/doctor.js";
import { runSetup } from "../src/setup.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "lurecheck-doctor-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("doctor", () => {
  it("reports healthy direct hooks, GitHub token via env, and passing offline smoke test without modifying files", async () => {
    const home = makeTempDir("lurecheck-doc-home-");
    const cwd = makeTempDir("lurecheck-doc-cwd-");
    const binDir = makeTempDir("lurecheck-doc-bin-");
    const fakeBin = join(binDir, "lurecheck");
    writeFileSync(fakeBin, "#!/usr/bin/env node\n");
    chmodSync(fakeBin, 0o755);

    runSetup({
      target: "all",
      scope: "user",
      homeDir: home,
      cwd,
      env: { PATH: binDir },
      platform: "linux",
    });

    const report = await runDoctor({
      scope: "all",
      homeDir: home,
      cwd,
      platform: "linux",
      env: {
        PATH: binDir,
        GITHUB_TOKEN: "ghp_SUPER_SECRET_TOKEN_VALUE",
        LURECHECK_HIGH_ACTION: "ask",
      },
      discoverGhToken: async () => null,
    });

    expect(report.summary.fail).toBe(0);
    expect(report.summary.warn).toBe(0);
    expect(report.checks.find((c) => c.id === "hook:cursor:user")?.status).toBe("pass");
    expect(report.checks.find((c) => c.id === "hook:codex:user")?.status).toBe("pass");
    expect(report.checks.find((c) => c.id === "token:github")?.status).toBe("pass");
    expect(report.checks.find((c) => c.id === "smoke-test:hook")?.status).toBe("pass");

    const enOut = formatDoctorReport(report, "en");
    const zhOut = formatDoctorReport(report, "zh");
    expect(enOut).not.toContain("ghp_SUPER_SECRET_TOKEN_VALUE");
    expect(zhOut).not.toContain("ghp_SUPER_SECRET_TOKEN_VALUE");
    expect(enOut).toContain("GITHUB_TOKEN");
    expect(zhOut).toContain("通过");
  });

  it("flags missing hooks and missing GitHub token as warnings with actionable remediation while staying read-only", async () => {
    const home = makeTempDir("lurecheck-doc-empty-home-");
    const cwd = makeTempDir("lurecheck-doc-empty-cwd-");

    const report = await runDoctor({
      scope: "all",
      homeDir: home,
      cwd,
      env: { PATH: "", LURECHECK_NO_GH: "1" },
      discoverGhToken: async () => null,
    });

    expect(report.summary.fail).toBe(0);
    expect(report.checks.find((c) => c.id === "hook:cursor:missing")?.status).toBe("warn");
    expect(report.checks.find((c) => c.id === "hook:codex:missing")?.status).toBe("warn");
    expect(report.checks.find((c) => c.id === "token:github")?.status).toBe("warn");
    expect(report.checks.find((c) => c.id === "smoke-test:hook")?.status).toBe("pass");

    // Verify read-only guarantee: no config directories created.
    expect(existsSync(join(home, ".cursor"))).toBe(false);
    expect(existsSync(join(home, ".codex"))).toBe(false);
  });

  it("flags npx usage as a latency warning with remediation", async () => {
    const home = makeTempDir("lurecheck-doc-npx-home-");
    const cwd = makeTempDir("lurecheck-doc-npx-cwd-");
    mkdirSync(join(home, ".cursor"), { recursive: true });
    writeFileSync(
      join(home, ".cursor", "hooks.json"),
      JSON.stringify({
        version: 1,
        hooks: {
          beforeShellExecution: [{ command: "npx -y lurecheck hook --agent cursor", timeout: 30 }],
        },
      }),
    );

    const report = await runDoctor({
      scope: "user",
      homeDir: home,
      cwd,
      env: { PATH: "", LURECHECK_NO_GH: "1" },
      discoverGhToken: async () => null,
    });

    const cursorCheck = report.checks.find((c) => c.id === "hook:cursor:user");
    expect(cursorCheck?.status).toBe("warn");
    expect(cursorCheck?.detail.en).toContain("npx");
    expect(cursorCheck?.remediation?.en).toContain("lurecheck setup cursor");
  });

  it("reports fail for broken binary/script paths and invalid JSON syntax", async () => {
    const home = makeTempDir("lurecheck-doc-broken-home-");
    const cwd = makeTempDir("lurecheck-doc-broken-cwd-");
    const codexHome = join(home, "custom-codex");
    mkdirSync(join(home, ".cursor"), { recursive: true });
    mkdirSync(codexHome, { recursive: true });

    // Invalid JSON in Cursor hooks.json
    writeFileSync(join(home, ".cursor", "hooks.json"), "{ invalid json");

    // Broken script path in Codex hooks.json
    writeFileSync(
      join(codexHome, "hooks.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [
                {
                  type: "command",
                  command: `node "/nonexistent/path/to/lurecheck/dist/cli.mjs" hook --agent codex`,
                  timeout: 30,
                },
              ],
            },
          ],
        },
      }),
    );

    const report = await runDoctor({
      scope: "user",
      homeDir: home,
      cwd,
      env: { PATH: process.env.PATH ?? "", CODEX_HOME: codexHome, LURECHECK_NO_GH: "1" },
      discoverGhToken: async () => null,
    });

    expect(report.summary.fail).toBe(2);
    const cursorCheck = report.checks.find((c) => c.id === "hook:cursor:user");
    const codexCheck = report.checks.find((c) => c.id === "hook:codex:user");
    expect(cursorCheck?.status).toBe("fail");
    expect(cursorCheck?.detail.en).toContain("Invalid JSON");
    expect(codexCheck?.status).toBe("fail");
    expect(codexCheck?.detail.en).toContain("does not exist");
  });
});

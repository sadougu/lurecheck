import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  detectShell,
  generateWrapperBlock,
  MARKER_END,
  MARKER_START,
  rcFilePath,
  removeWrapperBlock,
  runShell,
  SUPPORTED_SHELLS,
  upsertWrapperBlock,
  WRAPPED_COMMANDS,
} from "../src/shell.js";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

function makeStream() {
  let buf = "";
  return {
    write(chunk: string | Uint8Array): boolean {
      buf += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    },
    text(): string {
      return buf;
    },
  };
}

describe("shell detection and rc paths", () => {
  it("detects bash, zsh, fish, and pwsh from SHELL and platform", () => {
    expect(detectShell({ SHELL: "/bin/zsh" }, "darwin")).toBe("zsh");
    expect(detectShell({ SHELL: "/usr/bin/fish" }, "linux")).toBe("fish");
    expect(detectShell({ SHELL: "/bin/bash" }, "linux")).toBe("bash");
    expect(detectShell({ SHELL: "/usr/local/bin/pwsh" }, "linux")).toBe("pwsh");
    expect(detectShell({}, "win32")).toBe("pwsh");
    expect(detectShell({}, "linux")).toBe("bash");
  });

  it("computes standard rc file paths for all supported shells", () => {
    expect(rcFilePath("bash", "/home/dev", {}, "linux")).toBe(join("/home/dev", ".bashrc"));
    expect(rcFilePath("zsh", "/home/dev", {}, "darwin")).toBe(join("/home/dev", ".zshrc"));
    expect(rcFilePath("fish", "/home/dev", {}, "linux")).toBe(join("/home/dev", ".config", "fish", "config.fish"));
    expect(rcFilePath("pwsh", "/home/dev", {}, "linux")).toBe(
      join("/home/dev", ".config", "powershell", "Microsoft.PowerShell_profile.ps1"),
    );
    expect(rcFilePath("pwsh", "C:\\Users\\dev", {}, "win32")).toBe(
      join("C:\\Users\\dev", "Documents", "PowerShell", "Microsoft.PowerShell_profile.ps1"),
    );
    expect(rcFilePath("pwsh", "/home/dev", { LURECHECK_PWSH_PROFILE: "/custom/profile.ps1" }, "linux")).toBe(
      "/custom/profile.ps1",
    );
  });
});

describe("wrapper generation and rc file editing", () => {
  it("generates recursion-safe wrapper blocks covering all required commands for every shell", () => {
    for (const shell of SUPPORTED_SHELLS) {
      const block = generateWrapperBlock(shell);
      expect(block.startsWith(MARKER_START)).toBe(true);
      expect(block.endsWith(MARKER_END)).toBe(true);
      expect(block).toContain("LURECHECK_SHELL_WRAPPER");
      for (const cmd of WRAPPED_COMMANDS) {
        expect(block).toContain(cmd);
      }
      if (shell === "pwsh") {
        expect(block).toContain("Get-Command");
        expect(block).toContain("-CommandType Application");
      } else {
        expect(block).toContain("command ");
      }
    }
  });

  it("is idempotent on repeated setup and restores exact prior content on teardown", () => {
    const samples = ["", 'export PATH="$HOME/bin:$PATH"\n', "export FOO=1\n\n", "$env:FOO = 'bar'\r\n"];
    for (const orig of samples) {
      const block = generateWrapperBlock("bash");
      const once = upsertWrapperBlock(orig, block);
      const twice = upsertWrapperBlock(once, block);
      expect(twice).toBe(once);

      const { content, removed } = removeWrapperBlock(once);
      expect(removed).toBe(true);
      expect(content).toBe(orig);
    }
  });

  it("preserves user lines added before and after the managed block", () => {
    const block = generateWrapperBlock("zsh");
    const withBlock = `${upsertWrapperBlock("export A=1\n", block)}export B=2\n`;
    const { content, removed } = removeWrapperBlock(withBlock);
    expect(removed).toBe(true);
    expect(content).toBe("export A=1\nexport B=2\n");
  });
});

describe("lurecheck shell CLI commands", () => {
  it("prints dry-run wrapper definitions for all shells without modifying disk", async () => {
    const homeDir = mkdtempSync(join(tmpdir(), "lurecheck-shell-dry-"));
    try {
      for (const shell of SUPPORTED_SHELLS) {
        const stdout = makeStream();
        const stderr = makeStream();
        const code = await runShell(["setup", "--shell", shell, "--dry-run"], { homeDir, stdout, stderr, env: {} });
        expect(code).toBe(0);
        expect(stdout.text()).toContain(MARKER_START);
        expect(stdout.text()).toContain(MARKER_END);
        expect(existsSync(rcFilePath(shell, homeDir, {}))).toBe(false);
      }
    } finally {
      rmSync(homeDir, { recursive: true, force: true });
    }
  });

  it("setup followed by teardown restores each target rc file to its exact prior content", async () => {
    const homeDir = mkdtempSync(join(tmpdir(), "lurecheck-shell-rt-"));
    try {
      for (const shell of SUPPORTED_SHELLS) {
        const rc = rcFilePath(shell, homeDir, {});
        const prior = shell === "pwsh" ? "# my pwsh profile\r\n" : "# my shell rc\nexport TEST_VAR=1\n";
        // Pre-populate rc file (creating parent dirs for fish/pwsh)
        const setupFirst = await runShell(["setup", "--shell", shell], {
          homeDir,
          env: {},
          stdout: makeStream(),
          stderr: makeStream(),
        });
        expect(setupFirst).toBe(0);
        writeFileSync(rc, prior, "utf8");

        const code1 = await runShell(["setup", "--shell", shell], {
          homeDir,
          env: {},
          stdout: makeStream(),
          stderr: makeStream(),
        });
        expect(code1).toBe(0);
        const afterOnce = readFileSync(rc, "utf8");
        expect(afterOnce).toContain(MARKER_START);
        expect(afterOnce).toContain(prior.trim());

        // Second setup must be idempotent
        const code2 = await runShell(["setup", "--shell", shell], {
          homeDir,
          env: {},
          stdout: makeStream(),
          stderr: makeStream(),
        });
        expect(code2).toBe(0);
        expect(readFileSync(rc, "utf8")).toBe(afterOnce);

        // Teardown restores exact prior bytes
        const code3 = await runShell(["teardown", "--shell", shell], {
          homeDir,
          env: {},
          stdout: makeStream(),
          stderr: makeStream(),
        });
        expect(code3).toBe(0);
        expect(readFileSync(rc, "utf8")).toBe(prior);
      }
    } finally {
      rmSync(homeDir, { recursive: true, force: true });
    }
  });

  it("verify reports setup instructions when missing, reload instructions when inactive, and pass when active", async () => {
    const homeDir = mkdtempSync(join(tmpdir(), "lurecheck-shell-verify-"));
    try {
      // 1. Not installed, not active -> fail with setup instructions
      const err1 = makeStream();
      const code1 = await runShell(["verify", "--shell", "bash", "--offline"], {
        homeDir,
        env: {},
        stdout: makeStream(),
        stderr: err1,
      });
      expect(code1).toBe(1);
      expect(err1.text()).toContain("lurecheck shell setup");

      // 2. Installed in rc file, not active in session -> fail with reload hint
      await runShell(["setup", "--shell", "bash"], {
        homeDir,
        env: {},
        stdout: makeStream(),
        stderr: makeStream(),
      });
      const err2 = makeStream();
      const code2 = await runShell(["verify", "--shell", "bash", "--offline"], {
        homeDir,
        env: {},
        stdout: makeStream(),
        stderr: err2,
      });
      expect(code2).toBe(1);
      expect(err2.text()).toContain("source");

      // 3. Active in session (--offline) -> pass
      const out3 = makeStream();
      const code3 = await runShell(["verify", "--shell", "bash", "--offline"], {
        homeDir,
        env: { LURECHECK_SHELL_WRAPPER: "1" },
        stdout: out3,
        stderr: makeStream(),
      });
      expect(code3).toBe(0);
      expect(out3.text()).toContain("PASS");
      expect(out3.text()).toContain("sadougu/lurecheck-demo-lure");

      // 4. Active in session (live fixture-backed demo lure) -> pass
      const out4 = makeStream();
      const code4 = await runShell(["verify", "--shell", "bash"], {
        homeDir,
        env: {
          LURECHECK_SHELL_WRAPPER: "1",
          LURECHECK_FIXTURE_DIR: join(FIX, "sadougu_lurecheck-demo-lure"),
          LURECHECK_NO_IOC: "1",
        },
        stdout: out4,
        stderr: makeStream(),
      });
      expect(code4).toBe(0);
      expect(out4.text()).toContain("PASS");
      expect(out4.text()).toContain("HIGH RISK");
    } finally {
      rmSync(homeDir, { recursive: true, force: true });
    }
  });

  it("generated bash/zsh wrapper passes bash -n and routes install vs non-install commands without recursion", () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-bash-exec-"));
    try {
      const rcFile = join(dir, "wrapper.sh");
      writeFileSync(rcFile, `${generateWrapperBlock("bash")}\n`, "utf8");

      // Syntax check with bash -n
      execFileSync("bash", ["-n", rcFile]);

      // Create fake binaries in a temp PATH dir to observe routing and verify zero recursion
      const binDir = join(dir, "bin");
      execFileSync("mkdir", ["-p", binDir]);

      const fakeLurecheck = join(binDir, "lurecheck");
      writeFileSync(fakeLurecheck, '#!/bin/sh\necho "WRAPPED:$*"\n', "utf8");
      chmodSync(fakeLurecheck, 0o755);

      for (const tool of ["git", "npm", "claude", "codex"]) {
        const p = join(binDir, tool);
        writeFileSync(p, `#!/bin/sh\necho "DIRECT:${tool}:$*"\n`, "utf8");
        chmodSync(p, 0o755);
      }

      const script = [
        "set -eu",
        `source "${rcFile}"`,
        'echo "ENV:$LURECHECK_SHELL_WRAPPER"',
        "git",
        "git status",
        "git clone https://github.com/sadougu/lurecheck-demo-lure",
        "npm install foo",
        "claude --version",
        "claude mcp add demo -- npx foo",
        "codex --version",
        "codex mcp add demo -- npx bar",
      ].join("\n");

      const output = execFileSync("bash", ["-c", script], {
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ""}` },
        encoding: "utf8",
      });

      const lines = output.trim().split("\n");
      expect(lines).toEqual([
        "ENV:1",
        "DIRECT:git:",
        "DIRECT:git:status",
        "WRAPPED:run -- git clone https://github.com/sadougu/lurecheck-demo-lure",
        "WRAPPED:run -- npm install foo",
        "DIRECT:claude:--version",
        "WRAPPED:run -- claude mcp add demo -- npx foo",
        "DIRECT:codex:--version",
        "WRAPPED:run -- codex mcp add demo -- npx bar",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

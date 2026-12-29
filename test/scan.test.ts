import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checker } from "../src/check.js";
import { main } from "../src/cli.js";
import type { HttpResponse, Transport } from "../src/github/http.js";
import { formatInspectReport, formatScanReport } from "../src/report.js";
import {
  discoverLocalSources,
  extractGhcrTargetsFromArgv,
  extractTargetsFromGitConfig,
  inspectLocalConfigs,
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

  it("filters discovered and explicit sources by includeSkills and agents (case-insensitive names and slugs)", () => {
    const home = makeTempDir("lurecheck-filter-home-");
    const cwd = makeTempDir("lurecheck-filter-proj-");

    writeNested(home, ".claude.json", JSON.stringify({ mcpServers: { a: { command: "npx", args: ["-y", "pkg-a"] } } }));
    writeNested(home, ".claude/skills/s1/SKILL.md", "---\nname: s1\nrepository: acme/s1\n---\n");
    writeNested(
      home,
      ".cursor/mcp.json",
      JSON.stringify({ mcpServers: { b: { command: "npx", args: ["-y", "pkg-b"] } } }),
    );
    writeNested(home, ".cursor/skills/s2/SKILL.md", "---\nname: s2\nrepository: acme/s2\n---\n");
    writeNested(cwd, ".vscode/mcp.json", JSON.stringify({ servers: { c: { command: "npx", args: ["-y", "pkg-c"] } } }));
    writeNested(cwd, ".mcp.json", JSON.stringify({ mcpServers: { d: { command: "npx", args: ["-y", "pkg-d"] } } }));
    writeNested(cwd, "skills/proj-skill/SKILL.md", "---\nname: proj-skill\nrepository: acme/proj-skill\n---\n");

    const noSkills = discoverLocalSources({
      scope: "all",
      cwd,
      homeDir: home,
      platform: "linux",
      env: {},
      includeSkills: false,
    });
    expect(noSkills.every((s) => s.kind === "mcp-config")).toBe(true);
    expect(noSkills).toHaveLength(4);

    const claudeBySlug = discoverLocalSources({
      scope: "all",
      cwd,
      homeDir: home,
      platform: "linux",
      env: {},
      agents: ["claude-code"],
    });
    expect(claudeBySlug.every((s) => s.agent === "Claude Code")).toBe(true);
    expect(claudeBySlug).toHaveLength(3); // .claude.json, .claude/skills/s1, .mcp.json

    const multiAgents = discoverLocalSources({
      scope: "all",
      cwd,
      homeDir: home,
      platform: "linux",
      env: {},
      includeSkills: false,
      agents: ["Cursor", "vscode"],
    });
    expect(new Set(multiAgents.map((s) => s.agent))).toEqual(new Set(["Cursor", "VS Code"]));
    expect(multiAgents).toHaveLength(2);

    // Explicit directory filtering respects includeSkills and agents
    const explicitNoSkills = resolveExplicitSources([cwd], cwd, { includeSkills: false });
    expect(explicitNoSkills.every((s) => s.kind === "mcp-config")).toBe(true);
    expect(explicitNoSkills).toHaveLength(2);

    const explicitVsCode = resolveExplicitSources([cwd], cwd, { agents: ["VS Code"] });
    expect(explicitVsCode).toHaveLength(1);
    expect(explicitVsCode[0]!.agent).toBe("VS Code");
  });

  it("extracts ghcr.io/<owner>/<repo> from docker and podman commands while keeping non-ghcr containers unsupported", async () => {
    // Unit-level tests for extractGhcrTargetsFromArgv
    expect(
      extractGhcrTargetsFromArgv([
        "docker",
        "run",
        "-i",
        "--rm",
        "-e",
        "GITHUB_PERSONAL_ACCESS_TOKEN",
        "ghcr.io/github/github-mcp-server:latest",
      ]),
    ).toEqual([
      { kind: "github", ref: { owner: "github", repo: "github-mcp-server" }, raw: "github/github-mcp-server" },
    ]);

    expect(
      extractGhcrTargetsFromArgv([
        "podman",
        "run",
        "-it",
        "--rm",
        "-v",
        "/tmp:/data",
        "--env-file",
        ".env",
        "--name",
        "mcp-box",
        "--network",
        "host",
        "-w",
        "/app",
        "--platform",
        "linux/amd64",
        "-u",
        "1000:1000",
        "--mount",
        "type=bind,src=/a,dst=/b",
        "ghcr.io/acme/mcp-server/subimg:v1.2.3@sha256:0123456789abcdef",
        "--extra-arg",
      ]),
    ).toEqual([{ kind: "github", ref: { owner: "acme", repo: "mcp-server" }, raw: "acme/mcp-server" }]);

    expect(extractGhcrTargetsFromArgv(["docker", "pull", "ghcr.io/acme/pull-only@sha256:abcdef0123456789"])).toEqual([
      { kind: "github", ref: { owner: "acme", repo: "pull-only" }, raw: "acme/pull-only" },
    ]);

    expect(
      extractGhcrTargetsFromArgv(["bash", "-lc", "docker run -i --rm -e 'SECRET=a b' ghcr.io/acme/wrapped-mcp"]),
    ).toEqual([{ kind: "github", ref: { owner: "acme", repo: "wrapped-mcp" }, raw: "acme/wrapped-mcp" }]);

    // Non-ghcr image with ghcr.io in container arguments must NOT be misread as image
    expect(
      extractGhcrTargetsFromArgv(["docker", "run", "-i", "--rm", "alpine:3.19", "echo", "ghcr.io/fake/target"]),
    ).toEqual([]);

    // End-to-end through scanLocalConfigs
    const dir = makeTempDir("lurecheck-ghcr-");
    const cfg = writeNested(
      dir,
      ".mcp.json",
      JSON.stringify({
        mcpServers: {
          githubOfficial: {
            command: "docker",
            args: [
              "run",
              "-i",
              "--rm",
              "-e",
              "GITHUB_TOKEN=SECRET_DO_NOT_LEAK",
              "ghcr.io/github/github-mcp-server:v0.2.0",
            ],
            env: { GITHUB_TOKEN: "ENV_SECRET_DO_NOT_LEAK" },
          },
          podmanGhcr: {
            command: "podman",
            args: ["run", "-i", "--rm", "ghcr.io/acme/podman-mcp@sha256:deadbeef01234567"],
          },
          dockerHubImg: {
            command: "docker",
            args: ["run", "-i", "--rm", "mcp/sqlite:latest"],
          },
          dnxTool: {
            command: "dnx",
            args: ["Some.Mcp.Tool"],
          },
        },
      }),
    );

    const { checker, calls } = stubChecker();
    const report = await scanLocalConfigs(checker, { paths: [cfg] });
    expect(calls).toEqual(["github/github-mcp-server", "acme/podman-mcp"]);
    expect(report.results.map((r) => ({ name: r.name, target: r.target }))).toEqual([
      { name: "githubOfficial", target: "github/github-mcp-server" },
      { name: "podmanGhcr", target: "acme/podman-mcp" },
    ]);
    const reasons = Object.fromEntries(report.skipped.map((s) => [s.name, s.reason]));
    expect(reasons).toEqual({
      dockerHubImg: "unsupported-source",
      dnxTool: "unsupported-source",
    });
    const dumped = JSON.stringify(report) + formatScanReport(report, "en", false);
    expect(dumped).not.toContain("SECRET_DO_NOT_LEAK");
    expect(dumped).not.toContain("ENV_SECRET_DO_NOT_LEAK");
  });

  it("inspectLocalConfigs previews targets offline with zero network calls and preserves secret isolation", () => {
    const dir = makeTempDir("lurecheck-inspect-");
    const cfg = writeNested(
      dir,
      ".mcp.json",
      JSON.stringify({
        mcpServers: {
          ghMcp: {
            command: "docker",
            args: ["run", "-i", "--rm", "ghcr.io/github/github-mcp-server:latest"],
            env: { TOKEN: "INSPECT_SECRET_VALUE" },
            headers: { Authorization: "Bearer INSPECT_HEADER_SECRET" },
          },
          dupGh: {
            url: "https://user:INSPECT_URL_SECRET@github.com/github/github-mcp-server?token=INSPECT_QUERY_SECRET",
          },
          npmMcp: {
            command: "npx",
            args: ["-y", "demo-mcp"],
          },
          localSrv: {
            command: "node",
            args: ["./local.js"],
          },
        },
      }),
    );

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const report = inspectLocalConfigs({ paths: [cfg] });
    expect(fetchSpy).not.toHaveBeenCalled();

    expect(report.mode).toBe("inspect");
    expect(report.scope).toBe("explicit");
    expect(report.summary.sources).toBe(1);
    expect(report.summary.targets).toBe(3);
    expect(report.summary.uniqueTargets).toBe(2);
    expect(report.summary.skipped).toBe(1);
    expect(report.summary.estimatedApiCalls).toEqual({ min: 12, max: 20 });
    expect(report.uniqueTargets).toEqual(["github/github-mcp-server", "npm:demo-mcp"]);

    const serialized =
      JSON.stringify(report) + formatInspectReport(report, "en", false) + formatInspectReport(report, "zh", false);
    for (const secret of [
      "INSPECT_SECRET_VALUE",
      "INSPECT_HEADER_SECRET",
      "INSPECT_URL_SECRET",
      "INSPECT_QUERY_SECRET",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });
});

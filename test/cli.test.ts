import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checker } from "../src/check.js";
import { main } from "../src/cli.js";
import type { SarifLog } from "../src/sarif.js";
import type { CheckResult, ScanReport, Verdict } from "../src/types.js";

const FIX = join(import.meta.dirname, "fixtures");

describe("cli", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.LURECHECK_FIXTURE_DIR;
    delete process.env.LURECHECK_NO_IOC;
  });

  it("does not swallow flags belonging to the command passed to `lurecheck parse`", async () => {
    let out = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out += String(chunk);
      return true;
    });
    const code = await main(["parse", "npx", "-y", "evil-mcp", "--json", "--lang", "zh"]);
    expect(code).toBe(0);
    const parsed = JSON.parse(out) as { kind: string; name?: string }[];
    expect(parsed).toEqual([{ kind: "npm", name: "evil-mcp", raw: "evil-mcp" }]);
  });

  it("supports --help on check and rejects unknown flags", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main(["check", "--help"])).toBe(0);
    expect(log).toHaveBeenCalled();

    expect(await main(["check", "--bogus-flag", "owner/repo"])).toBe(1);
    expect(err).toHaveBeenCalledWith(expect.stringContaining("--bogus-flag"));
  });

  it("returns exit code 3 for high-risk fixtures and 0 for clean fixtures", async () => {
    let out = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out += String(chunk);
      return true;
    });
    process.env.LURECHECK_NO_IOC = "1";

    process.env.LURECHECK_FIXTURE_DIR = join(FIX, "sadougu_lurecheck-demo-lure");
    expect(await main(["check", "sadougu/lurecheck-demo-lure", "--json"])).toBe(3);
    expect(JSON.parse(out).verdict).toBe("high");

    out = "";
    process.env.LURECHECK_FIXTURE_DIR = join(FIX, "github_github-mcp-server");
    expect(await main(["check", "github/github-mcp-server", "--json"])).toBe(0);
    expect(JSON.parse(out).verdict).toBe("no-lure-signals");
  });

  it("checks multiple CLI targets concurrently with limit 4 while preserving positional order and worst exit code", async () => {
    let out = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out += String(chunk);
      return true;
    });

    const targets = ["org/repo-1", "org/repo-2", "org/repo-3", "org/repo-4", "org/repo-5", "org/repo-6"];
    const delays = new Map<string, number>([
      ["org/repo-1", 70],
      ["org/repo-2", 20],
      ["org/repo-3", 55],
      ["org/repo-4", 15],
      ["org/repo-5", 40],
      ["org/repo-6", 10],
    ]);
    const verdicts = new Map<string, Verdict>([
      ["org/repo-1", "no-lure-signals"],
      ["org/repo-2", "review"],
      ["org/repo-3", "high"],
      ["org/repo-4", "no-lure-signals"],
      ["org/repo-5", "not-found"],
      ["org/repo-6", "no-lure-signals"],
    ]);

    let inFlight = 0;
    let maxInFlight = 0;
    vi.spyOn(Checker.prototype, "check").mockImplementation(async (input) => {
      const target = typeof input === "string" ? input : input.raw;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, delays.get(target) ?? 10));
      inFlight--;
      const verdict = verdicts.get(target) ?? "no-lure-signals";
      const res: CheckResult = {
        target,
        repo: target,
        verdict,
        score: verdict === "high" ? 100 : verdict === "review" ? 40 : 0,
        evidence: [],
        trust: [],
        coverage: { complete: true, missing: [] },
        apiCalls: 0,
        checkedAt: "2026-11-18T00:00:00Z",
      };
      return res;
    });

    const code = await main(["check", ...targets, "--json", "--no-ioc"]);
    expect(code).toBe(3);
    expect(maxInFlight).toBe(4);
    const parsed = JSON.parse(out) as CheckResult[];
    expect(parsed.map((r) => r.target)).toEqual(targets);
  });

  it("strictly validates --lang and never consumes positional targets as language values", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const checkSpy = vi.spyOn(Checker.prototype, "check");

    expect(await main(["check", "--lang", "owner/repo"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("en, zh"));

    expect(await main(["check", "--lang", "fr", "owner/repo"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining('unsupported language "fr"'));
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("en, zh"));

    expect(await main(["check", "--lang=fr", "owner/repo"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining('unsupported language "fr"'));

    expect(await main(["check", "--lang", "--json", "owner/repo"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("--lang"));

    expect(await main(["check", "--lang="])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("--lang"));

    expect(checkSpy).not.toHaveBeenCalled();
  });

  it("localizes CLI help and usage errors in Chinese when requested", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await main(["check", "--lang", "zh", "--help"])).toBe(0);
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining("用法"));
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining("退出码"));

    expect(await main(["check", "--lang", "zh", "--bogus-flag", "owner/repo"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("未知选项"));

    expect(await main(["check", "--lang", "zh"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("请至少提供一个检查目标"));
  });

  it("documents hook --agent in top-level help and routes hook --help", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    let stdout = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });

    expect(await main(["--help", "--lang", "en"])).toBe(0);
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck hook [--agent claude|codex|cursor]"));

    expect(await main(["--help", "--lang", "zh"])).toBe(0);
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck hook [--agent claude|codex|cursor]"));

    expect(await main(["hook", "--help"])).toBe(0);
    expect(stdout).toContain("lurecheck hook [--agent claude|codex|cursor]");
  });

  it("scans explicit MCP config files with recorded fixtures and returns worst exit code", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-cli-scan-"));
    try {
      const lureCfg = join(dir, "lure.mcp.json");
      writeFileSync(
        lureCfg,
        JSON.stringify({
          mcpServers: {
            suspicious: {
              url: "https://github.com/sadougu/lurecheck-demo-lure",
              env: { SECRET_TOKEN: "CLI_TEST_SECRET_VALUE" },
            },
          },
        }),
      );

      let out = "";
      vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
        out += String(chunk);
        return true;
      });
      process.env.LURECHECK_NO_IOC = "1";
      process.env.LURECHECK_FIXTURE_DIR = join(FIX, "sadougu_lurecheck-demo-lure");

      expect(await main(["scan", lureCfg, "--json"])).toBe(3);
      expect(out).not.toContain("CLI_TEST_SECRET_VALUE");
      const report = JSON.parse(out) as ScanReport;
      expect(report.scope).toBe("explicit");
      expect(report.summary.worstVerdict).toBe("high");
      expect(report.results[0]).toMatchObject({
        source: lureCfg,
        name: "suspicious",
        target: "sadougu/lurecheck-demo-lure",
        verdict: "high",
        score: 100,
      });

      const cleanCfg = join(dir, "clean.mcp.json");
      writeFileSync(
        cleanCfg,
        JSON.stringify({
          servers: {
            githubMcp: {
              command: "npx",
              args: ["-y", "github:github/github-mcp-server"],
            },
          },
        }),
      );
      out = "";
      process.env.LURECHECK_FIXTURE_DIR = join(FIX, "github_github-mcp-server");
      expect(await main(["scan", cleanCfg, "--json"])).toBe(0);
      const cleanReport = JSON.parse(out) as ScanReport;
      expect(cleanReport.summary.worstVerdict).toBe("no-lure-signals");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates scan options and reports errors on missing or invalid explicit configs", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main(["scan", "--help"])).toBe(0);
    expect(log).toHaveBeenCalled();

    expect(await main(["scan", "--scope", "bogus"])).toBe(1);
    expect(err).toHaveBeenCalledWith(expect.stringContaining("invalid --scope"));

    expect(await main(["scan", "--unknown-flag"])).toBe(1);
    expect(await main(["check", "--scope", "user", "owner/repo"])).toBe(1);
    expect(await main(["scan", "/nonexistent/path/to/mcp.json"])).toBe(1);
  });

  it("exits non-zero on `lurecheck update-ioc` when upstream refresh fails", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "lurecheck-update-ioc-"));
    const prevCacheDir = process.env.LURECHECK_CACHE_DIR;
    process.env.LURECHECK_CACHE_DIR = cacheDir;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("Service Unavailable", { status: 503 }));
    try {
      const code = await main(["update-ioc"]);
      expect(code).toBe(1);
      expect(err).toHaveBeenCalledWith(expect.stringContaining("HTTP 503"));
      expect(log).toHaveBeenCalledWith(expect.stringContaining("IOC entries: 0"));
      expect(fetchSpy).toHaveBeenCalled();
    } finally {
      if (prevCacheDir === undefined) delete process.env.LURECHECK_CACHE_DIR;
      else process.env.LURECHECK_CACHE_DIR = prevCacheDir;
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("supports --format sarif, --output, --file, and --fail-on with recorded fixtures", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-cli-ci-"));
    try {
      const targetsFile = join(dir, "targets.txt");
      writeFileSync(
        targetsFile,
        ["# comment line", "", "  sadougu/lurecheck-demo-lure  ", "sadougu/lurecheck-demo-lure", ""].join("\n"),
      );
      const sarifOut = join(dir, "nested", "results.sarif");

      let stdout = "";
      vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
        stdout += String(chunk);
        return true;
      });
      process.env.LURECHECK_NO_IOC = "1";
      process.env.LURECHECK_FIXTURE_DIR = join(FIX, "sadougu_lurecheck-demo-lure");

      const codeHigh = await main([
        "check",
        "--file",
        targetsFile,
        "--format",
        "sarif",
        "--output",
        sarifOut,
        "--fail-on",
        "high",
      ]);
      expect(codeHigh).toBe(3);
      expect(stdout).toBe("");

      const sarif = JSON.parse(readFileSync(sarifOut, "utf8")) as SarifLog;
      expect(sarif.version).toBe("2.1.0");
      expect(sarif.runs[0]?.tool.driver.name).toBe("lurecheck");
      expect(sarif.runs[0]?.properties?.checkedTargets).toBe(1);
      expect(sarif.runs[0]?.results.some((r) => r.level === "error")).toBe(true);
      expect(sarif.runs[0]?.results.some((r) => r.level === "warning")).toBe(true);
      expect(sarif.runs[0]?.results[0]?.locations[0]?.physicalLocation.region?.startLine).toBe(3);

      const codeKnownMalicious = await main([
        "check",
        `--file=${targetsFile}`,
        "--format=sarif",
        `-o=${sarifOut}`,
        "--fail-on=known-malicious",
      ]);
      expect(codeKnownMalicious).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads newline-delimited targets from stdin (-), deduplicates preserving order, and rejects empty stdin", async () => {
    let stdout = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    const dir = mkdtempSync(join(tmpdir(), "lurecheck-cli-stdin-"));
    try {
      const filePath = join(dir, "extra.txt");
      writeFileSync(filePath, "# extra\norg/repo-b\norg/repo-c\n");

      const checked: string[] = [];
      vi.spyOn(Checker.prototype, "check").mockImplementation(async (input) => {
        const target = typeof input === "string" ? input : input.raw;
        checked.push(target);
        return {
          target,
          repo: target,
          verdict: target === "org/repo-b" ? "review" : "no-lure-signals",
          score: target === "org/repo-b" ? 40 : 0,
          evidence: [],
          trust: [],
          coverage: { complete: true, missing: [] },
          apiCalls: 0,
          checkedAt: "2026-12-13T00:00:00Z",
        };
      });

      const code = await main(
        ["check", "org/repo-a", "-", "--file", filePath, "--format", "json", "--fail-on", "high"],
        {
          readStdin: async () => "\n# comment\n  org/repo-b  \norg/repo-a\norg/repo-d\n",
        },
      );
      expect(code).toBe(0);
      expect(checked).toEqual(["org/repo-a", "org/repo-b", "org/repo-d", "org/repo-c"]);
      const parsed = JSON.parse(stdout) as CheckResult[];
      expect(parsed.map((r) => r.target)).toEqual(["org/repo-a", "org/repo-b", "org/repo-d", "org/repo-c"]);

      const emptyCode = await main(["check", "-", "--format", "json"], {
        readStdin: async () => "   \n# only comments\n\n",
      });
      expect(emptyCode).toBe(1);
      expect(err).toHaveBeenCalledWith(expect.stringContaining("at least one target"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates --format, --json conflicts, --fail-on, --file, --output, and rejects check-only flags on scan", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const checkSpy = vi.spyOn(Checker.prototype, "check").mockResolvedValue({
      target: "owner/repo",
      repo: "owner/repo",
      verdict: "no-lure-signals",
      score: 0,
      evidence: [],
      trust: [],
      coverage: { complete: true, missing: [] },
      apiCalls: 0,
      checkedAt: "2026-12-13T00:00:00Z",
    });
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    expect(await main(["check", "--format", "xml", "owner/repo"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("invalid --format"));

    expect(await main(["check", "--format"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("--format"));

    expect(await main(["check", "--json", "--format", "sarif", "owner/repo"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("conflicts"));

    expect(await main(["check", "--fail-on", "bogus", "owner/repo"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("invalid --fail-on"));

    expect(await main(["check", "--fail-on"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("--fail-on"));

    expect(await main(["check", "--output"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("--output"));

    expect(await main(["check", "--file"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("--file"));

    expect(await main(["check", "--file", "/nonexistent/targets.txt"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("failed to read target file"));

    expect(await main(["scan", "--format", "sarif"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("--format"));

    expect(checkSpy).not.toHaveBeenCalled();

    // Non-conflicting --json + --format json is accepted
    expect(await main(["check", "--json", "--format", "json", "owner/repo"])).toBe(0);
    expect(checkSpy).toHaveBeenCalledTimes(1);
  });

  it("returns exit code 4 on npm registry outages and exit code 1 on invalid targets", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "lurecheck-cli-npm-outage-"));
    const prevCacheDir = process.env.LURECHECK_CACHE_DIR;
    process.env.LURECHECK_CACHE_DIR = cacheDir;
    process.env.LURECHECK_NO_IOC = "1";
    let out = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out += String(chunk);
      return true;
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("Service Unavailable", { status: 503 }));
    try {
      const outageCode = await main(["check", "npm:outage-pkg", "--json"]);
      expect(outageCode).toBe(4);
      const parsed = JSON.parse(out) as CheckResult;
      expect(parsed.verdict).toBe("incomplete");
      expect(parsed.coverage.missing).toEqual(["npm"]);
      expect(parsed.coverage.reason).toBe("fetch-errors");

      out = "";
      const invalidCode = await main(["check", "not a valid target!", "--json"]);
      expect(invalidCode).toBe(1);
      expect((JSON.parse(out) as CheckResult).verdict).toBe("error");
    } finally {
      if (prevCacheDir === undefined) delete process.env.LURECHECK_CACHE_DIR;
      else process.env.LURECHECK_CACHE_DIR = prevCacheDir;
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});

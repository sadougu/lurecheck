import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checker } from "../src/check.js";
import { main } from "../src/cli.js";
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

  it("defaults check and scan to plain text without ANSI codes on non-TTY stdout", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-cli-text-default-"));
    const prevStdoutTty = process.stdout.isTTY;
    Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });
    try {
      let out = "";
      vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
        out += String(chunk);
        return true;
      });
      process.env.LURECHECK_NO_IOC = "1";
      process.env.LURECHECK_FIXTURE_DIR = join(FIX, "github_github-mcp-server");

      expect(await main(["check", "github/github-mcp-server"])).toBe(0);
      expect(out).toContain("lurecheck · github/github-mcp-server");
      expect(out).toContain("NO LURE SIGNALS FOUND");
      expect(out).not.toContain("\x1b[");

      const cfgPath = join(dir, "clean.mcp.json");
      writeFileSync(
        cfgPath,
        JSON.stringify({
          servers: {
            githubMcp: { command: "npx", args: ["-y", "github:github/github-mcp-server"] },
          },
        }),
      );
      out = "";
      expect(await main(["scan", cfgPath])).toBe(0);
      expect(out).toContain("lurecheck scan");
      expect(out).toContain("githubMcp");
      expect(out).not.toContain("\x1b[");
    } finally {
      Object.defineProperty(process.stdout, "isTTY", { value: prevStdoutTty, configurable: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports --format jsonl for single and multi-target check with one CheckResult per line", async () => {
    let out = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out += String(chunk);
      return true;
    });
    vi.spyOn(Checker.prototype, "check").mockImplementation(async (input) => {
      const target = typeof input === "string" ? input : input.raw;
      return {
        target,
        repo: target,
        verdict: target.includes("bad") ? "high" : "no-lure-signals",
        score: target.includes("bad") ? 100 : 0,
        evidence: [],
        trust: [],
        coverage: { complete: true, missing: [] },
        apiCalls: 0,
        checkedAt: "2026-12-25T00:00:00Z",
      };
    });

    expect(await main(["check", "acme/good", "--format", "jsonl", "--no-ioc"])).toBe(0);
    const singleLines = out.trim().split("\n");
    expect(singleLines).toHaveLength(1);
    expect(JSON.parse(singleLines[0]!) as CheckResult).toMatchObject({
      target: "acme/good",
      verdict: "no-lure-signals",
    });

    out = "";
    expect(await main(["check", "acme/good", "acme/bad", "--format=jsonl", "--no-ioc"])).toBe(3);
    const multiLines = out.trim().split("\n");
    expect(multiLines).toHaveLength(2);
    const parsed = multiLines.map((line) => JSON.parse(line) as CheckResult);
    expect(parsed.map((r) => r.target).sort()).toEqual(["acme/bad", "acme/good"]);
    expect(parsed.every((r) => typeof r.verdict === "string" && typeof r.score === "number")).toBe(true);
  });

  it("rejects conflicting and invalid format flags with localized errors in en and zh", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const checkSpy = vi.spyOn(Checker.prototype, "check");

    expect(await main(["check", "owner/repo", "--json", "--text"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("conflicting output format options"));

    expect(await main(["check", "owner/repo", "--lang", "zh", "--json", "--text"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("输出格式选项冲突"));

    expect(await main(["check", "owner/repo", "--format", "xml"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining('invalid --format "xml"'));

    expect(await main(["check", "owner/repo", "--lang", "zh", "--format=xml"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining('不支持的输出格式 "xml"'));

    expect(await main(["check", "owner/repo", "--format"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("--format requires a value"));

    expect(await main(["scan", "--format", "jsonl"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining('invalid --format "jsonl"'));

    expect(checkSpy).not.toHaveBeenCalled();
  });

  it("renders dividers and localized summary for multi-target check text output", async () => {
    const prevStdoutTty = process.stdout.isTTY;
    Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });
    let out = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out += String(chunk);
      return true;
    });
    vi.spyOn(Checker.prototype, "check").mockImplementation(async (input) => {
      const target = typeof input === "string" ? input : input.raw;
      const verdict: Verdict = target.includes("lure") ? "high" : "no-lure-signals";
      return {
        target,
        repo: target,
        verdict,
        score: verdict === "high" ? 100 : 0,
        evidence: [],
        trust: [],
        coverage: { complete: true, missing: [] },
        apiCalls: 0,
        checkedAt: "2026-12-25T00:00:00Z",
      };
    });

    try {
      expect(await main(["check", "acme/clean", "acme/lure", "--text", "--no-ioc"])).toBe(3);
      expect(out).toContain("────────────────────────────────────────────────");
      expect(out).toContain("Summary: 2 targets · 1 high risk, 1 no lure signals");
      expect(out).not.toContain("\x1b[");

      out = "";
      expect(await main(["check", "acme/clean", "acme/lure", "--text", "--lang", "zh", "--no-ioc"])).toBe(3);
      expect(out).toContain("汇总：共 2 个目标 · 1 个高风险、1 个未发现诱饵信号");
      expect(out).not.toContain("\x1b[");
    } finally {
      Object.defineProperty(process.stdout, "isTTY", { value: prevStdoutTty, configurable: true });
    }
  });

  it("writes and clears stderr progress on TTY for check, scan, and update-ioc, and stays silent with --no-progress, CI, or non-TTY", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-cli-progress-"));
    const prevStderrTty = process.stderr.isTTY;
    const prevCi = process.env.CI;
    const prevCacheDir = process.env.LURECHECK_CACHE_DIR;
    delete process.env.CI;

    let stdout = "";
    let stderr = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(Checker.prototype, "check").mockImplementation(async (input) => {
      const target = typeof input === "string" ? input : input.raw;
      return {
        target,
        repo: target,
        verdict: "no-lure-signals",
        score: 0,
        evidence: [],
        trust: [],
        coverage: { complete: true, missing: [] },
        apiCalls: 0,
        checkedAt: "2026-12-25T00:00:00Z",
      };
    });

    try {
      Object.defineProperty(process.stderr, "isTTY", { value: true, configurable: true });

      // 1. check on TTY stderr with --json keeps stdout pure JSON and writes+clears stderr progress
      stdout = "";
      stderr = "";
      expect(await main(["check", "acme/one", "acme/two", "--json", "--no-ioc"])).toBe(0);
      expect(JSON.parse(stdout)).toHaveLength(2);
      expect(stderr).toContain("\r\x1b[KChecking");
      expect(stderr.endsWith("\r\x1b[K")).toBe(true);

      // 2. scan on TTY stderr writes+clears stderr progress and keeps stdout clean JSON
      const cfgPath = join(dir, "mcp.json");
      writeFileSync(
        cfgPath,
        JSON.stringify({ mcpServers: { demo: { command: "npx", args: ["-y", "github:acme/one"] } } }),
      );
      stdout = "";
      stderr = "";
      expect(await main(["scan", cfgPath, "--json", "--no-ioc"])).toBe(0);
      expect((JSON.parse(stdout) as ScanReport).summary.targets).toBe(1);
      expect(stderr).toContain("\r\x1b[KScanning");
      expect(stderr.endsWith("\r\x1b[K")).toBe(true);

      // 3. update-ioc on TTY stderr writes+clears stderr progress
      process.env.LURECHECK_CACHE_DIR = join(dir, "cache");
      vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("owner/evil\n", { status: 200 }));
      stderr = "";
      expect(await main(["update-ioc"])).toBe(0);
      expect(stderr).toContain("\r\x1b[KUpdating IOC list");
      expect(stderr.endsWith("\r\x1b[K")).toBe(true);

      // 4. --no-progress suppresses stderr progress even on TTY
      stderr = "";
      expect(await main(["check", "acme/one", "--json", "--no-ioc", "--no-progress"])).toBe(0);
      expect(stderr).toBe("");

      // 5. CI=true suppresses stderr progress even on TTY
      process.env.CI = "true";
      stderr = "";
      expect(await main(["check", "acme/one", "--json", "--no-ioc"])).toBe(0);
      expect(stderr).toBe("");
      delete process.env.CI;

      // 6. non-TTY stderr suppresses progress
      Object.defineProperty(process.stderr, "isTTY", { value: false, configurable: true });
      stderr = "";
      expect(await main(["check", "acme/one", "--json", "--no-ioc"])).toBe(0);
      expect(stderr).toBe("");
    } finally {
      Object.defineProperty(process.stderr, "isTTY", { value: prevStderrTty, configurable: true });
      if (prevCi === undefined) delete process.env.CI;
      else process.env.CI = prevCi;
      if (prevCacheDir === undefined) delete process.env.LURECHECK_CACHE_DIR;
      else process.env.LURECHECK_CACHE_DIR = prevCacheDir;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("documents --format, --text, and --no-progress in en and zh help", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    expect(await main(["--help", "--lang", "en"])).toBe(0);
    const enHelp = String(log.mock.lastCall?.[0]);
    expect(enHelp).toContain("--format text|json|jsonl");
    expect(enHelp).toContain("--text|--json");
    expect(enHelp).toContain("--no-progress");

    expect(await main(["--help", "--lang", "zh"])).toBe(0);
    const zhHelp = String(log.mock.lastCall?.[0]);
    expect(zhHelp).toContain("--format text|json|jsonl");
    expect(zhHelp).toContain("--text|--json");
    expect(zhHelp).toContain("--no-progress");
  });
});

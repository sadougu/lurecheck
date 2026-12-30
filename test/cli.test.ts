import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checker, checkerOptionsFromEnv } from "../src/check.js";
import { main } from "../src/cli.js";
import type { CheckResult, ScanReport, Verdict } from "../src/types.js";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

describe("cli", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.LURECHECK_FIXTURE_DIR;
    delete process.env.LURECHECK_NO_IOC;
    delete process.env.LURECHECK_MIN_PACKAGE_AGE_HOURS;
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

  it("defaults `lurecheck parse` to hook mode and supports --all and --hook flags", async () => {
    const runParse = async (...args: string[]) => {
      let out = "";
      const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
        out += String(chunk);
        return true;
      });
      const code = await main(["parse", ...args]);
      spy.mockRestore();
      expect(code).toBe(0);
      return JSON.parse(out) as { kind: string; name?: string; ref?: { owner: string; repo: string } }[];
    };

    // Common tools and ordinary project installs are skipped in default hook mode, shown with --all.
    expect(await runParse("npm install express")).toEqual([]);
    expect(await runParse("--hook", "npm install express")).toEqual([]);
    expect(await runParse("--all", "npm install express")).toMatchObject([{ kind: "npm", name: "express" }]);
    expect(await runParse("npm install express", "--all")).toMatchObject([{ kind: "npm", name: "express" }]);

    expect(await runParse("pip install requests")).toEqual([]);
    expect(await runParse("--all", "pip install requests")).toMatchObject([{ kind: "pypi", name: "requests" }]);

    expect(await runParse("npx prettier --write .")).toEqual([]);
    expect(await runParse("--all", "npx prettier --write .")).toMatchObject([{ kind: "npm", name: "prettier" }]);

    // Hook mode caps at 3 targets; --all caps at 5.
    const fourUrls =
      "curl -s https://github.com/a/r1 https://github.com/a/r2 https://github.com/a/r3 https://github.com/a/r4";
    expect(await runParse(fourUrls)).toHaveLength(3);
    expect(await runParse("--all", fourUrls)).toHaveLength(4);

    // Reproduced parser cases.
    expect(await runParse("pnpm --package=evil-mcp dlx some-bin")).toMatchObject([{ kind: "npm", name: "evil-mcp" }]);
    expect(await runParse("pnpm -p evil-mcp dlx some-bin")).toMatchObject([{ kind: "npm", name: "evil-mcp" }]);
    expect(await runParse("gemini extensions install evil/lure")).toMatchObject([
      { kind: "github", ref: { owner: "evil", repo: "lure" } },
    ]);
    expect(await runParse("poetry add git+https://github.com/evil/lure.git")).toMatchObject([
      { kind: "github", ref: { owner: "evil", repo: "lure" } },
    ]);
    expect(await runParse("claude plugin marketplace remove https://github.com/evil/lure")).toEqual([]);
    expect(await runParse("git --no-pager log --grep=https://github.com/evil/lure")).toEqual([]);

    // Unquoted command flags like `--all` are not swallowed as lurecheck flags.
    expect(await runParse("git", "log", "--all", "--grep=https://github.com/evil/lure")).toEqual([]);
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
    expect(log).toHaveBeenLastCalledWith(
      expect.stringContaining("lurecheck hook [--agent claude|codex|cursor|copilot]"),
    );
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck parse [--hook|--all]"));

    expect(await main(["--help", "--lang", "zh"])).toBe(0);
    expect(log).toHaveBeenLastCalledWith(
      expect.stringContaining("lurecheck hook [--agent claude|codex|cursor|copilot]"),
    );
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck parse [--hook|--all]"));

    expect(await main(["hook", "--help"])).toBe(0);
    expect(stdout).toContain("lurecheck hook [--agent claude|codex|cursor|copilot]");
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

    expect(await main(["scan", "--lang", "zh", "/nonexistent/path/to/mcp.json"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("路径不存在或无法访问"));
    expect(err).toHaveBeenLastCalledWith(expect.not.stringContaining("Path does not exist"));

    const dir = mkdtempSync(join(tmpdir(), "lurecheck-cli-badcfg-"));
    try {
      const badJson = join(dir, "broken.json");
      writeFileSync(badJson, "{ broken", "utf8");
      // A file that does not parse is part of the report, so the other files are still checked.
      let out = "";
      const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
        out += String(chunk);
        return true;
      });
      expect(await main(["scan", "--lang", "zh", "--json", badJson])).toBe(4);
      write.mockRestore();
      expect((JSON.parse(out) as ScanReport).unreadable[0]?.errorLocalized?.zh).toContain("语法错误");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports --lang, validates flags, and localizes output in `lurecheck update-ioc`", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "lurecheck-update-ioc-zh-"));
    const prevCacheDir = process.env.LURECHECK_CACHE_DIR;
    process.env.LURECHECK_CACHE_DIR = cacheDir;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await main(["update-ioc", "--help", "--lang", "en"])).toBe(0);
      expect(log).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck update-ioc [--lang en|zh]"));

      expect(await main(["update-ioc", "--help", "--lang", "zh"])).toBe(0);
      expect(log).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck update-ioc [--lang en|zh]"));
      expect(log).toHaveBeenLastCalledWith(expect.stringContaining("用法"));

      expect(await main(["update-ioc", "--lang", "fr"])).toBe(1);
      expect(err).toHaveBeenLastCalledWith(expect.stringContaining('unsupported language "fr"'));

      expect(await main(["update-ioc", "--lang", "zh", "--bogus"])).toBe(1);
      expect(err).toHaveBeenLastCalledWith(expect.stringContaining("未知选项"));
      expect(err).toHaveBeenLastCalledWith(expect.stringContaining("--bogus"));

      expect(await main(["update-ioc", "--json"])).toBe(1);
      expect(err).toHaveBeenLastCalledWith(expect.stringContaining("unknown option(s): --json"));

      expect(await main(["update-ioc", "--no-ioc"])).toBe(1);
      expect(err).toHaveBeenLastCalledWith(expect.stringContaining("unknown option(s): --no-ioc"));

      expect(await main(["update-ioc", "--scope", "user"])).toBe(1);
      expect(err).toHaveBeenLastCalledWith(expect.stringContaining("unknown option(s): --scope"));

      expect(await main(["update-ioc", "--min-package-age-hours", "12"])).toBe(1);
      expect(err).toHaveBeenLastCalledWith(expect.stringContaining("unknown option(s): --min-package-age-hours"));

      expect(await main(["update-ioc", "--min-package-age-hours=abc"])).toBe(1);
      expect(err).toHaveBeenLastCalledWith(expect.stringContaining("unknown option(s): --min-package-age-hours"));

      expect(await main(["update-ioc", "--min-package-age-hours"])).toBe(1);
      expect(err).toHaveBeenLastCalledWith(expect.stringContaining("unknown option(s): --min-package-age-hours"));

      expect(await main(["update-ioc", "--help", "--min-package-age-hours=abc"])).toBe(0);
      expect(log).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck update-ioc [--lang en|zh]"));

      vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("Service Unavailable", { status: 503 }));
      const code = await main(["update-ioc", "--lang", "zh"]);
      expect(code).toBe(1);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("IOC 条目：0 条（来源：无）"));
    } finally {
      if (prevCacheDir === undefined) delete process.env.LURECHECK_CACHE_DIR;
      else process.env.LURECHECK_CACHE_DIR = prevCacheDir;
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("reports --lang errors on scan and preserves last-write-wins behavior for repeated --lang flags", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await main(["scan", "--lang"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck scan: --lang"));

    expect(await main(["scan", "--lang", "fr"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining('lurecheck scan: unsupported language "fr"'));

    expect(await main(["scan", "--lang=fr"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining('lurecheck scan: unsupported language "fr"'));

    // Invalid --lang after a valid one preserves prior lang for localized error output.
    expect(await main(["scan", "--lang", "zh", "--lang", "fr"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining('lurecheck scan: 不支持的语言 "fr"'));

    // Valid --lang after an invalid one clears the prior langError.
    expect(await main(["scan", "--lang", "fr", "--lang", "zh", "--help"])).toBe(0);
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining("用法"));
  });

  it("emits JSON ScanReport and preserves exit code precedence on explicit malformed configs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-cli-malformed-"));
    try {
      const brokenCfg = join(dir, "broken.mcp.json");
      writeFileSync(brokenCfg, '{"token": "sk-CLI-BROKEN-SECRET"x}');
      const lureCfg = join(dir, "lure.mcp.json");
      writeFileSync(
        lureCfg,
        JSON.stringify({
          mcpServers: {
            suspicious: {
              url: "https://github.com/sadougu/lurecheck-demo-lure",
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

      // Multi-path scan with malformed file + valid high-risk config -> JSON report + exit 3
      expect(await main(["scan", brokenCfg, lureCfg, "--json"])).toBe(3);
      expect(out).not.toContain("sk-CLI-BROKEN-SECRET");
      const mixedReport = JSON.parse(out) as ScanReport;
      expect(mixedReport.scope).toBe("explicit");
      expect(mixedReport.summary.worstVerdict).toBe("high");
      expect(mixedReport.summary.unreadable).toBe(1);
      expect(mixedReport.unreadable).toMatchObject([
        { source: brokenCfg, agent: "MCP Config", error: "syntax error at line 1" },
      ]);
      expect(mixedReport.results).toHaveLength(1);
      expect(mixedReport.results[0]).toMatchObject({
        source: lureCfg,
        name: "suspicious",
        verdict: "high",
      });

      // Single malformed file -> valid JSON report, no leaked secret, exit 4 (incomplete)
      out = "";
      expect(await main(["scan", brokenCfg, "--json"])).toBe(4);
      expect(out).not.toContain("sk-CLI-BROKEN-SECRET");
      const brokenReport = JSON.parse(out) as ScanReport;
      expect(brokenReport.scope).toBe("explicit");
      expect(brokenReport.summary.worstVerdict).toBeNull();
      expect(brokenReport.summary.unreadable).toBe(1);
      expect(brokenReport.unreadable).toMatchObject([
        { source: brokenCfg, agent: "MCP Config", error: "syntax error at line 1" },
      ]);
      expect(brokenReport.results).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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

  it("rejects unrecognized top-level commands with suggestions and zero HTTP calls", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const checkSpy = vi.spyOn(Checker.prototype, "check");

    expect(await main(["version"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("unknown command"));
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck --version"));
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck check <package>"));
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck --help"));

    expect(await main(["update"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck update-ioc"));

    expect(await main(["chek", "owner/repo"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck check"));

    expect(await main(["lodash"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining('unknown command "lodash"'));
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck check <package>"));
    expect(err).toHaveBeenLastCalledWith(expect.not.stringContaining("Did you mean"));

    expect(await main(["chek", "--lang", "zh"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("未知命令"));
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck check"));

    expect(checkSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("routes explicit top-level target shortcuts to check and preserves bare npm names under `check`", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const seen: string[] = [];
    vi.spyOn(Checker.prototype, "check").mockImplementation(async (input) => {
      const target = typeof input === "string" ? input : input.raw;
      seen.push(target);
      return {
        target,
        repo: target,
        verdict: "no-lure-signals",
        score: 0,
        evidence: [],
        trust: [],
        coverage: { complete: true, missing: [] },
        apiCalls: 0,
        checkedAt: "2026-12-29T00:00:00Z",
      };
    });

    const shortcuts = [
      "owner/repo",
      "owner/repo/",
      "owner/repo/tree/main",
      "owner/repo/blob/main/README.md",
      "github:owner/repo",
      "gh:owner/repo",
      "https://github.com/owner/repo",
      "https://www.npmjs.com/package/lodash",
      "npm:pkg",
      "@scope/pkg",
      "pypi:requests",
    ];
    for (const target of shortcuts) {
      expect(await main([target, "--json"]), target).toBe(0);
    }
    expect(seen).toEqual(shortcuts);

    // Options may come before the target.
    seen.length = 0;
    expect(await main(["--json", "owner/repo"])).toBe(0);
    expect(await main(["--lang", "zh", "--no-ioc", "npm:pkg", "--json"])).toBe(0);
    expect(seen).toEqual(["owner/repo", "npm:pkg"]);

    // Explicit `lurecheck check <bare-npm-name>` still resolves bare npm packages.
    seen.length = 0;
    expect(await main(["check", "lodash", "--json"])).toBe(0);
    expect(seen).toEqual(["lodash"]);
  });

  it("reports a specific GitHub page diagnostic for reserved owners and format examples for invalid targets", async () => {
    let out = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out += String(chunk);
      return true;
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    expect(await main(["check", "https://github.com/orgs/acme", "--json"])).toBe(1);
    const orgsRes = JSON.parse(out) as CheckResult;
    expect(orgsRes.verdict).toBe("error");
    expect(orgsRes.error).toContain('"orgs" is a GitHub page, not a repository');
    expect(orgsRes.error).toContain("owner/repo");
    expect(orgsRes.error).toContain("lurecheck --help");

    // Top-level reserved GitHub URL also routes to the specific target error rather than unknown command.
    out = "";
    expect(await main(["https://github.com/orgs/acme", "--json"])).toBe(1);
    const topOrgsRes = JSON.parse(out) as CheckResult;
    expect(topOrgsRes.verdict).toBe("error");
    expect(topOrgsRes.error).toContain('"orgs" is a GitHub page, not a repository');

    out = "";
    expect(await main(["check", "not a valid target!", "--json"])).toBe(1);
    const invalidRes = JSON.parse(out) as CheckResult;
    expect(invalidRes.verdict).toBe("error");
    expect(invalidRes.error).toContain("owner/repo");
    expect(invalidRes.error).toContain("lurecheck --help");

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("documents --version/-v, gh:owner/repo, npmjs.com URLs, hook --agent, and target shortcut in --help", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    expect(await main(["--help", "--lang", "en"])).toBe(0);
    const helpEn = String(log.mock.calls.at(-1)?.[0] ?? "");
    expect(helpEn).toContain("--version");
    expect(helpEn).toContain("-v");
    expect(helpEn).toContain("gh:owner/repo");
    expect(helpEn).toContain("npmjs.com");
    expect(helpEn).toContain("hook [--agent claude|codex|cursor|copilot]");
    expect(helpEn).toContain("lurecheck <target...>");

    expect(await main(["--help", "--lang", "zh"])).toBe(0);
    const helpZh = String(log.mock.calls.at(-1)?.[0] ?? "");
    expect(helpZh).toContain("--version");
    expect(helpZh).toContain("-v");
    expect(helpZh).toContain("gh:owner/repo");
    expect(helpZh).toContain("npmjs.com");
    expect(helpZh).toContain("hook [--agent claude|codex|cursor|copilot]");
    expect(helpZh).toContain("lurecheck <目标...>");
  });

  it("exits 1 with a usage example on stderr when `lurecheck parse` is invoked with no command arguments", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    expect(await main(["parse"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck parse"));
    expect(stdoutSpy).not.toHaveBeenCalled();

    expect(await main(["parse", "--"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck parse"));
    expect(stdoutSpy).not.toHaveBeenCalled();
  });

  it("supports LURECHECK_MIN_PACKAGE_AGE_HOURS and --min-package-age-hours overrides with validation", async () => {
    expect(checkerOptionsFromEnv({ LURECHECK_MIN_PACKAGE_AGE_HOURS: "72" }).minPackageAgeHours).toBe(72);
    expect(checkerOptionsFromEnv({ LURECHECK_MIN_PACKAGE_AGE_HOURS: "0" }).minPackageAgeHours).toBe(0);
    expect(checkerOptionsFromEnv({ LURECHECK_MIN_PACKAGE_AGE_HOURS: "-5" }).minPackageAgeHours).toBeUndefined();
    expect(checkerOptionsFromEnv({ LURECHECK_MIN_PACKAGE_AGE_HOURS: "abc" }).minPackageAgeHours).toBeUndefined();

    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main(["check", "--min-package-age-hours", "bad", "owner/repo"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("invalid --min-package-age-hours"));

    expect(await main(["check", "--min-package-age-hours=-1", "owner/repo"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("invalid --min-package-age-hours"));

    expect(await main(["check", "--lang", "zh", "--min-package-age-hours"])).toBe(1);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining("--min-package-age-hours 需要指定非负小时数"));

    const cacheDir = mkdtempSync(join(tmpdir(), "lurecheck-cli-min-age-"));
    const prevCacheDir = process.env.LURECHECK_CACHE_DIR;
    process.env.LURECHECK_CACHE_DIR = cacheDir;
    process.env.LURECHECK_NO_IOC = "1";
    const recentIso = new Date(Date.now() - 2 * 3_600_000).toISOString();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          info: { name: "fresh-cli-py", version: "0.1.0", home_page: "https://example.com/fresh-cli-py" },
          urls: [{ upload_time_iso_8601: recentIso }],
          releases: { "0.1.0": [{ upload_time_iso_8601: recentIso }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    let out = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out += String(chunk);
      return true;
    });
    try {
      // Default (48h) flags the 2h-old package.
      expect(await main(["check", "pypi:fresh-cli-py", "--json"])).toBe(4);
      expect((JSON.parse(out) as CheckResult).evidence.map((e) => e.ruleId)).toEqual(["NEWLY_PUBLISHED_PACKAGE"]);

      // Env var 0 disables it.
      out = "";
      process.env.LURECHECK_MIN_PACKAGE_AGE_HOURS = "0";
      expect(await main(["check", "pypi:fresh-cli-py", "--json"])).toBe(4);
      expect((JSON.parse(out) as CheckResult).evidence).toEqual([]);

      // CLI flag overrides env var (24h > 2h => flags again).
      out = "";
      expect(await main(["check", "pypi:fresh-cli-py", "--min-package-age-hours=24", "--json"])).toBe(4);
      expect((JSON.parse(out) as CheckResult).evidence.map((e) => e.ruleId)).toEqual(["NEWLY_PUBLISHED_PACKAGE"]);

      // CLI flag 0 disables even when env var is 48.
      out = "";
      process.env.LURECHECK_MIN_PACKAGE_AGE_HOURS = "48";
      expect(await main(["check", "pypi:fresh-cli-py", "--min-package-age-hours", "0", "--json"])).toBe(4);
      expect((JSON.parse(out) as CheckResult).evidence).toEqual([]);
    } finally {
      if (prevCacheDir === undefined) delete process.env.LURECHECK_CACHE_DIR;
      else process.env.LURECHECK_CACHE_DIR = prevCacheDir;
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});

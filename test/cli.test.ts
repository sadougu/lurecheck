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
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck hook [--agent claude|codex|cursor]"));
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck parse [--hook|--all]"));

    expect(await main(["--help", "--lang", "zh"])).toBe(0);
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck hook [--agent claude|codex|cursor]"));
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining("lurecheck parse [--hook|--all]"));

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

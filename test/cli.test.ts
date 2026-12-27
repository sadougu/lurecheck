import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checker } from "../src/check.js";
import { type DoctorReport, formatDoctorReport, main, VERSION } from "../src/cli.js";
import { Http } from "../src/github/http.js";
import { formatResetCountdown, formatResult } from "../src/report.js";
import { IOC_SOURCES } from "../src/sources/ioc.js";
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

  it("keeps -v mapped to --version and does not bind -v to verbose mode", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main(["-v"])).toBe(0);
    expect(log).toHaveBeenCalledWith(VERSION);

    expect(await main(["check", "-v", "owner/repo"])).toBe(1);
    expect(err).toHaveBeenCalledWith(expect.stringContaining("-v"));
  });

  it("writes redacted --verbose debug logs to stderr while keeping --json stdout valid JSON", async () => {
    const secretToken = "ghp_secretTokenValue1234567890abcdef";
    const prevToken = process.env.LURECHECK_GITHUB_TOKEN;
    const prevCacheDir = process.env.LURECHECK_CACHE_DIR;
    const cacheDir = mkdtempSync(join(tmpdir(), "lurecheck-verbose-"));
    process.env.LURECHECK_GITHUB_TOKEN = secretToken;
    process.env.LURECHECK_CACHE_DIR = cacheDir;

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
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/repos/acme/demo")) {
        return new Response(
          JSON.stringify({
            full_name: "acme/demo",
            owner: { login: "acme", type: "User" },
            name: "demo",
            description: "demo repo",
            fork: false,
            archived: false,
            stargazers_count: 5,
            forks_count: 1,
            subscribers_count: 1,
            open_issues_count: 0,
            has_issues: true,
            topics: [],
            created_at: "2024-01-01T00:00:00Z",
            default_branch: "main",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/readme")) return new Response("# demo", { status: 200 });
      if (url.includes("/commits")) return new Response("[]", { status: 200 });
      if (url.includes("/git/trees/")) return new Response('{"truncated":false,"tree":[]}', { status: 200 });
      if (url.includes("/releases")) return new Response("[]", { status: 200 });
      if (url.includes("/users/acme")) {
        return new Response(
          '{"login":"acme","type":"User","created_at":"2020-01-01T00:00:00Z","followers":10,"public_repos":5}',
          { status: 200 },
        );
      }
      if (url.includes("/search/repositories")) return new Response('{"items":[]}', { status: 200 });
      return new Response('{"message":"Not Found"}', { status: 404 });
    });

    try {
      const code = await main(["check", "acme/demo", "--no-ioc", "--verbose", "--json"]);
      expect(code).toBe(0);
      const parsed = JSON.parse(stdout) as CheckResult;
      expect(parsed.repo).toBe("acme/demo");
      expect(parsed.verdict).toBe("no-lure-signals");

      expect(stderr).toContain("[lurecheck] GET https://api.github.com/repos/acme/demo");
      expect(stderr).toContain("status=200");
      expect(stderr).toContain("[REDACTED]");
      expect(stderr).not.toContain(secretToken);
      expect(stdout).not.toContain(secretToken);
    } finally {
      if (prevToken === undefined) delete process.env.LURECHECK_GITHUB_TOKEN;
      else process.env.LURECHECK_GITHUB_TOKEN = prevToken;
      if (prevCacheDir === undefined) delete process.env.LURECHECK_CACHE_DIR;
      else process.env.LURECHECK_CACHE_DIR = prevCacheDir;
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("bypasses disk cache when --no-cache is passed", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "lurecheck-nocache-"));
    const prevCacheDir = process.env.LURECHECK_CACHE_DIR;
    const prevNoGh = process.env.LURECHECK_NO_GH;
    process.env.LURECHECK_CACHE_DIR = cacheDir;
    process.env.LURECHECK_NO_GH = "1";

    let stdout = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });

    let fetchCount = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      fetchCount++;
      const url = String(input);
      if (url.endsWith("/repos/acme/cached")) {
        return new Response(
          JSON.stringify({
            full_name: "acme/cached",
            owner: { login: "acme", type: "User" },
            name: "cached",
            description: "demo",
            fork: false,
            archived: false,
            stargazers_count: 5,
            forks_count: 1,
            subscribers_count: 1,
            open_issues_count: 0,
            has_issues: true,
            topics: [],
            created_at: "2024-01-01T00:00:00Z",
            default_branch: "main",
          }),
          { status: 200 },
        );
      }
      if (url.includes("/readme")) return new Response("# cached", { status: 200 });
      if (url.includes("/commits")) return new Response("[]", { status: 200 });
      if (url.includes("/git/trees/")) return new Response('{"truncated":false,"tree":[]}', { status: 200 });
      if (url.includes("/releases")) return new Response("[]", { status: 200 });
      if (url.includes("/users/acme")) {
        return new Response(
          '{"login":"acme","type":"User","created_at":"2020-01-01T00:00:00Z","followers":10,"public_repos":5}',
          { status: 200 },
        );
      }
      if (url.includes("/search/repositories")) return new Response('{"items":[]}', { status: 200 });
      return new Response('{"message":"Not Found"}', { status: 404 });
    });

    try {
      // First run populates disk cache.
      expect(await main(["check", "acme/cached", "--no-ioc", "--json"])).toBe(0);
      const firstFetches = fetchCount;
      expect(firstFetches).toBeGreaterThan(0);

      // Second run without --no-cache hits disk cache (zero new network fetches).
      stdout = "";
      expect(await main(["check", "acme/cached", "--no-ioc", "--json"])).toBe(0);
      expect(fetchCount).toBe(firstFetches);

      // Third run with --no-cache bypasses disk cache and fetches again.
      stdout = "";
      expect(await main(["check", "acme/cached", "--no-ioc", "--no-cache", "--json"])).toBe(0);
      expect(fetchCount).toBeGreaterThan(firstFetches);
      expect((JSON.parse(stdout) as CheckResult).repo).toBe("acme/cached");
    } finally {
      if (prevCacheDir === undefined) delete process.env.LURECHECK_CACHE_DIR;
      else process.env.LURECHECK_CACHE_DIR = prevCacheDir;
      if (prevNoGh === undefined) delete process.env.LURECHECK_NO_GH;
      else process.env.LURECHECK_NO_GH = prevNoGh;
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("reports diagnostics via `lurecheck doctor --json` and `formatDoctorReport` without leaking tokens", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "lurecheck-doctor-"));
    const prevCacheDir = process.env.LURECHECK_CACHE_DIR;
    const prevToken = process.env.GITHUB_TOKEN;
    const secretToken = "ghp_doctorSecretToken9876543210";
    process.env.LURECHECK_CACHE_DIR = cacheDir;
    process.env.GITHUB_TOKEN = secretToken;

    // Seed a fresh IOC cache entry on disk so doctor reports it as fresh.
    const seedHttp = new Http({
      cacheDir,
      transport: async () => ({ status: 200, headers: {}, body: "bad/repo\n" }),
    });
    await seedHttp.get(IOC_SOURCES[0]!.url, { Accept: "text/plain" }, 60_000);

    const resetEpoch = Math.floor(Date.now() / 1000) + 1800;
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          resources: {
            core: { limit: 5000, remaining: 4820, used: 180, reset: resetEpoch },
            search: { limit: 30, remaining: 30, used: 0, reset: resetEpoch },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    let stdout = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });

    try {
      expect(await main(["doctor", "--json"])).toBe(0);
      expect(stdout).not.toContain(secretToken);
      const report = JSON.parse(stdout) as DoctorReport;
      expect(report.node.version).toBe(process.version);
      expect(report.node.supported).toBe(true);
      expect(report.token).toEqual({ source: "GITHUB_TOKEN", configured: true, valid: true });
      expect(report.rateLimit.core).toMatchObject({ limit: 5000, remaining: 4820, used: 180 });
      expect(report.rateLimit.core?.resetAt).toBe(new Date(resetEpoch * 1000).toISOString());
      expect(report.rateLimit.core?.resetsIn).toBeTruthy();
      expect(report.cache.path).toBe(cacheDir);
      expect(report.cache.exists).toBe(true);
      expect(report.cache.files).toBe(1);
      expect(report.cache.bytes).toBeGreaterThan(0);
      expect(report.ioc[0]).toMatchObject({ id: IOC_SOURCES[0]!.id, cached: true, fresh: true });

      const enText = formatDoctorReport(report, "en");
      expect(enText).toContain("Node.js:");
      expect(enText).toContain("GITHUB_TOKEN (valid)");
      expect(enText).toContain("4820/5000 remaining");
      expect(enText).toContain(cacheDir);
      expect(enText).toContain("fresh");
      expect(enText).not.toContain(secretToken);

      const zhText = formatDoctorReport(report, "zh");
      expect(zhText).toContain("GITHUB_TOKEN（有效）");
      expect(zhText).toContain("剩余 4820/5000");
      expect(zhText).toContain("新鲜");
    } finally {
      if (prevCacheDir === undefined) delete process.env.LURECHECK_CACHE_DIR;
      else process.env.LURECHECK_CACHE_DIR = prevCacheDir;
      if (prevToken === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = prevToken;
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("handles `lurecheck cache clear`, missing/read-only cache dirs, and unknown cache actions", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "lurecheck-cache-cmd-"));
    const prevCacheDir = process.env.LURECHECK_CACHE_DIR;
    process.env.LURECHECK_CACHE_DIR = cacheDir;

    let stdout = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      // Reject unknown or missing cache sub-actions with exit code 1.
      expect(await main(["cache"])).toBe(1);
      expect(await main(["cache", "bogus"])).toBe(1);
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("bogus"));

      // Populate cache directory and clear it.
      const httpDir = join(cacheDir, "http");
      mkdirSync(httpDir, { recursive: true });
      writeFileSync(join(httpDir, "entry1.json"), '{"ok":1}');
      writeFileSync(join(httpDir, "entry2.json"), '{"ok":2}');

      stdout = "";
      expect(await main(["cache", "clear", "--json"])).toBe(0);
      const cleared = JSON.parse(stdout) as { removedFiles: number; freedBytes: number; errors: number };
      expect(cleared.removedFiles).toBe(2);
      expect(cleared.freedBytes).toBeGreaterThan(0);
      expect(cleared.errors).toBe(0);
      expect(readdirSync(httpDir)).toEqual([]);

      // Missing cache directory does not throw and returns 0.
      const missingDir = join(cacheDir, "does-not-exist");
      process.env.LURECHECK_CACHE_DIR = missingDir;
      stdout = "";
      expect(await main(["cache", "clear", "--json"])).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject({ removedFiles: 0, freedBytes: 0, errors: 0 });

      // Read-only cache directory does not throw.
      const roDir = join(cacheDir, "readonly");
      const roHttpDir = join(roDir, "http");
      mkdirSync(roHttpDir, { recursive: true });
      writeFileSync(join(roHttpDir, "locked.json"), '{"locked":true}');
      chmodSync(roHttpDir, 0o555);
      try {
        process.env.LURECHECK_CACHE_DIR = roDir;
        stdout = "";
        const code = await main(["cache", "clear", "--json"]);
        const res = JSON.parse(stdout) as { removedFiles: number; errors: number };
        expect(code).toBe(res.errors > 0 ? 1 : 0);
      } finally {
        chmodSync(roHttpDir, 0o755);
      }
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

  it("formats localized rate-limit countdowns and falls back to generic hint when reset time is past or null", () => {
    const nowMs = Date.parse("2026-12-26T20:00:00.000Z");
    const futureMs = nowMs + 42 * 60 * 1000;
    const futureIso = new Date(futureMs).toISOString();

    expect(formatResetCountdown(nowMs + 45_000, nowMs, "en")).toBe("45s");
    expect(formatResetCountdown(nowMs + 45_000, nowMs, "zh")).toBe("45 秒");
    expect(formatResetCountdown(futureMs, nowMs, "en")).toBe("42m");
    expect(formatResetCountdown(futureMs, nowMs, "zh")).toBe("42 分钟");
    expect(formatResetCountdown(nowMs + 90 * 60 * 1000, nowMs, "en")).toBe("1h 30m");
    expect(formatResetCountdown(nowMs + 90 * 60 * 1000, nowMs, "zh")).toBe("1 小时 30 分钟");
    expect(formatResetCountdown(nowMs - 1000, nowMs, "en")).toBeNull();

    const futureResult: CheckResult = {
      target: "acme/demo",
      repo: "acme/demo",
      verdict: "incomplete",
      score: 0,
      evidence: [],
      trust: [],
      coverage: {
        complete: false,
        missing: ["meta"],
        reason: "rate-limit",
        resetAt: futureIso,
        rateLimitResetAt: futureMs,
      },
      failureReason: "rate-limit",
      resetAt: futureIso,
      apiCalls: 1,
      checkedAt: new Date(nowMs).toISOString(),
    };

    const enFuture = formatResult(futureResult, "en", false, nowMs);
    expect(enFuture).toContain("resets in 42m");
    expect(enFuture).toContain(futureIso);

    const zhFuture = formatResult(futureResult, "zh", false, nowMs);
    expect(zhFuture).toContain("将于 42 分钟 后重置");
    expect(zhFuture).toContain(futureIso);

    const pastResult: CheckResult = {
      ...futureResult,
      coverage: {
        complete: false,
        missing: ["meta"],
        reason: "rate-limit",
        rateLimitResetAt: nowMs - 5000,
      },
      resetAt: undefined,
    };
    const enPast = formatResult(pastResult, "en", false, nowMs);
    expect(enPast).toContain("Ran out of GitHub API quota. Set GITHUB_TOKEN");
    expect(enPast).not.toContain("resets in");

    const zhPast = formatResult(pastResult, "zh", false, nowMs);
    expect(zhPast).toContain("GitHub API 额度不够。设置 GITHUB_TOKEN");
    expect(zhPast).not.toContain("后重置");
  });
});

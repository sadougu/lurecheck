import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Checker } from "../src/check.js";
import type { HttpResponse, Transport } from "../src/github/http.js";
import { runHookOnInput } from "../src/hook.js";

import { formatUpdateIocSummary } from "../src/i18n.js";
import { formatResult, formatScanReport } from "../src/report.js";
import type { CheckResult, Evidence, FailureReason, ScannedEntry, ScanReport } from "../src/types.js";

function ageCacheFiles(cacheDir: string, ageMs: number): number {
  const httpDir = join(cacheDir, "http");
  const targetTs = Date.now() - ageMs;
  for (const file of readdirSync(httpDir)) {
    const full = join(httpDir, file);
    const entry = JSON.parse(readFileSync(full, "utf8")) as { fetchedAt: number };
    entry.fetchedAt = targetTs;
    writeFileSync(full, JSON.stringify(entry));
  }
  return targetTs;
}

function makeRepoTransport(overrides?: {
  onUrl?: (url: string, headers: Record<string, string>) => HttpResponse | Promise<HttpResponse> | null;
}) {
  let networkCalls = 0;
  const transport: Transport = async (url, headers): Promise<HttpResponse> => {
    networkCalls++;
    if (overrides?.onUrl) {
      const custom = await overrides.onUrl(url, headers);
      if (custom) return custom;
    }
    if (url.endsWith("/repos/acme/demo")) {
      return {
        status: 200,
        headers: { etag: '"v1"' },
        body: JSON.stringify({
          full_name: "acme/demo",
          owner: { login: "acme", type: "User" },
          name: "demo",
          description: "demo repo",
          fork: false,
          archived: false,
          stargazers_count: 10,
          forks_count: 1,
          subscribers_count: 1,
          open_issues_count: 0,
          has_issues: true,
          topics: [],
          language: "TypeScript",
          created_at: "2024-01-01T00:00:00Z",
          pushed_at: "2026-11-01T00:00:00Z",
          default_branch: "main",
          size: 10,
        }),
      };
    }
    if (url.includes("/readme")) return { status: 200, headers: {}, body: "# demo" };
    if (url.includes("/commits")) return { status: 200, headers: {}, body: "[]" };
    if (url.includes("/git/trees/")) return { status: 200, headers: {}, body: '{"truncated":false,"tree":[]}' };
    if (url.includes("/releases")) return { status: 200, headers: {}, body: "[]" };
    if (url.includes("/users/acme")) {
      return {
        status: 200,
        headers: {},
        body: '{"login":"acme","type":"User","created_at":"2020-01-01T00:00:00Z","followers":10,"public_repos":5}',
      };
    }
    if (url.includes("/search/repositories")) return { status: 200, headers: {}, body: '{"items":[]}' };
    return { status: 404, headers: {}, body: '{"message":"Not Found"}' };
  };
  return {
    transport,
    get networkCalls() {
      return networkCalls;
    },
    resetCalls() {
      networkCalls = 0;
    },
  };
}

describe("formatResult diagnostics and bilingual hints", () => {
  const baseResult: CheckResult = {
    target: "acme/demo",
    repo: "acme/demo",
    verdict: "incomplete",
    score: 0,
    evidence: [],
    trust: [],
    coverage: { complete: false, missing: ["meta"], reason: "rate-limit", resetAt: "2026-12-25T21:00:00.000Z" },
    failureReason: "rate-limit",
    resetAt: "2026-12-25T21:00:00.000Z",
    apiCalls: 1,
    checkedAt: "2026-12-25T20:00:00.000Z",
  };

  it("omits score 0/100 on incomplete verdicts and shows quota reset time in en and zh", () => {
    const en = formatResult(baseResult, "en");
    expect(en).not.toContain("score 0/100");
    expect(en).toContain("2026-12-25T21:00:00.000Z");
    expect(en).toContain("GITHUB_TOKEN");
    expect(en).toContain("gh auth login");
    expect(en).toContain("running MCP server");
    expect(en).toContain("requires restart for MCP");

    const zh = formatResult(baseResult, "zh");
    expect(zh).not.toContain("风险分 0/100");
    expect(zh).toContain("2026-12-25T21:00:00.000Z");
    expect(zh).toContain("GITHUB_TOKEN");
    expect(zh).toContain("gh auth login");
    expect(zh).toContain("运行中的 MCP 服务会自动生效");
    expect(zh).toContain("MCP 需重启生效");
  });

  it("omits Coverage: complete on not-found and error verdicts", () => {
    const notFound: CheckResult = {
      ...baseResult,
      verdict: "not-found",
      coverage: { complete: true, missing: [] },
      failureReason: undefined,
      resetAt: undefined,
      unauthenticated: true,
    };
    const enNotFound = formatResult(notFound, "en");
    expect(enNotFound).not.toContain("Coverage: complete");
    expect(enNotFound).not.toContain("score 0/100");
    expect(enNotFound).toContain("private");
    expect(enNotFound).toContain("GITHUB_TOKEN");

    const zhNotFound = formatResult(notFound, "zh");
    expect(zhNotFound).not.toContain("覆盖：数据完整");
    expect(zhNotFound).toContain("私有仓库");

    const errResult: CheckResult = {
      ...baseResult,
      verdict: "error",
      coverage: { complete: true, missing: [] },
      failureReason: "network",
      resetAt: undefined,
      error: 'Network error while looking up npm package "demo".',
    };
    expect(formatResult(errResult, "en")).not.toContain("Coverage: complete");
    expect(formatResult(errResult, "zh")).not.toContain("覆盖：数据完整");
  });

  it("renders bilingual recovery hints for every failure category", () => {
    const reasons: FailureReason[] = [
      "rate-limit",
      "budget",
      "token-invalid",
      "forbidden",
      "legal-unavailable",
      "network",
      "timeout",
      "server-error",
    ];
    for (const reason of reasons) {
      const r: CheckResult = {
        ...baseResult,
        verdict: "incomplete",
        failureReason: reason,
        coverage: { complete: false, missing: ["meta"], reason },
        resetAt: reason === "rate-limit" ? "2026-12-25T21:00:00.000Z" : undefined,
      };
      const en = formatResult(r, "en");
      const zh = formatResult(r, "zh");
      expect(en.split("\n").length).toBeGreaterThan(4);
      expect(zh.split("\n").length).toBeGreaterThan(4);
      expect(en).not.toEqual(zh);
    }
  });

  it("strips untrusted ANSI escapes, bidi overrides, and newlines in formatResult while keeping legitimate color codes", () => {
    const poisoned: CheckResult = {
      ...baseResult,
      target: "acme/\x1b[31mbad\x1b[0m\nTARGET_LINE",
      repo: "acme/\x1b]8;;https://evil.test\x07badge-demo\x1b]8;;\x07\u202e\nREPO_LINE",
      verdict: "high",
      score: 100,
      error: "err\x1b[31mRED\x1b[0m\r\nERR_LINE",
      coverage: { complete: true, missing: [] },
      failureReason: undefined,
      resetAt: undefined,
      evidence: [
        {
          ruleId: "FAKE_METRIC_BADGES",
          severity: "critical",
          weight: 100,
          title: {
            en: "Fake badge \x1b[32mANSI_TITLE\x1b[0m\nTITLE_LINE",
            zh: "伪造徽章 \x1b[32mANSI_TITLE\x1b[0m\nTITLE_LINE",
          },
          detail: {
            en: "Static badges such as downloads-10k\x1b[32mANSI_MARKER\x1b[0m\nINJECTED_LINE\u202e",
            zh: "像 downloads-10k\x1b[32mANSI_MARKER\x1b[0m\nINJECTED_LINE\u202e",
          },
        },
      ],
    };

    const plain = formatResult(poisoned, "en", false);
    expect(plain).not.toContain("\x1b");
    expect(plain).not.toContain("\u202e");
    expect(plain).not.toMatch(/\r?\nINJECTED_LINE/);
    expect(plain).not.toMatch(/\r?\nTITLE_LINE/);
    expect(plain).not.toMatch(/\r?\nREPO_LINE/);
    expect(plain).not.toMatch(/\r?\nERR_LINE/);
    expect(plain).toContain("downloads-10kANSI_MARKER INJECTED_LINE");

    const colored = formatResult(poisoned, "en", true);
    // Legitimate lurecheck ANSI styling is preserved.
    expect(colored).toContain("\x1b[31m");
    expect(colored).toContain("\x1b[2m");
    // Untrusted ANSI sequence from repository data is NOT present.
    expect(colored).not.toContain("\x1b[32mANSI_MARKER\x1b[0m");
    expect(colored).not.toContain("\x1b]8;;");
    expect(colored).not.toMatch(/\r?\nINJECTED_LINE/);
  });

  it("renders missing: ioc and stale IOC notices with update-ioc hint in both English and Chinese", () => {
    const missingIoc: CheckResult = {
      ...baseResult,
      verdict: "no-lure-signals",
      failureReason: undefined,
      resetAt: undefined,
      coverage: { complete: false, missing: ["ioc"], reason: "fetch-errors" },
    };
    const enMissing = formatResult(missingIoc, "en");
    expect(enMissing).toContain("missing: known-malicious list");
    expect(enMissing).toContain("lurecheck update-ioc");
    const zhMissing = formatResult(missingIoc, "zh");
    expect(zhMissing).toContain("缺少：已知恶意仓库列表");
    expect(zhMissing).toContain("lurecheck update-ioc");

    const staleIoc: CheckResult = {
      ...baseResult,
      verdict: "no-lure-signals",
      failureReason: undefined,
      resetAt: undefined,
      coverage: {
        complete: true,
        missing: [],
        iocStale: true,
        iocStaleFetchedAt: "2026-12-20T00:00:00.000Z",
      },
    };
    const enStale = formatResult(staleIoc, "en");
    expect(enStale).toContain("IOC list is stale");
    expect(enStale).toContain("2026-12-20T00:00:00.000Z");
    expect(enStale).toContain("lurecheck update-ioc");
    const zhStale = formatResult(staleIoc, "zh");
    expect(zhStale).toContain("IOC");
    expect(zhStale).toContain("已过期");
    expect(zhStale).toContain("2026-12-20T00:00:00.000Z");
    expect(zhStale).toContain("lurecheck update-ioc");
  });
});

describe("Checker end-to-end cache-first fallback and diagnostics", () => {
  it("serves freshly cached repository with zero network calls when rateLimited or budget is zero", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-e2e-"));
    try {
      const mock = makeRepoTransport();
      const checker = new Checker({
        transport: mock.transport,
        cacheDir: dir,
        token: null,
        ioc: null,
        skipRegistry: true,
      });
      const first = await checker.check("acme/demo");
      expect(first.verdict).toBe("no-lure-signals");
      expect(first.apiCalls).toBeGreaterThan(0);

      // Exhaust rate limit on a separate uncached endpoint so gh.rateLimited becomes true.
      const limitTransport: Transport = async (url): Promise<HttpResponse> => {
        if (url.endsWith("/repos/other/limit")) {
          return {
            status: 403,
            headers: {
              "x-ratelimit-resource": "core",
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600),
            },
            body: '{"message":"API rate limit exceeded"}',
          };
        }
        throw new Error(`Unexpected network call for ${url}`);
      };
      const limitedChecker = new Checker({
        transport: limitTransport,
        cacheDir: dir,
        token: null,
        ioc: null,
        skipRegistry: true,
      });
      const limited = await limitedChecker.check("other/limit");
      expect(limited.verdict).toBe("incomplete");
      expect(limited.failureReason).toBe("rate-limit");
      expect(limited.resetAt).toBeTruthy();
      expect(limitedChecker.gh.rateLimited).toBe(true);

      // Now check the freshly cached acme/demo with rateLimited === true: zero network calls!
      const cachedUnderLimit = await limitedChecker.check("acme/demo");
      expect(cachedUnderLimit.verdict).toBe("no-lure-signals");
      expect(cachedUnderLimit.apiCalls).toBe(0);
      expect(cachedUnderLimit.stale).toBeUndefined();

      // And with budget: 0: zero network calls!
      const zeroBudgetChecker = new Checker({
        transport: limitTransport,
        cacheDir: dir,
        token: null,
        ioc: null,
        skipRegistry: true,
        budget: 0,
      });
      const cachedZeroBudget = await zeroBudgetChecker.check("acme/demo");
      expect(cachedZeroBudget.verdict).toBe("no-lure-signals");
      expect(cachedZeroBudget.apiCalls).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("serves bounded stale cache with a warning on 403 rate-limit, 429, 503, and network errors", async () => {
    const scenarios: Array<{ name: string; transport: Transport }> = [
      {
        name: "403 rate-limit",
        transport: async () => ({
          status: 403,
          headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 1800) },
          body: '{"message":"API rate limit exceeded"}',
        }),
      },
      {
        name: "429",
        transport: async () => ({
          status: 429,
          headers: { "retry-after": "60" },
          body: '{"message":"secondary rate limit"}',
        }),
      },
      {
        name: "503",
        transport: async () => ({ status: 503, headers: {}, body: "Service Unavailable" }),
      },
      {
        name: "network error",
        transport: async () => {
          throw new TypeError("fetch failed");
        },
      },
    ];

    for (const sc of scenarios) {
      const dir = mkdtempSync(join(tmpdir(), "lurecheck-stale-"));
      try {
        const mock = makeRepoTransport();
        const warm = new Checker({
          transport: mock.transport,
          cacheDir: dir,
          token: null,
          ioc: null,
          skipRegistry: true,
        });
        expect((await warm.check("acme/demo")).verdict).toBe("no-lure-signals");

        // Age cache to 2 hours (expired past 15m TTL, within 24h maxStaleMs).
        ageCacheFiles(dir, 2 * 60 * 60 * 1000);

        const checker = new Checker({
          transport: sc.transport,
          cacheDir: dir,
          token: null,
          ioc: null,
          skipRegistry: true,
        });
        const r = await checker.check("acme/demo");
        // Expired data cannot clear a repository.
        expect(r.verdict, sc.name).toBe("incomplete");
        expect(r.stale, sc.name).toBe(true);
        expect(r.coverage.stale, sc.name).toBe(true);
        expect(r.coverage.staleFetchedAt, sc.name).toBeTruthy();

        const reportEn = formatResult(r, "en");
        expect(reportEn, sc.name).toContain("stale cache");
        const reportZh = formatResult(r, "zh");
        expect(reportZh, sc.name).toContain("过期缓存");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("never lets an expired cache clear a repository, but keeps the risks it shows", async () => {
    const down: Transport = async () => {
      throw new TypeError("fetch failed");
    };
    const zip = "https://raw.githubusercontent.com/acme/demo/main/app.zip";
    const cases: { readme?: string; missing?: boolean; warm: string; stale: string; hook: RegExp }[] = [
      { warm: "no-lure-signals", stale: "incomplete", hook: /Could not fully check acme\/demo/ },
      { missing: true, warm: "not-found", stale: "incomplete", hook: /Could not fully check acme\/demo/ },
      { readme: `${zip} ${zip}`, warm: "high", stale: "high", hook: /"permissionDecision":"deny"/ },
    ];
    for (const c of cases) {
      const dir = mkdtempSync(join(tmpdir(), "lurecheck-stale-hook-"));
      try {
        const mock = makeRepoTransport({
          onUrl: (url) => {
            if (c.missing) return { status: 404, headers: {}, body: "{}" };
            return c.readme && url.includes("/readme") ? { status: 200, headers: {}, body: c.readme } : null;
          },
        });
        const opts = { cacheDir: dir, token: null, ioc: null, skipRegistry: true };
        const input = { tool_name: "Bash", tool_input: { command: "git clone https://github.com/acme/demo" } };
        const warm = await runHookOnInput(input, {
          checker: new Checker({ ...opts, transport: mock.transport }),
          lang: "en",
        });
        expect(warm.results[0]?.verdict).toBe(c.warm);
        ageCacheFiles(dir, 20 * 60 * 60 * 1000);
        const stale = await runHookOnInput(input, { checker: new Checker({ ...opts, transport: down }), lang: "en" });
        expect(stale.results[0]).toMatchObject({ verdict: c.stale, stale: true });
        expect(stale.stdout).toMatch(c.hook);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("attaches invalid-token diagnostic on 401 while completing public checks unauthenticated", async () => {
    const secretToken = "ghp_SUPER_SECRET_DO_NOT_LEAK_12345";
    const mock = makeRepoTransport({
      onUrl: (_url, headers) => {
        if (headers.Authorization) {
          return { status: 401, headers: {}, body: '{"message":"Bad credentials"}' };
        }
        return null;
      },
    });
    const checker = new Checker({
      transport: mock.transport,
      cacheDir: null,
      token: secretToken,
      ioc: null,
      skipRegistry: true,
    });
    const r = await checker.check("acme/demo");
    expect(r.verdict).toBe("no-lure-signals");
    expect(r.tokenInvalid).toBe(true);
    expect(r.coverage.tokenInvalid).toBe(true);

    const en = formatResult(r, "en");
    expect(en).toContain("HTTP 401");
    expect(en).toContain("GITHUB_TOKEN");
    expect(en).not.toContain(secretToken);

    const zh = formatResult(r, "zh");
    expect(zh).toContain("HTTP 401");
    expect(zh).not.toContain(secretToken);
  });

  it("reports access-restricted explanation on 403 and 451 metadata responses instead of NOT FOUND", async () => {
    for (const [status, expectedReason] of [
      [403, "forbidden"],
      [451, "legal-unavailable"],
    ] as const) {
      const transport: Transport = async () => ({
        status,
        headers: {},
        body: status === 403 ? '{"message":"Resource not accessible"}' : '{"message":"Repository access blocked"}',
      });
      const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });
      const r = await checker.check("acme/restricted");
      expect(r.verdict).toBe("incomplete");
      expect(r.failureReason).toBe(expectedReason);
      expect(r.coverage.reason).toBe(expectedReason);
      expect(r.coverage.failures).toEqual([{ collector: "meta", reason: expectedReason, status }]);

      const en = formatResult(r, "en");
      expect(en).not.toContain("NOT FOUND");
      expect(en).not.toContain("score 0/100");
      expect(en).toContain(`HTTP ${status}`);

      const zh = formatResult(r, "zh");
      expect(zh).not.toContain("找不到该仓库");
      expect(zh).toContain(`HTTP ${status}`);
    }
  });

  it("includes private-repo hint on unauthenticated 404 and omits it when authenticated", async () => {
    const transport: Transport = async () => ({ status: 404, headers: {}, body: '{"message":"Not Found"}' });

    const anonChecker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });
    const rAnon = await anonChecker.check("acme/private-repo");
    expect(rAnon.verdict).toBe("not-found");
    expect(rAnon.unauthenticated).toBe(true);
    expect(formatResult(rAnon, "en")).toContain("private repositories");
    expect(formatResult(rAnon, "en")).not.toContain("Coverage: complete");

    const authChecker = new Checker({ transport, cacheDir: null, token: "valid_tok", ioc: null, skipRegistry: true });
    const rAuth = await authChecker.check("acme/missing-repo");
    expect(rAuth.verdict).toBe("not-found");
    expect(rAuth.unauthenticated).toBeUndefined();
    expect(formatResult(rAuth, "en")).not.toContain("private repositories");
  });

  it("normalizes npm lookup failures instead of exposing TypeError: fetch failed, and falls back to stale npm cache when available", async () => {
    const failTransport: Transport = async () => {
      throw new TypeError("fetch failed");
    };
    const failChecker = new Checker({
      transport: failTransport,
      cacheDir: null,
      token: null,
      ioc: null,
      skipRegistry: true,
    });
    const rFail = await failChecker.check("npm:demo-pkg");
    expect(rFail.verdict).toBe("incomplete");
    expect(rFail.failureReason).toBe("network");
    expect(rFail.coverage.complete).toBe(false);
    expect(rFail.coverage.missing).toEqual(["npm"]);
    expect(rFail.coverage.reason).toBe("fetch-errors");
    expect(rFail.error).not.toContain("TypeError");
    expect(rFail.error).not.toContain("fetch failed");
    expect(rFail.error).toContain("retry");
    const en = formatResult(rFail, "en");
    expect(en).not.toContain("TypeError");
    expect(en).not.toContain("Coverage: complete");
    expect(en).toContain("network error");

    const serverErrChecker = new Checker({
      transport: async () => ({ status: 503, headers: {}, body: "Service Unavailable" }),
      cacheDir: null,
      token: null,
      ioc: null,
      skipRegistry: true,
    });
    const r503 = await serverErrChecker.check("npm:demo-pkg");
    expect(r503.verdict).toBe("incomplete");
    expect(r503.failureReason).toBe("server-error");
    expect(r503.coverage.complete).toBe(false);
    expect(r503.coverage.missing).toEqual(["npm"]);
    expect(r503.coverage.reason).toBe("fetch-errors");

    // Now test stale npm cache fallback!
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-npm-stale-"));
    try {
      const repoMock = makeRepoTransport({
        onUrl: (url) => {
          if (url === "https://registry.npmjs.org/demo/latest") return { status: 404, headers: {}, body: "{}" };
          if (url === "https://registry.npmjs.org/demo") {
            return {
              status: 200,
              headers: {},
              body: JSON.stringify({
                "dist-tags": { latest: "1.0.0" },
                versions: { "1.0.0": { repository: "github:acme/demo" } },
              }),
            };
          }
          return null;
        },
      });
      const warm = new Checker({
        transport: repoMock.transport,
        cacheDir: dir,
        token: null,
        ioc: null,
        skipRegistry: true,
      });
      expect((await warm.check("npm:demo")).verdict).toBe("no-lure-signals");

      // Age cache to 7 hours (expired past npm 6h TTL and GitHub 15m TTL, within 24h maxStaleMs).
      ageCacheFiles(dir, 7 * 60 * 60 * 1000);

      const offline = new Checker({
        transport: failTransport,
        cacheDir: dir,
        token: null,
        ioc: null,
        skipRegistry: true,
      });
      const rStale = await offline.check("npm:demo");
      expect(rStale.verdict).toBe("incomplete");
      expect(rStale.stale).toBe(true);
      expect(rStale.coverage.stale).toBe(true);
      expect(formatResult(rStale, "en")).toContain("stale cache");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles PyPI not-found, missing GitHub repository, resolved package display, and network errors", async () => {
    const mock = makeRepoTransport({
      onUrl: (url) => {
        if (url === "https://pypi.org/pypi/missing-py/json") {
          return { status: 404, headers: {}, body: '{"message":"Not Found"}' };
        }
        if (url === "https://pypi.org/pypi/no-repo-py/json") {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              info: { name: "no-repo-py", version: "0.1.0", project_urls: { Homepage: "https://example.com" } },
            }),
          };
        }
        if (url === "https://pypi.org/pypi/demo/json") {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              info: {
                name: "demo",
                version: "1.0.0",
                project_urls: { Source: "https://github.com/acme/demo" },
              },
            }),
          };
        }
        return null;
      },
    });

    const checker = new Checker({
      transport: mock.transport,
      cacheDir: null,
      token: null,
      ioc: null,
      skipRegistry: true,
    });

    const notFound = await checker.check("pypi:missing-py");
    expect(notFound.verdict).toBe("not-found");
    expect(notFound.pypiPackage).toBe("missing-py");
    expect(formatResult(notFound, "en")).toContain("missing-py → no repository found");
    expect(formatResult(notFound, "en")).not.toContain("private repositories");

    const noRepo = await checker.check("pypi:no-repo-py");
    expect(noRepo.verdict).toBe("incomplete");
    expect(noRepo.pypiPackage).toBe("no-repo-py");
    expect(noRepo.coverage.missing).toEqual(["repository"]);

    const ok = await checker.check("https://pypi.org/project/demo/");
    expect(ok.verdict).toBe("no-lure-signals");
    expect(ok.pypiPackage).toBe("demo");
    expect(ok.repo).toBe("acme/demo");
    expect(formatResult(ok, "en")).toContain("demo → acme/demo");

    const failTransport: Transport = async () => {
      throw new TypeError("fetch failed");
    };
    const failChecker = new Checker({
      transport: failTransport,
      cacheDir: null,
      token: null,
      ioc: null,
      skipRegistry: true,
    });
    const err = await failChecker.check("pypi:demo");
    expect(err.verdict).toBe("incomplete");
    expect(err.coverage.reason).toBe("fetch-errors");
    expect(err.pypiPackage).toBe("demo");
    expect(err.failureReason).toBe("network");
    expect(err.error).toContain("PyPI");
    expect(err.error).not.toContain("TypeError");
  });

  it("falls back to stale PyPI cache when offline", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-pypi-stale-"));
    try {
      const repoMock = makeRepoTransport({
        onUrl: (url) => {
          if (url === "https://pypi.org/pypi/demo/json") {
            return {
              status: 200,
              headers: {},
              body: JSON.stringify({
                info: {
                  name: "demo",
                  version: "1.0.0",
                  project_urls: { Source: "https://github.com/acme/demo" },
                },
              }),
            };
          }
          return null;
        },
      });
      const warm = new Checker({
        transport: repoMock.transport,
        cacheDir: dir,
        token: null,
        ioc: null,
        skipRegistry: true,
      });
      expect((await warm.check("pypi:demo")).verdict).toBe("no-lure-signals");

      // Age cache to 7 hours (expired past PyPI 6h TTL and GitHub 15m TTL, within 24h maxStaleMs).
      ageCacheFiles(dir, 7 * 60 * 60 * 1000);

      const failTransport: Transport = async () => {
        throw new TypeError("fetch failed");
      };
      const offline = new Checker({
        transport: failTransport,
        cacheDir: dir,
        token: null,
        ioc: null,
        skipRegistry: true,
      });
      const rStale = await offline.check("pypi:demo");
      expect(rStale.verdict).toBe("incomplete");
      expect(rStale.pypiPackage).toBe("demo");
      expect(rStale.stale).toBe(true);
      expect(rStale.coverage.stale).toBe(true);
      expect(rStale.coverage.staleFetchedAt).toBeDefined();
      expect(formatResult(rStale, "en")).toContain("stale cache");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("score breakdown and localized presentation layer", () => {
  it("displays a qualified banner, signed weights, and threshold legend when no-lure-signals has active risk signals", () => {
    const r: CheckResult = {
      target: "acme/minor",
      repo: "acme/minor",
      verdict: "no-lure-signals",
      score: 18,
      scoreBreakdown: {
        riskTotal: 28,
        trustOffset: -10,
        appliedTrustOffset: -10,
        critical: false,
        thresholds: { review: 30, high: 60 },
      },
      evidence: [
        {
          ruleId: "ARCHIVE_DOWNLOAD_LINK",
          severity: "signal",
          weight: 20,
          title: { en: "README links straight to an archive or executable", zh: "README 直接链接到压缩包或可执行文件" },
          detail: { en: "Linked file: app.zip.", zh: "链接的文件：app.zip。" },
        },
        {
          ruleId: "ISSUES_DISABLED",
          severity: "signal",
          weight: 8,
          title: { en: "Issues are turned off", zh: "Issues 被关闭了" },
          detail: { en: "Nobody can report a problem on this repository.", zh: "别人没法在这个仓库里报告问题。" },
        },
      ],
      trust: [
        {
          ruleId: "ORGANIC_ENGAGEMENT",
          severity: "trust",
          weight: -10,
          title: { en: "People fork, watch and file issues", zh: "有人 fork、关注并提交 issue" },
          detail: {
            en: "10 forks, 5 watchers, 2 open issues/PRs.",
            zh: "10 个 fork、5 个关注者、2 个未关闭的 issue/PR。",
          },
        },
      ],
      coverage: { complete: true, missing: [] },
      apiCalls: 6,
      checkedAt: "2026-12-25T20:00:00.000Z",
    };

    const en = formatResult(r, "en");
    expect(en).not.toContain("NO LURE SIGNALS FOUND");
    expect(en).toContain("BELOW REVIEW THRESHOLD — weak signals only");
    expect(en).toContain("score 18/100");
    expect(en).toContain("+28 risk, -10 trust");
    expect(en).toContain("review ≥ 30, high ≥ 60");
    expect(en).toContain("[+20]");
    expect(en).toContain("[+8]");
    expect(en).toContain("[-10]");

    const zh = formatResult(r, "zh");
    expect(zh).not.toContain("未发现诱饵信号");
    expect(zh).toContain("未达到核实标准 —— 只有较弱的信号");
    expect(zh).toContain("风险分 18/100");
    expect(zh).toContain("风险 +28，信任 -10");
    expect(zh).toContain("核实 ≥ 30，高风险 ≥ 60");
    expect(zh).toContain("[+20]");
    expect(zh).toContain("[-10]");
  });

  it("never calls a result low risk, and says when trust signals are what keeps it below the threshold", () => {
    const evidence = (weight: number, severity: "signal" | "trust" = "signal") => ({
      ruleId: "R",
      severity,
      weight,
      title: { en: "t", zh: "t" },
      detail: { en: "d", zh: "d" },
    });
    const banner = (over: Partial<CheckResult>, lang: "en" | "zh" = "en") => {
      const r: CheckResult = {
        target: "a/b",
        repo: "a/b",
        verdict: "no-lure-signals",
        score: 0,
        evidence: [],
        trust: [],
        coverage: { complete: true, missing: [] },
        apiCalls: 1,
        checkedAt: "",
        ...over,
      };
      return formatResult(r, lang).split("\n")[1]!;
    };
    const offset = { score: 15, evidence: [evidence(25), evidence(30)], trust: [evidence(-40, "trust")] };
    expect(banner(offset)).toContain("risk signals offset by trust signals");
    expect(banner(offset, "zh")).toContain("有风险信号，但被信任信号抵消");
    expect(banner({ score: 20, evidence: [evidence(20)] })).toContain("weak signals only");
    expect(banner({})).toContain("NO LURE SIGNALS FOUND");
    for (const lang of ["en", "zh"] as const)
      expect(banner(offset, lang) + banner({ evidence: [evidence(5)] }, lang)).not.toMatch(
        /low risk|safe|低风险|安全/i,
      );
  });

  it("says when the score is capped", () => {
    const signal = (weight: number) => ({
      ruleId: "R",
      severity: "signal" as const,
      weight,
      title: { en: "t", zh: "t" },
      detail: { en: "d", zh: "d" },
    });
    const r = (weights: number[]): CheckResult => ({
      target: "a/b",
      repo: "a/b",
      verdict: "high",
      score: 99,
      evidence: weights.map(signal),
      trust: [],
      coverage: { complete: true, missing: [] },
      apiCalls: 1,
      checkedAt: "",
    });
    expect(formatResult(r([80, 70]), "en")).toContain("+150 risk, 0 trust, capped at 99");
    expect(formatResult(r([80, 70]), "zh")).toContain("风险 +150，信任 0，最高计 99");
    expect(formatResult(r([60]), "en")).not.toContain("capped");
  });

  it("renders ignored trust signals with a muted indicator and explicit explanation on NPM_REPOSITORY_MISMATCH", () => {
    const r: CheckResult = {
      target: "npm:spoof-pkg",
      repo: "verified-org/real-repo",
      npmPackage: "spoof-pkg",
      verdict: "review",
      score: 40,
      scoreBreakdown: {
        riskTotal: 40,
        trustOffset: -40,
        appliedTrustOffset: 0,
        trustIgnoredReason: "unverified-package-repository",
        critical: false,
        thresholds: { review: 30, high: 60 },
      },
      evidence: [
        {
          ruleId: "NPM_REPOSITORY_MISMATCH",
          severity: "signal",
          weight: 40,
          title: {
            en: 'npm package "spoof-pkg" has no provenance and verified-org/real-repo does not mention it',
            zh: 'npm 包 "spoof-pkg" 没有来源证明，且 verified-org/real-repo 未提及该包',
          },
          detail: { en: "Unverified link.", zh: "链接未验证。" },
        },
      ],
      trust: [
        {
          ruleId: "VERIFIED_ORGANIZATION",
          severity: "trust",
          weight: -40,
          title: {
            en: "Published by a GitHub organization with a verified domain",
            zh: "由已验证域名的 GitHub 组织发布",
          },
          detail: { en: "verified-org.", zh: "verified-org。" },
        },
      ],
      coverage: { complete: true, missing: [] },
      apiCalls: 7,
      checkedAt: "2026-12-25T20:00:00.000Z",
    };

    const en = formatResult(r, "en");
    expect(en).toContain("0 trust (-40 ignored)");
    expect(en).toContain("– Published by a GitHub organization with a verified domain  [-40 ignored]");
    expect(en).not.toContain("✓ Published by a GitHub organization");
    expect(en).toContain("these trust signals do not count");

    const zh = formatResult(r, "zh");
    expect(zh).toContain("信任 0（已忽略 -40）");
    expect(zh).toContain("– 由已验证域名的 GitHub 组织发布  [-40 已忽略]");
    expect(zh).not.toContain("✓ 由已验证域名的 GitHub 组织发布");
    expect(zh).toContain("以上信任信号不计入评分");
  });

  it("maps all 12 collector keys to localized human-readable names in en and zh", () => {
    const allKeys = [
      "meta",
      "readme",
      "commits",
      "tree",
      "releases",
      "starHistory",
      "owner",
      "impersonation",
      "mcpRegistry",
      "npm",
      "repository",
      "timeout",
    ];
    const r: CheckResult = {
      target: "acme/demo",
      repo: "acme/demo",
      verdict: "incomplete",
      score: 0,
      evidence: [],
      trust: [],
      coverage: { complete: false, missing: allKeys, reason: "fetch-errors" },
      apiCalls: 2,
      checkedAt: "2026-12-25T20:00:00.000Z",
    };

    const en = formatResult(r, "en");
    expect(en).toContain("repository metadata");
    expect(en).toContain("star history");
    expect(en).toContain("MCP Registry");
    expect(en).toContain("file tree");
    expect(en).not.toContain("starHistory");
    expect(en).not.toContain("mcpRegistry");

    const zh = formatResult(r, "zh");
    expect(zh).toContain("仓库元数据");
    expect(zh).toContain("提交历史");
    expect(zh).toContain("文件目录树");
    expect(zh).toContain("星标历史");
    expect(zh).toContain("作者资料");
    expect(zh).toContain("仿冒检测");
    expect(zh).toContain("官方 MCP Registry");
    expect(zh).toContain("npm 仓库");
    expect(zh).toContain("关联的 GitHub 仓库");
    expect(zh).toContain("超时未完成的检查");
    for (const rawKey of [
      "meta",
      "commits",
      "tree",
      "releases",
      "starHistory",
      "owner",
      "impersonation",
      "mcpRegistry",
      "repository",
      "timeout",
    ]) {
      expect(zh).not.toContain(rawKey);
    }
  });

  it("replaces '?' on unresolved npm targets and localizes CheckResult errors in zh without English leaks", async () => {
    const noRepoTransport: Transport = async (url): Promise<HttpResponse> => {
      if (url.startsWith("https://registry.npmjs.org/no-repo-pkg")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": {} } }),
        };
      }
      return { status: 404, headers: {}, body: "{}" };
    };
    const checker = new Checker({
      transport: noRepoTransport,
      cacheDir: null,
      token: null,
      ioc: null,
      skipRegistry: true,
    });

    const noRepo = await checker.check("npm:no-repo-pkg");
    expect(noRepo.verdict).toBe("incomplete");
    expect(noRepo.scoreBreakdown).toEqual({
      riskTotal: 0,
      trustOffset: 0,
      appliedTrustOffset: 0,
      critical: false,
      thresholds: { review: 30, high: 60 },
    });

    const noRepoEn = formatResult(noRepo, "en");
    expect(noRepoEn).toContain("no-repo-pkg → no repository found");
    expect(noRepoEn).not.toContain("→ ?");
    expect(noRepoEn).not.toContain("score 0/100");

    const noRepoZh = formatResult(noRepo, "zh");
    expect(noRepoZh).toContain("no-repo-pkg → 未找到关联仓库");
    expect(noRepoZh).not.toContain("→ ?");
    expect(noRepoZh).not.toContain("风险分 0/100");
    expect(noRepoZh).toContain("缺少仓库元数据");
    expect(noRepoZh).toContain("最新版本：1.0.0");
    expect(noRepoZh).toContain("npm provenance：无");
    expect(noRepoZh).toContain("关联的 GitHub 仓库");
    expect(noRepoZh).not.toContain("missing repository metadata");
    expect(noRepoZh).not.toContain("repository");

    const notFound = await checker.check("npm:missing-pkg");
    const notFoundZh = formatResult(notFound, "zh");
    expect(notFoundZh).toContain("未找到该 npm 包");
    expect(notFoundZh).not.toContain("npm package not found");

    const invalid = await checker.check("https://example.com/not-a-repo");
    const invalidZh = formatResult(invalid, "zh");
    expect(invalidZh).toContain("不是有效的 GitHub 仓库、npm 包或 PyPI 包");
    expect(invalidZh).not.toContain("Not a GitHub repository");
  });

  it("distinguishes non-GitHub npm hosts from missing repository metadata and reports latest version and provenance", async () => {
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url === "https://registry.npmjs.org/gitlab-pkg/latest") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            version: "2.4.1",
            repository: { type: "git", url: "git+https://gitlab.com/acme/gitlab-pkg.git" },
            dist: { attestations: { provenance: { predicateType: "https://slsa.dev/provenance/v1" } } },
          }),
        };
      }
      if (url === "https://registry.npmjs.org/no-meta-pkg/latest") {
        return { status: 200, headers: {}, body: JSON.stringify({ version: "0.5.0" }) };
      }
      if (url === "https://registry.npmjs.org/no-meta-pkg") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            "dist-tags": { latest: "0.5.0" },
            versions: { "0.5.0": { version: "0.5.0" } },
          }),
        };
      }
      return { status: 404, headers: {}, body: "{}" };
    };
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });

    const gitlab = await checker.check("npm:gitlab-pkg");
    expect(gitlab.verdict).toBe("incomplete");
    expect(gitlab.repositoryHost).toBe("gitlab.com");
    expect(gitlab.repositoryUrl).toBe("git+https://gitlab.com/acme/gitlab-pkg.git");
    expect(gitlab.latestVersion).toBe("2.4.1");
    expect(gitlab.hasProvenance).toBe(true);
    expect(gitlab.error).toContain("gitlab.com");
    expect(gitlab.error).toContain("2.4.1");
    expect(gitlab.error).toContain("provenance: yes");
    expect(formatResult(gitlab, "en")).toContain("non-GitHub repository on gitlab.com");
    expect(formatResult(gitlab, "zh")).toContain("主机：gitlab.com");
    expect(formatResult(gitlab, "zh")).toContain("最新版本：2.4.1");
    expect(formatResult(gitlab, "zh")).toContain("npm provenance：有");

    const missing = await checker.check("npm:no-meta-pkg");
    expect(missing.verdict).toBe("incomplete");
    expect(missing.repositoryHost).toBeUndefined();
    expect(missing.repositoryUrl).toBeUndefined();
    expect(missing.latestVersion).toBe("0.5.0");
    expect(missing.hasProvenance).toBe(false);
    expect(missing.error).toContain("missing repository metadata");
    expect(missing.error).toContain("0.5.0");
    expect(missing.error).toContain("provenance: no");
    expect(formatResult(missing, "en")).toContain("missing repository metadata");
    expect(formatResult(missing, "zh")).toContain("缺少仓库元数据");
  });

  it("distinguishes non-GitHub PyPI hosts from missing repository metadata and reports latest version", async () => {
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url === "https://pypi.org/pypi/gitlab-py-pkg/json") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            info: {
              name: "gitlab-py-pkg",
              version: "1.8.0",
              project_urls: { Source: "https://gitlab.com/acme/gitlab-py-pkg" },
            },
          }),
        };
      }
      if (url === "https://pypi.org/pypi/no-meta-py-pkg/json") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            info: {
              name: "no-meta-py-pkg",
              version: "0.4.2",
              home_page: null,
              project_urls: null,
            },
          }),
        };
      }
      return { status: 404, headers: {}, body: "{}" };
    };
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });

    const gitlab = await checker.check("pypi:gitlab-py-pkg");
    expect(gitlab.verdict).toBe("incomplete");
    expect(gitlab.pypiPackage).toBe("gitlab-py-pkg");
    expect(gitlab.repositoryHost).toBe("gitlab.com");
    expect(gitlab.repositoryUrl).toBe("https://gitlab.com/acme/gitlab-py-pkg");
    expect(gitlab.latestVersion).toBe("1.8.0");
    expect(gitlab.error).toContain("gitlab.com");
    expect(gitlab.error).toContain("1.8.0");
    expect(formatResult(gitlab, "en")).toContain("non-GitHub repository on gitlab.com");
    expect(formatResult(gitlab, "zh")).toContain("主机：gitlab.com");
    expect(formatResult(gitlab, "zh")).toContain("最新版本：1.8.0");

    const missing = await checker.check("pypi:no-meta-py-pkg");
    expect(missing.verdict).toBe("incomplete");
    expect(missing.pypiPackage).toBe("no-meta-py-pkg");
    expect(missing.repositoryHost).toBeUndefined();
    expect(missing.repositoryUrl).toBeUndefined();
    expect(missing.latestVersion).toBe("0.4.2");
    expect(missing.error).toContain("missing repository metadata");
    expect(missing.error).toContain("0.4.2");
    expect(formatResult(missing, "en")).toContain("missing repository metadata");
    expect(formatResult(missing, "zh")).toContain("缺少仓库元数据");
    expect(formatResult(missing, "zh")).toContain("最新版本：0.4.2");
  });
});

describe("formatScanReport diagnostics and parity with formatResult", () => {
  function makeCheckResult(overrides: Partial<CheckResult> = {}): CheckResult {
    return {
      target: "acme/demo",
      repo: "acme/demo",
      verdict: "no-lure-signals",
      score: 0,
      evidence: [],
      trust: [],
      coverage: { complete: true, missing: [] },
      apiCalls: 5,
      checkedAt: "2026-12-25T20:00:00.000Z",
      ...overrides,
    };
  }

  function makeScanReport(
    entries: Array<{ name: string; result: CheckResult }>,
    over?: Partial<ScanReport>,
  ): ScanReport {
    const scannedEntries: ScannedEntry[] = entries.map(({ name, result }) => ({
      source: "/tmp/.mcp.json",
      agent: "Claude Code",
      kind: "mcp-server",
      name,
      target: result.target,
      repo: result.repo,
      ...(result.npmPackage ? { npmPackage: result.npmPackage } : {}),
      ...(result.pypiPackage ? { pypiPackage: result.pypiPackage } : {}),
      verdict: result.verdict,
      score: result.score,
      result,
    }));
    const verdicts: ScanReport["summary"]["verdicts"] = {};
    for (const e of scannedEntries) {
      verdicts[e.verdict] = (verdicts[e.verdict] ?? 0) + 1;
    }
    return {
      scope: "project",
      scannedAt: "2026-12-25T20:00:00.000Z",
      summary: {
        sources: 1,
        unreadable: 0,
        entries: scannedEntries.length,
        targets: scannedEntries.length,
        uniqueTargets: scannedEntries.length,
        skipped: 0,
        truncated: false,
        uncheckedTargets: 0,
        verdicts,
        worstVerdict: scannedEntries[0]?.verdict ?? null,
      },
      sources: [
        {
          path: "/tmp/.mcp.json",
          agent: "Claude Code",
          kind: "mcp-config",
          entries: scannedEntries,
          skipped: [],
        },
      ],
      results: scannedEntries,
      skipped: [],
      unreadable: [],
      truncated: false,
      uncheckedTargets: [],
      ...over,
    };
  }

  function makeSignal(id: string, weight: number, severity: Evidence["severity"] = "signal"): Evidence {
    return {
      ruleId: id,
      severity,
      weight,
      title: { en: `Signal ${id}`, zh: `信号 ${id}` },
      detail: { en: `Detail ${id}`, zh: `详情 ${id}` },
    };
  }

  it("renders risk signals and trust signals for offset no-lure-signals entries, and ignored-trust notes when trustIgnoredReason is set", () => {
    const offsetResult = makeCheckResult({
      target: "acme/offset",
      repo: "acme/offset",
      verdict: "no-lure-signals",
      score: 15,
      scoreBreakdown: {
        riskTotal: 45,
        trustOffset: -30,
        appliedTrustOffset: -30,
        critical: false,
        thresholds: { review: 30, high: 60 },
      },
      evidence: [makeSignal("ARCHIVE_DOWNLOAD_LINK", 25), makeSignal("ISSUES_DISABLED", 20)],
      trust: [
        {
          ruleId: "VERIFIED_ORGANIZATION",
          severity: "trust",
          weight: -30,
          title: {
            en: "Published by a GitHub organization with a verified domain",
            zh: "由已验证域名的 GitHub 组织发布",
          },
          detail: { en: "acme.", zh: "acme。" },
        },
      ],
    });

    const ignoredTrustResult = makeCheckResult({
      target: "npm:spoof-pkg",
      repo: "verified-org/real-repo",
      npmPackage: "spoof-pkg",
      verdict: "review",
      score: 40,
      scoreBreakdown: {
        riskTotal: 40,
        trustOffset: -40,
        appliedTrustOffset: 0,
        trustIgnoredReason: "unverified-package-repository",
        critical: false,
        thresholds: { review: 30, high: 60 },
      },
      evidence: [makeSignal("NPM_REPOSITORY_MISMATCH", 40)],
      trust: [
        {
          ruleId: "VERIFIED_ORGANIZATION",
          severity: "trust",
          weight: -40,
          title: {
            en: "Published by a GitHub organization with a verified domain",
            zh: "由已验证域名的 GitHub 组织发布",
          },
          detail: { en: "verified-org.", zh: "verified-org。" },
        },
      ],
    });

    const cleanWithTrust = makeCheckResult({
      target: "acme/clean",
      repo: "acme/clean",
      verdict: "no-lure-signals",
      score: 0,
      evidence: [],
      trust: [makeSignal("ESTABLISHED_OWNER", -10, "trust")],
    });

    const report = makeScanReport([
      { name: "offset-srv", result: offsetResult },
      { name: "spoof-srv", result: ignoredTrustResult },
      { name: "clean-srv", result: cleanWithTrust },
    ]);

    const en = formatScanReport(report, "en", false);
    expect(en).toContain("risk signals offset by trust signals, both listed below");
    expect(en).toContain("! Signal ARCHIVE_DOWNLOAD_LINK");
    expect(en).toContain("! Signal ISSUES_DISABLED");
    expect(en).toContain("✓ Published by a GitHub organization with a verified domain");
    expect(en).toContain("– Published by a GitHub organization with a verified domain  [-40 ignored]");
    expect(en).toContain("these trust signals do not count");
    // Clean no-lure-signals entries stay concise without printing trust signals.
    expect(en).not.toContain("Signal ESTABLISHED_OWNER");

    const zh = formatScanReport(report, "zh", false);
    expect(zh).toContain("有风险信号，但被信任信号抵消，见下文");
    expect(zh).toContain("! 信号 ARCHIVE_DOWNLOAD_LINK");
    expect(zh).toContain("✓ 由已验证域名的 GitHub 组织发布");
    expect(zh).toContain("– 由已验证域名的 GitHub 组织发布  [-40 已忽略]");
    expect(zh).toContain("以上信任信号不计入评分");
    expect(zh).not.toContain("信号 ESTABLISHED_OWNER");
  });

  it("shows first 3 risk signals and overflow count when more than 3 risk signals fire", () => {
    const fiveSignals = makeCheckResult({
      target: "acme/noisy",
      repo: "acme/noisy",
      verdict: "high",
      score: 80,
      evidence: [
        makeSignal("R1", 20),
        makeSignal("R2", 20),
        makeSignal("R3", 15),
        makeSignal("R4", 15),
        makeSignal("R5", 10),
      ],
    });
    const fourSignals = makeCheckResult({
      target: "acme/four",
      repo: "acme/four",
      verdict: "review",
      score: 40,
      evidence: [makeSignal("A1", 10), makeSignal("A2", 10), makeSignal("A3", 10), makeSignal("A4", 10)],
    });

    const report = makeScanReport([
      { name: "noisy", result: fiveSignals },
      { name: "four", result: fourSignals },
    ]);

    const en = formatScanReport(report, "en", false);
    expect(en).toContain("! Signal R1");
    expect(en).toContain("! Signal R2");
    expect(en).toContain("! Signal R3");
    expect(en).not.toContain("! Signal R4");
    expect(en).not.toContain("! Signal R5");
    expect(en).toContain("... and 2 more risk signals");
    expect(en).toContain("... and 1 more risk signal");

    const zh = formatScanReport(report, "zh", false);
    expect(zh).toContain("! 信号 R1");
    expect(zh).toContain("! 信号 R3");
    expect(zh).not.toContain("! 信号 R4");
    expect(zh).toContain("……另有 2 条风险信号");
    expect(zh).toContain("……另有 1 条风险信号");
  });

  it("renders localized per-entry diagnostics for GitHub incomplete failures and missing collectors", () => {
    const reasons: FailureReason[] = ["timeout", "forbidden", "legal-unavailable", "server-error", "network", "budget"];
    const entries = reasons.map((reason) => ({
      name: `srv-${reason}`,
      result: makeCheckResult({
        target: `acme/${reason}`,
        repo: `acme/${reason}`,
        verdict: "incomplete",
        failureReason: reason,
        coverage: { complete: false, missing: ["meta", "commits"], reason },
      }),
    }));
    entries.push({
      name: "srv-fetch-errors",
      result: makeCheckResult({
        target: "acme/partial",
        repo: "acme/partial",
        verdict: "incomplete",
        coverage: { complete: false, missing: ["starHistory", "releases"], reason: "fetch-errors" },
      }),
    });

    const report = makeScanReport(entries);
    const en = formatScanReport(report, "en", false);
    expect(en).toContain("timed out");
    expect(en).toContain("HTTP 403");
    expect(en).toContain("HTTP 451");
    expect(en).toContain("5xx server error");
    expect(en).toContain("network error");
    expect(en).toContain("API call budget");
    expect(en).toContain("missing: repository metadata, commit history");
    expect(en).toContain("missing: star history, releases");

    const zh = formatScanReport(report, "zh", false);
    expect(zh).toContain("超时");
    expect(zh).toContain("HTTP 403");
    expect(zh).toContain("HTTP 451");
    expect(zh).toContain("5xx");
    expect(zh).toContain("网络错误");
    expect(zh).toContain("调用预算");
    expect(zh).toContain("缺少：仓库元数据、提交历史");
    expect(zh).toContain("缺少：星标历史、发布版本");
  });

  it("renders PyPI not-found localized error and unauthenticated GitHub private-repo 404 hint", () => {
    const pypiNotFound = makeCheckResult({
      target: "pypi:missing-py",
      repo: null,
      pypiPackage: "missing-py",
      verdict: "not-found",
      error: "PyPI package not found",
      errorLocalized: { en: "PyPI package not found", zh: "未找到该 PyPI 包" },
    });
    const ghUnauthNotFound = makeCheckResult({
      target: "acme/private-repo",
      repo: "acme/private-repo",
      verdict: "not-found",
      unauthenticated: true,
    });
    const ghAuthNotFound = makeCheckResult({
      target: "acme/deleted-repo",
      repo: "acme/deleted-repo",
      verdict: "not-found",
    });

    const report = makeScanReport([
      { name: "py-missing", result: pypiNotFound },
      { name: "gh-private", result: ghUnauthNotFound },
    ]);
    const en = formatScanReport(report, "en", false);
    expect(en).toContain("PyPI package not found");
    expect(en).toContain("private repositories when unauthenticated");
    expect(en).toContain("GITHUB_TOKEN");

    const zh = formatScanReport(report, "zh", false);
    expect(zh).toContain("未找到该 PyPI 包");
    expect(zh).toContain("私有仓库也会返回 404");

    // Authenticated GitHub 404 does not print the private-repo hint.
    const authOnlyReport = makeScanReport([{ name: "gh-deleted", result: ghAuthNotFound }]);
    expect(formatScanReport(authOnlyReport, "en", false)).not.toContain("private repositories");
    expect(formatScanReport(authOnlyReport, "zh", false)).not.toContain("私有仓库");
  });

  it("aggregates and deduplicates yellow footer warnings for stale cache, missing/stale IOC, rate-limit, tokenInvalid, and private-repo 404", () => {
    const staleA = makeCheckResult({
      target: "acme/stale-a",
      repo: "acme/stale-a",
      verdict: "incomplete",
      stale: true,
      tokenInvalid: true,
      failureReason: "rate-limit",
      resetAt: "2026-12-25T22:00:00.000Z",
      coverage: {
        complete: false,
        missing: ["ioc"],
        reason: "rate-limit",
        resetAt: "2026-12-25T22:00:00.000Z",
        stale: true,
        staleFetchedAt: "2026-12-25T18:00:00.000Z",
        tokenInvalid: true,
      },
    });
    const staleB = makeCheckResult({
      target: "acme/stale-b",
      repo: "acme/stale-b",
      verdict: "incomplete",
      stale: true,
      tokenInvalid: true,
      failureReason: "rate-limit",
      resetAt: "2026-12-25T21:00:00.000Z",
      coverage: {
        complete: false,
        missing: ["ioc"],
        reason: "rate-limit",
        resetAt: "2026-12-25T21:00:00.000Z",
        stale: true,
        staleFetchedAt: "2026-12-25T16:00:00.000Z",
        tokenInvalid: true,
      },
    });
    const priv404A = makeCheckResult({
      target: "acme/priv-a",
      repo: "acme/priv-a",
      verdict: "not-found",
      unauthenticated: true,
    });
    const priv404B = makeCheckResult({
      target: "acme/priv-b",
      repo: "acme/priv-b",
      verdict: "not-found",
      unauthenticated: true,
    });

    const report = makeScanReport([
      { name: "stale-a", result: staleA },
      { name: "stale-b", result: staleB },
      { name: "priv-a", result: priv404A },
      { name: "priv-b", result: priv404B },
    ]);

    const colored = formatScanReport(report, "en", true);
    // Yellow ANSI code wraps each footer warning.
    expect(colored).toContain("\x1b[33mServed from stale cache (fetched 2026-12-25T16:00:00.000Z)");
    expect(colored).toContain("\x1b[33mKnown-malicious IOC list could not be loaded");
    expect(colored).toContain("\x1b[33mConfigured GitHub token was rejected (HTTP 401)");
    expect(colored).toContain("\x1b[33mRan out of GitHub API quota (resets at 2026-12-25T21:00:00.000Z)");
    expect(colored).toContain("\x1b[33mGitHub also returns 404 for private repositories when unauthenticated.");
    // Deduplicated: each footer warning appears only once in yellow.
    expect(colored.split("\x1b[33mServed from stale cache").length - 1).toBe(1);
    expect(colored.split("\x1b[33mKnown-malicious IOC list could not be loaded").length - 1).toBe(1);
    expect(colored.split("\x1b[33mConfigured GitHub token was rejected").length - 1).toBe(1);
    expect(colored.split("\x1b[33mGitHub also returns 404 for private repositories").length - 1).toBe(1);
    expect(colored).not.toContain("Coverage: complete");

    // Stale IOC warning picks the oldest iocStaleFetchedAt and renders in en and zh.
    const staleIocReport = makeScanReport([
      {
        name: "ioc-a",
        result: makeCheckResult({
          target: "acme/a",
          repo: "acme/a",
          coverage: { complete: true, missing: [], iocStale: true, iocStaleFetchedAt: "2026-12-22T00:00:00.000Z" },
        }),
      },
      {
        name: "ioc-b",
        result: makeCheckResult({
          target: "acme/b",
          repo: "acme/b",
          coverage: { complete: true, missing: [], iocStale: true, iocStaleFetchedAt: "2026-12-20T00:00:00.000Z" },
        }),
      },
    ]);
    const enStaleIoc = formatScanReport(staleIocReport, "en", true);
    expect(enStaleIoc).toContain("\x1b[33mKnown-malicious IOC list is stale (cached 2026-12-20T00:00:00.000Z)");
    expect(enStaleIoc.split("IOC list is stale").length - 1).toBe(1);

    const zhStaleIoc = formatScanReport(staleIocReport, "zh", true);
    expect(zhStaleIoc).toContain("\x1b[33m已知恶意仓库（IOC）列表已过期（缓存于 2026-12-20T00:00:00.000Z）");
    expect(zhStaleIoc.split("IOC）列表已过期").length - 1).toBe(1);
  });

  it("sanitizes untrusted ANSI escapes, bidi overrides, and newlines in formatScanReport diagnostics and timestamps", () => {
    const poisoned = makeCheckResult({
      target: "acme/poison",
      repo: "acme/poison",
      verdict: "incomplete",
      stale: true,
      error: "err\x1b[31mRED\x1b[0m\nINJECTED_ERR\u202e",
      coverage: {
        complete: false,
        missing: ["meta\x1b[32mBAD\x1b[0m\nINJECTED_KEY"],
        stale: true,
        staleFetchedAt: "2026-12-25\x1b[31mTS\x1b[0m\nINJECTED_TS",
        iocStale: true,
        iocStaleFetchedAt: "2026-12-20\x1b[31mIOC\x1b[0m\nINJECTED_IOC",
      },
    });
    const report = makeScanReport([{ name: "poison", result: poisoned }]);
    const plain = formatScanReport(report, "en", false);
    expect(plain).not.toContain("\x1b");
    expect(plain).not.toContain("\u202e");
    expect(plain).not.toMatch(/\r?\nINJECTED_/);
  });

  it("mentions GitHub repositories, npm packages, and PyPI packages in the empty-scan message in en and zh", () => {
    const emptyReport = makeScanReport([]);
    const en = formatScanReport(emptyReport, "en", false);
    expect(en).toContain("GitHub repositories");
    expect(en).toContain("npm packages");
    expect(en).toContain("PyPI packages");

    const zh = formatScanReport(emptyReport, "zh", false);
    expect(zh).toContain("GitHub 仓库");
    expect(zh).toContain("npm 包");
    expect(zh).toContain("PyPI 包");
  });

  it("localizes scan scopes, neutral skip summaries, empty-targets copy, and unreadable warnings in formatScanReport", () => {
    const baseScan = (overrides: Partial<ScanReport> = {}): ScanReport => ({
      scope: "all",
      scannedAt: "2026-12-25T20:00:00.000Z",
      summary: {
        sources: 1,
        unreadable: 0,
        entries: 0,
        targets: 0,
        uniqueTargets: 0,
        skipped: 0,
        truncated: false,
        uncheckedTargets: 0,
        verdicts: {},
        worstVerdict: null,
      },
      sources: [{ path: "/tmp/.mcp.json", agent: "Claude Code", kind: "mcp-config", entries: [], skipped: [] }],
      results: [],
      skipped: [],
      unreadable: [],
      truncated: false,
      uncheckedTargets: [],
      ...overrides,
    });

    // Scope labels in en and zh
    const scopeCases: Array<[ScanReport["scope"], string, string]> = [
      ["all", "all", "全部"],
      ["user", "user", "用户级"],
      ["project", "project", "项目级"],
      ["explicit", "explicit paths", "指定路径"],
    ];
    for (const [scope, enLabel, zhLabel] of scopeCases) {
      const enOut = formatScanReport(baseScan({ scope }), "en");
      const zhOut = formatScanReport(baseScan({ scope }), "zh");
      expect(enOut.split("\n")[0]).toBe(`lurecheck scan · ${enLabel}`);
      expect(zhOut.split("\n")[0]).toBe(`lurecheck scan · ${zhLabel}`);
    }

    // Empty-targets copy mentions GitHub repositories, npm packages, PyPI packages, and skill directories
    const emptyEn = formatScanReport(baseScan(), "en");
    expect(emptyEn).toContain("GitHub repositories");
    expect(emptyEn).toContain("npm packages");
    expect(emptyEn).toContain("PyPI packages");
    expect(emptyEn).toContain("skill directories");

    const emptyZh = formatScanReport(baseScan(), "zh");
    expect(emptyZh).toContain("GitHub 仓库");
    expect(emptyZh).toContain("npm 包");
    expect(emptyZh).toContain("PyPI 包");
    expect(emptyZh).toContain("技能目录");

    // Skipped container images and remote URLs are not mislabeled as 本地项 in Chinese
    const skippedReport = baseScan({
      summary: {
        sources: 1,
        unreadable: 0,
        entries: 2,
        targets: 0,
        uniqueTargets: 0,
        skipped: 2,
        truncated: false,
        uncheckedTargets: 0,
        verdicts: {},
        worstVerdict: null,
      },
      sources: [
        {
          path: "/tmp/.mcp.json",
          agent: "Claude Code",
          kind: "mcp-config",
          entries: [],
          skipped: [
            {
              source: "/tmp/.mcp.json",
              agent: "Claude Code",
              kind: "mcp-server",
              name: "dockerSrv",
              reason: "unsupported-source",
            },
            {
              source: "/tmp/.mcp.json",
              agent: "Claude Code",
              kind: "mcp-server",
              name: "remoteSrv",
              reason: "non-github-url",
            },
          ],
        },
      ],
      skipped: [
        {
          source: "/tmp/.mcp.json",
          agent: "Claude Code",
          kind: "mcp-server",
          name: "dockerSrv",
          reason: "unsupported-source",
        },
        {
          source: "/tmp/.mcp.json",
          agent: "Claude Code",
          kind: "mcp-server",
          name: "remoteSrv",
          reason: "non-github-url",
        },
      ],
    });
    const skippedZh = formatScanReport(skippedReport, "zh");
    expect(skippedZh).toContain("跳过 2 项");
    expect(skippedZh).not.toContain("本地项");

    // Unreadable warning selects localized error text in zh and English in en
    const unreadableReport = baseScan({
      sources: [],
      summary: {
        sources: 0,
        unreadable: 1,
        entries: 0,
        targets: 0,
        uniqueTargets: 0,
        skipped: 0,
        truncated: false,
        uncheckedTargets: 0,
        verdicts: {},
        worstVerdict: null,
      },
      unreadable: [
        {
          source: "/tmp/broken.json",
          agent: "Claude Code",
          error: "syntax error at line 3",
          errorLocalized: { en: "syntax error at line 3", zh: "第 3 行语法错误" },
        },
      ],
    });
    const unreadableEn = formatScanReport(unreadableReport, "en");
    expect(unreadableEn).toContain("syntax error at line 3");
    const unreadableZh = formatScanReport(unreadableReport, "zh");
    expect(unreadableZh).toContain("第 3 行语法错误");
    expect(unreadableZh).not.toContain("syntax error");

    // update-ioc summary formatting in en and zh (loaded, stale, and empty)
    expect(formatUpdateIocSummary(1200, ["island"], ["community"], "en")).toBe(
      "IOC entries: 1,200 from island, community (stale)",
    );
    expect(formatUpdateIocSummary(1200, ["island"], ["community"], "zh")).toBe(
      "IOC 条目：1,200 条（来源：island、community（已过期））",
    );
    expect(formatUpdateIocSummary(0, [], [], "en")).toBe("IOC entries: 0 from none");
    expect(formatUpdateIocSummary(0, [], [], "zh")).toBe("IOC 条目：0 条（来源：无）");
  });
});

describe("formatScanReport local SKILL.md rendering", () => {
  it("renders local SKILL.md entries and updated footer cleanly in English and Chinese", () => {
    const cleanLocal: CheckResult = {
      target: "local:SKILL.md",
      repo: null,
      verdict: "no-lure-signals",
      score: 0,
      evidence: [],
      trust: [],
      coverage: { complete: true, missing: [] },
      apiCalls: 0,
      checkedAt: "2026-12-29T00:00:00.000Z",
    };
    const report: ScanReport = {
      scope: "explicit",
      scannedAt: "2026-12-29T00:00:00.000Z",
      summary: {
        sources: 1,
        unreadable: 0,
        entries: 1,
        targets: 1,
        uniqueTargets: 1,
        skipped: 0,
        truncated: false,
        uncheckedTargets: 0,
        verdicts: { "no-lure-signals": 1 },
        worstVerdict: "no-lure-signals",
      },
      sources: [
        {
          path: "/tmp/skills/demo/SKILL.md",
          agent: "Explicit",
          kind: "skill-file",
          entries: [
            {
              source: "/tmp/skills/demo/SKILL.md",
              agent: "Explicit",
              kind: "skill",
              name: "demo",
              target: "local:SKILL.md",
              repo: null,
              verdict: "no-lure-signals",
              score: 0,
              result: cleanLocal,
            },
          ],
          skipped: [],
        },
      ],
      results: [
        {
          source: "/tmp/skills/demo/SKILL.md",
          agent: "Explicit",
          kind: "skill",
          name: "demo",
          target: "local:SKILL.md",
          repo: null,
          verdict: "no-lure-signals",
          score: 0,
          result: cleanLocal,
        },
      ],
      skipped: [],
      unreadable: [],
      truncated: false,
      uncheckedTargets: [],
    };

    const en = formatScanReport(report, "en", false);
    expect(en).toContain("demo (skill: local SKILL.md)");
    expect(en).toContain("NO LURE SIGNALS FOUND");
    expect(en).toContain("local SKILL.md lure signals");

    const zh = formatScanReport(report, "zh", false);
    expect(zh).toContain("demo (技能: 本地 SKILL.md)");
    expect(zh).toContain("未发现诱饵信号");
    expect(zh).toContain("本地 SKILL.md 诱饵信号");
  });
});

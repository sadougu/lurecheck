import { describe, expect, it } from "vitest";
import { formatSarif, SARIF_SCHEMA, SARIF_VERSION } from "../src/sarif.js";
import { evaluateExitCode } from "../src/score.js";
import type { CheckResult, Evidence, Verdict } from "../src/types.js";

function makeResult(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    target: "owner/repo",
    repo: "owner/repo",
    verdict: "no-lure-signals",
    score: 0,
    evidence: [],
    trust: [],
    coverage: { complete: true, missing: [] },
    apiCalls: 2,
    checkedAt: "2026-12-13T00:00:00Z",
    ...overrides,
  };
}

const CRITICAL_EVIDENCE: Evidence = {
  ruleId: "README_ARCHIVE_LURE",
  severity: "critical",
  weight: 100,
  title: { en: "README funnels to archive", zh: "README 引导下载压缩包" },
  detail: { en: "3 of 4 links point to a zip.", zh: "4 个链接有 3 个指向 zip。" },
  data: { archiveLinks: 3 },
};

const SIGNAL_EVIDENCE: Evidence = {
  ruleId: "ISSUES_DISABLED",
  severity: "signal",
  weight: 8,
  title: { en: "Issues are turned off", zh: "Issues 被关闭了" },
  detail: { en: "Nobody can report a problem.", zh: "没人能报告问题。" },
};

const TRUST_EVIDENCE: Evidence = {
  ruleId: "VERIFIED_ORGANIZATION",
  severity: "trust",
  weight: -40,
  title: { en: "Verified organization", zh: "已验证组织" },
  detail: { en: "GitHub org has a verified domain.", zh: "GitHub 组织已验证域名。" },
};

describe("formatSarif", () => {
  it("emits valid SARIF 2.1.0 with critical->error, signal->warning, and never emits trust items as alerts", () => {
    const results: CheckResult[] = [
      makeResult({
        target: "evil/lure",
        repo: "evil/lure",
        verdict: "high",
        score: 100,
        evidence: [CRITICAL_EVIDENCE, SIGNAL_EVIDENCE],
        trust: [TRUST_EVIDENCE],
      }),
      makeResult({
        target: "good/repo",
        repo: "good/repo",
        verdict: "no-lure-signals",
        score: 0,
        evidence: [],
        trust: [TRUST_EVIDENCE],
      }),
    ];

    const sarif = formatSarif(results, { version: "0.1.5", lang: "en" });

    expect(sarif.$schema).toBe(SARIF_SCHEMA);
    expect(sarif.version).toBe(SARIF_VERSION);
    expect(sarif.runs).toHaveLength(1);

    const run = sarif.runs[0]!;
    expect(run.tool.driver.name).toBe("lurecheck");
    expect(run.tool.driver.version).toBe("0.1.5");
    expect(run.tool.driver.rules.map((r) => r.id)).toEqual(["README_ARCHIVE_LURE", "ISSUES_DISABLED"]);
    expect(run.tool.driver.rules[0]?.defaultConfiguration?.level).toBe("error");
    expect(run.tool.driver.rules[1]?.defaultConfiguration?.level).toBe("warning");

    expect(run.results).toHaveLength(2);
    expect(run.results[0]).toMatchObject({
      ruleId: "README_ARCHIVE_LURE",
      level: "error",
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: "evil/lure" },
            region: { startLine: 1 },
          },
          logicalLocations: [{ name: "evil/lure", fullyQualifiedName: "evil/lure", kind: "repository" }],
        },
      ],
      properties: {
        target: "evil/lure",
        repo: "evil/lure",
        verdict: "high",
        score: 100,
        severity: "critical",
        weight: 100,
        data: { archiveLinks: 3 },
      },
    });
    expect(run.results[0]?.partialFingerprints?.primaryLocationLineHash).toMatch(/^[a-f0-9]{32}$/);
    expect(run.results[1]?.level).toBe("warning");
    expect(run.results.some((r) => r.ruleId === "VERIFIED_ORGANIZATION")).toBe(false);
    expect(run.properties).toEqual({
      worstVerdict: "high",
      checkedTargets: 2,
      verdicts: { high: 1, "no-lure-signals": 1 },
    });
  });

  it("deduplicates driver rules across multiple targets and attaches target file origins when available", () => {
    const origins = new Map([
      ["evil/one", { file: "ci/targets.txt", line: 3 }],
      ["evil/two", { file: "ci/targets.txt", line: 7 }],
    ]);
    const sarif = formatSarif(
      [
        makeResult({ target: "evil/one", repo: "evil/one", verdict: "review", score: 35, evidence: [SIGNAL_EVIDENCE] }),
        makeResult({ target: "evil/two", repo: "evil/two", verdict: "review", score: 35, evidence: [SIGNAL_EVIDENCE] }),
      ],
      { version: "0.1.5", lang: "en", targetOrigins: origins },
    );

    const run = sarif.runs[0]!;
    expect(run.tool.driver.rules).toHaveLength(1);
    expect(run.results).toHaveLength(2);
    expect(run.results[0]?.locations[0]?.physicalLocation).toEqual({
      artifactLocation: { uri: "ci/targets.txt" },
      region: { startLine: 3 },
    });
    expect(run.results[1]?.locations[0]?.physicalLocation).toEqual({
      artifactLocation: { uri: "ci/targets.txt" },
      region: { startLine: 7 },
    });
    expect(run.results[0]?.partialFingerprints?.primaryLocationLineHash).not.toBe(
      run.results[1]?.partialFingerprints?.primaryLocationLineHash,
    );
  });

  it("maps non-risk informational verdicts cleanly to note-level results", () => {
    const sarif = formatSarif(
      [
        makeResult({
          target: "org/rate-limited",
          repo: "org/rate-limited",
          verdict: "incomplete",
          coverage: { complete: false, missing: ["meta", "readme"], reason: "rate-limit" },
          failureReason: "rate-limit",
        }),
        makeResult({
          target: "org/missing",
          repo: "org/missing",
          verdict: "not-found",
          error: "Repository not found",
        }),
        makeResult({
          target: "bad target",
          repo: null,
          verdict: "error",
          error: "Invalid target",
        }),
      ],
      { version: "0.1.5", lang: "en" },
    );

    const run = sarif.runs[0]!;
    expect(run.results.map((r) => ({ ruleId: r.ruleId, level: r.level }))).toEqual([
      { ruleId: "LURECHECK_INCOMPLETE", level: "note" },
      { ruleId: "LURECHECK_NOT_FOUND", level: "note" },
      { ruleId: "LURECHECK_ERROR", level: "note" },
    ]);
    expect(run.tool.driver.rules.map((r) => r.id)).toEqual([
      "LURECHECK_INCOMPLETE",
      "LURECHECK_NOT_FOUND",
      "LURECHECK_ERROR",
    ]);
  });
});

describe("evaluateExitCode", () => {
  const verdictCases: Verdict[] = [
    "no-lure-signals",
    "not-found",
    "error",
    "incomplete",
    "review",
    "high",
    "known-malicious",
  ];

  it("preserves legacy EXIT_CODES when failOn is omitted", () => {
    expect(evaluateExitCode([{ verdict: "no-lure-signals" }])).toBe(0);
    expect(evaluateExitCode([{ verdict: "not-found" }])).toBe(1);
    expect(evaluateExitCode([{ verdict: "error" }])).toBe(1);
    expect(evaluateExitCode([{ verdict: "review" }])).toBe(2);
    expect(evaluateExitCode([{ verdict: "high" }])).toBe(3);
    expect(evaluateExitCode([{ verdict: "known-malicious" }])).toBe(3);
    expect(evaluateExitCode([{ verdict: "incomplete" }])).toBe(4);
  });

  it("always returns 0 for --fail-on none", () => {
    for (const verdict of verdictCases) {
      expect(evaluateExitCode([{ verdict }], "none")).toBe(0);
    }
  });

  it("gates according to VERDICT_RANK thresholds", () => {
    expect(evaluateExitCode([{ verdict: "review" }], "high")).toBe(0);
    expect(evaluateExitCode([{ verdict: "incomplete" }], "high")).toBe(0);
    expect(evaluateExitCode([{ verdict: "high" }], "high")).toBe(3);
    expect(evaluateExitCode([{ verdict: "known-malicious" }], "high")).toBe(3);

    expect(evaluateExitCode([{ verdict: "incomplete" }], "review")).toBe(0);
    expect(evaluateExitCode([{ verdict: "review" }], "review")).toBe(2);
    expect(evaluateExitCode([{ verdict: "high" }], "review")).toBe(3);

    expect(evaluateExitCode([{ verdict: "error" }], "incomplete")).toBe(0);
    expect(evaluateExitCode([{ verdict: "incomplete" }], "incomplete")).toBe(4);
    expect(evaluateExitCode([{ verdict: "review" }], "incomplete")).toBe(2);

    expect(evaluateExitCode([{ verdict: "high" }], "known-malicious")).toBe(0);
    expect(evaluateExitCode([{ verdict: "known-malicious" }], "known-malicious")).toBe(3);
  });
});

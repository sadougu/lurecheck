import type { CheckResult, Coverage, Evidence, FailureReason, RepoData, ScoreBreakdown, Verdict } from "./types.js";

export const HIGH_THRESHOLD = 60;
export const REVIEW_THRESHOLD = 30;

export interface ScoreThresholds {
  review: number;
  high: number;
}

export function resolveThresholds(thresholds?: Partial<ScoreThresholds>): ScoreThresholds {
  return {
    review: thresholds?.review ?? REVIEW_THRESHOLD,
    high: thresholds?.high ?? HIGH_THRESHOLD,
  };
}

export function emptyScoreBreakdown(thresholds?: Partial<ScoreThresholds>): ScoreBreakdown {
  const resolved = resolveThresholds(thresholds);
  return {
    riskTotal: 0,
    trustOffset: 0,
    appliedTrustOffset: 0,
    critical: false,
    thresholds: resolved,
  };
}

/** The package claims a repository that does not know it, so that repository's good name says nothing about the package. */
function hasUnverifiedPackageLink(evidence: Evidence[]): boolean {
  return evidence.some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH" || e.ruleId === "PYPI_REPOSITORY_MISMATCH");
}

export function deriveScoreBreakdown(
  r: Pick<CheckResult, "evidence" | "trust">,
  thresholds?: Partial<ScoreThresholds>,
): ScoreBreakdown {
  const resolved = resolveThresholds(thresholds);
  const riskTotal = r.evidence.filter((e) => e.severity === "signal").reduce((s, e) => s + e.weight, 0);
  const trustIgnored = hasUnverifiedPackageLink(r.evidence);
  const trustOffset = r.trust.reduce((s, e) => s + e.weight, 0);
  const appliedTrustOffset = trustIgnored ? 0 : trustOffset;
  const critical = r.evidence.some((e) => e.severity === "critical");
  return {
    riskTotal,
    trustOffset,
    appliedTrustOffset,
    ...(trustIgnored && trustOffset !== 0 ? { trustIgnoredReason: "unverified-package-repository" as const } : {}),
    critical,
    thresholds: resolved,
  };
}

/** Collectors whose absence means a "no signals" result cannot be trusted. */
const ESSENTIAL = ["meta", "readme", "commits", "tree"];

const REASON_PRIORITY: FailureReason[] = [
  "rate-limit",
  "forbidden",
  "legal-unavailable",
  "token-invalid",
  "budget",
  "timeout",
  "server-error",
  "network",
];

function primaryReason(data: RepoData, missing: string[]): Coverage["reason"] {
  if (data.rateLimited) return "rate-limit";
  const failures = data.failures ?? [];
  if (failures.length > 0) {
    const metaFailure = failures.find((f) => f.collector === "meta");
    if (metaFailure) return metaFailure.reason;
    for (const r of REASON_PRIORITY) {
      if (failures.some((f) => f.reason === r)) return r;
    }
    return failures[0]!.reason;
  }
  return missing.length > 0 ? "fetch-errors" : undefined;
}

export function coverageOf(data: RepoData): Coverage {
  const missing = [...new Set(data.missing)];
  const reason = primaryReason(data, missing);
  return {
    complete: missing.length === 0,
    missing,
    ...(reason ? { reason } : {}),
    ...(data.failures && data.failures.length > 0 ? { failures: data.failures } : {}),
    ...(data.resetAt ? { resetAt: data.resetAt } : {}),
    ...(data.stale ? { stale: true } : {}),
    ...(data.staleFetchedAt ? { staleFetchedAt: data.staleFetchedAt } : {}),
    ...(data.iocStale ? { iocStale: true } : {}),
    ...(data.iocStaleFetchedAt ? { iocStaleFetchedAt: data.iocStaleFetchedAt } : {}),
    ...(data.tokenInvalid ? { tokenInvalid: true } : {}),
  };
}

export function decide(
  data: RepoData,
  evidence: Evidence[],
  opts: { thresholds?: Partial<ScoreThresholds> } = {},
): {
  verdict: Verdict;
  score: number;
  scoreBreakdown: ScoreBreakdown;
  risk: Evidence[];
  trust: Evidence[];
  coverage: Coverage;
} {
  const thresholds = resolveThresholds(opts.thresholds);
  const risk = evidence.filter((e) => e.severity !== "trust").sort((a, b) => b.weight - a.weight);
  const trust = evidence.filter((e) => e.severity === "trust");
  const coverage = coverageOf(data);

  const scoreBreakdown = deriveScoreBreakdown({ evidence: risk, trust }, thresholds);
  const score = scoreBreakdown.critical
    ? 100
    : Math.max(0, Math.min(99, scoreBreakdown.riskTotal + scoreBreakdown.appliedTrustOffset));

  let verdict: Verdict;
  if (data.ioc) verdict = "known-malicious";
  // Expired cache can still prove a risk, but it cannot clear a repository: it may have changed since.
  else if (data.notFound) verdict = data.stale ? "incomplete" : "not-found";
  else if (!data.meta) verdict = "incomplete";
  else if (scoreBreakdown.critical || score >= thresholds.high) verdict = "high";
  else if (score >= thresholds.review) verdict = "review";
  else if (data.stale || coverage.missing.some((m) => ESSENTIAL.includes(m))) verdict = "incomplete";
  else verdict = "no-lure-signals";

  return { verdict, score, scoreBreakdown, risk, trust, coverage };
}

export function decideLocal(
  evidence: Evidence[],
  opts: { thresholds?: Partial<ScoreThresholds> } = {},
): {
  verdict: Verdict;
  score: number;
  scoreBreakdown: ScoreBreakdown;
  risk: Evidence[];
  trust: Evidence[];
  coverage: Coverage;
  apiCalls: 0;
} {
  const thresholds = resolveThresholds(opts.thresholds);
  const risk = evidence.filter((e) => e.severity !== "trust").sort((a, b) => b.weight - a.weight);
  const trust = evidence.filter((e) => e.severity === "trust");
  const coverage: Coverage = { complete: true, missing: [] };

  const scoreBreakdown = deriveScoreBreakdown({ evidence: risk, trust }, thresholds);
  const score = scoreBreakdown.critical
    ? 100
    : Math.max(0, Math.min(99, scoreBreakdown.riskTotal + scoreBreakdown.appliedTrustOffset));

  let verdict: Verdict;
  if (scoreBreakdown.critical || score >= thresholds.high) verdict = "high";
  else if (score >= thresholds.review) verdict = "review";
  else verdict = "no-lure-signals";

  return { verdict, score, scoreBreakdown, risk, trust, coverage, apiCalls: 0 };
}

export const EXIT_CODES: Record<Verdict, number> = {
  "no-lure-signals": 0,
  error: 1,
  "not-found": 1,
  review: 2,
  high: 3,
  "known-malicious": 3,
  incomplete: 4,
};

/** Higher is worse; used to pick the worst result when one command touches several repos. */
export const VERDICT_RANK: Record<Verdict, number> = {
  "known-malicious": 6,
  high: 5,
  review: 4,
  incomplete: 3,
  error: 2,
  "not-found": 1,
  "no-lure-signals": 0,
};

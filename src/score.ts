import type { Coverage, Evidence, FailureReason, RepoData, Verdict } from "./types.js";

export const HIGH_THRESHOLD = 60;
export const REVIEW_THRESHOLD = 30;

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
): { verdict: Verdict; score: number; risk: Evidence[]; trust: Evidence[]; coverage: Coverage } {
  const risk = evidence.filter((e) => e.severity !== "trust").sort((a, b) => b.weight - a.weight);
  const trust = evidence.filter((e) => e.severity === "trust");
  const coverage = coverageOf(data);

  const signalScore = risk.filter((e) => e.severity === "signal").reduce((s, e) => s + e.weight, 0);
  // If an npm or PyPI package claims an unrelated repo without verification, that repo's trust must not mask the mismatch.
  const unverifiedPackageLink = risk.some(
    (e) => e.ruleId === "NPM_REPOSITORY_MISMATCH" || e.ruleId === "PYPI_REPOSITORY_MISMATCH",
  );
  const trustScore = unverifiedPackageLink ? 0 : trust.reduce((s, e) => s + e.weight, 0);
  const critical = risk.some((e) => e.severity === "critical");
  const score = critical ? 100 : Math.max(0, Math.min(99, signalScore + trustScore));

  let verdict: Verdict;
  if (data.ioc) verdict = "known-malicious";
  // Expired cache can still prove a risk, but it cannot clear a repository: it may have changed since.
  else if (data.notFound) verdict = data.stale ? "incomplete" : "not-found";
  else if (!data.meta) verdict = "incomplete";
  else if (critical || score >= HIGH_THRESHOLD) verdict = "high";
  else if (score >= REVIEW_THRESHOLD) verdict = "review";
  else if (data.stale || coverage.missing.some((m) => ESSENTIAL.includes(m))) verdict = "incomplete";
  else verdict = "no-lure-signals";

  return { verdict, score, risk, trust, coverage };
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

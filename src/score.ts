import type { Coverage, Evidence, RepoData, Verdict } from "./types.js";

export const HIGH_THRESHOLD = 60;
export const REVIEW_THRESHOLD = 30;

/** Collectors whose absence means a "no signals" result cannot be trusted. */
const ESSENTIAL = ["meta", "readme", "commits", "tree"];

export function coverageOf(data: RepoData): Coverage {
  const missing = [...new Set(data.missing)];
  return {
    complete: missing.length === 0,
    missing,
    ...(missing.length > 0 ? { reason: data.rateLimited ? ("rate-limit" as const) : ("fetch-errors" as const) } : {}),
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
  // If an npm package claims an unrelated repo with no provenance, that repo's trust must not mask the mismatch.
  const unverifiedNpmLink = risk.some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH");
  const trustScore = unverifiedNpmLink ? 0 : trust.reduce((s, e) => s + e.weight, 0);
  const critical = risk.some((e) => e.severity === "critical");
  const score = critical ? 100 : Math.max(0, Math.min(99, signalScore + trustScore));

  let verdict: Verdict;
  if (data.ioc) verdict = "known-malicious";
  else if (data.notFound) verdict = "not-found";
  else if (!data.meta) verdict = "incomplete";
  else if (critical || score >= HIGH_THRESHOLD) verdict = "high";
  else if (score >= REVIEW_THRESHOLD) verdict = "review";
  else if (coverage.missing.some((m) => ESSENTIAL.includes(m))) verdict = "incomplete";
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

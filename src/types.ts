export type Lang = "en" | "zh";

export interface Localized {
  en: string;
  zh: string;
}

/** critical: decisive on its own. signal: adds to the risk score. trust: lowers it. */
export type Severity = "critical" | "signal" | "trust";

export interface Evidence {
  ruleId: string;
  severity: Severity;
  /** Points added to the risk score (negative for trust signals). Critical rules force a high verdict. */
  weight: number;
  title: Localized;
  detail: Localized;
  data?: Record<string, unknown>;
}

export type Verdict = "known-malicious" | "high" | "review" | "no-lure-signals" | "incomplete" | "not-found" | "error";

export interface RepoRef {
  owner: string;
  repo: string;
}

export type Target =
  | { kind: "github"; ref: RepoRef; raw: string }
  | { kind: "npm"; name: string; raw: string }
  | { kind: "pypi"; name: string; raw: string };

export type FailureReason =
  | "rate-limit"
  | "budget"
  | "token-invalid"
  | "forbidden"
  | "legal-unavailable"
  | "network"
  | "timeout"
  | "server-error";

export interface FailureDetail {
  collector: string;
  reason: FailureReason;
  status?: number;
}

export interface Coverage {
  complete: boolean;
  missing: string[];
  reason?: "rate-limit" | "fetch-errors" | FailureReason;
  failures?: FailureDetail[];
  /** ISO timestamp when the GitHub core quota resets, if known. */
  resetAt?: string;
  /** True when at least one response was served from stale disk cache. */
  stale?: boolean;
  /** ISO timestamp of the oldest stale cached response used. */
  staleFetchedAt?: string;
  /** True when at least one IOC source was served from expired disk cache. */
  iocStale?: boolean;
  /** ISO timestamp of the oldest stale cached IOC source used. */
  iocStaleFetchedAt?: string;
  /** True when the configured GitHub token was rejected (HTTP 401). */
  tokenInvalid?: boolean;
}

export type TrustIgnoredReason = "unverified-package-repository";

export interface ScoreBreakdown {
  /** Sum of non-critical risk signal weights. */
  riskTotal: number;
  /** Raw sum of trust signal weights (0 or negative). */
  trustOffset: number;
  /** Effective trust offset applied to the score (0 when trust is ignored). */
  appliedTrustOffset: number;
  /** Reason why trustOffset was ignored, when applicable. */
  trustIgnoredReason?: TrustIgnoredReason;
  /** Whether a decisive (critical) rule fired and forced score to 100. */
  critical: boolean;
  /** Score thresholds used to classify review and high risk. */
  thresholds: {
    review: number;
    high: number;
  };
}

export interface CheckResult {
  target: string;
  repo: string | null;
  npmPackage?: string;
  pypiPackage?: string;
  verdict: Verdict;
  score: number;
  /** Additive breakdown of how the risk score was computed. */
  scoreBreakdown?: ScoreBreakdown;
  evidence: Evidence[];
  trust: Evidence[];
  coverage: Coverage;
  apiCalls: number;
  checkedAt: string;
  error?: string;
  /** Localized error message corresponding to `error`, when available. */
  errorLocalized?: Localized;
  /** Structured primary failure reason when the check could not complete cleanly. */
  failureReason?: FailureReason;
  /** ISO timestamp when the GitHub core quota resets, if known. */
  resetAt?: string;
  /** True when at least one response was served from stale disk cache. */
  stale?: boolean;
  /** True when the configured GitHub token was rejected (HTTP 401). */
  tokenInvalid?: boolean;
  /** True when a GitHub repository was not found while running unauthenticated. */
  unauthenticated?: boolean;
  /** Normalized host of a non-GitHub repository declared by an npm package (e.g. `gitlab.com`). */
  repositoryHost?: string;
  /** Raw non-GitHub repository URL declared by an npm package. */
  repositoryUrl?: string;
  /** Latest published version reported by the registry, when known. */
  latestVersion?: string | null;
  /** Whether the latest npm release includes npm provenance attestations. */
  hasProvenance?: boolean;
  /** Policy allowlist entry that cleared a heuristic verdict (never set for known-malicious). */
  allowlistedBy?: string;
  /** Non-critical rule IDs suppressed by active configuration or `--ignore-rule`. */
  suppressedRules?: string[];
}

// ---- local config & skill scan --------------------------------------------

export type ScanScope = "user" | "project" | "all";

export type ScanSourceKind = "mcp-config" | "skill-dir" | "skill-file";

export type ScanEntryKind = "mcp-server" | "skill";

export type SkipReason = "local-only" | "non-github-url" | "unsupported-source" | "no-targets";

export interface DiscoveredSource {
  path: string;
  agent: string;
  kind: ScanSourceKind;
}

export interface ScannedEntry {
  source: string;
  agent: string;
  kind: ScanEntryKind;
  name: string;
  target: string;
  repo: string | null;
  npmPackage?: string;
  pypiPackage?: string;
  verdict: Verdict;
  score: number;
  result: CheckResult;
}

export interface SkippedEntry {
  source: string;
  agent: string;
  kind: ScanEntryKind;
  name: string;
  reason: SkipReason;
}

/** A discovered file that could not be read or parsed, so nothing in it was checked. */
export interface UnreadableSource {
  source: string;
  agent: string;
  error: string;
  /** Localized error message corresponding to `error`, when available. */
  errorLocalized?: Localized;
}

export interface ScanSourceReport {
  path: string;
  agent: string;
  kind: ScanSourceKind;
  entries: ScannedEntry[];
  skipped: SkippedEntry[];
}

export interface ScanSummary {
  sources: number;
  unreadable: number;
  entries: number;
  targets: number;
  uniqueTargets: number;
  skipped: number;
  truncated: boolean;
  uncheckedTargets: number;
  verdicts: Partial<Record<Verdict, number>>;
  worstVerdict: Verdict | null;
}

export interface ScanReport {
  scope: ScanScope | "explicit";
  scannedAt: string;
  /** Resolved project root directory scanned when scope includes "project" ("project" or "all"). */
  cwd?: string;
  summary: ScanSummary;
  sources: ScanSourceReport[];
  results: ScannedEntry[];
  skipped: SkippedEntry[];
  unreadable: UnreadableSource[];
  truncated: boolean;
  uncheckedTargets: string[];
}

// ---- collected data -------------------------------------------------------

export interface RepoMeta {
  fullName: string;
  owner: string;
  ownerType: "User" | "Organization" | string;
  name: string;
  description: string;
  fork: boolean;
  parent: string | null;
  archived: boolean;
  stars: number;
  forks: number;
  watchers: number | null;
  openIssues: number;
  hasIssues: boolean;
  topics: string[];
  createdAt: string;
  defaultBranch: string;
}

export interface OwnerInfo {
  login: string;
  type: string;
  createdAt: string | null;
  followers: number | null;
  publicRepos: number | null;
  isVerified: boolean | null;
  blog: string | null;
}

export interface DailyStars {
  /** ISO date, YYYY-MM-DD */
  date: string;
  count: number;
}

export interface CommitInfo {
  sha: string;
  authorLogin: string | null;
  authorName: string | null;
  message: string;
}

export interface ReleaseAsset {
  name: string;
  uploader: string | null;
}

export interface ReleaseInfo {
  tagName?: string;
  draft: boolean;
  prerelease?: boolean;
  assets: ReleaseAsset[];
}

export interface TreeEntry {
  path: string;
  size: number;
}

export interface TreeInfo {
  truncated: boolean;
  files: TreeEntry[];
}

export interface ImpersonationInfo {
  /** The more popular repository this one appears to copy or mimic. */
  original: string;
  originalStars: number;
  /** "copied-history": a commit SHA from the original exists in this repo. "same-name": only the name matches. */
  method: "copied-history" | "same-name";
  copiedSha?: string;
  ownerDistance?: number;
}

export interface McpRegistryInfo {
  listed: boolean;
  names: string[];
}

export interface NpmInfo {
  name: string;
  repository: RepoRef | null;
  /** Raw non-GitHub repository URL when the package declares one on another host. */
  repositoryUrl?: string;
  /** Normalized host of a non-GitHub repository URL (e.g. `gitlab.com`, `bitbucket.org`). */
  repositoryHost?: string;
  hasProvenance: boolean;
  /** True when the SLSA provenance attestation's source repository matches `repository`. */
  provenanceMatchesRepo?: boolean;
  latest: string | null;
  /** ISO timestamp when the package was first created on npm, when known. */
  createdAt?: string | null;
  /** ISO timestamp when the latest version was published on npm, when known. */
  publishedAt?: string | null;
}

export interface PypiInfo {
  name: string;
  repository: RepoRef | null;
  /** Raw non-GitHub repository URL when the package declares one on another host. */
  repositoryUrl?: string;
  /** Normalized host of a non-GitHub repository URL (e.g. `gitlab.com`, `bitbucket.org`). */
  repositoryHost?: string;
  latest: string | null;
  /** ISO timestamp of the earliest release upload on PyPI, when known. */
  createdAt?: string | null;
  /** ISO timestamp of the latest release upload on PyPI, when known. */
  publishedAt?: string | null;
}

export interface RepoData {
  ref: RepoRef;
  meta?: RepoMeta;
  owner?: OwnerInfo;
  readme?: string;
  starHistory?: DailyStars[];
  /** True when the fetched star history reaches back to the repo's creation. */
  starHistoryComplete?: boolean;
  commits?: CommitInfo[];
  releases?: ReleaseInfo[];
  tree?: TreeInfo;
  impersonation?: ImpersonationInfo | null;
  mcpRegistry?: McpRegistryInfo;
  npm?: NpmInfo;
  /** Files read from the claimed repository because its README and paths do not mention the npm package. */
  npmLinkFiles?: { path: string; text: string }[];
  pypi?: PypiInfo;
  /** Files read from the claimed repository because its README and paths do not mention the PyPI package. */
  pypiLinkFiles?: { path: string; text: string }[];
  ioc?: { source: string } | null;
  /** Collectors that could not run. */
  missing: string[];
  failures?: FailureDetail[];
  rateLimited: boolean;
  notFound: boolean;
  resetAt?: string;
  stale?: boolean;
  staleFetchedAt?: string;
  iocStale?: boolean;
  iocStaleFetchedAt?: string;
  tokenInvalid?: boolean;
  unauthenticated?: boolean;
}

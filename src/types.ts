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

export type Verdict =
  | "known-malicious"
  | "high"
  | "review"
  | "no-lure-signals"
  | "incomplete"
  | "not-found"
  | "error";

export interface RepoRef {
  owner: string;
  repo: string;
}

export type Target =
  | { kind: "github"; ref: RepoRef; raw: string }
  | { kind: "npm"; name: string; raw: string };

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
  /** True when the configured GitHub token was rejected (HTTP 401). */
  tokenInvalid?: boolean;
}

export interface CheckResult {
  target: string;
  repo: string | null;
  npmPackage?: string;
  verdict: Verdict;
  score: number;
  evidence: Evidence[];
  trust: Evidence[];
  coverage: Coverage;
  apiCalls: number;
  checkedAt: string;
  error?: string;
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
  language: string | null;
  createdAt: string;
  pushedAt: string;
  homepage: string | null;
  defaultBranch: string;
  sizeKb: number;
}

export interface OwnerInfo {
  login: string;
  type: string;
  createdAt: string | null;
  followers: number | null;
  publicRepos: number | null;
  isVerified: boolean | null;
  blog: string | null;
  name: string | null;
  bio: string | null;
}

export interface DailyStars {
  /** ISO date, YYYY-MM-DD */
  date: string;
  count: number;
}

export interface CommitInfo {
  sha: string;
  authorLogin: string | null;
  committerLogin: string | null;
  authorName: string | null;
  date: string | null;
  message: string;
}

export interface ReleaseAsset {
  name: string;
  size: number;
  uploader: string | null;
  downloads: number;
}

export interface ReleaseInfo {
  tag: string;
  author: string | null;
  draft: boolean;
  prerelease: boolean;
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
  hasProvenance: boolean;
  latest: string | null;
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
  ioc?: { source: string } | null;
  /** Collectors that could not run. */
  missing: string[];
  failures?: FailureDetail[];
  rateLimited: boolean;
  notFound: boolean;
  resetAt?: string;
  stale?: boolean;
  staleFetchedAt?: string;
  tokenInvalid?: boolean;
  unauthenticated?: boolean;
}

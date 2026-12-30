import { collectRepo } from "./collect.js";
import { matchAllowPolicy, type ResolvedAllowPolicy } from "./config.js";
import { GitHubClient, type GitHubClientOptions } from "./github/client.js";
import { classifyError, type Http } from "./github/http.js";
import {
  type Ecosystem,
  localizedInvalidTargetError,
  localizedLookupError,
  localizedNpmWithoutRepo,
  localizedPackageNotFound,
  localizedPypiWithoutRepo,
} from "./i18n.js";

import { DEFAULT_MIN_PACKAGE_AGE_HOURS, newlyPublishedPackageEvidence, runRules } from "./rules.js";
import { decide, deriveScoreBreakdown, emptyScoreBreakdown, resolveThresholds, type ScoreThresholds } from "./score.js";
import { IOC_SOURCES, IocStore } from "./sources/ioc.js";
import { lookupNpm, lookupPypi } from "./sources/registries.js";
import { parseTargetDiagnostic } from "./target.js";
import type { CheckResult, Evidence, Localized, RepoData, RepoRef, Target } from "./types.js";

export interface CheckerOptions extends GitHubClientOptions {
  /** Pre-built IOC store; `null` disables IOC matching; undefined loads the public lists. */
  ioc?: IocStore | null;
  skipRegistry?: boolean;
  /** Minimum npm/PyPI package age in hours before flagging `NEWLY_PUBLISHED_PACKAGE`. Default: 48. Set to 0 to disable. */
  minPackageAgeHours?: number;
  /** Allowlist policy (`allow.targets`, `allow.orgs`, `allow.scopes`) applied to heuristic verdicts. */
  allow?: ResolvedAllowPolicy;
  /** Non-critical rule IDs to suppress (uppercase). */
  disabledRules?: ReadonlySet<string>;
  /** Custom score thresholds for `review` and `high` verdicts. */
  thresholds?: Partial<ScoreThresholds>;
  /** Additional local IOC entries (`owner/repo` or GitHub URLs) from config. */
  extraIocEntries?: readonly string[];
  now?: () => Date;
}

/** Parses a non-negative finite hour count (e.g. from `--min-package-age-hours` or `LURECHECK_MIN_PACKAGE_AGE_HOURS`). */
export function parseMinPackageAgeHours(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Options shared by every entry point: fixture recording/replay for tests and demos. */
export function checkerOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): CheckerOptions {
  const record = env.LURECHECK_RECORD_DIR || null;
  const minPackageAgeHours = parseMinPackageAgeHours(env.LURECHECK_MIN_PACKAGE_AGE_HOURS);
  return {
    ...(record ? { recordDir: record, cacheDir: null } : {}),
    ...(env.LURECHECK_FIXTURE_DIR ? { fixtureDir: env.LURECHECK_FIXTURE_DIR, token: null } : {}),
    ...(env.LURECHECK_NO_IOC === "1" ? { ioc: null } : {}),
    ...(minPackageAgeHours !== null ? { minPackageAgeHours } : {}),
  };
}

const IOC_REFRESH_MS = 24 * 60 * 60 * 1000;
const IOC_RETRY_MS = 60 * 1000;

type CheckResultBase = Pick<
  CheckResult,
  "target" | "evidence" | "trust" | "score" | "scoreBreakdown" | "apiCalls" | "checkedAt"
>;

type RegistryPackageField = "npmPackage" | "pypiPackage";

interface RegistryLookupInfo {
  name: string;
  repository: RepoRef | null;
}

type RegistryLookupFn<T extends RegistryLookupInfo> = (
  http: Http,
  name: string,
  signal?: AbortSignal,
  onStale?: (fetchedAt: number) => void,
) => Promise<T | null>;

type WithoutRepoDetails = {
  errorLocalized: Localized;
  extra: Pick<CheckResult, "repositoryHost" | "repositoryUrl" | "latestVersion" | "hasProvenance">;
};

type RegistryLookupOutcome<T extends RegistryLookupInfo> =
  { ok: true; info: T; ref: RepoRef; staleFetchedAt: number | null } | { ok: false; result: CheckResult };

async function resolveRegistryTarget<T extends RegistryLookupInfo>(opts: {
  lookup: RegistryLookupFn<T>;
  ecosystem: Ecosystem;
  collector: "npm" | "pypi";
  packageField: RegistryPackageField;
  http: Http;
  name: string;
  base: CheckResultBase;
  signal?: AbortSignal;
  withoutRepo: (info: T) => WithoutRepoDetails;
  ageEvidence: (info: T) => Evidence | null;
  thresholds: ScoreThresholds;
}): Promise<RegistryLookupOutcome<T>> {
  const { lookup, ecosystem, collector, packageField, http, name, base, signal, withoutRepo, ageEvidence, thresholds } =
    opts;
  const packageMeta = { [packageField]: name } as Pick<CheckResult, RegistryPackageField>;
  let staleFetchedAt: number | null = null;
  let info: T | null;
  try {
    info = await lookup(http, name, signal, (ts) => {
      staleFetchedAt = ts;
    });
  } catch (err) {
    const { reason, status } = classifyError(err);
    const errLoc = localizedLookupError(ecosystem, name, reason, status);
    return {
      ok: false,
      result: {
        ...base,
        repo: null,
        ...packageMeta,
        verdict: "incomplete",
        failureReason: reason,
        coverage: {
          complete: false,
          missing: [collector],
          reason: "fetch-errors",
          failures: [{ collector, reason, ...(status !== undefined ? { status } : {}) }],
        },
        error: errLoc.en,
        errorLocalized: errLoc,
      },
    };
  }
  const staleIso = staleFetchedAt !== null ? new Date(staleFetchedAt).toISOString() : undefined;
  if (!info) {
    const errLoc = localizedPackageNotFound(ecosystem);
    return {
      ok: false,
      result: {
        ...base,
        repo: null,
        ...packageMeta,
        verdict: staleIso ? "incomplete" : "not-found",
        ...(staleIso ? { stale: true } : {}),
        coverage: {
          complete: true,
          missing: [],
          ...(staleIso ? { stale: true, staleFetchedAt: staleIso } : {}),
        },
        error: errLoc.en,
        errorLocalized: errLoc,
      },
    };
  }
  if (!info.repository) {
    const { errorLocalized: errLoc, extra } = withoutRepo(info);
    const ageEv = ageEvidence(info);
    const evidence = ageEv ? [ageEv] : [];
    const scoreBreakdown = deriveScoreBreakdown({ evidence, trust: [] }, thresholds);
    const score = Math.max(0, Math.min(99, scoreBreakdown.riskTotal + scoreBreakdown.appliedTrustOffset));
    return {
      ok: false,
      result: {
        ...base,
        evidence,
        score,
        scoreBreakdown,
        repo: null,
        ...packageMeta,
        verdict: "incomplete",
        ...(staleIso ? { stale: true } : {}),
        ...extra,
        coverage: {
          complete: false,
          missing: ["repository"],
          ...(staleIso ? { stale: true, staleFetchedAt: staleIso } : {}),
        },
        error: errLoc.en,
        errorLocalized: errLoc,
      },
    };
  }
  return { ok: true, info, ref: info.repository, staleFetchedAt };
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | null> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(null);
  return new Promise<T | null>((resolve) => {
    const onAbort = () => {
      resolve(null);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve(null);
      },
    );
  });
}

/** Long-lived checker: reuses the HTTP cache, token and IOC list across checks (MCP server, hook). */
export class Checker {
  readonly gh: GitHubClient;
  private iocPromise: Promise<IocStore | null> | null;
  private iocLoadedAt = 0;
  private iocNeedsRetry = false;
  private iocRetrySources: string[] = [];
  private iocDiskCheckPromise: Promise<IocStore | null> | null = null;
  private readonly fixedIoc: boolean;
  private readonly iocDisabled: boolean;
  private readonly extraIoc: IocStore | null;
  /** Shared loads outlive any single caller; only `dispose` cancels them. */
  private readonly iocAbort = new AbortController();
  private readonly opts: CheckerOptions;

  constructor(opts: CheckerOptions = {}) {
    this.opts = opts;
    this.gh = new GitHubClient(opts);
    this.fixedIoc = opts.ioc !== undefined;
    this.iocDisabled = opts.ioc === null;
    this.extraIoc =
      !this.iocDisabled && opts.extraIocEntries && opts.extraIocEntries.length > 0
        ? IocStore.fromList([...opts.extraIocEntries], "config")
        : null;
    this.iocPromise = this.fixedIoc ? Promise.resolve(opts.ioc ?? null) : null;
  }

  get disabledRules(): ReadonlySet<string> | undefined {
    return this.opts.disabledRules;
  }

  get thresholds(): ScoreThresholds {
    return resolveThresholds(this.opts.thresholds);
  }

  private startIocLoad(): Promise<IocStore | null> {
    this.iocLoadedAt = Date.now();
    this.iocNeedsRetry = false;
    this.iocRetrySources = [];
    const p = IocStore.load(this.gh.http, {
      signal: this.iocAbort.signal,
      extraEntries: this.opts.extraIocEntries,
    })
      .then((store) => {
        this.iocNeedsRetry = store.needsRetry;
        if (this.iocNeedsRetry) {
          this.iocLoadedAt = Date.now();
          this.iocRetrySources = [...store.failed, ...store.stale];
        }
        return store;
      })
      .catch(() => {
        this.iocNeedsRetry = true;
        this.iocLoadedAt = Date.now();
        this.iocRetrySources = IOC_SOURCES.map((s) => s.id);
        return null;
      });
    this.iocPromise = p;
    return p;
  }

  ioc(signal?: AbortSignal): Promise<IocStore | null> {
    if (this.fixedIoc) return this.iocPromise!;
    if (signal?.aborted) return Promise.resolve(null);
    const age = Date.now() - this.iocLoadedAt;
    const stale = this.iocPromise && (age > IOC_REFRESH_MS || (this.iocNeedsRetry && age > IOC_RETRY_MS));
    if (!this.iocPromise || stale) {
      this.iocDiskCheckPromise = null;
      return raceWithSignal(this.startIocLoad(), signal);
    }
    if (this.iocNeedsRetry && this.gh.http.cacheDir) {
      if (!this.iocDiskCheckPromise) {
        const currentPromise = this.iocPromise;
        const retryIds = this.iocRetrySources;
        this.iocDiskCheckPromise = IocStore.hasFreshDiskCache(this.gh.http, retryIds)
          .then((refreshed) => {
            if (refreshed && this.iocPromise === currentPromise) {
              return this.startIocLoad();
            }
            return this.iocPromise!;
          })
          .finally(() => {
            this.iocDiskCheckPromise = null;
          });
      }
      return raceWithSignal(this.iocDiskCheckPromise, signal);
    }
    return raceWithSignal(this.iocPromise, signal);
  }

  /** Cancels in-flight background loads (IOC list, gh token lookup), so a one-shot process can exit. The checker must not be used afterwards. */
  dispose(): void {
    this.iocAbort.abort();
    this.gh.dispose();
  }

  private now(): Date {
    return this.opts.now ? this.opts.now() : new Date();
  }

  private minPackageAgeHours(): number {
    const v = this.opts.minPackageAgeHours;
    return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : DEFAULT_MIN_PACKAGE_AGE_HOURS;
  }

  async check(input: string | Target, opts: { signal?: AbortSignal } = {}): Promise<CheckResult> {
    const parsed = typeof input === "string" ? parseTargetDiagnostic(input) : ({ ok: true, target: input } as const);
    const raw = typeof input === "string" ? input : input.raw;
    const checkNow = this.now();
    const checkedAt = checkNow.toISOString();
    const minPackageAgeHours = this.minPackageAgeHours();
    const thresholds = this.thresholds;
    const disabledRules = this.opts.disabledRules;
    const suppressedRules = disabledRules && disabledRules.size > 0 ? [...disabledRules].sort() : undefined;
    const base = {
      target: raw,
      evidence: [],
      trust: [],
      score: 0,
      scoreBreakdown: emptyScoreBreakdown(thresholds),
      apiCalls: 0,
      checkedAt,
    };
    if (!parsed.ok) {
      const errLoc = localizedInvalidTargetError(raw, parsed);
      return {
        ...base,
        repo: null,
        verdict: "error",
        coverage: { complete: false, missing: [] },
        error: errLoc.en,
        errorLocalized: errLoc,
      };
    }
    const target = parsed.target;

    const iocPromise = this.ioc(opts.signal);
    const gh = this.gh.forCheck(undefined, opts.signal);
    let npmInfo: RepoData["npm"];
    let pypiInfo: RepoData["pypi"];
    let registryStaleFetchedAt: number | null = null;
    let ref: RepoRef;
    if (target.kind === "npm") {
      gh.prefetchToken();
      const resolved = await resolveRegistryTarget({
        lookup: (http, name, signal, onStale) =>
          lookupNpm(http, name, signal, onStale, { includeTimestamps: minPackageAgeHours > 0 }),
        ecosystem: "npm",
        collector: "npm",
        packageField: "npmPackage",
        http: gh.http,
        name: target.name,
        base,
        signal: opts.signal,
        withoutRepo: (info) => ({
          errorLocalized: localizedNpmWithoutRepo({
            host: info.repositoryHost,
            latest: info.latest,
            hasProvenance: info.hasProvenance,
          }),
          extra: {
            ...(info.repositoryHost ? { repositoryHost: info.repositoryHost } : {}),
            ...(info.repositoryUrl ? { repositoryUrl: info.repositoryUrl } : {}),
            latestVersion: info.latest,
            hasProvenance: info.hasProvenance,
          },
        }),
        ageEvidence: (info) =>
          disabledRules?.has("NEWLY_PUBLISHED_PACKAGE")
            ? null
            : newlyPublishedPackageEvidence({ npm: info }, checkNow, minPackageAgeHours),
        thresholds,
      });
      if (!resolved.ok) return resolved.result;
      npmInfo = resolved.info;
      ref = resolved.ref;
      registryStaleFetchedAt = resolved.staleFetchedAt;
    } else if (target.kind === "pypi") {
      gh.prefetchToken();
      const resolved = await resolveRegistryTarget({
        lookup: lookupPypi,
        ecosystem: "PyPI",
        collector: "pypi",
        packageField: "pypiPackage",
        http: gh.http,
        name: target.name,
        base,
        signal: opts.signal,
        withoutRepo: (info) => ({
          errorLocalized: localizedPypiWithoutRepo({ host: info.repositoryHost, latest: info.latest }),
          extra: {
            ...(info.repositoryHost ? { repositoryHost: info.repositoryHost } : {}),
            ...(info.repositoryUrl ? { repositoryUrl: info.repositoryUrl } : {}),
            latestVersion: info.latest,
          },
        }),
        ageEvidence: (info) =>
          disabledRules?.has("NEWLY_PUBLISHED_PACKAGE")
            ? null
            : newlyPublishedPackageEvidence({ pypi: info }, checkNow, minPackageAgeHours),
        thresholds,
      });
      if (!resolved.ok) return resolved.result;
      pypiInfo = resolved.info;
      ref = resolved.ref;
      registryStaleFetchedAt = resolved.staleFetchedAt;
    } else {
      ref = target.ref;
    }

    const data = await collectRepo(ref, {
      gh,
      ioc: iocPromise,
      iocDisabled: this.iocDisabled,
      skipRegistry: this.opts.skipRegistry,
      now: checkNow,
      npm: npmInfo,
      pypi: pypiInfo,
    });
    if (registryStaleFetchedAt !== null) {
      data.stale = true;
      const existing = data.staleFetchedAt ? Date.parse(data.staleFetchedAt) : Number.NaN;
      const oldest = Number.isFinite(existing) ? Math.min(existing, registryStaleFetchedAt) : registryStaleFetchedAt;
      data.staleFetchedAt = new Date(oldest).toISOString();
    }

    if (!data.ioc && !this.iocDisabled && this.extraIoc) {
      data.ioc =
        this.extraIoc.lookup(ref) ??
        (data.meta ? this.extraIoc.lookup({ owner: data.meta.owner, repo: data.meta.name }) : null);
    }

    const evidence = runRules(data, checkNow, { minPackageAgeHours, disabledRules });
    const d = decide(data, evidence, { thresholds });
    const primaryFailureReason =
      d.coverage.reason && d.coverage.reason !== "fetch-errors" ? d.coverage.reason : undefined;
    const result: CheckResult = {
      target: raw,
      repo: data.meta?.fullName ?? `${ref.owner}/${ref.repo}`,
      ...(npmInfo ? { npmPackage: npmInfo.name } : {}),
      ...(pypiInfo ? { pypiPackage: pypiInfo.name } : {}),
      verdict: d.verdict,
      score: d.score,
      scoreBreakdown: d.scoreBreakdown,
      evidence: d.risk,
      trust: d.trust,
      coverage: d.coverage,
      apiCalls: gh.calls,
      checkedAt,
      ...(primaryFailureReason ? { failureReason: primaryFailureReason } : {}),
      ...(d.coverage.resetAt ? { resetAt: d.coverage.resetAt } : {}),
      ...(d.coverage.stale ? { stale: true } : {}),
      ...(d.coverage.tokenInvalid ? { tokenInvalid: true } : {}),
      ...(d.verdict === "not-found" && data.unauthenticated ? { unauthenticated: true } : {}),
      ...(suppressedRules ? { suppressedRules } : {}),
    };
    if ((result.verdict === "high" || result.verdict === "review") && this.opts.allow) {
      const allowMatch = matchAllowPolicy(result, this.opts.allow);
      if (allowMatch) {
        result.verdict = "no-lure-signals";
        result.score = 0;
        result.allowlistedBy = allowMatch.display;
      }
    }
    return result;
  }
}

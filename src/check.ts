import { collectRepo } from "./collect.js";
import { GitHubClient, type GitHubClientOptions } from "./github/client.js";
import { classifyError } from "./github/http.js";
import {
  localizedInvalidTargetError,
  localizedLookupError,
  localizedNpmWithoutRepo,
  localizedPackageNotFound,
  localizedPackageWithoutRepo,
} from "./i18n.js";
import { DEFAULT_MIN_PACKAGE_AGE_HOURS, newlyPublishedPackageEvidence, runRules } from "./rules.js";
import { decide, deriveScoreBreakdown, emptyScoreBreakdown } from "./score.js";
import { IocStore } from "./sources/ioc.js";
import { lookupNpm, lookupPypi } from "./sources/registries.js";
import { parseTarget } from "./target.js";
import type { CheckResult, RepoData, RepoRef, Target } from "./types.js";

export interface CheckerOptions extends GitHubClientOptions {
  /** Pre-built IOC store; `null` disables IOC matching; undefined loads the public lists. */
  ioc?: IocStore | null;
  skipRegistry?: boolean;
  /** Minimum npm/PyPI package age in hours before flagging `NEWLY_PUBLISHED_PACKAGE`. Default: 48. Set to 0 to disable. */
  minPackageAgeHours?: number;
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
  private readonly fixedIoc: boolean;
  private readonly iocDisabled: boolean;
  /** Shared loads outlive any single caller; only `dispose` cancels them. */
  private readonly iocAbort = new AbortController();
  private readonly opts: CheckerOptions;

  constructor(opts: CheckerOptions = {}) {
    this.opts = opts;
    this.gh = new GitHubClient(opts);
    this.fixedIoc = opts.ioc !== undefined;
    this.iocDisabled = opts.ioc === null;
    this.iocPromise = this.fixedIoc ? Promise.resolve(opts.ioc ?? null) : null;
  }

  ioc(signal?: AbortSignal): Promise<IocStore | null> {
    if (this.fixedIoc) return this.iocPromise!;
    if (signal?.aborted) return Promise.resolve(null);
    const age = Date.now() - this.iocLoadedAt;
    const stale = this.iocPromise && (age > IOC_REFRESH_MS || (this.iocNeedsRetry && age > IOC_RETRY_MS));
    if (!this.iocPromise || stale) {
      this.iocLoadedAt = Date.now();
      this.iocNeedsRetry = false;
      this.iocPromise = IocStore.load(this.gh.http, { signal: this.iocAbort.signal })
        .then((store) => {
          this.iocNeedsRetry = store.needsRetry;
          if (this.iocNeedsRetry) this.iocLoadedAt = Date.now();
          return store;
        })
        .catch(() => {
          this.iocNeedsRetry = true;
          this.iocLoadedAt = Date.now();
          return null;
        });
    }
    return raceWithSignal(this.iocPromise, signal);
  }

  /** Cancels a list download still in flight, so a one-shot process can exit. The checker must not be used afterwards. */
  dispose(): void {
    this.iocAbort.abort();
  }

  private now(): Date {
    return this.opts.now ? this.opts.now() : new Date();
  }

  private minPackageAgeHours(): number {
    const v = this.opts.minPackageAgeHours;
    return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : DEFAULT_MIN_PACKAGE_AGE_HOURS;
  }

  async check(input: string | Target, opts: { signal?: AbortSignal } = {}): Promise<CheckResult> {
    const target = typeof input === "string" ? parseTarget(input) : input;
    const raw = typeof input === "string" ? input : input.raw;
    const checkNow = this.now();
    const checkedAt = checkNow.toISOString();
    const minPackageAgeHours = this.minPackageAgeHours();
    const base = {
      target: raw,
      evidence: [],
      trust: [],
      score: 0,
      scoreBreakdown: emptyScoreBreakdown(),
      apiCalls: 0,
      checkedAt,
    };
    if (!target) {
      const errLoc = localizedInvalidTargetError(raw);
      return {
        ...base,
        repo: null,
        verdict: "error",
        coverage: { complete: false, missing: [] },
        error: errLoc.en,
        errorLocalized: errLoc,
      };
    }

    const iocPromise = this.ioc(opts.signal);
    const gh = this.gh.forCheck(undefined, opts.signal);
    let npmInfo: RepoData["npm"];
    let pypiInfo: RepoData["pypi"];
    let registryStaleFetchedAt: number | null = null;
    let ref: RepoRef;
    if (target.kind === "npm") {
      try {
        npmInfo =
          (await lookupNpm(
            gh.http,
            target.name,
            opts.signal,
            (ts) => {
              registryStaleFetchedAt = ts;
            },
            { includeTimestamps: minPackageAgeHours > 0 },
          )) ?? undefined;
      } catch (err) {
        const { reason, status } = classifyError(err);
        const errLoc = localizedLookupError("npm", target.name, reason, status);
        return {
          ...base,
          repo: null,
          npmPackage: target.name,
          verdict: "incomplete",
          failureReason: reason,
          coverage: {
            complete: false,
            missing: ["npm"],
            reason: "fetch-errors",
            failures: [{ collector: "npm", reason, ...(status !== undefined ? { status } : {}) }],
          },
          error: errLoc.en,
          errorLocalized: errLoc,
        };
      }
      const npmStaleIso = registryStaleFetchedAt !== null ? new Date(registryStaleFetchedAt).toISOString() : undefined;
      if (!npmInfo) {
        const errLoc = localizedPackageNotFound("npm");
        return {
          ...base,
          repo: null,
          npmPackage: target.name,
          verdict: npmStaleIso ? "incomplete" : "not-found",
          ...(npmStaleIso ? { stale: true } : {}),
          coverage: {
            complete: true,
            missing: [],
            ...(npmStaleIso ? { stale: true, staleFetchedAt: npmStaleIso } : {}),
          },
          error: errLoc.en,
          errorLocalized: errLoc,
        };
      }
      if (!npmInfo.repository) {
        const errLoc = localizedNpmWithoutRepo({
          host: npmInfo.repositoryHost,
          latest: npmInfo.latest,
          hasProvenance: npmInfo.hasProvenance,
        });
        const ageEvidence = newlyPublishedPackageEvidence({ npm: npmInfo }, checkNow, minPackageAgeHours);
        const evidence = ageEvidence ? [ageEvidence] : [];
        const scoreBreakdown = deriveScoreBreakdown({ evidence, trust: [] });
        const score = Math.max(0, Math.min(99, scoreBreakdown.riskTotal + scoreBreakdown.appliedTrustOffset));
        return {
          ...base,
          evidence,
          score,
          scoreBreakdown,
          repo: null,
          npmPackage: target.name,
          verdict: "incomplete",
          ...(npmStaleIso ? { stale: true } : {}),
          ...(npmInfo.repositoryHost ? { repositoryHost: npmInfo.repositoryHost } : {}),
          ...(npmInfo.repositoryUrl ? { repositoryUrl: npmInfo.repositoryUrl } : {}),
          latestVersion: npmInfo.latest,
          hasProvenance: npmInfo.hasProvenance,
          coverage: {
            complete: false,
            missing: ["repository"],
            ...(npmStaleIso ? { stale: true, staleFetchedAt: npmStaleIso } : {}),
          },
          error: errLoc.en,
          errorLocalized: errLoc,
        };
      }
      ref = npmInfo.repository;
    } else if (target.kind === "pypi") {
      try {
        pypiInfo =
          (await lookupPypi(gh.http, target.name, opts.signal, (ts) => {
            registryStaleFetchedAt = ts;
          })) ?? undefined;
      } catch (err) {
        const { reason, status } = classifyError(err);
        const errLoc = localizedLookupError("PyPI", target.name, reason, status);
        return {
          ...base,
          repo: null,
          pypiPackage: target.name,
          verdict: "incomplete",
          failureReason: reason,
          coverage: {
            complete: false,
            missing: ["pypi"],
            reason: "fetch-errors",
            failures: [{ collector: "pypi", reason, ...(status !== undefined ? { status } : {}) }],
          },
          error: errLoc.en,
          errorLocalized: errLoc,
        };
      }
      const pypiStaleIso = registryStaleFetchedAt !== null ? new Date(registryStaleFetchedAt).toISOString() : undefined;
      if (!pypiInfo) {
        const errLoc = localizedPackageNotFound("PyPI");
        return {
          ...base,
          repo: null,
          pypiPackage: target.name,
          verdict: pypiStaleIso ? "incomplete" : "not-found",
          ...(pypiStaleIso ? { stale: true } : {}),
          coverage: {
            complete: true,
            missing: [],
            ...(pypiStaleIso ? { stale: true, staleFetchedAt: pypiStaleIso } : {}),
          },
          error: errLoc.en,
          errorLocalized: errLoc,
        };
      }
      if (!pypiInfo.repository) {
        const errLoc = localizedPackageWithoutRepo("PyPI");
        const ageEvidence = newlyPublishedPackageEvidence({ pypi: pypiInfo }, checkNow, minPackageAgeHours);
        const evidence = ageEvidence ? [ageEvidence] : [];
        const scoreBreakdown = deriveScoreBreakdown({ evidence, trust: [] });
        const score = Math.max(0, Math.min(99, scoreBreakdown.riskTotal + scoreBreakdown.appliedTrustOffset));
        return {
          ...base,
          evidence,
          score,
          scoreBreakdown,
          repo: null,
          pypiPackage: target.name,
          verdict: "incomplete",
          ...(pypiStaleIso ? { stale: true } : {}),
          coverage: {
            complete: false,
            missing: ["repository"],
            ...(pypiStaleIso ? { stale: true, staleFetchedAt: pypiStaleIso } : {}),
          },
          error: errLoc.en,
          errorLocalized: errLoc,
        };
      }
      ref = pypiInfo.repository;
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
    });
    if (pypiInfo) data.pypi = pypiInfo;
    if (registryStaleFetchedAt !== null) {
      data.stale = true;
      const existing = data.staleFetchedAt ? Date.parse(data.staleFetchedAt) : Number.NaN;
      const oldest = Number.isFinite(existing) ? Math.min(existing, registryStaleFetchedAt) : registryStaleFetchedAt;
      data.staleFetchedAt = new Date(oldest).toISOString();
    }

    const evidence = runRules(data, checkNow, { minPackageAgeHours });
    const d = decide(data, evidence);
    const primaryFailureReason =
      d.coverage.reason && d.coverage.reason !== "fetch-errors" ? d.coverage.reason : undefined;
    return {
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
    };
  }
}

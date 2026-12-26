import { collectRepo } from "./collect.js";
import { GitHubClient, type GitHubClientOptions } from "./github/client.js";
import { classifyError } from "./github/http.js";
import { IocStore } from "./sources/ioc.js";
import { lookupNpm, lookupPypi } from "./sources/registries.js";
import { runRules } from "./rules.js";
import { decide } from "./score.js";
import { parseTarget } from "./target.js";
import type { CheckResult, FailureReason, RepoData, Target } from "./types.js";

function formatRegistryError(ecosystem: "npm" | "PyPI", pkgName: string, reason: FailureReason, status?: number): string {
  switch (reason) {
    case "timeout":
      return `Timed out while looking up ${ecosystem} package "${pkgName}". Check your network connection and retry.`;
    case "server-error":
      return `${ecosystem} registry returned HTTP ${status ?? "5xx"} while looking up "${pkgName}". Wait a moment and retry.`;
    case "rate-limit":
      return `${ecosystem} registry rate-limited the lookup for "${pkgName}". Wait a moment and retry.`;
    default:
      return `Network error while looking up ${ecosystem} package "${pkgName}". Check your internet connection or proxy settings and retry.`;
  }
}

export interface CheckerOptions extends GitHubClientOptions {
  /** Pre-built IOC store; `null` disables IOC matching; undefined loads the public lists. */
  ioc?: IocStore | null;
  skipRegistry?: boolean;
  now?: () => Date;
}

/** Options shared by every entry point: fixture recording/replay for tests and demos. */
export function checkerOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): CheckerOptions {
  const record = env.LURECHECK_RECORD_DIR || null;
  return {
    ...(record ? { recordDir: record, cacheDir: null } : {}),
    ...(env.LURECHECK_FIXTURE_DIR ? { fixtureDir: env.LURECHECK_FIXTURE_DIR, token: null } : {}),
    ...(env.LURECHECK_NO_IOC === "1" ? { ioc: null } : {}),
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

  async check(input: string | Target, opts: { signal?: AbortSignal } = {}): Promise<CheckResult> {
    const target = typeof input === "string" ? parseTarget(input) : input;
    const raw = typeof input === "string" ? input : input.raw;
    const checkedAt = this.now().toISOString();
    const base = { target: raw, evidence: [], trust: [], score: 0, apiCalls: 0, checkedAt };
    if (!target) {
      return { ...base, repo: null, verdict: "error", coverage: { complete: false, missing: [] }, error: `Not a GitHub repository, npm package or PyPI package: ${raw}` };
    }

    const iocPromise = this.ioc(opts.signal);
    const gh = this.gh.forCheck(undefined, opts.signal);
    let npmInfo: RepoData["npm"];
    let pypiInfo: RepoData["pypi"];
    let registryStaleFetchedAt: number | null = null;
    let ref;
    if (target.kind === "npm") {
      try {
        npmInfo = (await lookupNpm(gh.http, target.name, opts.signal, (ts) => {
          registryStaleFetchedAt = ts;
        })) ?? undefined;
      } catch (err) {
        const { reason, status } = classifyError(err);
        return {
          ...base,
          repo: null,
          npmPackage: target.name,
          verdict: "error",
          failureReason: reason,
          coverage: {
            complete: false,
            missing: ["npm"],
            reason,
            failures: [{ collector: "npm", reason, ...(status !== undefined ? { status } : {}) }],
          },
          error: formatRegistryError("npm", target.name, reason, status),
        };
      }
      const npmStaleIso = registryStaleFetchedAt !== null ? new Date(registryStaleFetchedAt).toISOString() : undefined;
      if (!npmInfo) {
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
          error: "npm package not found",
        };
      }
      if (!npmInfo.repository) {
        return {
          ...base,
          repo: null,
          npmPackage: target.name,
          verdict: "incomplete",
          ...(npmStaleIso ? { stale: true } : {}),
          coverage: {
            complete: false,
            missing: ["repository"],
            ...(npmStaleIso ? { stale: true, staleFetchedAt: npmStaleIso } : {}),
          },
          error: "The npm package does not name a GitHub repository, so its source cannot be checked.",
        };
      }
      ref = npmInfo.repository;
    } else if (target.kind === "pypi") {
      try {
        pypiInfo = (await lookupPypi(gh.http, target.name, opts.signal, (ts) => {
          registryStaleFetchedAt = ts;
        })) ?? undefined;
      } catch (err) {
        const { reason, status } = classifyError(err);
        return {
          ...base,
          repo: null,
          pypiPackage: target.name,
          verdict: "error",
          failureReason: reason,
          coverage: {
            complete: false,
            missing: ["pypi"],
            reason,
            failures: [{ collector: "pypi", reason, ...(status !== undefined ? { status } : {}) }],
          },
          error: formatRegistryError("PyPI", target.name, reason, status),
        };
      }
      const pypiStaleIso = registryStaleFetchedAt !== null ? new Date(registryStaleFetchedAt).toISOString() : undefined;
      if (!pypiInfo) {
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
          error: "PyPI package not found",
        };
      }
      if (!pypiInfo.repository) {
        return {
          ...base,
          repo: null,
          pypiPackage: target.name,
          verdict: "incomplete",
          ...(pypiStaleIso ? { stale: true } : {}),
          coverage: {
            complete: false,
            missing: ["repository"],
            ...(pypiStaleIso ? { stale: true, staleFetchedAt: pypiStaleIso } : {}),
          },
          error: "The PyPI package does not name a GitHub repository, so its source cannot be checked.",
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
      now: this.now(),
    });
    if (npmInfo) data.npm = npmInfo;
    if (pypiInfo) data.pypi = pypiInfo;
    if (registryStaleFetchedAt !== null) {
      data.stale = true;
      const existing = data.staleFetchedAt ? Date.parse(data.staleFetchedAt) : Number.NaN;
      const oldest = Number.isFinite(existing) ? Math.min(existing, registryStaleFetchedAt) : registryStaleFetchedAt;
      data.staleFetchedAt = new Date(oldest).toISOString();
    }

    const evidence = runRules(data, this.now());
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

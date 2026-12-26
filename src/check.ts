import { collectRepo } from "./collect.js";
import { GitHubClient, type GitHubClientOptions } from "./github/client.js";
import { classifyError } from "./github/http.js";
import {
  localizedInvalidTargetError,
  localizedNpmLookupError,
  localizedNpmNoRepoError,
  localizedNpmNotFoundError,
} from "./i18n.js";
import { IocStore } from "./sources/ioc.js";
import { lookupNpm } from "./sources/registries.js";
import { runRules } from "./rules.js";
import { decide, emptyScoreBreakdown } from "./score.js";
import { parseTarget } from "./target.js";
import type { CheckResult, RepoData, Target } from "./types.js";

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

/** Long-lived checker: reuses the HTTP cache, token and IOC list across checks (MCP server, hook). */
export class Checker {
  readonly gh: GitHubClient;
  private iocPromise: Promise<IocStore | null> | null;
  private iocLoadedAt = 0;
  private iocFailedOnly = false;
  private readonly fixedIoc: boolean;
  private readonly opts: CheckerOptions;

  constructor(opts: CheckerOptions = {}) {
    this.opts = opts;
    this.gh = new GitHubClient(opts);
    this.fixedIoc = opts.ioc !== undefined;
    this.iocPromise = this.fixedIoc ? Promise.resolve(opts.ioc ?? null) : null;
  }

  ioc(signal?: AbortSignal): Promise<IocStore | null> {
    if (this.fixedIoc) return this.iocPromise!;
    const age = Date.now() - this.iocLoadedAt;
    const stale = this.iocPromise && (age > IOC_REFRESH_MS || (this.iocFailedOnly && age > IOC_RETRY_MS));
    if (!this.iocPromise || stale) {
      this.iocLoadedAt = Date.now();
      this.iocFailedOnly = false;
      this.iocPromise = IocStore.load(this.gh.http, { signal })
        .then((store) => {
          this.iocFailedOnly = store.loaded.length === 0 && store.failed.length > 0;
          return store;
        })
        .catch(() => {
          this.iocFailedOnly = true;
          return null;
        });
    }
    return this.iocPromise;
  }

  private now(): Date {
    return this.opts.now ? this.opts.now() : new Date();
  }

  async check(input: string | Target, opts: { signal?: AbortSignal } = {}): Promise<CheckResult> {
    const target = typeof input === "string" ? parseTarget(input) : input;
    const raw = typeof input === "string" ? input : input.raw;
    const checkedAt = this.now().toISOString();
    const base = { target: raw, evidence: [], trust: [], score: 0, scoreBreakdown: emptyScoreBreakdown(), apiCalls: 0, checkedAt };
    if (!target) {
      const errLoc = localizedInvalidTargetError(raw);
      return { ...base, repo: null, verdict: "error", coverage: { complete: false, missing: [] }, error: errLoc.en, errorLocalized: errLoc };
    }

    const iocPromise = this.ioc(opts.signal);
    const gh = this.gh.forCheck(undefined, opts.signal);
    let npmInfo: RepoData["npm"];
    let npmStaleFetchedAt: number | null = null;
    let ref;
    if (target.kind === "npm") {
      try {
        npmInfo = (await lookupNpm(gh.http, target.name, opts.signal, (ts) => {
          npmStaleFetchedAt = ts;
        })) ?? undefined;
      } catch (err) {
        const { reason, status } = classifyError(err);
        const errLoc = localizedNpmLookupError(target.name, reason, status);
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
          error: errLoc.en,
          errorLocalized: errLoc,
        };
      }
      const npmStaleIso = npmStaleFetchedAt !== null ? new Date(npmStaleFetchedAt).toISOString() : undefined;
      if (!npmInfo) {
        const errLoc = localizedNpmNotFoundError();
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
        const errLoc = localizedNpmNoRepoError();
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
          error: errLoc.en,
          errorLocalized: errLoc,
        };
      }
      ref = npmInfo.repository;
    } else {
      ref = target.ref;
    }

    const data = await collectRepo(ref, {
      gh,
      ioc: iocPromise,
      skipRegistry: this.opts.skipRegistry,
      now: this.now(),
    });
    if (npmInfo) data.npm = npmInfo;
    if (npmStaleFetchedAt !== null) {
      data.stale = true;
      const existing = data.staleFetchedAt ? Date.parse(data.staleFetchedAt) : Number.NaN;
      const oldest = Number.isFinite(existing) ? Math.min(existing, npmStaleFetchedAt) : npmStaleFetchedAt;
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

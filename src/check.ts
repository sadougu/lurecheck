import { collectRepo, type ForgeAdapter, githubAdapter, gitlabAdapter } from "./collect.js";
import { GitHubClient, type GitHubClientOptions } from "./github/client.js";
import { classifyError } from "./github/http.js";
import { GitLabClient } from "./gitlab/client.js";
import {
  localizedInvalidTargetError,
  localizedLookupError,
  localizedNpmWithoutRepo,
  localizedPackageNotFound,
  localizedPackageWithoutRepo,
} from "./i18n.js";
import { runRules } from "./rules.js";
import { decide, emptyScoreBreakdown } from "./score.js";
import { IocStore } from "./sources/ioc.js";
import { lookupNpm, lookupPypi } from "./sources/registries.js";
import { parseTarget, refForge, refHost } from "./target.js";
import type { CheckResult, RepoData, RepoRef, Target } from "./types.js";

export interface CheckerOptions extends GitHubClientOptions {
  /** Pre-built IOC store; `null` disables IOC matching; undefined loads the public lists. */
  ioc?: IocStore | null;
  skipRegistry?: boolean;
  now?: () => Date;
  /** Optional explicit GitLab token override (null disables env discovery, e.g. fixture replay). */
  gitlabToken?: string | null;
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
  private readonly githubClients = new Map<string, GitHubClient>();
  private readonly gitlabClients = new Map<string, GitLabClient>();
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
    this.githubClients.set(this.gh.host, this.gh);
    this.fixedIoc = opts.ioc !== undefined;
    this.iocDisabled = opts.ioc === null;
    this.iocPromise = this.fixedIoc ? Promise.resolve(opts.ioc ?? null) : null;
  }

  private forgeFor(ref: RepoRef, signal?: AbortSignal): ForgeAdapter {
    const forge = refForge(ref);
    const host = refHost(ref);
    if (forge === "gitlab") {
      let client = this.gitlabClients.get(host);
      if (!client) {
        const token =
          this.opts.gitlabToken !== undefined ? this.opts.gitlabToken : this.opts.token === null ? null : undefined;
        client = new GitLabClient(
          {
            host,
            budget: this.opts.budget,
            env: this.opts.env,
            ...(token !== undefined ? { token } : {}),
          },
          undefined,
        );
        // Share the Checker's single Http instance (cache, single-flight, fixtureDir, transport).
        const sharedClient = new GitLabClient(
          {
            host: client.host,
            apiBaseUrl: client.apiBaseUrl,
            budget: client.budget,
            env: this.opts.env,
            ...(token !== undefined ? { token } : {}),
          },
          {
            http: this.gh.http,
            state: {
              limited: false,
              remaining: null,
              resetAt: null,
              token: client.token,
              tokenInvalid: false,
            },
          },
        );
        this.gitlabClients.set(host, sharedClient);
        client = sharedClient;
      }
      return gitlabAdapter(client.forCheck(undefined, signal));
    }

    let client = this.githubClients.get(host);
    if (!client) {
      // Never leak a github.com token to a GHES host; only forward explicit `token: null` (e.g. fixture replay).
      const tokenOpt = this.opts.token === null ? { token: null } : {};
      const base = new GitHubClient({
        host,
        budget: this.opts.budget,
        waitOnSearchLimit: this.opts.waitOnSearchLimit,
        env: this.opts.env,
        ...tokenOpt,
      });
      client = new GitHubClient(
        {
          host: base.host,
          apiBaseUrl: base.apiBaseUrl,
          budget: base.budget,
          waitOnSearchLimit: this.opts.waitOnSearchLimit,
          env: this.opts.env,
          ...tokenOpt,
        },
        {
          http: this.gh.http,
          state: {
            limited: new Set(),
            remainingBy: {},
            resetBy: {},
            token: base.token,
            tokenResolved:
              base.token !== null ||
              this.opts.token === null ||
              this.opts.env?.LURECHECK_NO_GH === "1" ||
              process.env.LURECHECK_NO_GH === "1",
            tokenPromise: null,
            tokenInvalid: false,
          },
        },
      );
      this.githubClients.set(host, client);
    }
    return githubAdapter(client.forCheck(undefined, signal));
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
    const target = typeof input === "string" ? parseTarget(input, this.opts.env) : input;
    const raw = typeof input === "string" ? input : input.raw;
    const checkedAt = this.now().toISOString();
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
    const http = this.gh.http;
    let npmInfo: RepoData["npm"];
    let pypiInfo: RepoData["pypi"];
    let registryStaleFetchedAt: number | null = null;
    let ref: RepoRef;
    if (target.kind === "npm") {
      try {
        npmInfo =
          (await lookupNpm(
            http,
            target.name,
            opts.signal,
            (ts) => {
              registryStaleFetchedAt = ts;
            },
            this.opts.env,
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
        return {
          ...base,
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
          (await lookupPypi(
            http,
            target.name,
            opts.signal,
            (ts) => {
              registryStaleFetchedAt = ts;
            },
            this.opts.env,
          )) ?? undefined;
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
        const errLoc = localizedPackageWithoutRepo("PyPI", {
          host: pypiInfo.repositoryHost,
          latest: pypiInfo.latest,
        });
        return {
          ...base,
          repo: null,
          pypiPackage: target.name,
          verdict: "incomplete",
          ...(pypiStaleIso ? { stale: true } : {}),
          ...(pypiInfo.repositoryHost ? { repositoryHost: pypiInfo.repositoryHost } : {}),
          ...(pypiInfo.repositoryUrl ? { repositoryUrl: pypiInfo.repositoryUrl } : {}),
          ...(pypiInfo.latest !== null ? { latestVersion: pypiInfo.latest } : {}),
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

    const forge = this.forgeFor(ref, opts.signal);
    const data = await collectRepo(ref, {
      forge,
      ioc: iocPromise,
      iocDisabled: this.iocDisabled,
      skipRegistry: this.opts.skipRegistry,
      now: this.now(),
      npm: npmInfo,
    });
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
      forge: forge.forge,
      host: forge.host,
      ...(npmInfo ? { npmPackage: npmInfo.name } : {}),
      ...(pypiInfo ? { pypiPackage: pypiInfo.name } : {}),
      verdict: d.verdict,
      score: d.score,
      scoreBreakdown: d.scoreBreakdown,
      evidence: d.risk,
      trust: d.trust,
      coverage: d.coverage,
      apiCalls: forge.calls,
      checkedAt,
      ...(primaryFailureReason ? { failureReason: primaryFailureReason } : {}),
      ...(d.coverage.resetAt ? { resetAt: d.coverage.resetAt } : {}),
      ...(d.coverage.stale ? { stale: true } : {}),
      ...(d.coverage.tokenInvalid ? { tokenInvalid: true } : {}),
      ...(d.verdict === "not-found" && data.unauthenticated ? { unauthenticated: true } : {}),
    };
  }
}

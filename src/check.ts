import { collectRepo, type ForgeAdapter, githubAdapter, gitlabAdapter } from "./collect.js";
import { GitHubClient, type GitHubClientOptions } from "./github/client.js";
import { classifyError, type Http } from "./github/http.js";
import { GitLabClient } from "./gitlab/client.js";
import {
  type Ecosystem,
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
import type { CheckResult, Localized, RepoData, RepoRef, Target } from "./types.js";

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
  env?: NodeJS.ProcessEnv,
) => Promise<T | null>;

type WithoutRepoDetails = {
  errorLocalized: Localized;
  extra?: Pick<CheckResult, "repositoryHost" | "repositoryUrl" | "latestVersion" | "hasProvenance">;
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
  env?: NodeJS.ProcessEnv;
  withoutRepo?: (info: T) => WithoutRepoDetails;
}): Promise<RegistryLookupOutcome<T>> {
  const { lookup, ecosystem, collector, packageField, http, name, base, signal, env, withoutRepo } = opts;
  const packageMeta = { [packageField]: name } as Pick<CheckResult, RegistryPackageField>;
  let staleFetchedAt: number | null = null;
  let info: T | null;
  try {
    info = await lookup(
      http,
      name,
      signal,
      (ts) => {
        staleFetchedAt = ts;
      },
      env,
    );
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
    const details = withoutRepo?.(info);
    const errLoc = details?.errorLocalized ?? localizedPackageWithoutRepo(ecosystem);
    return {
      ok: false,
      result: {
        ...base,
        repo: null,
        ...packageMeta,
        verdict: "incomplete",
        ...(staleIso ? { stale: true } : {}),
        ...details?.extra,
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
      const resolved = await resolveRegistryTarget({
        lookup: lookupNpm,
        ecosystem: "npm",
        collector: "npm",
        packageField: "npmPackage",
        http,
        name: target.name,
        base,
        signal: opts.signal,
        env: this.opts.env,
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
      });
      if (!resolved.ok) return resolved.result;
      npmInfo = resolved.info;
      ref = resolved.ref;
      registryStaleFetchedAt = resolved.staleFetchedAt;
    } else if (target.kind === "pypi") {
      const resolved = await resolveRegistryTarget({
        lookup: lookupPypi,
        ecosystem: "PyPI",
        collector: "pypi",
        packageField: "pypiPackage",
        http,
        name: target.name,
        base,
        signal: opts.signal,
        env: this.opts.env,
        withoutRepo: (info) => ({
          errorLocalized: localizedPackageWithoutRepo("PyPI", {
            host: info.repositoryHost,
            latest: info.latest,
          }),
          extra: {
            ...(info.repositoryHost ? { repositoryHost: info.repositoryHost } : {}),
            ...(info.repositoryUrl ? { repositoryUrl: info.repositoryUrl } : {}),
            ...(info.latest !== null ? { latestVersion: info.latest } : {}),
          },
        }),
      });
      if (!resolved.ok) return resolved.result;
      pypiInfo = resolved.info;
      ref = resolved.ref;
      registryStaleFetchedAt = resolved.staleFetchedAt;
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

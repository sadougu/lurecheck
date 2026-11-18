import { collectRepo } from "./collect.js";
import { GitHubClient, type GitHubClientOptions } from "./github/client.js";
import { IocStore } from "./sources/ioc.js";
import { lookupNpm } from "./sources/registries.js";
import { runRules } from "./rules.js";
import { decide } from "./score.js";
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

/** Long-lived checker: reuses the HTTP cache, token and IOC list across checks (MCP server, hook). */
export class Checker {
  readonly gh: GitHubClient;
  private iocPromise: Promise<IocStore | null> | null;
  private readonly opts: CheckerOptions;

  constructor(opts: CheckerOptions = {}) {
    this.opts = opts;
    this.gh = new GitHubClient(opts);
    this.iocPromise = opts.ioc !== undefined ? Promise.resolve(opts.ioc) : null;
  }

  ioc(): Promise<IocStore | null> {
    this.iocPromise ??= IocStore.load(this.gh.http).catch(() => null);
    return this.iocPromise;
  }

  private now(): Date {
    return this.opts.now ? this.opts.now() : new Date();
  }

  async check(input: string | Target): Promise<CheckResult> {
    const target = typeof input === "string" ? parseTarget(input) : input;
    const raw = typeof input === "string" ? input : input.raw;
    const checkedAt = this.now().toISOString();
    const base = { target: raw, evidence: [], trust: [], score: 0, apiCalls: 0, checkedAt };
    if (!target) {
      return { ...base, repo: null, verdict: "error", coverage: { complete: false, missing: [] }, error: `Not a GitHub repository or npm package: ${raw}` };
    }

    this.gh.startCheck();
    let npmInfo: RepoData["npm"];
    let ref;
    if (target.kind === "npm") {
      try {
        npmInfo = (await lookupNpm(this.gh.http, target.name)) ?? undefined;
      } catch (err) {
        return { ...base, repo: null, npmPackage: target.name, verdict: "error", coverage: { complete: false, missing: ["npm"] }, error: String(err) };
      }
      if (!npmInfo) {
        return { ...base, repo: null, npmPackage: target.name, verdict: "not-found", coverage: { complete: true, missing: [] }, error: "npm package not found" };
      }
      if (!npmInfo.repository) {
        return {
          ...base,
          repo: null,
          npmPackage: target.name,
          verdict: "incomplete",
          coverage: { complete: false, missing: ["repository"] },
          error: "The npm package does not name a GitHub repository, so its source cannot be checked.",
        };
      }
      ref = npmInfo.repository;
    } else {
      ref = target.ref;
    }

    const data = await collectRepo(ref, {
      gh: this.gh,
      ioc: await this.ioc(),
      skipRegistry: this.opts.skipRegistry,
      now: this.now(),
    });
    if (npmInfo) data.npm = npmInfo;

    const evidence = runRules(data, this.now());
    const d = decide(data, evidence);
    return {
      target: raw,
      repo: data.meta?.fullName ?? `${ref.owner}/${ref.repo}`,
      ...(npmInfo ? { npmPackage: npmInfo.name } : {}),
      verdict: d.verdict,
      score: d.score,
      evidence: d.risk,
      trust: d.trust,
      coverage: d.coverage,
      apiCalls: this.gh.calls,
      checkedAt,
    };
  }
}

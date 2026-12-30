import { existsSync, readFileSync, realpathSync, type Stats, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { CheckerOptions } from "./check.js";
import { HIGH_THRESHOLD, REVIEW_THRESHOLD, type ScoreThresholds } from "./score.js";
import { githubRefFromString, githubShortRefFromString, normalizePypiName, parseTarget, refKey } from "./target.js";
import type { CheckResult } from "./types.js";

export type HookHighAction = "deny" | "ask";

export interface RawAllowConfig {
  targets?: unknown;
  orgs?: unknown;
  scopes?: unknown;
}

export interface RawRulesConfig {
  disabled?: unknown;
}

export interface RawThresholdsConfig {
  review?: unknown;
  high?: unknown;
}

export interface RawSkipCommonConfig {
  npm?: unknown;
  pypi?: unknown;
}

export interface RawHookConfig {
  highAction?: unknown;
}

export interface RawIocConfig {
  entries?: unknown;
}

export interface RawConfigFile {
  allow?: unknown;
  rules?: unknown;
  thresholds?: unknown;
  skipCommon?: unknown;
  hook?: unknown;
  ioc?: unknown;
  trustedRepoConfigs?: unknown;
}

export interface ResolvedAllowPolicy {
  /** Canonical lowercase targets: `owner/repo`, `npm:<pkg>`, `pypi:<pkg>`. */
  targets: Set<string>;
  /** Lowercase GitHub owner/org logins (e.g. `my-org`). */
  orgs: Set<string>;
  /** Lowercase npm scopes with leading `@` and no trailing `/*` (e.g. `@my-org`). */
  scopes: Set<string>;
}

export interface ResolvedConfig {
  allow: ResolvedAllowPolicy;
  rules: {
    disabled: Set<string>;
  };
  thresholds: ScoreThresholds;
  skipCommon: {
    npm: Set<string>;
    pypi: Set<string>;
  };
  hook: {
    highAction: HookHighAction;
  };
  ioc: {
    entries: string[];
  };
  trustedRepoConfigs: string[];
  sources: {
    userConfigPath: string | null;
    repoConfigPath: string | null;
    repoConfigTrusted: boolean;
  };
  warnings: string[];
}

export interface LoadConfigOptions {
  /** Working directory for discovering `.lurecheck.json` and resolving relative paths. Defaults to `process.cwd()`. */
  cwd?: string;
  /** Home directory override for tests. Defaults to `os.homedir()`. */
  homeDir?: string;
  /** Platform override for tests. Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /** Environment variables override for tests. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Explicit config file path from `--config <path>`. */
  configPath?: string | null;
  /** Disable repository `.lurecheck.json` discovery (`--no-repo-config`). */
  noRepoConfig?: boolean;
  /** Additional rule IDs to suppress from `--ignore-rule <ruleId>`. */
  ignoreRules?: readonly string[];
  /**
   * When `true` (CLI `check`/`scan`), malformed or invalid config throws `ConfigError`.
   * When `false` (`hook`/`mcp`), errors are recorded in `warnings` and fall back safely to defaults.
   */
  strict?: boolean;
}

export interface AllowMatch {
  kind: "target" | "org" | "scope";
  value: string;
  display: string;
}

/** Error thrown in strict (CLI) mode when config files or policy flags are malformed or invalid. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const NON_DISABLEABLE_RULES = new Set(["KNOWN_MALICIOUS", "IOC_KNOWN_MALICIOUS"]);
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NPM_SCOPE_RE = /^@[a-z0-9][\w.~-]*$/;

export function defaultConfig(): ResolvedConfig {
  return {
    allow: {
      targets: new Set(),
      orgs: new Set(),
      scopes: new Set(),
    },
    rules: {
      disabled: new Set(),
    },
    thresholds: {
      review: REVIEW_THRESHOLD,
      high: HIGH_THRESHOLD,
    },
    skipCommon: {
      npm: new Set(),
      pypi: new Set(),
    },
    hook: {
      highAction: "deny",
    },
    ioc: {
      entries: [],
    },
    trustedRepoConfigs: [],
    sources: {
      userConfigPath: null,
      repoConfigPath: null,
      repoConfigTrusted: false,
    },
    warnings: [],
  };
}

export function isAllowPolicyEmpty(allow: ResolvedAllowPolicy | undefined): boolean {
  if (!allow) return true;
  return allow.targets.size === 0 && allow.orgs.size === 0 && allow.scopes.size === 0;
}

/** Resolves the default user config path respecting `XDG_CONFIG_HOME` and `APPDATA`. */
export function defaultUserConfigPath(
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (platform === "win32") {
    const base = env.APPDATA?.trim() || join(home, "AppData", "Roaming");
    return join(base, "lurecheck", "config.json");
  }
  const base = env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  return join(base, "lurecheck", "config.json");
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function canonicalTargetKey(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = parseTarget(trimmed);
  if (!parsed) return null;
  return parsed.kind === "github" ? refKey(parsed.ref) : `${parsed.kind}:${parsed.name}`;
}

function normalizeScope(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase().replace(/\/\*$/, "").replace(/\/$/, "");
  return NPM_SCOPE_RE.test(trimmed) ? trimmed : null;
}

function normalizeOrg(raw: string): string | null {
  const trimmed = raw.trim().replace(/^@/, "");
  return OWNER_RE.test(trimmed) ? trimmed.toLowerCase() : null;
}

export function normalizeRuleId(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isNonDisableableRule(ruleId: string): boolean {
  return NON_DISABLEABLE_RULES.has(normalizeRuleId(ruleId));
}

interface ParsedConfigLayer {
  allowTargets?: string[];
  allowOrgs?: string[];
  allowScopes?: string[];
  disabledRules?: string[];
  thresholdReview?: number;
  thresholdHigh?: number;
  skipCommonNpm?: string[];
  skipCommonPypi?: string[];
  hookHighAction?: HookHighAction;
  iocEntries?: string[];
  trustedRepoConfigs?: string[];
}

function readStringArray(value: unknown, field: string, sourceLabel: string): string[] {
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
    throw new ConfigError(`${sourceLabel}: "${field}" must be an array of strings.`);
  }
  return value.map((v) => v.trim()).filter(Boolean);
}

function parseThresholdValue(value: unknown, field: string, min: number, max: number, sourceLabel: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ConfigError(`${sourceLabel}: "${field}" must be a finite number.`);
  }
  if (value < min || value > max) {
    throw new ConfigError(`${sourceLabel}: "${field}" must be between ${min} and ${max} (got ${value}).`);
  }
  return value;
}

function parseConfigObject(raw: unknown, sourceLabel: string): ParsedConfigLayer {
  if (!isPlainObject(raw)) {
    throw new ConfigError(`${sourceLabel}: expected a JSON object at the top level.`);
  }
  const layer: ParsedConfigLayer = {};

  if (raw.allow !== undefined) {
    if (!isPlainObject(raw.allow)) {
      throw new ConfigError(`${sourceLabel}: "allow" must be an object.`);
    }
    if (raw.allow.targets !== undefined) {
      const items = readStringArray(raw.allow.targets, "allow.targets", sourceLabel);
      const normalized: string[] = [];
      for (const item of items) {
        const key = canonicalTargetKey(item);
        if (!key) {
          throw new ConfigError(`${sourceLabel}: invalid target "${item}" in "allow.targets".`);
        }
        normalized.push(key);
      }
      layer.allowTargets = normalized;
    }
    if (raw.allow.orgs !== undefined) {
      const items = readStringArray(raw.allow.orgs, "allow.orgs", sourceLabel);
      const normalized: string[] = [];
      for (const item of items) {
        const org = normalizeOrg(item);
        if (!org) {
          throw new ConfigError(`${sourceLabel}: invalid GitHub org "${item}" in "allow.orgs".`);
        }
        normalized.push(org);
      }
      layer.allowOrgs = normalized;
    }
    if (raw.allow.scopes !== undefined) {
      const items = readStringArray(raw.allow.scopes, "allow.scopes", sourceLabel);
      const normalized: string[] = [];
      for (const item of items) {
        const scope = normalizeScope(item);
        if (!scope) {
          throw new ConfigError(
            `${sourceLabel}: invalid npm scope "${item}" in "allow.scopes" (expected e.g. "@my-org/*").`,
          );
        }
        normalized.push(scope);
      }
      layer.allowScopes = normalized;
    }
  }

  if (raw.rules !== undefined) {
    if (!isPlainObject(raw.rules)) {
      throw new ConfigError(`${sourceLabel}: "rules" must be an object.`);
    }
    if (raw.rules.disabled !== undefined) {
      const items = readStringArray(raw.rules.disabled, "rules.disabled", sourceLabel);
      const normalized: string[] = [];
      for (const item of items) {
        const id = normalizeRuleId(item);
        if (NON_DISABLEABLE_RULES.has(id)) {
          throw new ConfigError(
            `${sourceLabel}: cannot disable "${item}" in "rules.disabled" — known-malicious IOC checks cannot be disabled.`,
          );
        }
        normalized.push(id);
      }
      layer.disabledRules = normalized;
    }
  }

  if (raw.thresholds !== undefined) {
    if (!isPlainObject(raw.thresholds)) {
      throw new ConfigError(`${sourceLabel}: "thresholds" must be an object.`);
    }
    if (raw.thresholds.review !== undefined) {
      layer.thresholdReview = parseThresholdValue(raw.thresholds.review, "thresholds.review", 1, 99, sourceLabel);
    }
    if (raw.thresholds.high !== undefined) {
      layer.thresholdHigh = parseThresholdValue(raw.thresholds.high, "thresholds.high", 2, 100, sourceLabel);
    }
    if (
      layer.thresholdReview !== undefined &&
      layer.thresholdHigh !== undefined &&
      layer.thresholdReview >= layer.thresholdHigh
    ) {
      throw new ConfigError(
        `${sourceLabel}: "thresholds.review" (${layer.thresholdReview}) must be less than "thresholds.high" (${layer.thresholdHigh}).`,
      );
    }
  }

  if (raw.skipCommon !== undefined) {
    if (!isPlainObject(raw.skipCommon)) {
      throw new ConfigError(`${sourceLabel}: "skipCommon" must be an object.`);
    }
    if (raw.skipCommon.npm !== undefined) {
      layer.skipCommonNpm = readStringArray(raw.skipCommon.npm, "skipCommon.npm", sourceLabel).map((s) =>
        s.toLowerCase(),
      );
    }
    if (raw.skipCommon.pypi !== undefined) {
      layer.skipCommonPypi = readStringArray(raw.skipCommon.pypi, "skipCommon.pypi", sourceLabel).map((s) =>
        normalizePypiName(s),
      );
    }
  }

  if (raw.hook !== undefined) {
    if (!isPlainObject(raw.hook)) {
      throw new ConfigError(`${sourceLabel}: "hook" must be an object.`);
    }
    if (raw.hook.highAction !== undefined) {
      if (raw.hook.highAction !== "deny" && raw.hook.highAction !== "ask") {
        throw new ConfigError(
          `${sourceLabel}: "hook.highAction" must be "deny" or "ask" (got ${JSON.stringify(raw.hook.highAction)}).`,
        );
      }
      layer.hookHighAction = raw.hook.highAction;
    }
  }

  if (raw.ioc !== undefined) {
    if (!isPlainObject(raw.ioc)) {
      throw new ConfigError(`${sourceLabel}: "ioc" must be an object.`);
    }
    if (raw.ioc.entries !== undefined) {
      layer.iocEntries = readStringArray(raw.ioc.entries, "ioc.entries", sourceLabel);
    }
  }

  if (raw.trustedRepoConfigs !== undefined) {
    layer.trustedRepoConfigs = readStringArray(raw.trustedRepoConfigs, "trustedRepoConfigs", sourceLabel);
  }

  return layer;
}

function readJsonFile(filePath: string): unknown {
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    throw new ConfigError(`Could not read config file "${filePath}"${code ? ` (${code})` : ""}.`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ConfigError(`Malformed JSON in config file "${filePath}": ${msg}`);
  }
}

function safeRealpath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function isWithinBoundary(candidateRealPath: string, rootRealPath: string): boolean {
  if (candidateRealPath === rootRealPath) return true;
  const prefix = rootRealPath.endsWith(sep) ? rootRealPath : `${rootRealPath}${sep}`;
  return candidateRealPath.startsWith(prefix);
}

/** Finds the nearest git repository root enclosing `startDir`, or `null` if not in a git repo. */
export function findGitRoot(startDir: string): string | null {
  let dir = resolve(startDir);
  while (true) {
    if (existsSync(join(dir, ".git"))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

interface DiscoveredRepoConfig {
  configPath: string;
  realConfigPath: string;
  repoRoot: string;
  realRepoRoot: string;
}

/**
 * Discovers `.lurecheck.json` walking upward from `cwd` to `gitRoot` (or only `cwd` if not in a git repo).
 * Resolves symlinks and rejects any `.lurecheck.json` that escapes the repository root boundary.
 */
export function discoverRepoConfig(cwd: string, warnings: string[]): DiscoveredRepoConfig | null {
  const startDir = resolve(cwd);
  if (!existsSync(startDir)) return null;
  const gitRoot = findGitRoot(startDir);
  const boundaryRoot = gitRoot ?? startDir;
  const realBoundaryRoot = safeRealpath(boundaryRoot);

  let dir = startDir;
  while (true) {
    const candidate = join(dir, ".lurecheck.json");
    if (existsSync(candidate)) {
      let st: Stats | null;
      try {
        st = statSync(candidate);
      } catch {
        st = null;
      }
      if (st?.isFile()) {
        const realCandidate = safeRealpath(candidate);
        if (!isWithinBoundary(realCandidate, realBoundaryRoot)) {
          warnings.push(
            `[lurecheck] Ignoring repository config "${candidate}": symlink resolves outside repository root "${realBoundaryRoot}".`,
          );
          return null;
        }
        return {
          configPath: candidate,
          realConfigPath: realCandidate,
          repoRoot: boundaryRoot,
          realRepoRoot: realBoundaryRoot,
        };
      }
    }
    if (safeRealpath(dir) === realBoundaryRoot) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function resolveGitConfigPath(repoRoot: string): string | null {
  const dotGit = join(repoRoot, ".git");
  let st: Stats;
  try {
    st = statSync(dotGit);
  } catch {
    return null;
  }
  if (st.isDirectory()) {
    const cfg = join(dotGit, "config");
    return existsSync(cfg) ? cfg : null;
  }
  if (st.isFile()) {
    try {
      const content = readFileSync(dotGit, "utf8");
      const m = content.match(/^gitdir:\s*(.+)$/im);
      if (!m?.[1]) return null;
      const gitDir = resolve(repoRoot, m[1].trim());
      const commondirPath = join(gitDir, "commondir");
      if (existsSync(commondirPath)) {
        const commonRel = readFileSync(commondirPath, "utf8").trim();
        if (commonRel) {
          const commonCfg = join(resolve(gitDir, commonRel), "config");
          if (existsSync(commonCfg)) return commonCfg;
        }
      }
      const cfg = join(gitDir, "config");
      return existsSync(cfg) ? cfg : null;
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeRemoteUrl(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
}

/** Extracts git remote URLs and normalized GitHub `owner/repo` keys from `.git/config`. */
function readRepoRemotes(repoRoot: string): { urls: Set<string>; githubRefs: Set<string> } {
  const urls = new Set<string>();
  const githubRefs = new Set<string>();
  const gitConfigPath = resolveGitConfigPath(repoRoot);
  if (!gitConfigPath) return { urls, githubRefs };
  let text: string;
  try {
    text = readFileSync(gitConfigPath, "utf8");
  } catch {
    return { urls, githubRefs };
  }
  let inRemote = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      inRemote = /^\[remote\s+"[^"]+"\]$/i.test(line);
      continue;
    }
    if (!inRemote) continue;
    const m = line.match(/^url\s*=\s*(.+)$/i);
    if (!m?.[1]) continue;
    const url = m[1].trim();
    if (!url) continue;
    urls.add(normalizeRemoteUrl(url));
    const ref = githubRefFromString(url);
    if (ref) githubRefs.add(refKey(ref));
  }
  return { urls, githubRefs };
}

function expandHomePath(p: string, homeDir: string): string {
  if (p === "~") return homeDir;
  if (p.startsWith("~/") || p.startsWith("~\\")) return join(homeDir, p.slice(2));
  return p;
}

function isRepoTrusted(discovered: DiscoveredRepoConfig, trustedEntries: readonly string[], homeDir: string): boolean {
  if (trustedEntries.length === 0) return false;
  const remotes = readRepoRemotes(discovered.repoRoot);
  for (const rawEntry of trustedEntries) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    // 1. Check GitHub owner/repo or remote URL match.
    const ref = githubRefFromString(entry) ?? githubShortRefFromString(entry);
    if (ref && remotes.githubRefs.has(refKey(ref))) return true;
    if (remotes.urls.has(normalizeRemoteUrl(entry))) return true;

    // 2. Check local repository path match (with ~ expansion and symlink resolution).
    const expanded = expandHomePath(entry, homeDir);
    if (isAbsolute(expanded) || entry.startsWith(".") || entry.startsWith("~")) {
      const realEntry = safeRealpath(expanded);
      if (realEntry === discovered.realRepoRoot || realEntry === discovered.realConfigPath) {
        return true;
      }
    }
  }
  return false;
}

function applyUserLayer(config: ResolvedConfig, layer: ParsedConfigLayer, sourceLabel: string): void {
  if (layer.allowTargets) {
    for (const t of layer.allowTargets) config.allow.targets.add(t);
  }
  if (layer.allowOrgs) {
    for (const o of layer.allowOrgs) config.allow.orgs.add(o);
  }
  if (layer.allowScopes) {
    for (const s of layer.allowScopes) config.allow.scopes.add(s);
  }
  if (layer.disabledRules) {
    for (const r of layer.disabledRules) config.rules.disabled.add(r);
  }
  const nextReview = layer.thresholdReview ?? config.thresholds.review;
  const nextHigh = layer.thresholdHigh ?? config.thresholds.high;
  if (nextReview >= nextHigh) {
    throw new ConfigError(
      `${sourceLabel}: effective "thresholds.review" (${nextReview}) must be less than "thresholds.high" (${nextHigh}).`,
    );
  }
  config.thresholds.review = nextReview;
  config.thresholds.high = nextHigh;

  if (layer.skipCommonNpm) {
    for (const p of layer.skipCommonNpm) config.skipCommon.npm.add(p);
  }
  if (layer.skipCommonPypi) {
    for (const p of layer.skipCommonPypi) config.skipCommon.pypi.add(p);
  }
  if (layer.hookHighAction) {
    config.hook.highAction = layer.hookHighAction;
  }
  if (layer.iocEntries) {
    config.ioc.entries.push(...layer.iocEntries);
  }
  if (layer.trustedRepoConfigs) {
    config.trustedRepoConfigs.push(...layer.trustedRepoConfigs);
  }
}

function applyRepoLayer(
  config: ResolvedConfig,
  layer: ParsedConfigLayer,
  repoConfigPath: string,
  trusted: boolean,
  strict: boolean,
): void {
  if (trusted) {
    if (layer.allowTargets) {
      for (const t of layer.allowTargets) config.allow.targets.add(t);
    }
    if (layer.allowOrgs) {
      for (const o of layer.allowOrgs) config.allow.orgs.add(o);
    }
    if (layer.allowScopes) {
      for (const s of layer.allowScopes) config.allow.scopes.add(s);
    }
    if (layer.disabledRules) {
      for (const r of layer.disabledRules) config.rules.disabled.add(r);
    }
    const nextReview = layer.thresholdReview ?? config.thresholds.review;
    const nextHigh = layer.thresholdHigh ?? config.thresholds.high;
    if (nextReview >= nextHigh) {
      throw new ConfigError(
        `${repoConfigPath}: effective "thresholds.review" (${nextReview}) must be less than "thresholds.high" (${nextHigh}).`,
      );
    }
    config.thresholds.review = nextReview;
    config.thresholds.high = nextHigh;
    if (layer.skipCommonNpm) {
      for (const p of layer.skipCommonNpm) config.skipCommon.npm.add(p);
    }
    if (layer.skipCommonPypi) {
      for (const p of layer.skipCommonPypi) config.skipCommon.pypi.add(p);
    }
    if (layer.hookHighAction) {
      config.hook.highAction = layer.hookHighAction;
    }
    if (layer.iocEntries) {
      config.ioc.entries.push(...layer.iocEntries);
    }
    if (layer.trustedRepoConfigs && layer.trustedRepoConfigs.length > 0) {
      config.warnings.push(
        `[lurecheck] Ignoring "trustedRepoConfigs" in repository config "${repoConfigPath}" (only allowed in user config).`,
      );
    }
    return;
  }

  // Untrusted repository config: only allow tightening; ignore loosening fields with a stderr notice.
  const ignoredFields: string[] = [];

  if (layer.allowTargets && layer.allowTargets.length > 0) ignoredFields.push("allow.targets");
  if (layer.allowOrgs && layer.allowOrgs.length > 0) ignoredFields.push("allow.orgs");
  if (layer.allowScopes && layer.allowScopes.length > 0) ignoredFields.push("allow.scopes");
  if (layer.disabledRules && layer.disabledRules.length > 0) ignoredFields.push("rules.disabled");
  if (layer.skipCommonNpm && layer.skipCommonNpm.length > 0) ignoredFields.push("skipCommon.npm");
  if (layer.skipCommonPypi && layer.skipCommonPypi.length > 0) ignoredFields.push("skipCommon.pypi");
  if (layer.trustedRepoConfigs && layer.trustedRepoConfigs.length > 0) ignoredFields.push("trustedRepoConfigs");

  // Thresholds: lower value is stricter; higher value loosens and must be ignored.
  let candidateReview = config.thresholds.review;
  let candidateHigh = config.thresholds.high;
  if (layer.thresholdReview !== undefined) {
    if (layer.thresholdReview < config.thresholds.review) {
      candidateReview = layer.thresholdReview;
    } else if (layer.thresholdReview > config.thresholds.review) {
      ignoredFields.push("thresholds.review");
    }
  }
  if (layer.thresholdHigh !== undefined) {
    if (layer.thresholdHigh < config.thresholds.high) {
      candidateHigh = layer.thresholdHigh;
    } else if (layer.thresholdHigh > config.thresholds.high) {
      ignoredFields.push("thresholds.high");
    }
  }
  if (candidateReview >= candidateHigh) {
    const msg = `${repoConfigPath}: tightened thresholds would produce thresholds.review (${candidateReview}) >= thresholds.high (${candidateHigh}).`;
    if (strict) throw new ConfigError(msg);
    config.warnings.push(`[lurecheck] ${msg} Keeping existing thresholds.`);
  } else {
    config.thresholds.review = candidateReview;
    config.thresholds.high = candidateHigh;
  }

  // hook.highAction: "deny" is stricter than "ask".
  if (layer.hookHighAction === "deny") {
    config.hook.highAction = "deny";
  } else if (layer.hookHighAction === "ask") {
    if (config.hook.highAction !== "ask") {
      ignoredFields.push("hook.highAction");
    }
  }

  // Local IOC entries strictly strengthen protection.
  if (layer.iocEntries && layer.iocEntries.length > 0) {
    config.ioc.entries.push(...layer.iocEntries);
  }

  if (ignoredFields.length > 0) {
    config.warnings.push(
      `[lurecheck] Ignoring untrusted repository config fields in "${repoConfigPath}": ${ignoredFields.join(", ")}. Add this repository to "trustedRepoConfigs" in your user config to enable them.`,
    );
  }
}

/**
 * Loads layered user + repository configuration with security boundary enforcement and CLI `--ignore-rule` overrides.
 */
export function loadConfig(opts: LoadConfigOptions = {}): ResolvedConfig {
  const cwd = opts.cwd ?? process.cwd();
  const home = opts.homeDir ?? homedir();
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const strict = opts.strict ?? true;

  const config = defaultConfig();

  // 1. User config (explicit --config > LURECHECK_CONFIG > default ~/.config/lurecheck/config.json)
  const explicitPath = opts.configPath?.trim() || env.LURECHECK_CONFIG?.trim() || null;
  const userPath = explicitPath ? resolve(cwd, explicitPath) : defaultUserConfigPath(home, platform, env);
  const userConfigRequired = explicitPath !== null;

  if (userConfigRequired || existsSync(userPath)) {
    try {
      const raw = readJsonFile(userPath);
      const layer = parseConfigObject(raw, userPath);
      applyUserLayer(config, layer, userPath);
      config.sources.userConfigPath = userPath;
    } catch (err) {
      if (strict) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      config.warnings.push(`[lurecheck] ${msg} Falling back to built-in defaults.`);
    }
  }

  // 2. Repository .lurecheck.json (unless --no-repo-config)
  if (!opts.noRepoConfig) {
    const discovered = discoverRepoConfig(cwd, config.warnings);
    if (discovered) {
      const trusted = isRepoTrusted(discovered, config.trustedRepoConfigs, home);
      config.sources.repoConfigPath = discovered.configPath;
      config.sources.repoConfigTrusted = trusted;
      try {
        const raw = readJsonFile(discovered.configPath);
        const layer = parseConfigObject(raw, discovered.configPath);
        applyRepoLayer(config, layer, discovered.configPath, trusted, strict);
      } catch (err) {
        if (strict) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        config.warnings.push(`[lurecheck] ${msg} Ignoring repository config.`);
      }
    }
  }

  // 3. CLI --ignore-rule overrides (merged on top; still rejects KNOWN_MALICIOUS / IOC_KNOWN_MALICIOUS)
  if (opts.ignoreRules && opts.ignoreRules.length > 0) {
    for (const rawRule of opts.ignoreRules) {
      const id = normalizeRuleId(rawRule);
      if (!id) continue;
      if (NON_DISABLEABLE_RULES.has(id)) {
        const msg = `Cannot ignore rule "${rawRule}": known-malicious IOC checks cannot be disabled.`;
        if (strict) throw new ConfigError(msg);
        config.warnings.push(`[lurecheck] ${msg}`);
        continue;
      }
      config.rules.disabled.add(id);
    }
  }

  return config;
}

/** Merges additional canonical allowlist targets (e.g. from `LURECHECK_ALLOW`) on top of a `ResolvedAllowPolicy`. */
export function mergeAllowPolicy(
  base: ResolvedAllowPolicy | undefined,
  extraTargets: ReadonlySet<string>,
): ResolvedAllowPolicy {
  return {
    targets: new Set([...(base?.targets ?? []), ...extraTargets]),
    orgs: new Set(base?.orgs ?? []),
    scopes: new Set(base?.scopes ?? []),
  };
}

function repoOwnerOf(repo: string): string {
  const slash = repo.indexOf("/");
  return (slash === -1 ? repo : repo.slice(0, slash)).toLowerCase();
}

function npmScopeOf(pkg: string): string | null {
  if (!pkg.startsWith("@")) return null;
  const slash = pkg.indexOf("/");
  return slash === -1 ? null : pkg.slice(0, slash).toLowerCase();
}

function isUnprovenPackage(r: CheckResult, mismatchRuleId: string): boolean {
  return (
    r.evidence.some((e) => e.ruleId === mismatchRuleId) ||
    ["readme", "tree"].some((part) => r.coverage.missing.includes(part))
  );
}

/**
 * Matches a check result against `allow.targets`, `allow.orgs`, and `allow.scopes`.
 * - Never matches `known-malicious` results.
 * - Preserves package-to-repository verification so spoofed npm/PyPI packages cannot inherit
 *   an allowed repository or GitHub organization.
 */
export function matchAllowPolicy(r: CheckResult, allow: ResolvedAllowPolicy | undefined): AllowMatch | null {
  if (!allow || isAllowPolicyEmpty(allow)) return null;
  if (r.verdict === "known-malicious") return null;

  if (r.npmPackage) {
    // Go by the package that was checked, not by the command's text: `good@npm:evil` installs `evil`.
    const pkgKey = `npm:${r.npmPackage.toLowerCase()}`;
    if (allow.targets.has(pkgKey)) {
      return { kind: "target", value: pkgKey, display: pkgKey };
    }
    const scope = npmScopeOf(r.npmPackage);
    if (scope && allow.scopes.has(scope)) {
      return { kind: "scope", value: scope, display: `${scope}/*` };
    }
    // Any package can claim any repository, so an allowed repo or org covers only a package shown to belong to it.
    if (r.repo !== null && !isUnprovenPackage(r, "NPM_REPOSITORY_MISMATCH")) {
      const repoKey = r.repo.toLowerCase();
      if (allow.targets.has(repoKey)) {
        return { kind: "target", value: repoKey, display: repoKey };
      }
      const owner = repoOwnerOf(r.repo);
      if (allow.orgs.has(owner)) {
        return { kind: "org", value: owner, display: `org:${owner}` };
      }
    }
    return null;
  }

  if (r.pypiPackage) {
    const pkgKey = `pypi:${normalizePypiName(r.pypiPackage)}`;
    if (allow.targets.has(pkgKey)) {
      return { kind: "target", value: pkgKey, display: pkgKey };
    }
    if (r.repo !== null && !isUnprovenPackage(r, "PYPI_REPOSITORY_MISMATCH")) {
      const repoKey = r.repo.toLowerCase();
      if (allow.targets.has(repoKey)) {
        return { kind: "target", value: repoKey, display: repoKey };
      }
      const owner = repoOwnerOf(r.repo);
      if (allow.orgs.has(owner)) {
        return { kind: "org", value: owner, display: `org:${owner}` };
      }
    }
    return null;
  }

  if (r.repo) {
    const repoKey = r.repo.toLowerCase();
    if (allow.targets.has(repoKey)) {
      return { kind: "target", value: repoKey, display: repoKey };
    }
    const owner = repoOwnerOf(r.repo);
    if (allow.orgs.has(owner)) {
      return { kind: "org", value: owner, display: `org:${owner}` };
    }
  }

  // `repo` is the current name; the command and the list may both use one from before a rename.
  const asked = parseTarget(r.target);
  if (asked?.kind === "github") {
    const askedKey = refKey(asked.ref);
    if (allow.targets.has(askedKey)) {
      return { kind: "target", value: askedKey, display: askedKey };
    }
    const askedOwner = asked.ref.owner.toLowerCase();
    if (allow.orgs.has(askedOwner)) {
      return { kind: "org", value: askedOwner, display: `org:${askedOwner}` };
    }
  }
  return null;
}

/** Converts a `ResolvedConfig` into `CheckerOptions` fields. */
export function checkerOptionsFromConfig(
  config: ResolvedConfig,
): Pick<CheckerOptions, "allow" | "disabledRules" | "thresholds" | "extraIocEntries"> {
  return {
    ...(!isAllowPolicyEmpty(config.allow) ? { allow: config.allow } : {}),
    ...(config.rules.disabled.size > 0 ? { disabledRules: config.rules.disabled } : {}),
    thresholds: { ...config.thresholds },
    ...(config.ioc.entries.length > 0 ? { extraIocEntries: [...config.ioc.entries] } : {}),
  };
}

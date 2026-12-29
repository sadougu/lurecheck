import { type Http, type HttpResponse, HttpStatusError, isRateLimitResponse } from "../github/http.js";
import { githubRefFromString, githubShortRefFromString, normalizePypiName, refKey } from "../target.js";
import type { McpRegistryInfo, NpmInfo, PypiInfo, RepoRef } from "../types.js";

const MCP_REGISTRY = "https://registry.modelcontextprotocol.io/v0/servers";
const DAY = 24 * 60 * 60 * 1000;

interface RegistryEntry {
  server?: { name?: string; repository?: { url?: string } };
  name?: string;
  repository?: { url?: string };
}

function registryError(registry: string, { status, ...rest }: HttpResponse): Error {
  const message = `${registry} HTTP ${status}`;
  if (isRateLimitResponse({ status, ...rest })) return new HttpStatusError(status, "rate-limit", message);
  if (status >= 500 && status < 600) return new HttpStatusError(status, "server-error", message);
  return new Error(message);
}

/** Looks the repository up in the official MCP Registry (search by repo name, match by URL). */
export async function lookupMcpRegistry(
  http: Http,
  ref: RepoRef,
  signal?: AbortSignal,
  onStale?: (fetchedAt: number) => void,
): Promise<McpRegistryInfo> {
  const url = `${MCP_REGISTRY}?search=${encodeURIComponent(ref.repo)}&limit=50`;
  const { response, stale, fetchedAt } = await http.get(url, { Accept: "application/json" }, DAY, signal);
  if (stale && fetchedAt !== undefined) onStale?.(fetchedAt);
  if (response.status !== 200) throw registryError("MCP registry", response);
  const data = JSON.parse(response.body) as { servers?: RegistryEntry[] };
  const want = refKey(ref);
  const names: string[] = [];
  for (const entry of data.servers ?? []) {
    const repoUrl = entry.server?.repository?.url ?? entry.repository?.url;
    const name = entry.server?.name ?? entry.name;
    if (!repoUrl || !name) continue;
    const r = githubRefFromString(repoUrl);
    if (r && refKey(r) === want && !names.includes(name)) names.push(name);
  }
  return { listed: names.length > 0, names };
}

/** A registry name proves domain control unless it sits in a GitHub-account namespace. */
export function isDomainNamespace(serverName: string): boolean {
  const ns = serverName.split("/")[0] ?? "";
  return ns.includes(".") && !/^io\.github\./i.test(ns) && !/^ai\.smithery$/i.test(ns);
}

interface ParsedRepoField {
  github: RepoRef | null;
  url?: string;
  host?: string;
}

const NON_GITHUB_SHORTHAND_HOSTS: Record<string, string> = {
  gitlab: "gitlab.com",
  bitbucket: "bitbucket.org",
  sourcehut: "git.sr.ht",
  gist: "gist.github.com",
};

const GITHUB_HOSTS = new Set(["github.com", "raw.githubusercontent.com", "codeload.github.com"]);
const REPO_URL_PROTOCOLS = new Set(["http:", "https:", "git:", "ssh:"]);
const SCP_GENERIC_COLON = /^([a-z]+:\/\/(?:[^/\s@]+@)?[^/:]+):(?!\d+(?:\/|$))/i;
const SCP_SSH_RE = /^(?:[^/\s@]+@)?([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+):.+$/i;
const SHORTHAND_HOST_RE = /^(gitlab|bitbucket|sourcehut|gist):[^\s]+$/i;

function extractNonGithubRepo(raw: string): { url: string; host: string } | null {
  const shorthand = raw.match(SHORTHAND_HOST_RE);
  if (shorthand?.[1]) {
    const host = NON_GITHUB_SHORTHAND_HOSTS[shorthand[1].toLowerCase()];
    return host ? { url: raw, host } : null;
  }

  const normalized = raw.replace(/^git\+/i, "").replace(SCP_GENERIC_COLON, "$1/");
  try {
    const parsed = new URL(normalized);
    if (!REPO_URL_PROTOCOLS.has(parsed.protocol)) return null;
    const host = parsed.hostname
      .toLowerCase()
      .replace(/\.+$/, "")
      .replace(/^www\./, "");
    if (!host || GITHUB_HOSTS.has(host)) return null;
    return { url: raw, host };
  } catch {
    // Fall through to SCP-style SSH syntax (`git@gitlab.com:owner/repo.git`).
  }

  const scp = raw.match(SCP_SSH_RE);
  if (scp?.[1]) {
    const host = scp[1]
      .toLowerCase()
      .replace(/\.+$/, "")
      .replace(/^www\./, "");
    if (!host || GITHUB_HOSTS.has(host)) return null;
    return { url: raw, host };
  }

  return null;
}

export function parseRepoField(raw: string | { url?: string } | undefined): ParsedRepoField | null {
  const repoUrl = (typeof raw === "string" ? raw : raw?.url)?.trim();
  if (!repoUrl) return null;
  const github = githubRefFromString(repoUrl) ?? githubShortRefFromString(repoUrl.replace(/\/$/, ""));
  if (github) return { github };
  const nonGithub = extractNonGithubRepo(repoUrl);
  if (nonGithub) return { github: null, url: nonGithub.url, host: nonGithub.host };
  return null;
}

function extractNpmRepoFields(
  repoRaw: string | { url?: string } | undefined,
  bugsRaw: string | { url?: string } | undefined,
  homepageRaw: string | undefined,
): { repository: RepoRef | null; repositoryUrl?: string; repositoryHost?: string } {
  const repo = parseRepoField(repoRaw);
  const bugs = parseRepoField(bugsRaw);
  const homepage = parseRepoField(homepageRaw);
  const github = repo?.github ?? bugs?.github ?? homepage?.github ?? null;
  if (github) return { repository: github };
  const external = repo ?? bugs;
  return {
    repository: null,
    ...(external?.url ? { repositoryUrl: external.url } : {}),
    ...(external?.host ? { repositoryHost: external.host } : {}),
  };
}

interface NpmVersionMeta {
  version?: string;
  dist?: { attestations?: { url?: string; provenance?: unknown } | null };
  repository?: string | { url?: string };
  homepage?: string;
  bugs?: string | { url?: string };
}

interface NpmPackument {
  repository?: string | { url?: string };
  homepage?: string;
  bugs?: string | { url?: string };
  "dist-tags"?: { latest?: string };
  versions?: Record<string, NpmVersionMeta>;
  time?: Record<string, unknown>;
}

/** Max packument size for best-effort npm timestamp lookups; larger packuments belong to established packages. */
export const MAX_NPM_PACKUMENT_TIMESTAMP_BYTES = 2 * 1024 * 1024;

export interface LookupNpmOptions {
  /** When true, perform a best-effort bounded packument fetch after a `/latest` hit to obtain `createdAt`/`publishedAt`. */
  includeTimestamps?: boolean;
}

function parseValidTimestamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return Number.isFinite(Date.parse(trimmed)) ? trimmed : null;
}

function extractNpmTimestamps(
  time: Record<string, unknown> | undefined,
  latest: string | null,
): { createdAt?: string; publishedAt?: string } {
  if (!time || typeof time !== "object") return {};
  const createdAt = parseValidTimestamp(time.created);
  const publishedAt = latest ? parseValidTimestamp(time[latest]) : null;
  return {
    ...(createdAt ? { createdAt } : {}),
    ...(publishedAt ? { publishedAt } : {}),
  };
}

function extractProvenance(version: NpmVersionMeta | undefined): boolean {
  const att = version?.dist?.attestations;
  return Boolean(att && typeof att === "object" && (att.provenance || att.url));
}

/** Reads npm metadata: which repository the package claims, whether the latest version has provenance, and timestamps. */
export async function lookupNpm(
  http: Http,
  name: string,
  signal?: AbortSignal,
  onStale?: (fetchedAt: number) => void,
  opts?: LookupNpmOptions,
): Promise<NpmInfo | null> {
  const isScoped = name.startsWith("@");
  const packumentPath = isScoped ? name.replace("/", "%2F") : name;
  const packumentUrl = `https://registry.npmjs.org/${packumentPath}`;
  const fetchUrl = async (url: string) => {
    const { response, stale, fetchedAt } = await http.get(url, { Accept: "application/json" }, DAY / 4, signal);
    if (stale && fetchedAt !== undefined) onStale?.(fetchedAt);
    return response;
  };

  const latestRes = await fetchUrl(`https://registry.npmjs.org/${name}/latest`);
  if (latestRes.status === 200) {
    let version: NpmVersionMeta | null = null;
    try {
      version = JSON.parse(latestRes.body) as NpmVersionMeta;
    } catch {
      version = null;
    }
    if (version) {
      const repoFields = extractNpmRepoFields(version.repository, version.bugs, version.homepage);
      // Without a repository here, fall through: the full packument may still name one at the top level.
      if (repoFields.repository || repoFields.repositoryHost) {
        const latest = version.version ?? null;
        let timestamps: { createdAt?: string; publishedAt?: string } = {};
        if (opts?.includeTimestamps) {
          try {
            const { response: packRes } = await http.get(
              packumentUrl,
              { Accept: "application/json" },
              DAY / 4,
              signal,
              {
                maxBodyBytes: MAX_NPM_PACKUMENT_TIMESTAMP_BYTES,
                strictBodyLimit: true,
              },
            );
            if (packRes.status === 200) {
              const pack = JSON.parse(packRes.body) as NpmPackument;
              timestamps = extractNpmTimestamps(pack.time, latest ?? pack["dist-tags"]?.latest ?? null);
            }
          } catch {
            // Oversized (>2 MiB) or failed secondary packument fetches mean timestamps are unavailable; never fail the check.
          }
        }
        return {
          name,
          ...repoFields,
          hasProvenance: extractProvenance(version),
          latest,
          ...timestamps,
        };
      }
    }
  }

  const response = await fetchUrl(packumentUrl);
  if (response.status === 404) return null;
  if (response.status !== 200) throw registryError("npm registry", response);
  const data = JSON.parse(response.body) as NpmPackument;
  const latest = data["dist-tags"]?.latest ?? null;
  const version = latest ? data.versions?.[latest] : undefined;
  const repoFields = extractNpmRepoFields(
    version?.repository ?? data.repository,
    version?.bugs ?? data.bugs,
    version?.homepage ?? data.homepage,
  );
  const timestamps = extractNpmTimestamps(data.time, latest);
  return { name, ...repoFields, hasProvenance: extractProvenance(version), latest, ...timestamps };
}

const PYPI_URL_PRIORITY = [
  "source",
  "source code",
  "repository",
  "code",
  "github",
  "homepage",
  "home",
  "bug tracker",
  "issues",
  "tracker",
];

interface PypiFileEntry {
  upload_time_iso_8601?: string | null;
}

interface PypiJsonResponse {
  info?: {
    name?: string;
    version?: string | null;
    home_page?: string | null;
    project_urls?: Record<string, string | null> | null;
  };
  urls?: PypiFileEntry[] | null;
  releases?: Record<string, PypiFileEntry[] | null> | null;
}

function extractPypiTimestamps(data: PypiJsonResponse): { createdAt?: string; publishedAt?: string } {
  let publishedAt: string | null = null;
  let publishedMs = Number.NEGATIVE_INFINITY;
  if (Array.isArray(data.urls)) {
    for (const file of data.urls) {
      const ts = parseValidTimestamp(file?.upload_time_iso_8601);
      if (!ts) continue;
      const ms = Date.parse(ts);
      if (ms > publishedMs) {
        publishedMs = ms;
        publishedAt = ts;
      }
    }
  }

  let createdAt: string | null = null;
  let createdMs = Number.POSITIVE_INFINITY;
  if (data.releases && typeof data.releases === "object") {
    for (const files of Object.values(data.releases)) {
      if (!Array.isArray(files)) continue;
      for (const file of files) {
        const ts = parseValidTimestamp(file?.upload_time_iso_8601);
        if (!ts) continue;
        const ms = Date.parse(ts);
        if (ms < createdMs) {
          createdMs = ms;
          createdAt = ts;
        }
      }
    }
  }

  return {
    ...(createdAt ? { createdAt } : {}),
    ...(publishedAt ? { publishedAt } : {}),
  };
}

function extractPypiRepo(info: PypiJsonResponse["info"]): RepoRef | null {
  if (!info) return null;
  const urls = info.project_urls;
  if (urls && typeof urls === "object") {
    const entries: [string, string][] = [];
    for (const [k, v] of Object.entries(urls)) {
      if (typeof v === "string" && v.trim()) entries.push([k.trim().toLowerCase(), v.trim()]);
    }
    for (const key of PYPI_URL_PRIORITY) {
      for (const [k, v] of entries) {
        if (k === key) {
          const ref = githubRefFromString(v);
          if (ref) return ref;
        }
      }
    }
    for (const [, v] of entries) {
      const ref = githubRefFromString(v);
      if (ref) return ref;
    }
  }
  if (typeof info.home_page === "string" && info.home_page.trim()) {
    return githubRefFromString(info.home_page);
  }
  return null;
}

/** Reads PyPI metadata: which GitHub repository the package claims in `project_urls` or `home_page`, and timestamps. */
export async function lookupPypi(
  http: Http,
  name: string,
  signal?: AbortSignal,
  onStale?: (fetchedAt: number) => void,
): Promise<PypiInfo | null> {
  const normalized = normalizePypiName(name);
  const url = `https://pypi.org/pypi/${encodeURIComponent(normalized)}/json`;
  const { response, stale, fetchedAt } = await http.get(url, { Accept: "application/json" }, DAY / 4, signal);
  if (stale && fetchedAt !== undefined) onStale?.(fetchedAt);
  if (response.status === 404) return null;
  if (response.status !== 200) throw registryError("PyPI registry", response);
  const data = JSON.parse(response.body) as PypiJsonResponse;
  const timestamps = extractPypiTimestamps(data);
  return {
    name: normalized,
    repository: extractPypiRepo(data.info),
    latest: data.info?.version ?? null,
    ...timestamps,
  };
}

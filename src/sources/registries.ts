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

/** Only new packages matter for their age, and those have small metadata; reading stops here for the rest. */
const MAX_NPM_PACKUMENT_TIMESTAMP_BYTES = 2 * 1024 * 1024;
const MAX_PYPI_HISTORY_BYTES = 256 * 1024;

export interface LookupNpmOptions {
  /** Also read when the package and its latest version were published, which takes one more request. */
  includeTimestamps?: boolean;
}

interface PackageTimestamps {
  createdAt?: string;
  publishedAt?: string;
}

function parseValidTimestamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return Number.isFinite(Date.parse(trimmed)) ? trimmed : null;
}

function extractNpmTimestamps(time: Record<string, unknown> | undefined, latest: string | null): PackageTimestamps {
  if (!time || typeof time !== "object") return {};
  const createdAt = parseValidTimestamp(time.created);
  const publishedAt = latest ? parseValidTimestamp(time[latest]) : null;
  return {
    ...(createdAt ? { createdAt } : {}),
    ...(publishedAt ? { publishedAt } : {}),
  };
}

/** Keeps the two dates of an npm packument, so megabytes of metadata are neither cached nor downloaded again. */
function projectNpmTimes(body: string): string {
  try {
    const pack = JSON.parse(body) as NpmPackument;
    const latest = pack["dist-tags"]?.latest;
    return JSON.stringify({
      time: { created: pack.time?.created, ...(latest ? { [latest]: pack.time?.[latest] } : {}) },
    });
  } catch {
    // Cut at the size limit: a package with that much history is not new.
    return "{}";
  }
}

async function lookupNpmTimestamps(
  http: Http,
  packumentUrl: string,
  latest: string | null,
  signal?: AbortSignal,
): Promise<PackageTimestamps> {
  try {
    const { response } = await http.get(packumentUrl, { Accept: "application/json" }, DAY / 4, signal, {
      maxBodyBytes: MAX_NPM_PACKUMENT_TIMESTAMP_BYTES,
      cacheVariant: "times",
      transformBody: projectNpmTimes,
    });
    return response.status === 200
      ? extractNpmTimestamps((JSON.parse(response.body) as NpmPackument).time, latest)
      : {};
  } catch {
    // The age is one signal among many; a check must not fail for want of it.
    return {};
  }
}

const NPM_REGISTRY_ORIGIN = "https://registry.npmjs.org";
const MAX_ATTESTATION_BODY_BYTES = 1024 * 1024;
const IN_TOTO_PAYLOAD_TYPE = "application/vnd.in-toto+json";
const SLSA_PROVENANCE_PREFIX = "https://slsa.dev/provenance/";

function extractProvenance(version: NpmVersionMeta | undefined): boolean {
  const att = version?.dist?.attestations;
  return Boolean(att && typeof att === "object" && att.provenance);
}

function parseNpmAttestationUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.origin !== NPM_REGISTRY_ORIGIN || parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function isDirectGithubRepoUri(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim().replace(/^git\+/i, ""));
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      (host === "github.com" || host === "www.github.com")
    );
  } catch {
    return false;
  }
}

function extractSlsaRepoUri(statement: unknown): string | null {
  if (!statement || typeof statement !== "object") return null;
  const s = statement as {
    predicateType?: unknown;
    predicate?: {
      buildDefinition?: { externalParameters?: { workflow?: { repository?: unknown } } };
      invocation?: { configSource?: { uri?: unknown } };
    };
  };
  if (typeof s.predicateType !== "string" || !s.predicateType.startsWith(SLSA_PROVENANCE_PREFIX)) return null;
  const v1Repo = s.predicate?.buildDefinition?.externalParameters?.workflow?.repository;
  if (typeof v1Repo === "string" && v1Repo.trim()) return v1Repo.trim();
  const v02Uri = s.predicate?.invocation?.configSource?.uri;
  if (typeof v02Uri === "string" && v02Uri.trim()) return v02Uri.trim();
  return null;
}

function attestationMatchesRepo(body: string, claimedRepo: RepoRef): boolean {
  if (Buffer.byteLength(body, "utf8") > MAX_ATTESTATION_BODY_BYTES) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object") return false;
  const attestations = (parsed as { attestations?: unknown }).attestations;
  if (!Array.isArray(attestations)) return false;

  const want = refKey(claimedRepo);
  for (const entry of attestations) {
    if (!entry || typeof entry !== "object") continue;
    const envelope = (entry as { bundle?: { dsseEnvelope?: { payloadType?: unknown; payload?: unknown } } }).bundle
      ?.dsseEnvelope;
    if (!envelope || envelope.payloadType !== IN_TOTO_PAYLOAD_TYPE) continue;
    if (typeof envelope.payload !== "string" || !envelope.payload) continue;

    let statement: unknown;
    try {
      const decoded = Buffer.from(envelope.payload, "base64").toString("utf8");
      statement = JSON.parse(decoded);
    } catch {
      continue;
    }

    const repoUri = extractSlsaRepoUri(statement);
    if (!repoUri || !isDirectGithubRepoUri(repoUri)) continue;
    const attestedRef = githubRefFromString(repoUri);
    if (attestedRef && refKey(attestedRef) === want) return true;
  }
  return false;
}

async function verifyProvenanceRepo(
  http: Http,
  version: NpmVersionMeta | undefined,
  claimedRepo: RepoRef | null,
  signal?: AbortSignal,
  onStale?: (fetchedAt: number) => void,
): Promise<boolean> {
  if (!claimedRepo || !extractProvenance(version)) return false;
  const attestationUrl = parseNpmAttestationUrl(version?.dist?.attestations?.url);
  if (!attestationUrl) return false;

  try {
    const { response, stale, fetchedAt } = await http.get(
      attestationUrl,
      { Accept: "application/json" },
      DAY / 4,
      signal,
      { maxBodyBytes: MAX_ATTESTATION_BODY_BYTES },
    );
    if (stale && fetchedAt !== undefined) onStale?.(fetchedAt);
    if (response.status !== 200) return false;
    return attestationMatchesRepo(response.body, claimedRepo);
  } catch {
    return false;
  }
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
        const hasProvenance = extractProvenance(version);
        const [provenanceMatchesRepo, timestamps] = await Promise.all([
          verifyProvenanceRepo(http, version, repoFields.repository, signal, onStale),
          opts?.includeTimestamps ? lookupNpmTimestamps(http, packumentUrl, latest, signal) : {},
        ]);
        return {
          name,
          ...repoFields,
          hasProvenance,
          provenanceMatchesRepo,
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
  const hasProvenance = extractProvenance(version);
  const provenanceMatchesRepo = await verifyProvenanceRepo(http, version, repoFields.repository, signal, onStale);
  const timestamps = extractNpmTimestamps(data.time, latest);
  return { name, ...repoFields, hasProvenance, provenanceMatchesRepo, latest, ...timestamps };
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
const PYPI_EXTERNAL_URL_PRIORITY = [
  "source",
  "source code",
  "repository",
  "code",
  "github",
  "gitlab",
  "bitbucket",
  "sourcehut",
  "codeberg",
  "bug tracker",
  "issues",
  "tracker",
];

const KNOWN_GIT_HOSTS = new Set(["gitlab.com", "bitbucket.org", "git.sr.ht", "codeberg.org", "gist.github.com"]);
const EXPLICIT_GIT_SCHEME_RE = /^(?:git\+|git:\/\/|ssh:\/\/|(?:gitlab|bitbucket|sourcehut|gist):|[^/\s@]+@[^/\s:]+:)/i;

interface PypiJsonResponse {
  info?: {
    name?: string;
    version?: string | null;
    home_page?: string | null;
    project_urls?: Record<string, string | null> | null;
  };
  urls?: PypiFileEntry[] | null;
  releases?: Record<string, PypiFileEntry[] | null> | null;
  /** Written by `projectPypiBody`; missing when the release history was too long to read. */
  times?: PackageTimestamps;
}

function extractPypiTimestamps(data: PypiJsonResponse): PackageTimestamps {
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

function isKnownExternalRepo(parsed: ParsedRepoField | null): parsed is { github: null; url: string; host: string } {
  return Boolean(
    parsed?.host && parsed.url && (KNOWN_GIT_HOSTS.has(parsed.host) || EXPLICIT_GIT_SCHEME_RE.test(parsed.url)),
  );
}

function extractPypiRepo(info: PypiJsonResponse["info"]): {
  repository: RepoRef | null;
  repositoryUrl?: string;
  repositoryHost?: string;
} {
  if (!info) return { repository: null };
  const urls = info.project_urls;
  const entries: [string, string][] = [];
  if (urls && typeof urls === "object") {
    for (const [k, v] of Object.entries(urls)) {
      if (typeof v === "string" && v.trim()) entries.push([k.trim().toLowerCase(), v.trim()]);
    }
  }

  // First pass: prefer any GitHub repository in PYPI_URL_PRIORITY order, then remaining project_urls, then home_page.
  for (const key of PYPI_URL_PRIORITY) {
    for (const [k, v] of entries) {
      if (k === key) {
        const parsed = parseRepoField(v);
        if (parsed?.github) return { repository: parsed.github };
      }
    }
  }
  for (const [, v] of entries) {
    const parsed = parseRepoField(v);
    if (parsed?.github) return { repository: parsed.github };
  }
  const homeParsed = typeof info.home_page === "string" ? parseRepoField(info.home_page) : null;
  if (homeParsed?.github) return { repository: homeParsed.github };

  // Second pass: preserve non-GitHub repository hosts in priority order (excluding generic homepage/docs URLs).
  for (const key of PYPI_EXTERNAL_URL_PRIORITY) {
    for (const [k, v] of entries) {
      if (k === key) {
        const parsed = parseRepoField(v);
        if (parsed?.host && parsed.url) {
          return { repository: null, repositoryUrl: parsed.url, repositoryHost: parsed.host };
        }
      }
    }
  }
  // Legacy packages sometimes put a GitLab/Bitbucket/SourceHut URL only in Homepage or home_page.
  for (const key of ["homepage", "home"]) {
    for (const [k, v] of entries) {
      if (k === key) {
        const parsed = parseRepoField(v);
        if (isKnownExternalRepo(parsed)) {
          return { repository: null, repositoryUrl: parsed.url, repositoryHost: parsed.host };
        }
      }
    }
  }
  if (isKnownExternalRepo(homeParsed)) {
    return { repository: null, repositoryUrl: homeParsed.url, repositoryHost: homeParsed.host };
  }
  return { repository: null };
}

function projectPypiBody(body: string): string {
  const data = JSON.parse(body) as PypiJsonResponse;
  const info = data?.info;
  if (!info || typeof info !== "object") {
    return "{}";
  }
  const projected: {
    version?: string | null;
    home_page?: string | null;
    project_urls?: Record<string, string | null> | null;
  } = {};
  if ("version" in info) projected.version = info.version;
  if ("home_page" in info) projected.home_page = info.home_page;
  if ("project_urls" in info) projected.project_urls = info.project_urls;
  return JSON.stringify({ info: projected, times: extractPypiTimestamps(data) });
}

/** Reads PyPI metadata: which repository the package claims in `project_urls` or `home_page`, and its dates. */
export async function lookupPypi(
  http: Http,
  name: string,
  signal?: AbortSignal,
  onStale?: (fetchedAt: number) => void,
): Promise<PypiInfo | null> {
  const normalized = normalizePypiName(name);
  const url = `https://pypi.org/pypi/${encodeURIComponent(normalized)}/json`;
  const { response, stale, fetchedAt } = await http.get(url, { Accept: "application/json" }, DAY / 4, signal, {
    jsonPrefixKey: "info",
    jsonPrefixExtraBytes: MAX_PYPI_HISTORY_BYTES,
    transformBody: projectPypiBody,
  });
  if (stale && fetchedAt !== undefined) onStale?.(fetchedAt);
  if (response.status === 404) return null;
  if (response.status !== 200) throw registryError("PyPI registry", response);
  const data = JSON.parse(response.body) as PypiJsonResponse;
  return {
    name: normalized,
    ...extractPypiRepo(data.info),
    latest: data.info?.version ?? null,
    ...data.times,
  };
}

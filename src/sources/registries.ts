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

function extractProvenance(version: NpmVersionMeta | undefined): boolean {
  const att = version?.dist?.attestations;
  return Boolean(att && typeof att === "object" && (att.provenance || att.url));
}

/** Reads npm metadata: which repository the package claims, and whether the latest version has provenance. */
export async function lookupNpm(
  http: Http,
  name: string,
  signal?: AbortSignal,
  onStale?: (fetchedAt: number) => void,
): Promise<NpmInfo | null> {
  const isScoped = name.startsWith("@");
  const packumentPath = isScoped ? name.replace("/", "%2F") : name;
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
        return {
          name,
          ...repoFields,
          hasProvenance: extractProvenance(version),
          latest: version.version ?? null,
        };
      }
    }
  }

  const response = await fetchUrl(`https://registry.npmjs.org/${packumentPath}`);
  if (response.status === 404) return null;
  if (response.status !== 200) throw registryError("npm registry", response);
  const data = JSON.parse(response.body) as {
    repository?: string | { url?: string };
    homepage?: string;
    bugs?: string | { url?: string };
    "dist-tags"?: { latest?: string };
    versions?: Record<string, NpmVersionMeta>;
  };
  const latest = data["dist-tags"]?.latest ?? null;
  const version = latest ? data.versions?.[latest] : undefined;
  const repoFields = extractNpmRepoFields(
    version?.repository ?? data.repository,
    version?.bugs ?? data.bugs,
    version?.homepage ?? data.homepage,
  );
  return { name, ...repoFields, hasProvenance: extractProvenance(version), latest };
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

const PYPI_NON_GITHUB_KEYS = [
  "source",
  "source code",
  "repository",
  "code",
  "github",
  "bug tracker",
  "issues",
  "tracker",
];

interface PypiUrlEntry {
  filename?: string;
  packagetype?: string;
}

interface PypiJsonResponse {
  info?: {
    name?: string;
    version?: string | null;
    home_page?: string | null;
    project_urls?: Record<string, string | null> | null;
  };
  urls?: PypiUrlEntry[] | null;
}

interface PypiProvenanceResponse {
  attestation_bundles?: {
    attestations?: unknown[];
  }[];
}

function extractPypiRepo(info: PypiJsonResponse["info"]): {
  repository: RepoRef | null;
  repositoryUrl?: string;
  repositoryHost?: string;
} {
  if (!info) return { repository: null };
  const entries: [string, string][] = [];
  const urls = info.project_urls;
  if (urls && typeof urls === "object") {
    for (const [k, v] of Object.entries(urls)) {
      if (typeof v === "string" && v.trim()) entries.push([k.trim().toLowerCase(), v.trim()]);
    }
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
  }
  if (typeof info.home_page === "string" && info.home_page.trim()) {
    const parsed = parseRepoField(info.home_page);
    if (parsed?.github) return { repository: parsed.github };
  }
  for (const key of PYPI_NON_GITHUB_KEYS) {
    for (const [k, v] of entries) {
      if (k === key) {
        const parsed = parseRepoField(v);
        if (parsed?.host && parsed.url) {
          return { repository: null, repositoryUrl: parsed.url, repositoryHost: parsed.host };
        }
      }
    }
  }
  return { repository: null };
}

function pickPypiDistributionFilename(urls: PypiUrlEntry[] | null | undefined): string | null {
  if (!Array.isArray(urls)) return null;
  const withName = urls.filter(
    (u): u is PypiUrlEntry & { filename: string } => typeof u?.filename === "string" && u.filename.trim().length > 0,
  );
  if (withName.length === 0) return null;
  const preferred =
    withName.find((u) => u.packagetype === "bdist_wheel") ??
    withName.find((u) => u.packagetype === "sdist") ??
    withName[0];
  return preferred ? preferred.filename.trim() : null;
}

async function lookupPypiProvenance(
  http: Http,
  normalizedName: string,
  version: string | null,
  urls: PypiUrlEntry[] | null | undefined,
  signal?: AbortSignal,
  onStale?: (fetchedAt: number) => void,
): Promise<boolean> {
  if (!version) return false;
  const filename = pickPypiDistributionFilename(urls);
  if (!filename) return false;
  const url = `https://pypi.org/integrity/${encodeURIComponent(normalizedName)}/${encodeURIComponent(version)}/${encodeURIComponent(filename)}/provenance`;
  try {
    const { response, stale, fetchedAt } = await http.get(
      url,
      { Accept: "application/vnd.pypi.integrity.v1+json" },
      DAY / 4,
      signal,
    );
    if (response.status !== 200) return false;
    if (stale && fetchedAt !== undefined) onStale?.(fetchedAt);
    const data = JSON.parse(response.body) as PypiProvenanceResponse;
    return Boolean(
      Array.isArray(data?.attestation_bundles) &&
        data.attestation_bundles.some((b) => Array.isArray(b?.attestations) && b.attestations.length > 0),
    );
  } catch {
    return false;
  }
}

/** Reads PyPI metadata: which repository the package claims, and whether the latest release has PEP 740 provenance. */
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
  const latest = data.info?.version ?? null;
  const repoFields = extractPypiRepo(data.info);
  const hasProvenance = await lookupPypiProvenance(http, normalized, latest, data.urls, signal, onStale);
  return {
    name: normalized,
    ...repoFields,
    hasProvenance,
    latest,
  };
}

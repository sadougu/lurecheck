import { HttpStatusError, isRateLimitResponse, type Http, type HttpResponse } from "../github/http.js";
import { githubRefFromString, normalizePypiName, refKey } from "../target.js";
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

function parseRepoField(raw: string | { url?: string } | undefined): RepoRef | null {
  const repoUrl = (typeof raw === "string" ? raw : raw?.url)?.trim();
  if (!repoUrl) return null;
  const direct = githubRefFromString(repoUrl);
  if (direct) return direct;
  const clean = repoUrl.replace(/#.*$/, "");
  if (/^(?:github|gh):/i.test(clean)) return githubRefFromString(`https://github.com/${clean.replace(/^(?:github|gh):/i, "")}`);
  if (/^[\w.-]+\/[\w.-]+$/.test(clean)) return githubRefFromString(`https://github.com/${clean}`);
  return null;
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
  const path = isScoped ? name.replace("/", "%2F") : name;
  const fetchMeta = async (suffix = "") => {
    const { response, stale, fetchedAt } = await http.get(`https://registry.npmjs.org/${path}${suffix}`, { Accept: "application/json" }, DAY / 4, signal);
    if (stale && fetchedAt !== undefined) onStale?.(fetchedAt);
    return response;
  };

  if (!isScoped) {
    const response = await fetchMeta("/latest");
    if (response.status === 200) {
      const version = JSON.parse(response.body) as NpmVersionMeta;
      const repository =
        parseRepoField(version.repository) ??
        parseRepoField(version.bugs) ??
        parseRepoField(version.homepage);
      // Without a repository here, fall through: the full packument may still name one at the top level.
      if (repository) {
        return {
          name,
          repository,
          hasProvenance: extractProvenance(version),
          latest: version.version ?? null,
        };
      }
    } else if (response.status !== 404 && response.status !== 405) {
      throw registryError("npm registry", response);
    }
  }

  const response = await fetchMeta();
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
  const repository =
    parseRepoField(version?.repository ?? data.repository) ??
    parseRepoField(version?.bugs ?? data.bugs) ??
    parseRepoField(version?.homepage ?? data.homepage);
  return { name, repository, hasProvenance: extractProvenance(version), latest };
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

interface PypiJsonResponse {
  info?: {
    name?: string;
    version?: string | null;
    home_page?: string | null;
    project_urls?: Record<string, string | null> | null;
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

/** Reads PyPI metadata: which GitHub repository the package claims in `project_urls` or `home_page`. */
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
  return {
    name: normalized,
    repository: extractPypiRepo(data.info),
    latest: data.info?.version ?? null,
  };
}

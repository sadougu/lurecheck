import { HttpStatusError, isRateLimitResponse, type Http } from "../github/http.js";
import { githubRefFromString, refKey } from "../target.js";
import type { McpRegistryInfo, NpmInfo, RepoRef } from "../types.js";

const MCP_REGISTRY = "https://registry.modelcontextprotocol.io/v0/servers";
const DAY = 24 * 60 * 60 * 1000;

interface RegistryEntry {
  server?: { name?: string; repository?: { url?: string } };
  name?: string;
  repository?: { url?: string };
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
  if (response.status !== 200) {
    if (isRateLimitResponse(response)) {
      throw new HttpStatusError(response.status, "rate-limit", `MCP registry HTTP ${response.status}`);
    }
    if (response.status >= 500 && response.status < 600) {
      throw new HttpStatusError(response.status, "server-error", `MCP registry HTTP ${response.status}`);
    }
    throw new Error(`MCP registry HTTP ${response.status}`);
  }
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

/** Reads npm metadata: which repository the package claims, and whether the latest version has provenance. */
export async function lookupNpm(
  http: Http,
  name: string,
  signal?: AbortSignal,
  onStale?: (fetchedAt: number) => void,
): Promise<NpmInfo | null> {
  const path = name.startsWith("@") ? name.replace("/", "%2F") : name;
  const { response, stale, fetchedAt } = await http.get(`https://registry.npmjs.org/${path}`, { Accept: "application/json" }, DAY / 4, signal);
  if (stale && fetchedAt !== undefined) onStale?.(fetchedAt);
  if (response.status === 404) return null;
  if (response.status !== 200) {
    if (isRateLimitResponse(response)) {
      throw new HttpStatusError(response.status, "rate-limit", `npm registry HTTP ${response.status}`);
    }
    if (response.status >= 500 && response.status < 600) {
      throw new HttpStatusError(response.status, "server-error", `npm registry HTTP ${response.status}`);
    }
    throw new Error(`npm registry HTTP ${response.status}`);
  }
  const data = JSON.parse(response.body) as {
    repository?: string | { url?: string };
    homepage?: string;
    bugs?: string | { url?: string };
    "dist-tags"?: { latest?: string };
    versions?: Record<
      string,
      {
        dist?: { attestations?: { url?: string; provenance?: unknown } | null };
        repository?: string | { url?: string };
        homepage?: string;
        bugs?: string | { url?: string };
      }
    >;
  };
  const latest = data["dist-tags"]?.latest ?? null;
  const version = latest ? data.versions?.[latest] : undefined;
  const repository =
    parseRepoField(version?.repository ?? data.repository) ??
    parseRepoField(version?.bugs ?? data.bugs) ??
    parseRepoField(version?.homepage ?? data.homepage);
  const att = version?.dist?.attestations;
  const hasProvenance = Boolean(att && typeof att === "object" && (att.provenance || att.url));
  return { name, repository, hasProvenance, latest };
}

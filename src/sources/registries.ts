import type { Http } from "../github/http.js";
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
export async function lookupMcpRegistry(http: Http, ref: RepoRef): Promise<McpRegistryInfo> {
  const url = `${MCP_REGISTRY}?search=${encodeURIComponent(ref.repo)}&limit=50`;
  const { response } = await http.get(url, { Accept: "application/json" }, DAY);
  if (response.status !== 200) throw new Error(`MCP registry HTTP ${response.status}`);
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

/** Reads npm metadata: which repository the package claims, and whether the latest version has provenance. */
export async function lookupNpm(http: Http, name: string): Promise<NpmInfo | null> {
  const path = name.startsWith("@") ? name.replace("/", "%2F") : name;
  const { response } = await http.get(`https://registry.npmjs.org/${path}`, { Accept: "application/json" }, DAY / 4);
  if (response.status === 404) return null;
  if (response.status !== 200) throw new Error(`npm registry HTTP ${response.status}`);
  const data = JSON.parse(response.body) as {
    repository?: string | { url?: string };
    "dist-tags"?: { latest?: string };
    versions?: Record<string, { dist?: { attestations?: unknown }; repository?: string | { url?: string } }>;
  };
  const latest = data["dist-tags"]?.latest ?? null;
  const version = latest ? data.versions?.[latest] : undefined;
  const repoField = version?.repository ?? data.repository;
  const repoUrl = typeof repoField === "string" ? repoField : repoField?.url;
  let repository: RepoRef | null = null;
  if (repoUrl) {
    repository = githubRefFromString(repoUrl);
    if (!repository && /^[\w.-]+\/[\w.-]+$/.test(repoUrl)) repository = githubRefFromString(`https://github.com/${repoUrl}`);
    if (!repository && repoUrl.startsWith("github:")) repository = githubRefFromString(`https://github.com/${repoUrl.slice(7)}`);
  }
  return { name, repository, hasProvenance: Boolean(version?.dist?.attestations), latest };
}

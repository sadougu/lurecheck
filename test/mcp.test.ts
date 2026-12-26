import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Checker } from "../src/check.js";
import { compareCandidates, createServer } from "../src/mcp.js";
import { Http, type HttpResponse, type Transport } from "../src/github/http.js";
import { isDomainNamespace, lookupMcpRegistry, lookupNpm } from "../src/sources/registries.js";
import type { CheckResult } from "../src/types.js";

function makeResult(over: Partial<CheckResult>): CheckResult {
  return {
    target: "a/b",
    repo: "a/b",
    verdict: "no-lure-signals",
    score: 0,
    evidence: [],
    trust: [],
    coverage: { complete: true, missing: [] },
    apiCalls: 8,
    checkedAt: "2026-11-18T00:00:00Z",
    ...over,
  };
}

describe("compareCandidates", () => {
  it("ranks strongly trusted clean repos ahead of zero-trust clean repos", () => {
    const unknown = makeResult({ repo: "newuser/some-mcp", score: 0, trust: [] });
    const official = makeResult({
      repo: "github/github-mcp-server",
      score: 0,
      trust: [
        { ruleId: "VERIFIED_ORGANIZATION", severity: "trust", weight: -40, title: { en: "", zh: "" }, detail: { en: "", zh: "" } },
        { ruleId: "ESTABLISHED_OWNER", severity: "trust", weight: -15, title: { en: "", zh: "" }, detail: { en: "", zh: "" } },
      ],
    });
    const lure = makeResult({ repo: "evil/some-mcp", verdict: "high", score: 100 });
    const ordered = [lure, unknown, official].sort(compareCandidates);
    expect(ordered.map((r) => r.repo)).toEqual(["github/github-mcp-server", "newuser/some-mcp", "evil/some-mcp"]);
  });
});

describe("registries", () => {
  it("parses npm shorthand, bugs fallback, and attestation provenance safely", async () => {
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url.endsWith("/pkg-a")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            "dist-tags": { latest: "1.0.0" },
            versions: {
              "1.0.0": {
                repository: "github:acme/pkg-a#main",
                dist: { attestations: { provenance: { predicateType: "https://slsa.dev/provenance/v1" } } },
              },
            },
          }),
        };
      }
      if (url.endsWith("/pkg-empty-att")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            "dist-tags": { latest: "1.0.0" },
            bugs: { url: "https://github.com/acme/pkg-b/issues" },
            versions: { "1.0.0": { dist: { attestations: {} } } },
          }),
        };
      }
      return { status: 404, headers: {}, body: "{}" };
    };
    const http = new Http({ transport, cacheDir: null });
    expect(await lookupNpm(http, "pkg-a")).toEqual({
      name: "pkg-a",
      repository: { owner: "acme", repo: "pkg-a" },
      hasProvenance: true,
      latest: "1.0.0",
    });
    expect(await lookupNpm(http, "pkg-empty-att")).toEqual({
      name: "pkg-empty-att",
      repository: { owner: "acme", repo: "pkg-b" },
      hasProvenance: false,
      latest: "1.0.0",
    });
    expect(await lookupNpm(http, "missing-pkg")).toBeNull();
  });

  it("matches MCP Registry entries by repository URL and classifies domain namespaces", async () => {
    const transport: Transport = async (): Promise<HttpResponse> => ({
      status: 200,
      headers: {},
      body: JSON.stringify({
        servers: [
          { server: { name: "com.acme/mcp", repository: { url: "https://github.com/acme/mcp-server.git" } } },
          { server: { name: "io.github.other/mcp", repository: { url: "https://github.com/other/mcp-server" } } },
        ],
      }),
    });
    const http = new Http({ transport, cacheDir: null });
    expect(await lookupMcpRegistry(http, { owner: "acme", repo: "mcp-server" })).toEqual({
      listed: true,
      names: ["com.acme/mcp"],
    });
    expect(isDomainNamespace("com.acme/mcp")).toBe(true);
    expect(isDomainNamespace("io.github.acme/mcp")).toBe(false);
    expect(isDomainNamespace("ai.smithery/mcp")).toBe(false);
  });
});

describe("MCP server diagnostics", () => {
  it("surfaces invalid-token diagnostics in check_repo and omits score 0 on incomplete in rank_candidates", async () => {
    const transport: Transport = async (url, headers): Promise<HttpResponse> => {
      if (headers.Authorization) {
        return { status: 401, headers: {}, body: '{"message":"Bad credentials"}' };
      }
      if (url.endsWith("/repos/acme/blocked")) {
        return { status: 403, headers: {}, body: '{"message":"Forbidden"}' };
      }
      if (url.endsWith("/repos/acme/good")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            full_name: "acme/good",
            owner: { login: "acme", type: "User" },
            name: "good",
            description: "good",
            fork: false,
            archived: false,
            stargazers_count: 10,
            forks_count: 1,
            subscribers_count: 1,
            open_issues_count: 0,
            has_issues: true,
            topics: [],
            language: "TypeScript",
            created_at: "2024-01-01T00:00:00Z",
            pushed_at: "2026-11-01T00:00:00Z",
            default_branch: "main",
            size: 10,
          }),
        };
      }
      if (url.includes("/readme")) return { status: 200, headers: {}, body: "# good" };
      if (url.includes("/commits")) return { status: 200, headers: {}, body: "[]" };
      if (url.includes("/git/trees/")) return { status: 200, headers: {}, body: '{"truncated":false,"tree":[]}' };
      if (url.includes("/releases")) return { status: 200, headers: {}, body: "[]" };
      if (url.includes("/users/acme")) {
        return { status: 200, headers: {}, body: '{"login":"acme","type":"User","created_at":"2020-01-01T00:00:00Z","followers":5,"public_repos":5}' };
      }
      if (url.includes("/search/")) return { status: 200, headers: {}, body: '{"items":[]}' };
      return { status: 404, headers: {}, body: '{"message":"Not Found"}' };
    };

    const checker = new Checker({ transport, cacheDir: null, token: "revoked_tok", ioc: null, skipRegistry: true });
    const server = createServer(checker);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const checkRes = await client.callTool({ name: "check_repo", arguments: { target: "acme/good" } });
      const checkContent = checkRes.content as Array<{ type: string; text: string }>;
      expect(checkContent[0]?.text).toContain("HTTP 401");
      expect(JSON.parse(checkContent[1]!.text)).toMatchObject({
        verdict: "no-lure-signals",
        tokenInvalid: true,
      });

      const rankRes = await client.callTool({
        name: "rank_candidates",
        arguments: { targets: ["acme/good", "acme/blocked"] },
      });
      const rankContent = rankRes.content as Array<{ type: string; text: string }>;
      const summary = rankContent[0]!.text;
      expect(summary).toContain("acme/good — no-lure-signals (score 0) [invalid token]");
      expect(summary).toContain("acme/blocked — incomplete [invalid token]");
      expect(summary).not.toContain("acme/blocked — incomplete (score 0)");
    } finally {
      await client.close();
      await server.close();
    }
  });
});

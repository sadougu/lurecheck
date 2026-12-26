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

  it("fetches /latest first for unscoped npm packages and skips the full packument on 200", async () => {
    const urls: string[] = [];
    const transport: Transport = async (url): Promise<HttpResponse> => {
      urls.push(url);
      if (url === "https://registry.npmjs.org/fast-pkg/latest") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            version: "2.3.4",
            repository: { url: "https://github.com/acme/fast-pkg.git" },
            dist: { attestations: { url: "https://registry.npmjs.org/-/npm/v1/attestations/fast-pkg@2.3.4" } },
          }),
        };
      }
      if (url === "https://registry.npmjs.org/homepage-pkg/latest") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            version: "0.1.0",
            homepage: "https://github.com/acme/homepage-pkg#readme",
          }),
        };
      }
      return { status: 500, headers: {}, body: "{}" };
    };
    const http = new Http({ transport, cacheDir: null });
    expect(await lookupNpm(http, "fast-pkg")).toEqual({
      name: "fast-pkg",
      repository: { owner: "acme", repo: "fast-pkg" },
      hasProvenance: true,
      latest: "2.3.4",
    });
    expect(await lookupNpm(http, "homepage-pkg")).toEqual({
      name: "homepage-pkg",
      repository: { owner: "acme", repo: "homepage-pkg" },
      hasProvenance: false,
      latest: "0.1.0",
    });
    expect(urls).toEqual([
      "https://registry.npmjs.org/fast-pkg/latest",
      "https://registry.npmjs.org/homepage-pkg/latest",
    ]);
  });

  it("falls back to the full npm packument on 404/405 and skips /latest for scoped packages", async () => {
    const urls: string[] = [];
    const transport: Transport = async (url): Promise<HttpResponse> => {
      urls.push(url);
      if (url === "https://registry.npmjs.org/no-latest/latest") {
        return { status: 404, headers: {}, body: '{"error":"Not found"}' };
      }
      if (url === "https://registry.npmjs.org/no-latest") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            repository: "https://github.com/acme/no-latest",
            "dist-tags": { next: "1.0.0-alpha.1" },
            versions: {},
          }),
        };
      }
      if (url === "https://registry.npmjs.org/method-not-allowed/latest") {
        return { status: 405, headers: {}, body: '{"error":"Method not allowed"}' };
      }
      if (url === "https://registry.npmjs.org/method-not-allowed") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            "dist-tags": { latest: "1.2.0" },
            versions: {
              "1.2.0": {
                bugs: { url: "https://github.com/acme/method-not-allowed/issues" },
                dist: { attestations: { provenance: { predicateType: "https://slsa.dev/provenance/v1" } } },
              },
            },
          }),
        };
      }
      if (url === "https://registry.npmjs.org/@acme%2Fscoped") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            "dist-tags": { latest: "3.0.0" },
            versions: {
              "3.0.0": {
                repository: { url: "https://github.com/acme/scoped" },
              },
            },
          }),
        };
      }
      return { status: 404, headers: {}, body: "{}" };
    };
    const http = new Http({ transport, cacheDir: null });

    expect(await lookupNpm(http, "no-latest")).toEqual({
      name: "no-latest",
      repository: { owner: "acme", repo: "no-latest" },
      hasProvenance: false,
      latest: null,
    });
    expect(await lookupNpm(http, "method-not-allowed")).toEqual({
      name: "method-not-allowed",
      repository: { owner: "acme", repo: "method-not-allowed" },
      hasProvenance: true,
      latest: "1.2.0",
    });
    expect(await lookupNpm(http, "@acme/scoped")).toEqual({
      name: "@acme/scoped",
      repository: { owner: "acme", repo: "scoped" },
      hasProvenance: false,
      latest: "3.0.0",
    });
    expect(urls).toEqual([
      "https://registry.npmjs.org/no-latest/latest",
      "https://registry.npmjs.org/no-latest",
      "https://registry.npmjs.org/method-not-allowed/latest",
      "https://registry.npmjs.org/method-not-allowed",
      "https://registry.npmjs.org/@acme%2Fscoped",
    ]);
  });

  it("falls back to the packument when /latest names no repository", async () => {
    const transport: Transport = async (url): Promise<HttpResponse> => ({
      status: 200,
      headers: {},
      body: JSON.stringify(
        url.endsWith("/latest")
          ? { version: "1.0.0" }
          : { repository: "github:acme/top-level", "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": {} } },
      ),
    });
    expect(await lookupNpm(new Http({ transport, cacheDir: null }), "top-level")).toMatchObject({
      repository: { owner: "acme", repo: "top-level" },
      latest: "1.0.0",
    });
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

  it("includes signal/trust weights and scoreBreakdown in compact JSON and uses plain-language trust titles in rank_candidates", async () => {
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url.endsWith("/repos/trusted-org/server")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            full_name: "trusted-org/server",
            owner: { login: "trusted-org", type: "Organization" },
            name: "server",
            description: "Official server",
            fork: false,
            archived: false,
            stargazers_count: 500,
            forks_count: 50,
            subscribers_count: 20,
            open_issues_count: 5,
            has_issues: true,
            topics: [],
            created_at: "2020-01-01T00:00:00Z",
            default_branch: "main",
          }),
        };
      }
      if (url.endsWith("/orgs/trusted-org")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            login: "trusted-org",
            type: "Organization",
            is_verified: true,
            created_at: "2015-01-01T00:00:00Z",
            followers: 5000,
            public_repos: 40,
            blog: "https://trusted.example",
          }),
        };
      }
      if (url.includes("/readme")) return { status: 200, headers: {}, body: "# server" };
      if (url.includes("/commits")) return { status: 200, headers: {}, body: "[]" };
      if (url.includes("/git/trees/")) return { status: 200, headers: {}, body: '{"truncated":false,"tree":[]}' };
      if (url.includes("/releases")) return { status: 200, headers: {}, body: "[]" };
      if (url.includes("/search/")) return { status: 200, headers: {}, body: '{"items":[]}' };
      return { status: 404, headers: {}, body: '{"message":"Not Found"}' };
    };

    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });
    const server = createServer(checker);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const checkRes = await client.callTool({ name: "check_repo", arguments: { target: "trusted-org/server" } });
      const checkContent = checkRes.content as Array<{ type: string; text: string }>;
      expect(checkContent[0]!.text).toContain("[-40]");
      expect(checkContent[0]!.text).toContain("thresholds: review ≥ 30, high ≥ 60");

      const compactJson = JSON.parse(checkContent[1]!.text) as {
        scoreBreakdown: { riskTotal: number; trustOffset: number; appliedTrustOffset: number; thresholds: { review: number; high: number } };
        trust: Array<{ id: string; weight: number; title: string }>;
      };
      expect(compactJson.scoreBreakdown).toMatchObject({
        riskTotal: 0,
        trustOffset: -65,
        appliedTrustOffset: -65,
        thresholds: { review: 30, high: 60 },
      });
      expect(compactJson.trust.every((t) => typeof t.weight === "number" && t.weight < 0)).toBe(true);

      const rankRes = await client.callTool({
        name: "rank_candidates",
        arguments: { targets: ["trusted-org/server"] },
      });
      const rankContent = rankRes.content as Array<{ type: string; text: string }>;
      const summary = rankContent[0]!.text;
      expect(summary).toContain("Published by a GitHub organization with a verified domain");
      expect(summary).not.toContain("VERIFIED_ORGANIZATION");
      expect(summary).not.toContain("ESTABLISHED_OWNER");
      expect(summary).not.toContain("ORGANIC_ENGAGEMENT");
    } finally {
      await client.close();
      await server.close();
    }
  });
});

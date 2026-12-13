import { describe, expect, it } from "vitest";
import { compareCandidates } from "../src/mcp.js";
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

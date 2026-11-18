import { describe, expect, it } from "vitest";
import { GitHubClient, resourceFor } from "../src/github/client.js";
import { RateLimitError, type HttpResponse, type Transport } from "../src/github/http.js";

function fakeTransport(): { transport: Transport; urls: string[] } {
  const urls: string[] = [];
  const transport: Transport = async (url): Promise<HttpResponse> => {
    urls.push(url);
    if (url.includes("/search/")) {
      return {
        status: 403,
        headers: { "x-ratelimit-resource": "search", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600) },
        body: '{"message":"API rate limit exceeded"}',
      };
    }
    return { status: 200, headers: { "x-ratelimit-resource": "core", "x-ratelimit-remaining": "4321" }, body: '{"ok":true}' };
  };
  return { transport, urls };
}

describe("GitHubClient rate-limit pools", () => {
  it("classifies search paths", () => {
    expect(resourceFor("/search/repositories?q=x")).toBe("search");
    expect(resourceFor("https://api.github.com/search/code?q=x")).toBe("search");
    expect(resourceFor("/repos/a/b")).toBe("core");
  });

  it("a search rate limit does not block core calls or overwrite the core quota", async () => {
    const { transport } = fakeTransport();
    const gh = new GitHubClient({ transport, cacheDir: null, token: null });
    expect(await gh.json("/repos/a/b")).toEqual({ ok: true });
    await expect(gh.get("/search/repositories?q=x")).rejects.toBeInstanceOf(RateLimitError);
    expect(gh.rateLimited).toBe(false);
    expect(gh.remaining).toBe(4321);
    expect(await gh.json("/repos/c/d")).toEqual({ ok: true });
    // Further searches fail fast without another request.
    await expect(gh.get("/search/repositories?q=y")).rejects.toBeInstanceOf(RateLimitError);
  });
});

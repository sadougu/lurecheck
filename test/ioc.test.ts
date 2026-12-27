import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Http, type Transport } from "../src/github/http.js";
import { type IocSource, type IocSourceResult, IocStore, parseIocCsvLines } from "../src/sources/ioc.js";

describe("parseIocCsvLines", () => {
  it("parses CSV and plain-text entries while handling headers, comments, quotes, and CRLF", () => {
    const csv = [
      '"repository",zip_sha256',
      "# comment line",
      "   # indented comment",
      "",
      "   ",
      '  "evil-one/lure-a" , deadbeef',
      "'https://github.com/evil-two/lure-b',cafebabe",
      "evil-three/lure-c/tree/main,1234",
      "evil-four/lure-d # inline note",
      "Repository,hash",
      "not-a-repo",
      "evil-five/lure-e",
    ].join("\r\n");

    expect(parseIocCsvLines(csv)).toEqual([
      { owner: "evil-one", repo: "lure-a" },
      { owner: "evil-two", repo: "lure-b" },
      { owner: "evil-three", repo: "lure-c" },
      { owner: "evil-four", repo: "lure-d" },
      { owner: "evil-five", repo: "lure-e" },
    ]);
  });
});

describe("IocStore.load options", () => {
  it("forces single-pass network revalidation when ttlMs is 0 and reports per-source results", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-ioc-ttl0-"));
    try {
      const sources: IocSource[] = [
        { id: "feed-ok", url: "https://example.test/ok.csv", attribution: "Feed OK" },
        { id: "feed-http-err", url: "https://example.test/http-err.csv", attribution: "Feed HTTP Err" },
        { id: "feed-net-err", url: "https://example.test/net-err.csv", attribution: "Feed Net Err" },
      ];

      // Warm cache for feed-ok with initial data.
      let calls = 0;
      const warmTransport: Transport = async (url) => {
        calls++;
        if (url === sources[0]!.url) {
          return { status: 200, headers: {}, body: "repository,zip_sha256\nold-owner/old-repo,111\n" };
        }
        return { status: 200, headers: {}, body: "repository,zip_sha256\n" };
      };
      const http = new Http({ transport: warmTransport, cacheDir: dir });
      const initial = await IocStore.load(http, { sources: [sources[0]!] });
      expect(initial.lookup({ owner: "old-owner", repo: "old-repo" })).toEqual({ source: "Feed OK" });
      expect(calls).toBe(1);

      // With ttlMs: 0, each source is requested once from the network, bypassing the fresh cache.
      const requestedUrls: string[] = [];
      const revalidateTransport: Transport = async (url) => {
        requestedUrls.push(url);
        if (url === sources[0]!.url) {
          return { status: 200, headers: {}, body: "repository,zip_sha256\nnew-owner/new-repo,222\n" };
        }
        if (url === sources[1]!.url) {
          return { status: 503, headers: {}, body: "Service Unavailable" };
        }
        throw new TypeError("network down");
      };

      const results: IocSourceResult[] = [];
      const refreshed = await IocStore.load(new Http({ transport: revalidateTransport, cacheDir: dir }), {
        sources,
        ttlMs: 0,
        onSourceResult: (result) => results.push(result),
      });

      expect([...requestedUrls].sort()).toEqual(sources.map((s) => s.url).sort());
      expect(refreshed.loaded).toEqual(["feed-ok"]);
      expect(refreshed.stale).toEqual([]);
      expect([...refreshed.failed].sort()).toEqual(["feed-http-err", "feed-net-err"]);
      expect(refreshed.lookup({ owner: "new-owner", repo: "new-repo" })).toEqual({ source: "Feed OK" });
      expect(refreshed.lookup({ owner: "old-owner", repo: "old-repo" })).toBeNull();

      expect([...results].sort((a, b) => a.source.id.localeCompare(b.source.id))).toEqual([
        { source: sources[1], ok: false, error: "HTTP 503" },
        { source: sources[2], ok: false, error: "network down" },
        { source: sources[0], ok: true, stale: false },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("loads localFile without invoking onSourceResult or marking public sources failed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lurecheck-ioc-local-"));
    try {
      const localFile = join(dir, "local.txt");
      writeFileSync(localFile, "# local blocklist\nlocal-evil/repo-1\n");

      const sources: IocSource[] = [{ id: "feed-ok", url: "https://example.test/ok.csv", attribution: "Feed OK" }];
      const results: IocSourceResult[] = [];
      const store = await IocStore.load(
        new Http({
          transport: async () => ({
            status: 200,
            headers: {},
            body: "repository,zip_sha256\npublic-evil/repo-2,abc\n",
          }),
          cacheDir: null,
        }),
        {
          sources,
          localFile,
          ttlMs: 0,
          onSourceResult: (result) => results.push(result),
        },
      );

      expect(results).toEqual([{ source: sources[0], ok: true, stale: false }]);
      expect(store.loaded).toEqual(["feed-ok", "local"]);
      expect(store.failed).toEqual([]);
      expect(store.missingPublic).toBe(false);
      expect(store.size).toBe(2);
      expect(store.lookup({ owner: "local-evil", repo: "repo-1" })).toEqual({ source: `local list (${localFile})` });
      expect(store.lookup({ owner: "public-evil", repo: "repo-2" })).toEqual({ source: "Feed OK" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

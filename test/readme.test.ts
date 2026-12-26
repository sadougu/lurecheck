import { describe, expect, it } from "vitest";
import { classifyLink, extractLinks, readmeStats } from "../src/readme.js";

const REF = { owner: "someone", repo: "tool" };

describe("classifyLink filehost handling", () => {
  it("ignores root, landing, and query-only shortener URLs", () => {
    expect(classifyLink("https://drive.google.com/drive/", REF)).toEqual({ kind: "other" });
    expect(classifyLink("https://drive.google.com/drive/my-drive", REF)).toEqual({ kind: "other" });
    expect(classifyLink("https://drive.google.com/drive/u/0/my-drive", REF)).toEqual({
      kind: "other",
    });
    expect(classifyLink("https://bit.ly/?utm_source=x", REF)).toEqual({ kind: "other" });
    expect(classifyLink("https://mega.nz/download", REF)).toEqual({ kind: "other" });
    expect(classifyLink("https://mega.nz/download/", REF)).toEqual({ kind: "other" });
    expect(classifyLink("https://www.mediafire.com", REF)).toEqual({ kind: "other" });
    expect(classifyLink("https://mega.nz/pricing", REF)).toEqual({ kind: "other" });
  });

  it("keeps real filehost, cloud drive, and shortener resource links classified as filehost", () => {
    expect(classifyLink("https://drive.google.com/drive/folders/abc123", REF)).toEqual({
      kind: "filehost",
      filehostKind: "cloud",
    });
    expect(classifyLink("https://drive.google.com/file/d/abc123/view", REF)).toEqual({
      kind: "filehost",
      filehostKind: "cloud",
    });
    expect(classifyLink("https://mega.nz/#!abc!key", REF)).toEqual({
      kind: "filehost",
      filehostKind: "direct",
    });
    expect(classifyLink("https://mega.nz/folder/abc#key", REF)).toEqual({
      kind: "filehost",
      filehostKind: "direct",
    });
    expect(classifyLink("https://www.dropbox.com/s/abc123/installer", REF)).toEqual({
      kind: "filehost",
      filehostKind: "cloud",
    });
    expect(classifyLink("https://bit.ly/3xFakeDl?utm_source=x", REF)).toEqual({
      kind: "filehost",
      filehostKind: "shortener",
    });
    // MediaFire real download links must NOT be filtered out by the mega.nz/download special case.
    expect(classifyLink("https://www.mediafire.com/download/abc123/installer", REF)).toEqual({
      kind: "filehost",
      filehostKind: "direct",
    });
    // Non-resource path regex must keep segment boundary so /profile and /products stay filehost.
    expect(classifyLink("https://www.mediafire.com/profile/abc123", REF)).toEqual({
      kind: "filehost",
      filehostKind: "direct",
    });
    expect(classifyLink("https://www.mediafire.com/products/abc123", REF)).toEqual({
      kind: "filehost",
      filehostKind: "direct",
    });
  });
});

describe("extractLinks and classifyLink alias handling", () => {
  const canonical = { owner: "New-Org", repo: "App" };
  const aliases = [{ owner: "Old-Owner", repo: "App" }];

  it("matches canonical and alias URLs case-insensitively while flagging third-party repos", () => {
    const urls = [
      "https://github.com/new-org/app/releases/download/v1/app.zip",
      "https://github.com/OLD-OWNER/app/raw/main/payload.zip",
      "https://github.com/old-owner/app/releases",
      "https://github.com/third-party/other/releases/download/v1/other.zip",
    ];
    const markdown = urls.map((u, i) => `[Link ${i}](${u})`).join(" ");
    const links = extractLinks(markdown, canonical, aliases);
    expect(links).toHaveLength(4);

    expect(links[0]).toMatchObject({
      kind: "archive",
      location: "repo-release",
      linkOwner: "new-org",
    });
    expect(links[0]!.otherRepo).toBeUndefined();

    expect(links[1]).toMatchObject({
      kind: "archive",
      location: "repo-tree",
      linkOwner: "old-owner",
    });
    expect(links[1]!.otherRepo).toBeUndefined();

    expect(links[2]).toMatchObject({ kind: "releases-page" });
    expect(links[2]!.otherRepo).toBeUndefined();

    expect(links[3]).toMatchObject({
      kind: "archive",
      location: "other-github",
      linkOwner: "third-party",
      otherRepo: "third-party/other",
    });

    // Exported classifyLink produces identical classification for every URL.
    for (let i = 0; i < urls.length; i++) {
      const { kind, location, filehostKind, linkOwner } = links[i]!;
      expect(classifyLink(urls[i]!, canonical, aliases)).toEqual({
        kind,
        ...(location !== undefined ? { location } : {}),
        ...(filehostKind !== undefined ? { filehostKind } : {}),
        ...(linkOwner !== undefined ? { linkOwner } : {}),
      });
    }
  });
});

describe("readmeStats", () => {
  it("returns clickable non-image links and archive links", () => {
    const markdown = [
      "![Badge](https://img.shields.io/badge/build-passing-green)",
      "![Logo](https://example.com/logo.png)",
      "[Docs](https://example.com/docs)",
      "[Download](https://github.com/someone/tool/releases/download/v1.0/tool.zip)",
      "[Mirror](https://evil.example/payload.exe)",
    ].join("\n");

    const stats = readmeStats(markdown, REF);
    expect(Object.keys(stats).sort()).toEqual(["clickable", "lureArchiveLinks"]);
    expect(stats.clickable.map((l) => l.url)).toEqual([
      "https://example.com/docs",
      "https://github.com/someone/tool/releases/download/v1.0/tool.zip",
      "https://evil.example/payload.exe",
    ]);
    expect(stats.lureArchiveLinks.map((l) => l.url)).toEqual([
      "https://github.com/someone/tool/releases/download/v1.0/tool.zip",
      "https://evil.example/payload.exe",
    ]);
  });

  it("returns empty arrays for empty and image-only READMEs", () => {
    expect(readmeStats("", REF)).toEqual({ clickable: [], lureArchiveLinks: [] });
    const imageOnly =
      "![Screenshot](https://example.com/screen.png) ![Badge](https://img.shields.io/badge/v1-blue)";
    expect(readmeStats(imageOnly, REF)).toEqual({ clickable: [], lureArchiveLinks: [] });
  });
});

import { describe, expect, it } from "vitest";
import { classifyLink, extractLinks, fakeMetricBadges, readmeStats } from "../src/readme.js";

const REF = { owner: "someone", repo: "tool" };

describe("classifyLink filehost handling", () => {
  it("ignores root, landing, and query-only shortener URLs", () => {
    expect(classifyLink("https://drive.google.com/drive/", REF)).toEqual({ kind: "other" });
    expect(classifyLink("https://drive.google.com/drive/my-drive", REF)).toEqual({ kind: "other" });
    expect(classifyLink("https://drive.google.com/drive/u/0/my-drive", REF)).toEqual({ kind: "other" });
    expect(classifyLink("https://bit.ly/?utm_source=x", REF)).toEqual({ kind: "other" });
    expect(classifyLink("https://mega.nz/download", REF)).toEqual({ kind: "other" });
    expect(classifyLink("https://mega.nz/download/", REF)).toEqual({ kind: "other" });
    expect(classifyLink("https://www.mediafire.com", REF)).toEqual({ kind: "other" });
    expect(classifyLink("https://mega.nz/pricing", REF)).toEqual({ kind: "other" });
  });

  it("keeps real filehost, cloud drive, and shortener resource links classified as filehost", () => {
    expect(classifyLink("https://drive.google.com/drive/folders/abc123", REF)).toEqual({ kind: "filehost", filehostKind: "cloud" });
    expect(classifyLink("https://drive.google.com/file/d/abc123/view", REF)).toEqual({ kind: "filehost", filehostKind: "cloud" });
    expect(classifyLink("https://mega.nz/#!abc!key", REF)).toEqual({ kind: "filehost", filehostKind: "direct" });
    expect(classifyLink("https://mega.nz/folder/abc#key", REF)).toEqual({ kind: "filehost", filehostKind: "direct" });
    expect(classifyLink("https://www.dropbox.com/s/abc123/installer", REF)).toEqual({ kind: "filehost", filehostKind: "cloud" });
    expect(classifyLink("https://bit.ly/3xFakeDl?utm_source=x", REF)).toEqual({ kind: "filehost", filehostKind: "shortener" });
    // MediaFire real download links must NOT be filtered out by the mega.nz/download special case.
    expect(classifyLink("https://www.mediafire.com/download/abc123/installer", REF)).toEqual({ kind: "filehost", filehostKind: "direct" });
    // Non-resource path regex must keep segment boundary so /profile and /products stay filehost.
    expect(classifyLink("https://www.mediafire.com/profile/abc123", REF)).toEqual({ kind: "filehost", filehostKind: "direct" });
    expect(classifyLink("https://www.mediafire.com/products/abc123", REF)).toEqual({ kind: "filehost", filehostKind: "direct" });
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

    expect(links[0]).toMatchObject({ kind: "archive", location: "repo-release", linkOwner: "new-org" });
    expect(links[0]!.otherRepo).toBeUndefined();

    expect(links[1]).toMatchObject({ kind: "archive", location: "repo-tree", linkOwner: "old-owner" });
    expect(links[1]!.otherRepo).toBeUndefined();

    expect(links[2]).toMatchObject({ kind: "releases-page" });
    expect(links[2]!.otherRepo).toBeUndefined();

    expect(links[3]).toMatchObject({ kind: "archive", location: "other-github", linkOwner: "third-party", otherRepo: "third-party/other" });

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

describe("fakeMetricBadges and extractLinks sanitization", () => {
  it("strips ANSI escapes, OSC sequences, bidi overrides, and newlines from decoded badge payloads", () => {
    const md = [
      "![downloads](https://img.shields.io/badge/downloads-10k%1b%5b32mANSI_MARKER%1b%5b0m%0aINJECTED_LINE)",
      "![users](https://img.shields.io/static/v1?label=users&message=5k%1b%5d0%3btitle%07%e2%80%ae%0d%0aNEXT)",
      "![rating](https://badgen.net/badge/rating/5.0%1b%5b31mRED%1b%5b0m%0aSPOOF)",
    ].join("\n");
    const badges = fakeMetricBadges(md);
    expect(badges).toHaveLength(3);
    for (const b of badges) {
      expect(b).not.toContain("\x1b");
      expect(b).not.toContain("\n");
      expect(b).not.toContain("\r");
      expect(b).not.toContain("\u202e");
    }
    expect(badges[0]).toBe("downloads-10kANSI_MARKER INJECTED_LINE");
    expect(badges[1]).toBe("users-5k NEXT");
    expect(badges[2]).toBe("rating/5.0RED SPOOF");
  });

  it("strips raw control bytes from extracted URLs without breaking link classification", () => {
    const md = "Download https://raw.githubusercontent.com/someone/tool/main/\x1b[31mpayload\x1b[0m.zip";
    const links = extractLinks(md, REF);
    expect(links).toHaveLength(1);
    expect(links[0]!.kind).toBe("archive");
    expect(links[0]!.location).toBe("repo-tree");
    expect(links[0]!.url).not.toContain("\x1b");
    expect(links[0]!.url).toBe("https://raw.githubusercontent.com/someone/tool/main/payload.zip");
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
    const imageOnly = "![Screenshot](https://example.com/screen.png) ![Badge](https://img.shields.io/badge/v1-blue)";
    expect(readmeStats(imageOnly, REF)).toEqual({ clickable: [], lureArchiveLinks: [] });
  });
});

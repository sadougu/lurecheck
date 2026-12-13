import { describe, expect, it } from "vitest";
import { classifyLink } from "../src/readme.js";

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

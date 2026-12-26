import { describe, expect, it } from "vitest";
import { safeDecodeURIComponent } from "../src/util.js";

describe("safeDecodeURIComponent", () => {
  it("decodes valid percent-encoded strings", () => {
    expect(safeDecodeURIComponent("hello%20world")).toBe("hello world");
    expect(safeDecodeURIComponent("/owner/repo/blob/main/my%20script.bat")).toBe(
      "/owner/repo/blob/main/my script.bat",
    );
    expect(safeDecodeURIComponent("active%20users-10k%2B")).toBe("active users-10k+");
    expect(safeDecodeURIComponent("%E4%B8%AD%E6%96%87%20%F0%9F%94%92")).toBe("中文 🔒");
  });

  it("returns the raw input when percent-encoding is malformed", () => {
    expect(safeDecodeURIComponent("%E0%A4%A")).toBe("%E0%A4%A");
    expect(safeDecodeURIComponent("%")).toBe("%");
    expect(safeDecodeURIComponent("100%")).toBe("100%");
    expect(safeDecodeURIComponent("/path/%ZZ/file.zip")).toBe("/path/%ZZ/file.zip");
    expect(safeDecodeURIComponent("incomplete%2")).toBe("incomplete%2");
  });

  it("returns plain ASCII strings unchanged", () => {
    expect(safeDecodeURIComponent("plain-ascii_123/path.txt")).toBe("plain-ascii_123/path.txt");
  });

  it("handles empty strings", () => {
    expect(safeDecodeURIComponent("")).toBe("");
  });
});

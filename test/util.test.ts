import { describe, expect, it } from "vitest";
import { safeDecodeURIComponent, sanitizeInlineText } from "../src/util.js";

describe("safeDecodeURIComponent", () => {
  it("decodes valid percent-encoded strings", () => {
    expect(safeDecodeURIComponent("hello%20world")).toBe("hello world");
    expect(safeDecodeURIComponent("/owner/repo/blob/main/my%20script.bat")).toBe("/owner/repo/blob/main/my script.bat");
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

describe("sanitizeInlineText", () => {
  it("strips ANSI CSI, OSC, DCS, 8-bit C1, and bare ESC sequences", () => {
    expect(sanitizeInlineText("\x1b[32mANSI_MARKER\x1b[0m")).toBe("ANSI_MARKER");
    expect(sanitizeInlineText("\x1b]8;;https://evil.example\x07click\x1b]8;;\x07")).toBe("click");
    expect(sanitizeInlineText("\x1b]0;spoofed title\x1b\\body")).toBe("body");
    expect(sanitizeInlineText("\x1bP1$r0m\x1b\\payload")).toBe("payload");
    expect(sanitizeInlineText("\x9b31mC1_CSI\x9b0m \x9d0;title\x9cC1_OSC")).toBe("C1_CSI C1_OSC");
    expect(sanitizeInlineText("\x1bcreset\x1b")).toBe("reset");
    expect(sanitizeInlineText("\x1b[\x1b[31m32mNESTED")).toBe("NESTED");
  });

  it("strips Unicode bidi overrides, isolates, and control characters", () => {
    expect(sanitizeInlineText("safe\u202eevil\u202c\u2066iso\u2069\u200e\u200f\u061c")).toBe("safeeviliso");
    expect(sanitizeInlineText("null\x00bell\x07del\x7fc1\x80\x9fend")).toBe("nullbelldelc1end");
  });

  it("replaces CR, LF, tabs, and Unicode line breaks with a single collapsed space", () => {
    expect(sanitizeInlineText("10k\r\nINJECTED_LINE\t\t  extra\u2028line2\u2029line3")).toBe(
      "10k INJECTED_LINE extra line2 line3",
    );
  });

  it("enforces maximum length with ellipsis without splitting surrogate pairs", () => {
    expect(sanitizeInlineText("a".repeat(200))).toBe(`${"a".repeat(159)}…`);
    expect(sanitizeInlineText("hello world", 8)).toBe("hello w…");
    expect(sanitizeInlineText("🔒🔒🔒🔒🔒", 4)).toBe("🔒🔒🔒…");
    expect(sanitizeInlineText("abc", 1)).toBe("…");
  });

  it("preserves readable English and Chinese text", () => {
    expect(sanitizeInlineText("高风险 —— 不要安装 (score 100/100)")).toBe("高风险 —— 不要安装 (score 100/100)");
    expect(sanitizeInlineText("")).toBe("");
  });
});

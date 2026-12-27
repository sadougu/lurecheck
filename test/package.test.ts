import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

describe("npm package", () => {
  it("has only the English README in the root", () => {
    // npm packs every README.* there and may show any of them on the package page. Translations are in docs/readme.
    expect(readdirSync(ROOT).filter((name) => /^readme/i.test(name))).toEqual(["README.md"]);
  });
});

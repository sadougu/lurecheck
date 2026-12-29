import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("npm package", () => {
  it("has only the English README in the root", () => {
    // npm packs every README.* there and may show any of them on the package page. Translations are in docs/readme.
    expect(readdirSync(ROOT).filter((name) => /^readme/i.test(name))).toEqual(["README.md"]);
  });
});

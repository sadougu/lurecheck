import { describe, expect, it } from "vitest";
import { formatTargetLabel } from "../src/target.js";

describe("formatTargetLabel", () => {
  it("formats GitHub targets as owner/repo preserving case", () => {
    expect(
      formatTargetLabel({
        kind: "github",
        ref: { owner: "ModelContextProtocol", repo: "Servers" },
        raw: "https://github.com/ModelContextProtocol/Servers.git",
      }),
    ).toBe("ModelContextProtocol/Servers");
  });

  it("formats unscoped and scoped npm targets as npm:<name>", () => {
    expect(
      formatTargetLabel({
        kind: "npm",
        name: "lodash",
        raw: "https://www.npmjs.com/package/lodash",
      }),
    ).toBe("npm:lodash");

    expect(
      formatTargetLabel({
        kind: "npm",
        name: "@modelcontextprotocol/server-filesystem",
        raw: "@modelcontextprotocol/server-filesystem@1.0.0",
      }),
    ).toBe("npm:@modelcontextprotocol/server-filesystem");
  });

  it("formats PyPI targets as pypi:<name>", () => {
    expect(
      formatTargetLabel({
        kind: "pypi",
        name: "mcp-server-fetch",
        raw: "https://pypi.org/project/mcp_server_fetch/",
      }),
    ).toBe("pypi:mcp-server-fetch");
  });
});

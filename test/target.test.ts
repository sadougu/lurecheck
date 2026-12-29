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

  it("formats GHES and GitLab targets with host qualification", () => {
    expect(
      formatTargetLabel({
        kind: "github",
        ref: { owner: "Org", repo: "Tool", forge: "github", host: "git.corp.example" },
        raw: "https://git.corp.example/Org/Tool.git",
        forge: "github",
        host: "git.corp.example",
      }),
    ).toBe("git.corp.example/Org/Tool");

    expect(
      formatTargetLabel({
        kind: "gitlab",
        ref: { owner: "group/sub", repo: "project", forge: "gitlab", host: "gitlab.com" },
        raw: "https://gitlab.com/group/sub/project.git",
        forge: "gitlab",
        host: "gitlab.com",
      }),
    ).toBe("gitlab.com/group/sub/project");
  });
});

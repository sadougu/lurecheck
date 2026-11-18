import { describe, expect, it } from "vitest";
import { decideHook, hookTargets } from "../src/hook.js";
import { IocStore } from "../src/sources/ioc.js";
import { parseTarget } from "../src/target.js";
import type { CheckResult, Verdict } from "../src/types.js";

function result(verdict: Verdict): CheckResult {
  return {
    target: "x/y",
    repo: "x/y",
    verdict,
    score: verdict === "high" ? 100 : 40,
    evidence:
      verdict === "no-lure-signals"
        ? []
        : [{ ruleId: "README_ARCHIVE_LURE", severity: "critical", weight: 100, title: { en: "Lure", zh: "诱饵" }, detail: { en: "zip", zh: "zip" } }],
    trust: [],
    coverage: { complete: true, missing: [] },
    apiCalls: 8,
    checkedAt: "2026-11-18T00:00:00Z",
  };
}

const parse = (s: string | null) => (s ? JSON.parse(s) : null);

describe("decideHook", () => {
  const base = { agent: "claude" as const, mode: "gate" as const, lang: "en" as const };

  it("denies high risk with a reason", () => {
    const out = parse(decideHook([result("high")], base));
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain("lurecheck check x/y");
  });

  it("asks on review and can downgrade deny to ask", () => {
    expect(parse(decideHook([result("review")], base)).hookSpecificOutput.permissionDecision).toBe("ask");
    expect(parse(decideHook([result("high")], { ...base, highAction: "ask" })).hookSpecificOutput.permissionDecision).toBe("ask");
  });

  it("stays silent when nothing is wrong or the repo does not exist", () => {
    expect(decideHook([result("no-lure-signals")], base)).toBeNull();
    expect(decideHook([result("not-found")], base)).toBeNull();
    expect(decideHook([], base)).toBeNull();
  });

  it("only adds context for WebFetch", () => {
    const out = parse(decideHook([result("high")], { ...base, mode: "context" }));
    expect(out.hookSpecificOutput.permissionDecision).toBeUndefined();
    expect(out.hookSpecificOutput.additionalContext).toContain("Lure");
  });

  it("uses Cursor's format and Codex's deny-only model", () => {
    expect(parse(decideHook([result("review")], { ...base, agent: "cursor" })).permission).toBe("ask");
    expect(parse(decideHook([], { ...base, agent: "cursor" })).permission).toBe("allow");
    expect(decideHook([result("review")], { ...base, agent: "codex" })).toBeNull();
    expect(parse(decideHook([result("high")], { ...base, agent: "codex" })).hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("writes the reason in Chinese when asked", () => {
    const out = parse(decideHook([result("high")], { ...base, lang: "zh" }));
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain("高风险");
  });
});

describe("hookTargets", () => {
  it("reads Claude Code Bash input", () => {
    const { targets, mode } = hookTargets({ tool_name: "Bash", tool_input: { command: "git clone https://github.com/a/b" } });
    expect(mode).toBe("gate");
    expect(targets).toHaveLength(1);
  });

  it("reads Codex array commands and Cursor top-level commands", () => {
    expect(hookTargets({ tool_name: "Bash", tool_input: { command: ["git", "clone", "https://github.com/a/b"] } }).targets).toHaveLength(1);
    expect(hookTargets({ hook_event_name: "beforeShellExecution", command: "gh repo clone a/b" }).targets).toHaveLength(1);
  });

  it("treats WebFetch of a repo page as context only, and ignores other URLs", () => {
    expect(hookTargets({ tool_name: "WebFetch", tool_input: { url: "https://github.com/a/b" } }).mode).toBe("context");
    expect(hookTargets({ tool_name: "WebFetch", tool_input: { url: "https://example.com/github.com/a/b" } }).targets).toHaveLength(0);
  });
});

describe("targets and IOC lists", () => {
  it("parses the supported target forms", () => {
    expect(parseTarget("owner/repo")).toMatchObject({ kind: "github", ref: { owner: "owner", repo: "repo" } });
    expect(parseTarget("https://github.com/owner/repo/tree/main/src")).toMatchObject({ kind: "github", ref: { repo: "repo" } });
    expect(parseTarget("github:owner/repo")).toMatchObject({ kind: "github" });
    expect(parseTarget("npm:@acme/mcp")).toMatchObject({ kind: "npm", name: "@acme/mcp" });
    expect(parseTarget("left-pad")).toMatchObject({ kind: "npm", name: "left-pad" });
    expect(parseTarget("https://github.com/settings/tokens")).toBeNull();
  });

  it("reads the Island CSV format case-insensitively", () => {
    const store = IocStore.fromList(["repository,zip_sha256", "https://github.com/DomingosNgongo/walmart-mcp,c156", "# comment", "a/b"]);
    expect(store.size).toBe(2);
    expect(store.lookup({ owner: "domingosngongo", repo: "WALMART-MCP" })).not.toBeNull();
    expect(store.lookup({ owner: "x", repo: "y" })).toBeNull();
  });
});

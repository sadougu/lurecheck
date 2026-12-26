import { describe, expect, it } from "vitest";
import { Checker } from "../src/check.js";
import { decideHook, hookTargets, runHookOnInput } from "../src/hook.js";
import type { HttpResponse, Transport } from "../src/github/http.js";
import { IocStore } from "../src/sources/ioc.js";
import { githubRefFromString, githubWebUrlRef, parseTarget } from "../src/target.js";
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

  it("reads Codex array commands (including bash -lc) and Cursor top-level commands", () => {
    expect(hookTargets({ tool_name: "Bash", tool_input: { command: ["git", "clone", "https://github.com/a/b"] } }).targets).toHaveLength(1);
    expect(hookTargets({ tool_name: "Bash", tool_input: { command: ["bash", "-lc", "git clone https://github.com/a/b"] } }).targets).toHaveLength(1);
    expect(hookTargets({ hook_event_name: "beforeShellExecution", command: "gh repo clone a/b" }).targets).toHaveLength(1);
  });

  it("treats WebFetch of a repo page as context only, and ignores other URLs", () => {
    expect(hookTargets({ tool_name: "WebFetch", tool_input: { url: "https://github.com/a/b" } }).mode).toBe("context");
    expect(hookTargets({ tool_name: "WebFetch", tool_input: { url: "https://example.com/github.com/a/b" } }).targets).toHaveLength(0);
  });

  it("canonicalizes non-canonical GitHub URLs in WebFetch and rejects non-repo GitHub hosts", () => {
    const portRes = hookTargets({ tool_name: "WebFetch", tool_input: { url: "https://github.com:443/test-lure/blocked-repo" } });
    expect(portRes.mode).toBe("context");
    expect(portRes.targets).toEqual([
      { kind: "github", ref: { owner: "test-lure", repo: "blocked-repo" }, raw: "https://github.com:443/test-lure/blocked-repo" },
    ]);

    const dotRes = hookTargets({ tool_name: "WebFetch", tool_input: { url: "https://github.com./test-lure/blocked-repo" } });
    expect(dotRes.mode).toBe("context");
    expect(dotRes.targets).toEqual([
      { kind: "github", ref: { owner: "test-lure", repo: "blocked-repo" }, raw: "https://github.com./test-lure/blocked-repo" },
    ]);

    const encodedRes = hookTargets({ tool_name: "WebFetch", tool_input: { url: "https://user@www.github.com.:443//%74est-lure/blocked-repo" } });
    expect(encodedRes.targets).toMatchObject([{ kind: "github", ref: { owner: "test-lure", repo: "blocked-repo" } }]);

    expect(hookTargets({ tool_name: "WebFetch", tool_input: { url: "https://raw.githubusercontent.com/test-lure/blocked-repo/main/README.md" } }).targets).toHaveLength(0);
    expect(hookTargets({ tool_name: "WebFetch", tool_input: { url: "https://codeload.github.com/test-lure/blocked-repo/zip/main" } }).targets).toHaveLength(0);
    expect(hookTargets({ tool_name: "WebFetch", tool_input: { url: "https://api.github.com/repos/test-lure/blocked-repo" } }).targets).toHaveLength(0);
    expect(hookTargets({ tool_name: "WebFetch", tool_input: { url: "ssh://git@github.com:22/test-lure/blocked-repo" } }).targets).toHaveLength(0);
  });
});

describe("runHookOnInput", () => {
  it("aborts in-flight fetches on timeout and reports incomplete", async () => {
    let aborted = false;
    const transport: Transport = (_url, _headers, signal) =>
      new Promise<HttpResponse>((_resolve, reject) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      });
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null });
    const decision = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: "git clone https://github.com/a/b" } },
      { checker, timeoutMs: 25, lang: "en" },
    );
    expect(aborted).toBe(true);
    expect(decision.results[0]?.verdict).toBe("incomplete");
    expect(decision.stdout).toContain("additionalContext");
  });

  it("checks multiple repos in one command without exhausting a shared per-check budget", async () => {
    const transport: Transport = async (url): Promise<HttpResponse> => {
      const m = url.match(/\/repos\/([^/]+)\/([^/?]+)(\/.*)?$/);
      if (m) {
        const [, owner, repo, rest = ""] = m;
        if (!rest) {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              full_name: `${owner}/${repo}`,
              owner: { login: owner, type: "User" },
              name: repo,
              stargazers_count: 50,
              forks_count: 5,
              subscribers_count: 5,
              open_issues_count: 2,
              has_issues: true,
              default_branch: "main",
              created_at: "2024-01-01T00:00:00Z",
              pushed_at: "2026-11-01T00:00:00Z",
            }),
          };
        }
        if (rest === "/readme") {
          const body =
            repo === "evil"
              ? "Download https://raw.githubusercontent.com/a/evil/main/app.zip https://raw.githubusercontent.com/a/evil/main/app.zip"
              : "# Clean repo";
          return { status: 200, headers: {}, body };
        }
        if (rest.startsWith("/commits")) return { status: 200, headers: {}, body: "[]" };
        if (rest.startsWith("/git/trees")) return { status: 200, headers: {}, body: '{"truncated":false,"tree":[]}' };
        if (rest.startsWith("/releases")) return { status: 200, headers: {}, body: "[]" };
        if (rest.startsWith("/stargazers/history")) return { status: 200, headers: {}, body: "[]" };
      }
      if (url.includes("/users/")) {
        return { status: 200, headers: {}, body: '{"login":"a","type":"User","created_at":"2020-01-01T00:00:00Z","followers":5,"public_repos":5}' };
      }
      if (url.includes("/search/")) return { status: 200, headers: {}, body: '{"items":[]}' };
      return { status: 404, headers: {}, body: "{}" };
    };
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, budget: 10 });
    const decision = await runHookOnInput(
      {
        tool_name: "Bash",
        tool_input: { command: "git clone https://github.com/a/good1 && git clone https://github.com/a/good2 && git clone https://github.com/a/evil" },
      },
      { checker, lang: "en" },
    );
    expect(decision.results).toHaveLength(3);
    expect(decision.results.every((r) => r.coverage.complete)).toBe(true);
    expect(decision.results[2]?.verdict).toBe("high");
    expect(parse(decision.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  });
});

describe("targets and IOC lists", () => {
  it("parses the supported target forms", () => {
    expect(parseTarget("owner/repo")).toMatchObject({ kind: "github", ref: { owner: "owner", repo: "repo" } });
    expect(parseTarget("https://github.com/owner/repo/tree/main/src")).toMatchObject({ kind: "github", ref: { repo: "repo" } });
    expect(parseTarget("https://codeload.github.com/owner/repo/zip/refs/heads/main")).toMatchObject({ kind: "github", ref: { owner: "owner", repo: "repo" } });
    expect(parseTarget("github:owner/repo#main")).toMatchObject({ kind: "github", ref: { owner: "owner", repo: "repo" } });
    expect(parseTarget("gh:owner/repo")).toMatchObject({ kind: "github", ref: { owner: "owner", repo: "repo" } });
    expect(parseTarget("https://www.npmjs.com/package/@acme/mcp")).toMatchObject({ kind: "npm", name: "@acme/mcp" });
    expect(parseTarget("npm:@acme/mcp")).toMatchObject({ kind: "npm", name: "@acme/mcp" });
    expect(parseTarget("left-pad")).toMatchObject({ kind: "npm", name: "left-pad" });
    expect(parseTarget("https://github.com/settings/tokens")).toBeNull();
    expect(parseTarget("https://example.com/github.com/a/b")).toBeNull();
  });

  it("canonicalizes non-canonical GitHub URLs and rejects invalid or third-party URLs", () => {
    const expected = { owner: "test-lure", repo: "blocked-repo" };
    for (const url of [
      "https://github.com:443/test-lure/blocked-repo",
      "http://github.com:80/test-lure/blocked-repo",
      "ssh://git@github.com:22/test-lure/blocked-repo",
      "git+ssh://git@github.com:22/test-lure/blocked-repo.git",
      "git+https://github.com:443/test-lure/blocked-repo@main",
      "git://github.com:9418/test-lure/blocked-repo.git",
      "https://github.com./test-lure/blocked-repo",
      "https://www.github.com.:443/test-lure/blocked-repo",
      "https://github.com//test-lure/blocked-repo",
      "https://github.com///test-lure///blocked-repo///",
      "https://github.com/%74est-lure/blocked-repo",
      "https://github.com/test-lure/%62locked-repo",
      "https://github.com/%74est-lure/%62locked-repo%2egit",
      "https://user:pass@github.com:443/test-lure/blocked-repo",
      "https://raw.githubusercontent.com./test-lure/blocked-repo/main/install.sh",
      "https://codeload.github.com:443/test-lure/blocked-repo/zip/refs/heads/main",
      "git@github.com:test-lure/blocked-repo",
      "git@github.com.:test-lure/blocked-repo.git",
      "github.com/test-lure/blocked-repo",
      "github.com./test-lure/blocked-repo",
    ]) {
      expect(githubRefFromString(url), url).toEqual(expected);
    }

    expect(githubWebUrlRef("https://github.com:443/test-lure/blocked-repo")).toEqual(expected);
    expect(githubWebUrlRef("https://github.com./test-lure/blocked-repo")).toEqual(expected);
    expect(githubWebUrlRef("https://raw.githubusercontent.com/test-lure/blocked-repo/main/x")).toBeNull();
    expect(githubWebUrlRef("https://api.github.com/repos/test-lure/blocked-repo")).toBeNull();
    expect(githubWebUrlRef("git+https://github.com/test-lure/blocked-repo")).toBeNull();

    for (const bad of [
      "https://api.github.com/repos/test-lure/blocked-repo",
      "https://gist.github.com/test-lure/blocked-repo",
      "https://example.com/github.com/a/b",
      "https://example.com/?next=https://github.com/a/b",
      "example.com/github.com/a/b",
      "api.github.com/a/b",
      "https://github.com/%ZZ/blocked-repo",
      "https://github.com/test-lure/%E0%A4%A",
      "https://github.com/%73ettings/tokens",
      "https://github.com/test-lure/%2e%2e",
      "https://github.com/test-lure/repo%2fsub",
    ]) {
      expect(githubRefFromString(bad), bad).toBeNull();
    }
  });

  it("reads the Island CSV format case-insensitively including quoted fields", () => {
    const store = IocStore.fromList([
      '"repository","zip_sha256"',
      '"https://github.com/DomingosNgongo/walmart-mcp","c156"',
      "# comment",
      '"a/b",deadbeef',
    ]);
    expect(store.size).toBe(2);
    expect(store.lookup({ owner: "domingosngongo", repo: "WALMART-MCP" })).not.toBeNull();
    expect(store.lookup({ owner: "a", repo: "b" })).not.toBeNull();
    expect(store.lookup({ owner: "x", repo: "y" })).toBeNull();
  });
});

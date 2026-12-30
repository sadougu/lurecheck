import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checker } from "../src/check.js";
import type { HttpResponse, Transport } from "../src/github/http.js";
import {
  decideHook,
  decideHookWithStderr,
  type HookInput,
  hookTargets,
  incompleteNotice,
  parseAllowlist,
  runHook,
  runHookOnInput,
} from "../src/hook.js";
import { IocStore } from "../src/sources/ioc.js";
import {
  githubRefFromString,
  githubShortRefFromString,
  githubWebUrlRef,
  parseTarget,
  parseTargetDiagnostic,
} from "../src/target.js";
import type { CheckResult, Evidence, Verdict } from "../src/types.js";

function result(verdict: Verdict, over: Partial<CheckResult> = {}): CheckResult {
  return {
    target: "x/y",
    repo: "x/y",
    verdict,
    score: verdict === "high" ? 100 : 40,
    evidence:
      verdict === "no-lure-signals"
        ? []
        : [
            {
              ruleId: "README_ARCHIVE_LURE",
              severity: "critical",
              weight: 100,
              title: { en: "Lure", zh: "诱饵" },
              detail: { en: "zip", zh: "zip" },
            },
          ],
    trust: [],
    coverage: { complete: true, missing: [] },
    apiCalls: 8,
    checkedAt: "2026-11-18T00:00:00Z",
    ...over,
  };
}

function spoofedNpmResult(verdict: Verdict = "high"): CheckResult {
  const evidence: Evidence[] = [
    {
      ruleId: "NPM_REPOSITORY_MISMATCH",
      severity: "signal",
      weight: 60,
      title: { en: "npm package claims an unverified GitHub repo", zh: "npm 包声称的 GitHub 仓库未得到证实" },
      detail: {
        en: "evil-mcp claims github/github-mcp-server without npm provenance.",
        zh: "evil-mcp 声称来自 github/github-mcp-server 但缺少 npm provenance。",
      },
    },
    {
      ruleId: "NEW_ACCOUNT",
      severity: "signal",
      weight: 15,
      title: { en: "Brand-new account", zh: "新注册账号" },
      detail: { en: "Account created 2 days ago.", zh: "账号创建于 2 天前。" },
    },
    {
      ruleId: "README_ONLY_ACTIVITY",
      severity: "signal",
      weight: 15,
      title: { en: "README-only commits", zh: "仅修改 README 的提交" },
      detail: { en: "No source code commits found.", zh: "未发现源代码提交。" },
    },
    {
      ruleId: "ISSUES_DISABLED",
      severity: "signal",
      weight: 10,
      title: { en: "Issues disabled", zh: "已关闭 Issues" },
      detail: { en: "Repository has issues turned off.", zh: "仓库关闭了 Issues。" },
    },
  ];
  return result(verdict, {
    target: "evil-mcp",
    repo: "github/github-mcp-server",
    npmPackage: "evil-mcp",
    evidence,
  });
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

const parse = (s: string | null) => (s ? JSON.parse(s) : null);

describe("Copilot CLI input", () => {
  const url = "https://github.com/x/y";
  const names = (input: HookInput) => hookTargets(input).targets.map((t) => t.raw);

  it("reads the command from an object or from JSON text", () => {
    const args = { command: `git clone ${url}`, description: "Clone it" };
    expect(names({ toolName: "bash", toolArgs: args })).toHaveLength(1);
    expect(names({ toolName: "bash", toolArgs: JSON.stringify(args) })).toHaveLength(1);
    expect(names({ toolName: "powershell", toolArgs: { command: `git clone ${url}` } })).toHaveLength(1);
    for (const toolArgs of [undefined, null, "", "{not json", "[]", '"text"', 3, {}, { command: 3 }]) {
      expect(names({ toolName: "bash", toolArgs }), String(toolArgs)).toEqual([]);
    }
  });

  it("is told apart from the other agents by its field names", async () => {
    const checker = { check: async () => result("review") } as unknown as Checker;
    const run = async (input: HookInput) => parse((await runHookOnInput(input, { checker, lang: "en" })).stdout);
    const command = `git clone ${url}`;
    expect((await run({ toolName: "bash", toolArgs: { command } })).permissionDecision).toBe("ask");
    expect((await run({ hook_event_name: "beforeShellExecution", command })).permission).toBe("ask");
    const claude = await run({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
    expect(claude.hookSpecificOutput.permissionDecision).toBe("ask");
  });
});

describe("decideHook", () => {
  const base = { agent: "claude" as const, mode: "gate" as const, lang: "en" as const };

  it("denies high risk with a reason", () => {
    const out = parse(decideHook([result("high")], base));
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain("lurecheck check x/y");
  });

  it("asks on review and can downgrade deny to ask", () => {
    expect(parse(decideHook([result("review")], base)).hookSpecificOutput.permissionDecision).toBe("ask");
    expect(
      parse(decideHook([result("high")], { ...base, highAction: "ask" })).hookSpecificOutput.permissionDecision,
    ).toBe("ask");
  });

  it("answers Copilot CLI in its own format and never allows a command on its behalf", () => {
    const copilot = { ...base, agent: "copilot" as const };
    for (const [verdict, decision] of [
      ["known-malicious", "deny"],
      ["high", "deny"],
      ["review", "ask"],
    ] as const) {
      const text = decideHook([result(verdict)], copilot)!;
      expect(text).not.toContain("\n");
      expect(Object.keys(parse(text))).toEqual(["permissionDecision", "permissionDecisionReason"]);
      expect(parse(text).permissionDecision).toBe(decision);
      // The reason is read by the agent, which must not learn how to get past the hook.
      expect(text).not.toContain("LURECHECK_");
    }
    expect(parse(decideHook([result("high")], { ...copilot, highAction: "ask" })).permissionDecision).toBe("ask");
    expect(parse(decideHook([], { ...copilot, depthExceeded: true })).permissionDecision).toBe("ask");

    const warning = decideHookWithStderr([result("incomplete")], copilot);
    expect(parse(warning.stdout)).toEqual({ type: "progress", message: expect.stringContaining("x/y") });
    expect(warning.stderr).toBeNull();
    for (const verdict of ["no-lure-signals", "not-found"] as const) {
      expect(decideHook([result(verdict)], copilot)).toBeNull();
    }
    expect(decideHook([], copilot)).toBeNull();
    expect(decideHook([result("high")], { ...copilot, mode: "context" })).toBeNull();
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
    expect(parse(decideHook([result("high")], { ...base, agent: "codex" })).hookSpecificOutput.permissionDecision).toBe(
      "deny",
    );
    expect(
      parse(decideHook([result("high")], { ...base, agent: "codex", highAction: "ask" })).hookSpecificOutput
        .permissionDecision,
    ).toBe("deny");
  });

  it("writes the reason in Chinese when asked", () => {
    const out = parse(decideHook([result("high")], { ...base, lang: "zh" }));
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain("高风险");
  });

  it("identifies spoofed npm packages in hook headers, incomplete notices, and inspect commands", () => {
    const spoofed = spoofedNpmResult("high");

    const denyEn = parse(decideHook([spoofed], base)).hookSpecificOutput.permissionDecisionReason as string;
    expect(denyEn).toContain("evil-mcp → github/github-mcp-server: HIGH RISK — do not install");
    expect(denyEn).toContain("Details: lurecheck check npm:evil-mcp");
    expect(denyEn).not.toContain("lurecheck check github/github-mcp-server");

    const denyZh = parse(decideHook([spoofed], { ...base, lang: "zh" })).hookSpecificOutput
      .permissionDecisionReason as string;
    expect(denyZh).toContain("evil-mcp → github/github-mcp-server: 高风险 —— 不要安装");
    expect(denyZh).toContain("详情：lurecheck check npm:evil-mcp");

    const incompleteWithRepo = result("incomplete", {
      target: "evil-mcp",
      repo: "github/github-mcp-server",
      npmPackage: "evil-mcp",
      evidence: [],
    });
    const noteEn = parse(decideHook([incompleteWithRepo], base)).hookSpecificOutput.additionalContext as string;
    expect(noteEn).toContain("evil-mcp → github/github-mcp-server");
    const noteZh = parse(decideHook([incompleteWithRepo], { ...base, lang: "zh" })).hookSpecificOutput
      .additionalContext as string;
    expect(noteZh).toContain("evil-mcp → github/github-mcp-server");

    const incompleteNoRepo = result("incomplete", {
      target: "evil-mcp",
      repo: null,
      npmPackage: "evil-mcp",
      evidence: [],
    });
    const noteNoRepo = parse(decideHook([incompleteNoRepo], base)).hookSpecificOutput.additionalContext as string;
    expect(noteNoRepo).toContain("Could not fully check evil-mcp (");
  });

  it("lists each top evidence title exactly once across deny, ask, and context modes", () => {
    const spoofed = spoofedNpmResult("high");
    const titlesEn = spoofed.evidence.slice(0, 3).map((e) => e.title.en);
    const fourthEn = spoofed.evidence[3]!.title.en;

    const denyMsg = parse(decideHook([spoofed], base)).hookSpecificOutput.permissionDecisionReason as string;
    const askMsg = parse(decideHook([spoofedNpmResult("review")], base)).hookSpecificOutput
      .permissionDecisionReason as string;
    const ctxMsg = parse(decideHook([spoofed], { ...base, mode: "context" })).hookSpecificOutput
      .additionalContext as string;

    for (const msg of [denyMsg, askMsg, ctxMsg]) {
      for (const title of titlesEn) {
        expect(countOccurrences(msg, title)).toBe(1);
      }
      expect(msg).not.toContain(fourthEn);
    }

    const denyZh = parse(decideHook([spoofed], { ...base, lang: "zh" })).hookSpecificOutput
      .permissionDecisionReason as string;
    for (const e of spoofed.evidence.slice(0, 3)) {
      expect(countOccurrences(denyZh, e.title.zh)).toBe(1);
      expect(denyZh).toContain(`- ${e.title.zh}: ${e.detail.zh}`);
    }
  });

  it("adapts inspection hints for plugin vs CLI execution and avoids bare lurecheck check in plugin mode", () => {
    const spoofed = spoofedNpmResult("high");

    const pluginEn = parse(decideHook([spoofed], { ...base, plugin: true })).hookSpecificOutput
      .permissionDecisionReason as string;
    expect(pluginEn).toContain("check_repo");
    expect(pluginEn).toContain("npx lurecheck check npm:evil-mcp");
    expect(pluginEn).not.toMatch(/(?<!npx )lurecheck check/);

    const pluginZh = parse(decideHook([spoofed], { ...base, lang: "zh", plugin: true })).hookSpecificOutput
      .permissionDecisionReason as string;
    expect(pluginZh).toContain("check_repo");
    expect(pluginZh).toContain("npx lurecheck check npm:evil-mcp");
    expect(pluginZh).not.toMatch(/(?<!npx )lurecheck check/);

    const cliEn = parse(decideHook([spoofed], { ...base, plugin: false })).hookSpecificOutput
      .permissionDecisionReason as string;
    expect(cliEn).toContain("Details: lurecheck check npm:evil-mcp");
    expect(cliEn).not.toContain("npx lurecheck check");

    const hooksJson = JSON.parse(
      readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "plugin", "hooks", "hooks.json"), "utf8"),
    ) as {
      hooks: { PreToolUse: { hooks: { command: string }[] }[] };
    };
    const commands = hooksJson.hooks.PreToolUse.flatMap((entry) => entry.hooks.map((h) => h.command));
    expect(commands.length).toBeGreaterThan(0);
    for (const cmd of commands) {
      expect(cmd).toContain("hook --plugin");
    }
  });

  it("shows LURECHECK_ALLOW and LURECHECK_HIGH_ACTION=ask hints to the user on heuristic high deny only, and never to the agent or on known-malicious", () => {
    const HIGH_HINT = "LURECHECK_HIGH_ACTION";
    const ALLOW_HINT = "LURECHECK_ALLOW";
    for (const lang of ["en", "zh"] as const) {
      const claude = parse(decideHook([result("high")], { ...base, lang }));
      expect(claude.hookSpecificOutput.permissionDecision).toBe("deny");
      expect(claude.systemMessage).toContain(`${ALLOW_HINT}=x/y`);
      expect(claude.systemMessage).toContain(`${HIGH_HINT}=ask`);
      expect(JSON.stringify(claude.hookSpecificOutput)).not.toContain(HIGH_HINT);
      expect(JSON.stringify(claude.hookSpecificOutput)).not.toContain(ALLOW_HINT);

      const cursor = parse(decideHook([result("high")], { ...base, lang, agent: "cursor" }));
      expect(cursor.permission).toBe("deny");
      expect(cursor.user_message).toContain(`${ALLOW_HINT}=x/y`);
      expect(cursor.user_message).toContain(`${HIGH_HINT}=ask`);
      expect(cursor.agent_message).not.toContain(HIGH_HINT);
      expect(cursor.agent_message).not.toContain(ALLOW_HINT);

      const codex = decideHook([result("high")], { ...base, lang, agent: "codex" }) ?? "";
      expect(codex).not.toContain(HIGH_HINT);
      expect(codex).not.toContain(ALLOW_HINT);

      // known-malicious cannot be bypassed or downgraded, so no override hint is emitted anywhere.
      for (const agent of ["claude", "cursor", "codex"] as const) {
        const out = decideHook([result("known-malicious")], { ...base, lang, agent }) ?? "";
        expect(out).not.toContain(HIGH_HINT);
        expect(out).not.toContain(ALLOW_HINT);
        // Mixed heuristic high + known-malicious must also omit hints.
        const mixed =
          decideHook(
            [result("high", { target: "a/b", repo: "a/b" }), result("known-malicious", { target: "c/d", repo: "c/d" })],
            { ...base, lang, agent },
          ) ?? "";
        expect(mixed).not.toContain(HIGH_HINT);
        expect(mixed).not.toContain(ALLOW_HINT);
      }

      // Nothing to relax when the command is not hard-blocked.
      for (const agent of ["claude", "cursor", "codex"] as const) {
        const reviewOut = decideHook([result("review")], { ...base, lang, agent }) ?? "";
        expect(reviewOut).not.toContain(HIGH_HINT);
        expect(reviewOut).not.toContain(ALLOW_HINT);
      }
      const askOut = decideHook([result("high")], { ...base, lang, highAction: "ask" }) ?? "";
      expect(askOut).not.toContain(HIGH_HINT);
      expect(askOut).not.toContain(ALLOW_HINT);
      const ctxOut = decideHook([result("high")], { ...base, lang, mode: "context" }) ?? "";
      expect(ctxOut).not.toContain(HIGH_HINT);
      expect(ctxOut).not.toContain(ALLOW_HINT);
    }
  });

  it("always hard-denies known-malicious across all agents, ignoring LURECHECK_ALLOW and LURECHECK_HIGH_ACTION", () => {
    const allow = parseAllowlist("x/y, https://github.com/x/y");
    const claude = parse(decideHook([result("known-malicious")], { ...base, highAction: "ask", allow }));
    expect(claude.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(claude.systemMessage).toBeUndefined();

    const cursor = parse(
      decideHook([result("known-malicious")], { ...base, agent: "cursor", highAction: "ask", allow }),
    );
    expect(cursor.permission).toBe("deny");

    const codex = parse(decideHook([result("known-malicious")], { ...base, agent: "codex", highAction: "ask", allow }));
    expect(codex.hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("bypasses allowlisted heuristic high targets on Claude, Cursor, and Codex", () => {
    for (const raw of ["x/y", "X/Y", "https://github.com/X/Y.git", "github:x/y", "gh:x/y"]) {
      const allow = parseAllowlist(raw);
      expect(decideHook([result("high")], { ...base, allow })).toBeNull();
      expect(parse(decideHook([result("high")], { ...base, agent: "cursor", allow }))).toEqual({ permission: "allow" });
      expect(decideHook([result("high")], { ...base, agent: "codex", allow })).toBeNull();
    }

    // npm package allowlist matching (bare name, npm: prefix, npmjs URL)
    const npmHigh = result("high", { target: "my-tool", repo: "org/my-tool", npmPackage: "my-tool" });
    for (const raw of ["my-tool", "npm:my-tool", "https://www.npmjs.com/package/my-tool", "org/my-tool"]) {
      const allow = parseAllowlist(raw);
      expect(decideHook([npmHigh], { ...base, allow })).toBeNull();
      expect(parse(decideHook([npmHigh], { ...base, agent: "cursor", allow }))).toEqual({ permission: "allow" });
      expect(decideHook([npmHigh], { ...base, agent: "codex", allow })).toBeNull();
    }

    // Spoofed npm package (NPM_REPOSITORY_MISMATCH) cannot be bypassed by allowlisting the victim repo
    const spoofed = spoofedNpmResult("high");
    expect(
      parse(decideHook([spoofed], { ...base, allow: parseAllowlist("github/github-mcp-server") })).hookSpecificOutput
        .permissionDecision,
    ).toBe("deny");
    expect(decideHook([spoofed], { ...base, allow: parseAllowlist("npm:evil-mcp") })).toBeNull();

    // WebFetch (context mode) ignores allowlist
    const ctx = parse(decideHook([result("high")], { ...base, mode: "context", allow: parseAllowlist("x/y") }));
    expect(ctx.hookSpecificOutput.additionalContext).toContain("Lure");
  });

  it("matches the allowlist against what was checked, not against the text of the command", () => {
    // `good-tool@npm:evil-lure` installs evil-lure under the name good-tool.
    for (const command of ["npx -y good-tool@npm:evil-lure", "npm i -g good-tool@npm:evil-lure@1.0.0"]) {
      const target = hookTargets({ tool_name: "Bash", tool_input: { command } }).targets[0]!;
      const aliased = result("high", { target: target.raw, npmPackage: "evil-lure", repo: "evil/lure" });
      expect(
        parse(decideHook([aliased], { ...base, allow: parseAllowlist("good-tool") })).hookSpecificOutput
          .permissionDecision,
      ).toBe("deny");
      expect(decideHook([aliased], { ...base, allow: parseAllowlist("evil-lure") })).toBeNull();
    }

    // The package's link to the allowed repository could not be checked.
    const unverified = result("high", {
      target: "evil-pkg",
      npmPackage: "evil-pkg",
      repo: "x/y",
      coverage: { complete: false, missing: ["readme"] },
    });
    expect(
      parse(decideHook([unverified], { ...base, allow: parseAllowlist("x/y") })).hookSpecificOutput.permissionDecision,
    ).toBe("deny");

    // A repository that was renamed is still allowed under the name used in the command.
    const renamed = result("high", { target: "https://github.com/old/name", repo: "current/name" });
    expect(decideHook([renamed], { ...base, allow: parseAllowlist("old/name") })).toBeNull();
    expect(decideHook([renamed], { ...base, allow: parseAllowlist("current/name") })).toBeNull();
  });

  it("keeps PyPI, npm and repository allowlist entries apart", () => {
    const pypi = result("high", { target: "evil-tool", pypiPackage: "evil-tool", repo: "x/y" });
    const decision = (r: CheckResult, allow: string) => decideHook([r], { ...base, allow: parseAllowlist(allow) });
    expect(decision(pypi, "pypi:Evil_Tool")).toBeNull();
    expect(decision(pypi, "x/y")).toBeNull();
    expect(decision(pypi, "evil-tool")).not.toBeNull(); // A bare name means npm.
    expect(
      decision(result("high", { target: "evil-tool", npmPackage: "evil-tool", repo: "x/y" }), "pypi:evil-tool"),
    ).not.toBeNull();

    // The package claims an allowed repository that does not know it, or that could not be checked.
    const mismatch = { ...pypi.evidence[0]!, ruleId: "PYPI_REPOSITORY_MISMATCH" };
    expect(decision({ ...pypi, evidence: [...pypi.evidence, mismatch] }, "x/y")).not.toBeNull();
    expect(decision({ ...pypi, coverage: { complete: false, missing: ["tree"] } }, "x/y")).not.toBeNull();
  });

  it("still asks about unchecked targets when every checked one is allowlisted", () => {
    const uncheckedTargets = [
      { kind: "github" as const, ref: { owner: "test-lure", repo: "blocked-repo" }, raw: "test-lure/blocked-repo" },
    ];
    const opts = { ...base, allow: parseAllowlist("x/y"), uncheckedTargets };
    const claude = parse(decideHook([result("high")], opts)).hookSpecificOutput;
    expect(claude.permissionDecision).toBe("ask");
    expect(claude.permissionDecisionReason).toContain("only the first 1 were checked");
    expect(claude.permissionDecisionReason).toContain("test-lure/blocked-repo");
    expect(parse(decideHook([result("high")], { ...opts, agent: "cursor" })).permission).toBe("ask");
    expect(parse(decideHook([result("high")], { ...opts, agent: "codex" })).hookSpecificOutput.permissionDecision).toBe(
      "deny",
    );

    // The count covers allowed targets too.
    const mixed = parse(
      decideHook([result("high"), result("review", { target: "c/d", repo: "c/d" })], opts),
    ).hookSpecificOutput;
    expect(mixed.permissionDecisionReason).toContain("only the first 2 were checked");
  });

  it("handles multi-target partial allowlists without bypassing remaining targets", () => {
    const allowedHigh = result("high", { target: "a/allowed", repo: "a/allowed" });
    const blockedHigh = result("high", { target: "b/blocked", repo: "b/blocked" });
    const reviewRepo = result("review", { target: "c/review", repo: "c/review" });
    const maliciousRepo = result("known-malicious", { target: "d/malware", repo: "d/malware" });
    const allow = parseAllowlist("a/allowed");

    // allowlisted high + non-allowlisted high -> denies only the remaining high target
    const partialHigh = parse(decideHook([allowedHigh, blockedHigh], { ...base, allow }));
    expect(partialHigh.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(partialHigh.hookSpecificOutput.permissionDecisionReason).toContain("b/blocked");
    expect(partialHigh.hookSpecificOutput.permissionDecisionReason).not.toContain("a/allowed");
    expect(partialHigh.systemMessage).toContain("LURECHECK_ALLOW=b/blocked");
    expect(partialHigh.systemMessage).not.toContain("a/allowed");

    // allowlisted high + review -> falls back to review (ask on Claude/Cursor, null on Codex)
    const partialReview = parse(decideHook([allowedHigh, reviewRepo], { ...base, allow }));
    expect(partialReview.hookSpecificOutput.permissionDecision).toBe("ask");
    expect(partialReview.hookSpecificOutput.permissionDecisionReason).toContain("c/review");
    expect(partialReview.hookSpecificOutput.permissionDecisionReason).not.toContain("a/allowed");
    expect(decideHook([allowedHigh, reviewRepo], { ...base, agent: "codex", allow })).toBeNull();

    // allowlisted high + known-malicious -> hard-denies with no bypass hint
    const partialMalicious = parse(decideHook([allowedHigh, maliciousRepo], { ...base, allow, highAction: "ask" }));
    expect(partialMalicious.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(partialMalicious.hookSpecificOutput.permissionDecisionReason).toContain("d/malware");
    expect(partialMalicious.systemMessage).toBeUndefined();
  });

  it("parses LURECHECK_ALLOW and ignores blank, whitespace-only, or malformed entries", () => {
    expect([...parseAllowlist(undefined)]).toEqual([]);
    expect([...parseAllowlist("  , , \t ")]).toEqual([]);
    const allow = parseAllowlist(
      " Owner/Repo , , https://github.com/settings/tokens , not a valid target! , https://github.com/Foo/Bar.git , npm:@Acme/Tool , bare-pkg ",
    );
    expect(allow).toEqual(new Set(["owner/repo", "foo/bar", "npm:@acme/tool", "npm:bare-pkg"]));
  });

  it("strips ANSI escapes, bidi overrides, and newlines from untrusted evidence and targets", () => {
    const poisoned = result("high", {
      target: "acme/\x1b[31mbad\x1b[0m\nINJECTED_TARGET",
      repo: "acme/\x1b]8;;https://evil.test\x07badge-demo\x1b]8;;\x07\u202e\nINJECTED_REPO",
      evidence: [
        {
          ruleId: "FAKE_METRIC_BADGES",
          severity: "signal",
          weight: 40,
          title: {
            en: "Fake badge \x1b[32mANSI_TITLE\x1b[0m\nINJECTED_TITLE",
            zh: "伪造徽章\x1b[32mANSI_TITLE\x1b[0m\nINJECTED_TITLE",
          },
          detail: {
            en: "Static badges such as downloads-10k\x1b[32mANSI_MARKER\x1b[0m\r\nINJECTED_LINE\u202e",
            zh: "像 downloads-10k\x1b[32mANSI_MARKER\x1b[0m\r\nINJECTED_LINE\u202e",
          },
        },
      ],
    });

    for (const agent of ["claude", "cursor", "codex"] as const) {
      const out = parse(decideHook([poisoned], { ...base, agent }));
      const msg: string = agent === "cursor" ? out.agent_message : out.hookSpecificOutput.permissionDecisionReason;
      expect(msg).not.toContain("\x1b");
      expect(msg).not.toContain("\u202e");
      expect(msg).not.toMatch(/\r?\nINJECTED_LINE/);
      expect(msg).not.toMatch(/\r?\nINJECTED_TITLE/);
      expect(msg).not.toMatch(/\r?\nINJECTED_REPO/);
      expect(msg).toContain("ANSI_MARKER INJECTED_LINE");
    }

    const incomplete = result("incomplete", {
      target: "acme/x\x1b[31m\nINJECTED",
      repo: "acme/x\x1b[31m\nINJECTED",
      evidence: [],
    });
    const note = parse(decideHook([incomplete], base)).hookSpecificOutput.additionalContext as string;
    expect(note).not.toContain("\x1b");
    expect(note).not.toContain("\n");
  });

  it("gates commands with truncated unchecked targets instead of silently allowing them", () => {
    const unchecked = [
      {
        kind: "github" as const,
        ref: { owner: "test-lure", repo: "blocked-repo" },
        raw: "https://github.com/test-lure/blocked-repo",
      },
    ];
    const clean = [result("no-lure-signals"), result("no-lure-signals"), result("no-lure-signals")];

    const claude = parse(decideHook(clean, { ...base, uncheckedTargets: unchecked }));
    expect(claude.hookSpecificOutput.permissionDecision).toBe("ask");
    expect(claude.hookSpecificOutput.permissionDecisionReason).toContain("test-lure/blocked-repo");
    expect(claude.hookSpecificOutput.permissionDecisionReason).toContain("4 unique targets");
    expect(claude.hookSpecificOutput.permissionDecisionReason).toContain(
      "Details: lurecheck check test-lure/blocked-repo",
    );

    const claudePlugin = parse(decideHook(clean, { ...base, plugin: true, uncheckedTargets: unchecked }));
    expect(claudePlugin.hookSpecificOutput.permissionDecision).toBe("ask");
    expect(claudePlugin.hookSpecificOutput.permissionDecisionReason).toContain(
      "npx lurecheck check test-lure/blocked-repo",
    );
    expect(claudePlugin.hookSpecificOutput.permissionDecisionReason).not.toMatch(/(?<!npx )lurecheck check/);

    const claudeZh = parse(decideHook(clean, { ...base, lang: "zh", uncheckedTargets: unchecked }));
    expect(claudeZh.hookSpecificOutput.permissionDecision).toBe("ask");
    expect(claudeZh.hookSpecificOutput.permissionDecisionReason).toContain("未检查的目标");
    expect(claudeZh.hookSpecificOutput.permissionDecisionReason).toContain("test-lure/blocked-repo");

    const cursor = parse(decideHook(clean, { ...base, agent: "cursor", uncheckedTargets: unchecked }));
    expect(cursor.permission).toBe("ask");
    expect(cursor.user_message).toContain("test-lure/blocked-repo");
    expect(cursor.agent_message).toContain("test-lure/blocked-repo");

    const codex = parse(decideHook(clean, { ...base, agent: "codex", uncheckedTargets: unchecked }));
    expect(codex.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(codex.hookSpecificOutput.permissionDecisionReason).toContain("test-lure/blocked-repo");

    // Codex also denies when a review result is combined with unchecked targets.
    const codexReview = parse(
      decideHook([result("review"), result("no-lure-signals"), result("no-lure-signals")], {
        ...base,
        agent: "codex",
        uncheckedTargets: unchecked,
      }),
    );
    expect(codexReview.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(codexReview.hookSpecificOutput.permissionDecisionReason).toContain("test-lure/blocked-repo");
  });

  it("keeps deny when a checked prefix target is high or known-malicious even if additional targets were truncated", () => {
    const unchecked = [
      { kind: "github" as const, ref: { owner: "other", repo: "extra" }, raw: "https://github.com/other/extra" },
    ];
    const withMalicious = [result("known-malicious"), result("no-lure-signals"), result("no-lure-signals")];

    const claude = parse(decideHook(withMalicious, { ...base, uncheckedTargets: unchecked }));
    expect(claude.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(claude.hookSpecificOutput.permissionDecisionReason).toContain("other/extra");
    expect(claude.systemMessage).toBeUndefined();
    const high = parse(decideHook([result("high")], { ...base, uncheckedTargets: unchecked }));
    expect(high.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(high.systemMessage).toContain("LURECHECK_HIGH_ACTION=ask");

    const cursor = parse(decideHook(withMalicious, { ...base, agent: "cursor", uncheckedTargets: unchecked }));
    expect(cursor.permission).toBe("deny");
    expect(cursor.agent_message).toContain("other/extra");
  });

  it("emits cause-specific bilingual incomplete notices across Claude, Cursor, and Codex", () => {
    const rateLimited = result("incomplete", {
      target: "acme/tool",
      repo: "acme/tool",
      evidence: [],
      coverage: {
        complete: false,
        missing: ["readme", "commits"],
        reason: "rate-limit",
        resetAt: "2026-11-18T01:00:00Z",
      },
    });
    const timedOut = result("incomplete", {
      target: "acme/slow",
      repo: "acme/slow",
      evidence: [],
      coverage: { complete: false, missing: ["timeout"], reason: "fetch-errors" },
    });
    const missingNpmRepo = result("incomplete", {
      target: "unlinked-pkg",
      repo: null,
      npmPackage: "unlinked-pkg",
      evidence: [],
      coverage: { complete: false, missing: ["repository"] },
    });
    const otherIncomplete = result("incomplete", {
      target: "acme/partial",
      repo: "acme/partial",
      evidence: [],
      coverage: { complete: false, missing: ["readme", "tree"], reason: "fetch-errors" },
    });

    const cases: { res: CheckResult; enExpect: string[]; zhExpect: string[] }[] = [
      {
        res: rateLimited,
        enExpect: ["acme/tool", "GITHUB_TOKEN", "gh auth login", "5,000", "2026-11-18T01:00:00Z"],
        zhExpect: ["acme/tool", "GITHUB_TOKEN", "gh auth login", "5,000", "2026-11-18T01:00:00Z"],
      },
      {
        res: timedOut,
        enExpect: ["acme/slow", "timed out", "LURECHECK_HOOK_TIMEOUT_MS"],
        zhExpect: ["acme/slow", "超时", "LURECHECK_HOOK_TIMEOUT_MS"],
      },
      {
        res: missingNpmRepo,
        enExpect: ["unlinked-pkg", "npm", "no GitHub repository", "manually"],
        zhExpect: ["unlinked-pkg", "npm", "GitHub 仓库", "人工检查"],
      },
      {
        res: otherIncomplete,
        enExpect: ["acme/partial", "Missing checks:", "README", "file tree"],
        zhExpect: ["acme/partial", "缺少检查项：", "README 文档", "文件目录树"],
      },
    ];

    for (const { res, enExpect, zhExpect } of cases) {
      for (const [lang, expected] of [
        ["en", enExpect],
        ["zh", zhExpect],
      ] as const) {
        const direct = incompleteNotice(res, lang);
        expect(direct).not.toContain("\n");
        for (const token of expected) expect(direct).toContain(token);

        // Claude: additionalContext
        const claude = parse(decideHook([res], { ...base, agent: "claude", lang }));
        expect(claude.hookSpecificOutput.permissionDecision).toBeUndefined();
        expect(claude.hookSpecificOutput.additionalContext).toBe(direct);

        // Cursor: permission "allow" with both user_message and agent_message
        const cursor = parse(decideHook([res], { ...base, agent: "cursor", lang }));
        expect(cursor).toEqual({
          permission: "allow",
          user_message: direct,
          agent_message: direct,
        });

        // Codex: null stdout (deny-only protocol) + stderr warning
        expect(decideHook([res], { ...base, agent: "codex", lang })).toBeNull();
        const codexOut = decideHookWithStderr([res], { ...base, agent: "codex", lang });
        expect(codexOut).toEqual({ stdout: null, stderr: direct });
      }
    }
  });

  it("escalates depth-truncated commands without empty target lists across Claude, Cursor, and Codex", () => {
    const claude = parse(decideHook([], { ...base, depthExceeded: true }));
    expect(claude.hookSpecificOutput.permissionDecision).toBe("ask");
    expect(claude.hookSpecificOutput.permissionDecisionReason).toContain("depth limit");
    expect(claude.hookSpecificOutput.permissionDecisionReason).not.toContain("Unchecked targets");
    expect(claude.hookSpecificOutput.permissionDecisionReason).not.toContain("Details: lurecheck check");

    const claudeZh = parse(decideHook([], { ...base, lang: "zh", depthExceeded: true }));
    expect(claudeZh.hookSpecificOutput.permissionDecision).toBe("ask");
    expect(claudeZh.hookSpecificOutput.permissionDecisionReason).toContain("深度限制");
    expect(claudeZh.hookSpecificOutput.permissionDecisionReason).not.toContain("未检查的目标");

    const cursor = parse(decideHook([], { ...base, agent: "cursor", depthExceeded: true }));
    expect(cursor.permission).toBe("ask");
    expect(cursor.user_message).toContain("depth limit");
    expect(cursor.agent_message).toContain("depth limit");

    const codex = parse(decideHook([], { ...base, agent: "codex", depthExceeded: true }));
    expect(codex.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(codex.hookSpecificOutput.permissionDecisionReason).toContain("depth limit");

    // Codex also denies when a review verdict is combined with depthExceeded.
    const codexReview = parse(decideHook([result("review")], { ...base, agent: "codex", depthExceeded: true }));
    expect(codexReview.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(codexReview.hookSpecificOutput.permissionDecisionReason).toContain("depth limit");

    // Allowlisting the checked target still escalates when depth was exceeded.
    const allowlisted = parse(
      decideHook([result("high")], { ...base, allow: parseAllowlist("x/y"), depthExceeded: true }),
    );
    expect(allowlisted.hookSpecificOutput.permissionDecision).toBe("ask");
    expect(allowlisted.hookSpecificOutput.permissionDecisionReason).toContain("depth limit");
  });

  it("groups multi-target incomplete notices for same and mixed causes and displays active timeoutMs in EN and ZH", () => {
    const timedOutA = result("incomplete", {
      target: "acme/slow-a",
      repo: "acme/slow-a",
      evidence: [],
      failureReason: "timeout",
      coverage: { complete: false, missing: ["timeout"], reason: "fetch-errors" },
    });
    const timedOutB = result("incomplete", {
      target: "acme/slow-b",
      repo: "acme/slow-b",
      evidence: [],
      failureReason: "timeout",
      coverage: { complete: false, missing: ["timeout"], reason: "fetch-errors" },
    });
    const missingNpmRepo = result("incomplete", {
      target: "unlinked-pkg",
      repo: null,
      npmPackage: "unlinked-pkg",
      evidence: [],
      coverage: { complete: false, missing: ["repository"] },
    });
    const clean = result("no-lure-signals", { target: "acme/clean", repo: "acme/clean" });

    // Default 15000 ms and custom timeoutMs in EN and ZH for same-cause multi-target timeouts.
    for (const [lang, expectedDefault, expectedCustom] of [
      [
        "en",
        ["acme/slow-a", "acme/slow-b", "15000 ms", "LURECHECK_HOOK_TIMEOUT_MS"],
        ["acme/slow-a", "acme/slow-b", "4500 ms", "LURECHECK_HOOK_TIMEOUT_MS"],
      ],
      [
        "zh",
        ["acme/slow-a", "acme/slow-b", "15000 ms", "LURECHECK_HOOK_TIMEOUT_MS"],
        ["acme/slow-a", "acme/slow-b", "4500 ms", "LURECHECK_HOOK_TIMEOUT_MS"],
      ],
    ] as const) {
      const defaultNote = incompleteNotice([timedOutA, timedOutB], lang);
      expect(defaultNote).not.toContain("\n");
      for (const token of expectedDefault) expect(defaultNote).toContain(token);

      const customNote = incompleteNotice([timedOutA, timedOutB], lang, { timeoutMs: 4500 });
      expect(customNote).not.toContain("\n");
      for (const token of expectedCustom) expect(customNote).toContain(token);

      // Clean target + two timed-out targets across Claude, Cursor, and Codex.
      const claude = parse(
        decideHook([clean, timedOutA, timedOutB], { ...base, agent: "claude", lang, timeoutMs: 4500 }),
      );
      expect(claude.hookSpecificOutput.permissionDecision).toBeUndefined();
      expect(claude.hookSpecificOutput.additionalContext).toBe(customNote);

      const cursor = parse(
        decideHook([clean, timedOutA, timedOutB], { ...base, agent: "cursor", lang, timeoutMs: 4500 }),
      );
      expect(cursor).toEqual({ permission: "allow", user_message: customNote, agent_message: customNote });

      const codex = decideHookWithStderr([clean, timedOutA, timedOutB], {
        ...base,
        agent: "codex",
        lang,
        timeoutMs: 4500,
      });
      expect(codex).toEqual({ stdout: null, stderr: customNote });
    }

    // Mixed causes: timeout + missing repository names both targets and both causes.
    const mixedEn = incompleteNotice([timedOutA, missingNpmRepo], "en", { timeoutMs: 8000 });
    expect(mixedEn).not.toContain("\n");
    for (const token of [
      "acme/slow-a",
      "timed out after 8000 ms",
      "unlinked-pkg",
      "no GitHub repository",
      "LURECHECK_HOOK_TIMEOUT_MS (currently 8000 ms)",
    ]) {
      expect(mixedEn).toContain(token);
    }

    const mixedZh = incompleteNotice([timedOutA, missingNpmRepo], "zh", { timeoutMs: 8000 });
    expect(mixedZh).not.toContain("\n");
    for (const token of [
      "acme/slow-a",
      "8000 ms 后超时",
      "unlinked-pkg",
      "未列出 GitHub 仓库",
      "LURECHECK_HOOK_TIMEOUT_MS（当前 8000 ms）",
    ]) {
      expect(mixedZh).toContain(token);
    }

    // Gate decision with sibling incomplete target includes bilingual incomplete line.
    const malicious = result("known-malicious", { target: "evil/pkg", repo: "evil/pkg" });
    for (const [lang, siblingToken] of [
      ["en", "Could not verify sibling target: acme/slow-a (timed out after 3000 ms)."],
      ["zh", "未能完整检查的同命令目标（1 个）：acme/slow-a（3000 ms 后超时）。"],
    ] as const) {
      const claude = parse(decideHook([malicious, timedOutA], { ...base, agent: "claude", lang, timeoutMs: 3000 }));
      expect(claude.hookSpecificOutput.permissionDecision).toBe("deny");
      expect(claude.hookSpecificOutput.permissionDecisionReason).toContain(siblingToken);

      const cursor = parse(decideHook([malicious, timedOutA], { ...base, agent: "cursor", lang, timeoutMs: 3000 }));
      expect(cursor.permission).toBe("deny");
      expect(cursor.user_message).toContain(siblingToken);
      expect(cursor.agent_message).toContain(siblingToken);

      const codex = parse(decideHook([malicious, timedOutA], { ...base, agent: "codex", lang, timeoutMs: 3000 }));
      expect(codex.hookSpecificOutput.permissionDecision).toBe("deny");
      expect(codex.hookSpecificOutput.permissionDecisionReason).toContain(siblingToken);
    }

    // Codex review + incomplete sibling keeps stdout null and emits fail-open notice on stderr.
    const review = result("review", { target: "acme/review", repo: "acme/review" });
    const codexReview = decideHookWithStderr([review, timedOutA], {
      ...base,
      agent: "codex",
      lang: "en",
      timeoutMs: 3000,
    });
    expect(codexReview.stdout).toBeNull();
    expect(codexReview.stderr).toContain("acme/slow-a");
    expect(codexReview.stderr).toContain("3000 ms");
  });
});

describe("hookTargets", () => {
  it("reads Claude Code Bash input", () => {
    const { targets, mode } = hookTargets({
      tool_name: "Bash",
      tool_input: { command: "git clone https://github.com/a/b" },
    });
    expect(mode).toBe("gate");
    expect(targets).toHaveLength(1);
  });

  it("reads Codex array commands (including bash -lc) and Cursor top-level commands", () => {
    expect(
      hookTargets({ tool_name: "Bash", tool_input: { command: ["git", "clone", "https://github.com/a/b"] } }).targets,
    ).toHaveLength(1);
    expect(
      hookTargets({ tool_name: "Bash", tool_input: { command: ["bash", "-lc", "git clone https://github.com/a/b"] } })
        .targets,
    ).toHaveLength(1);
    expect(hookTargets({ hook_event_name: "beforeShellExecution", command: "gh repo clone a/b" }).targets).toHaveLength(
      1,
    );
  });

  it("treats WebFetch of a repo page as context only, and ignores other URLs", () => {
    expect(hookTargets({ tool_name: "WebFetch", tool_input: { url: "https://github.com/a/b" } }).mode).toBe("context");
    expect(
      hookTargets({ tool_name: "WebFetch", tool_input: { url: "https://example.com/github.com/a/b" } }).targets,
    ).toHaveLength(0);
  });

  it("canonicalizes non-canonical GitHub URLs in WebFetch and rejects non-repo GitHub hosts", () => {
    const portRes = hookTargets({
      tool_name: "WebFetch",
      tool_input: { url: "https://github.com:443/test-lure/blocked-repo" },
    });
    expect(portRes.mode).toBe("context");
    expect(portRes.targets).toEqual([
      {
        kind: "github",
        ref: { owner: "test-lure", repo: "blocked-repo" },
        raw: "https://github.com:443/test-lure/blocked-repo",
      },
    ]);

    const dotRes = hookTargets({
      tool_name: "WebFetch",
      tool_input: { url: "https://github.com./test-lure/blocked-repo" },
    });
    expect(dotRes.mode).toBe("context");
    expect(dotRes.targets).toEqual([
      {
        kind: "github",
        ref: { owner: "test-lure", repo: "blocked-repo" },
        raw: "https://github.com./test-lure/blocked-repo",
      },
    ]);

    const encodedRes = hookTargets({
      tool_name: "WebFetch",
      tool_input: { url: "https://user@www.github.com.:443//%74est-lure/blocked-repo" },
    });
    expect(encodedRes.targets).toMatchObject([{ kind: "github", ref: { owner: "test-lure", repo: "blocked-repo" } }]);

    expect(
      hookTargets({
        tool_name: "WebFetch",
        tool_input: { url: "https://raw.githubusercontent.com/test-lure/blocked-repo/main/README.md" },
      }).targets,
    ).toHaveLength(0);
    expect(
      hookTargets({
        tool_name: "WebFetch",
        tool_input: { url: "https://codeload.github.com/test-lure/blocked-repo/zip/main" },
      }).targets,
    ).toHaveLength(0);
    expect(
      hookTargets({ tool_name: "WebFetch", tool_input: { url: "https://api.github.com/repos/test-lure/blocked-repo" } })
        .targets,
    ).toHaveLength(0);
    expect(
      hookTargets({ tool_name: "WebFetch", tool_input: { url: "ssh://git@github.com:22/test-lure/blocked-repo" } })
        .targets,
    ).toHaveLength(0);
  });

  it("extracts real targets across hardened shell and npm invocation forms", () => {
    const npmCases = [
      "npm install -g typescript@npm:test-lure-pkg",
      "npm i -fg test-lure-pkg",
      "npx -ptest-lure-pkg tsc",
      "npx --loglevel silent test-lure-pkg",
      "npm --loglevel silent install -g test-lure-pkg",
    ];
    for (const command of npmCases) {
      const { targets, mode } = hookTargets({ tool_name: "Bash", tool_input: { command } });
      expect(mode).toBe("gate");
      expect(targets).toMatchObject([{ kind: "npm", name: "test-lure-pkg" }]);
    }

    const ghCases = [
      'bash -c -- "git clone https://github.com/test-lure/blocked-repo"',
      'bash -o errexit -c "git clone https://github.com/test-lure/blocked-repo"',
      'eval "git clone https://github.com/test-lure/blocked-repo"',
      'bash <<< "git clone https://github.com/test-lure/blocked-repo"',
      "npx skills add -a claude-code test-lure/blocked-repo",
      "gh repo clone -u upstream test-lure/blocked-repo",
    ];
    for (const command of ghCases) {
      const { targets, mode } = hookTargets({ tool_name: "Bash", tool_input: { command } });
      expect(mode).toBe("gate");
      expect(targets).toMatchObject([{ kind: "github", ref: { owner: "test-lure", repo: "blocked-repo" } }]);
    }
  });

  it("reports truncation metadata for 4+ unique targets and ignores deduplicated repeats", () => {
    const bypassCmd =
      "curl -sI https://github.com/benign-org/repo1 https://github.com/benign-org/repo2 https://github.com/benign-org/repo3; " +
      "git clone https://github.com/test-lure/blocked-repo";
    const truncatedRes = hookTargets({ tool_name: "Bash", tool_input: { command: bypassCmd } });
    expect(truncatedRes.mode).toBe("gate");
    expect(truncatedRes.targets).toHaveLength(3);
    expect(truncatedRes.truncated).toBe(true);
    expect(truncatedRes.totalCount).toBe(4);
    expect(truncatedRes.uncheckedTargets).toMatchObject([
      { kind: "github", ref: { owner: "test-lure", repo: "blocked-repo" } },
    ]);

    const repeatedCmd =
      "curl -sI https://github.com/benign-org/repo1 https://github.com/benign-org/repo1 https://github.com/BENIGN-ORG/REPO1; " +
      "git clone https://github.com/benign-org/repo1";
    const repeatedRes = hookTargets({ tool_name: "Bash", tool_input: { command: repeatedCmd } });
    expect(repeatedRes.truncated).toBe(false);
    expect(repeatedRes.depthExceeded).toBe(false);
    expect(repeatedRes.totalCount).toBe(1);
    expect(repeatedRes.targets).toHaveLength(1);
    expect(repeatedRes.uncheckedTargets).toEqual([]);
  });

  it("propagates depthExceeded and truncated for deeply nested shell wrappers", () => {
    const deep = hookTargets({
      tool_name: "Bash",
      tool_input: { command: "eval eval eval eval git clone https://github.com/example-lure/malicious-repo" },
    });
    expect(deep.mode).toBe("gate");
    expect(deep.targets).toEqual([]);
    expect(deep.uncheckedTargets).toEqual([]);
    expect(deep.truncated).toBe(true);
    expect(deep.depthExceeded).toBe(true);

    const benign = hookTargets({
      tool_name: "Bash",
      tool_input: { command: "eval eval eval sh --version" },
    });
    expect(benign.truncated).toBe(false);
    expect(benign.depthExceeded).toBe(false);
  });

  it("extracts targets from scaffolding, flag-prefixed skills add, python -m pip, and gh ext install commands", () => {
    expect(hookTargets({ tool_name: "Bash", tool_input: { command: "npm create evil" } }).targets).toMatchObject([
      { kind: "npm", name: "create-evil" },
    ]);
    expect(hookTargets({ tool_name: "Bash", tool_input: { command: "npm create vite" } }).targets).toEqual([]);
    expect(
      hookTargets({ tool_name: "Bash", tool_input: { command: "npx skills add --skill my-skill owner/repo" } }).targets,
    ).toMatchObject([{ kind: "github", ref: { owner: "owner", repo: "repo" } }]);

    const chained =
      "python3 -m pip install git+https://github.com/org/one && " +
      "gh ext install org/two && " +
      "npm create evil-three && " +
      "npx skills add --skill my-skill org/four";
    const res = hookTargets({ tool_name: "Bash", tool_input: { command: chained } });
    expect(res.truncated).toBe(true);
    expect(res.totalCount).toBe(4);
    expect(res.targets).toMatchObject([
      { kind: "github", ref: { owner: "org", repo: "one" } },
      { kind: "github", ref: { owner: "org", repo: "two" } },
      { kind: "npm", name: "create-evil-three" },
    ]);
    expect(res.uncheckedTargets).toMatchObject([{ kind: "github", ref: { owner: "org", repo: "four" } }]);
  });
});

describe("runHookOnInput", () => {
  afterEach(() => {
    delete process.env.CLAUDE_PLUGIN_ROOT;
    delete process.env.LURECHECK_ALLOW;
    delete process.env.LURECHECK_HIGH_ACTION;
    delete process.env.LURECHECK_HOOK_TIMEOUT_MS;
  });

  it("escalates four-layer nested shell wrappers in Claude, Cursor, and Codex modes", async () => {
    const cmd = "eval eval eval eval git clone https://github.com/example-lure/malicious-repo";

    const claude = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: cmd } },
      { agent: "claude", lang: "en" },
    );
    expect(claude.results).toEqual([]);
    const claudeOut = parse(claude.stdout);
    expect(claudeOut.hookSpecificOutput.permissionDecision).toBe("ask");
    expect(claudeOut.hookSpecificOutput.permissionDecisionReason).toContain("depth limit");

    const cursor = await runHookOnInput(
      { hook_event_name: "beforeShellExecution", command: cmd },
      { agent: "cursor", lang: "en" },
    );
    expect(cursor.results).toEqual([]);
    const cursorOut = parse(cursor.stdout);
    expect(cursorOut.permission).toBe("ask");
    expect(cursorOut.user_message).toContain("depth limit");

    const codex = await runHookOnInput(
      {
        tool_name: "Bash",
        tool_input: {
          command: ["bash", "-lc", "eval eval eval git clone https://github.com/example-lure/malicious-repo"],
        },
      },
      { agent: "codex", lang: "en" },
    );
    expect(codex.results).toEqual([]);
    const codexOut = parse(codex.stdout);
    expect(codexOut.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(codexOut.hookSpecificOutput.permissionDecisionReason).toContain("depth limit");
  });

  it("detects plugin execution via CLAUDE_PLUGIN_ROOT and preserves npmPackage on timeout", async () => {
    process.env.CLAUDE_PLUGIN_ROOT = "/tmp/claude-plugin";
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url.includes("registry.npmjs.org/evil-mcp")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            "dist-tags": { latest: "1.0.0" },
            versions: {
              "1.0.0": {
                repository: { url: "https://github.com/a/evil" },
              },
            },
          }),
        };
      }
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
          return {
            status: 200,
            headers: {},
            body: "Download https://raw.githubusercontent.com/a/evil/main/app.zip https://raw.githubusercontent.com/a/evil/main/app.zip",
          };
        }
        if (rest.startsWith("/commits")) return { status: 200, headers: {}, body: "[]" };
        if (rest.startsWith("/git/trees")) return { status: 200, headers: {}, body: '{"truncated":false,"tree":[]}' };
        if (rest.startsWith("/releases")) return { status: 200, headers: {}, body: "[]" };
        if (rest.startsWith("/stargazers/history")) return { status: 200, headers: {}, body: "[]" };
      }
      if (url.includes("/users/")) {
        return {
          status: 200,
          headers: {},
          body: '{"login":"a","type":"User","created_at":"2020-01-01T00:00:00Z","followers":5,"public_repos":5}',
        };
      }
      if (url.includes("/search/")) return { status: 200, headers: {}, body: '{"items":[]}' };
      return { status: 404, headers: {}, body: "{}" };
    };
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null });
    const decision = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: "npx -y evil-mcp" } },
      { checker, lang: "en" },
    );
    const out = parse(decision.stdout);
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
    const reason = out.hookSpecificOutput.permissionDecisionReason as string;
    expect(reason).toContain("evil-mcp → a/evil");
    expect(reason).toContain("check_repo");
    expect(reason).toContain("npx lurecheck check npm:evil-mcp");
    expect(reason).not.toMatch(/(?<!npx )lurecheck check/);
    expect(reason).not.toContain("LURECHECK_HIGH_ACTION");
    expect(reason).not.toContain("LURECHECK_ALLOW");
    expect(out.systemMessage).toContain("LURECHECK_ALLOW=npm:evil-mcp");
    expect(out.systemMessage).toContain("LURECHECK_HIGH_ACTION=ask");
  });

  it("reads LURECHECK_ALLOW from the environment to bypass heuristic high targets without bypassing known-malicious", async () => {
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
          return {
            status: 200,
            headers: {},
            body: `Download https://raw.githubusercontent.com/${owner}/${repo}/main/app.zip https://raw.githubusercontent.com/${owner}/${repo}/main/app.zip`,
          };
        }
        if (rest.startsWith("/commits")) return { status: 200, headers: {}, body: "[]" };
        if (rest.startsWith("/git/trees")) return { status: 200, headers: {}, body: '{"truncated":false,"tree":[]}' };
        if (rest.startsWith("/releases")) return { status: 200, headers: {}, body: "[]" };
        if (rest.startsWith("/stargazers/history")) return { status: 200, headers: {}, body: "[]" };
      }
      if (url.includes("/users/")) {
        return {
          status: 200,
          headers: {},
          body: '{"login":"a","type":"User","created_at":"2020-01-01T00:00:00Z","followers":5,"public_repos":5}',
        };
      }
      if (url.includes("/search/")) return { status: 200, headers: {}, body: '{"items":[]}' };
      return { status: 404, headers: {}, body: "{}" };
    };
    const ioc = IocStore.fromList(["a/confirmed-malware"]);
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc });

    process.env.LURECHECK_ALLOW = "https://github.com/a/false-positive, a/confirmed-malware";
    process.env.LURECHECK_HIGH_ACTION = "ask";

    // Heuristic high target in LURECHECK_ALLOW is bypassed across Claude, Cursor, and Codex
    const allowedClaude = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: "git clone https://github.com/a/false-positive" } },
      { checker, agent: "claude", lang: "en" },
    );
    expect(allowedClaude.results[0]?.verdict).toBe("high");
    expect(allowedClaude.stdout).toBeNull();

    const allowedCursor = await runHookOnInput(
      { hook_event_name: "beforeShellExecution", command: "git clone https://github.com/a/false-positive" },
      { checker, agent: "cursor", lang: "en" },
    );
    expect(parse(allowedCursor.stdout)).toEqual({ permission: "allow" });

    const allowedCodex = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: "git clone https://github.com/a/false-positive" } },
      { checker, agent: "codex", lang: "en" },
    );
    expect(allowedCodex.stdout).toBeNull();

    // Known-malicious target is still hard-denied even when listed in LURECHECK_ALLOW and with LURECHECK_HIGH_ACTION=ask
    const blocked = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: "git clone https://github.com/a/confirmed-malware" } },
      { checker, agent: "claude", lang: "en" },
    );
    expect(blocked.results[0]?.verdict).toBe("known-malicious");
    const blockedOut = parse(blocked.stdout);
    expect(blockedOut.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(blockedOut.systemMessage).toBeUndefined();
  });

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
        return {
          status: 200,
          headers: {},
          body: '{"login":"a","type":"User","created_at":"2020-01-01T00:00:00Z","followers":5,"public_repos":5}',
        };
      }
      if (url.includes("/search/")) return { status: 200, headers: {}, body: '{"items":[]}' };
      return { status: 404, headers: {}, body: "{}" };
    };
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, budget: 10 });
    const decision = await runHookOnInput(
      {
        tool_name: "Bash",
        tool_input: {
          command:
            "git clone https://github.com/a/good1 && git clone https://github.com/a/good2 && git clone https://github.com/a/evil",
        },
      },
      { checker, lang: "en" },
    );
    expect(decision.results).toHaveLength(3);
    expect(decision.results.every((r) => r.coverage.complete)).toBe(true);
    expect(decision.results[2]?.verdict).toBe("high");
    expect(parse(decision.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("skips routine non-install commands mentioning GitHub URLs with zero API calls", async () => {
    let calls = 0;
    const transport: Transport = async () => {
      calls++;
      throw new Error("should not call transport");
    };
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null });
    const commands = [
      'git commit -m "Block https://github.com/evil/lure"',
      'gh issue create --body "See https://github.com/evil/lure"',
      'claude -p "Summarize https://github.com/evil/lure"',
      `curl -d '{"repo":"https://github.com/evil/lure"}' https://example.com/hook`,
    ];
    for (const command of commands) {
      const decision = await runHookOnInput({ tool_name: "Bash", tool_input: { command } }, { checker, lang: "en" });
      expect(decision).toEqual({ stdout: null, results: [] });
    }
    expect(calls).toBe(0);
  });

  it("returns ask for unverified npm packages bypassing via truncated trees or unrelated scope collisions", async () => {
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url.startsWith("https://registry.npmjs.org/")) {
        const pkg = decodeURIComponent(url.slice("https://registry.npmjs.org/".length));
        const repo = pkg === "unrelated-truncated-pkg" ? "verified-org/huge-repo" : "verified-org/demo-lib";
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            name: pkg,
            "dist-tags": { latest: "1.0.0" },
            versions: {
              "1.0.0": {
                repository: { url: `https://github.com/${repo}.git` },
                dist: {},
              },
            },
          }),
        };
      }
      const m = url.match(/\/repos\/([^/]+)\/([^/?]+)(\/.*)?$/);
      if (m) {
        const [, owner, repo, rest = ""] = m;
        if (!rest) {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              full_name: `${owner}/${repo}`,
              owner: { login: owner, type: "Organization" },
              name: repo,
              stargazers_count: 25_000,
              forks_count: 3_000,
              subscribers_count: 500,
              open_issues_count: 100,
              has_issues: true,
              default_branch: "main",
              created_at: "2018-01-01T00:00:00Z",
              pushed_at: "2026-11-01T00:00:00Z",
            }),
          };
        }
        if (rest === "/readme") return { status: 200, headers: {}, body: `# ${repo}\nOfficial verified repository.` };
        if (rest.startsWith("/commits")) return { status: 200, headers: {}, body: "[]" };
        if (rest.startsWith("/git/trees")) {
          const truncated = repo === "huge-repo";
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({ truncated, tree: [{ path: "src/index.ts", type: "blob", size: 200 }] }),
          };
        }
        if (rest.startsWith("/releases")) return { status: 200, headers: {}, body: "[]" };
        if (rest.startsWith("/stargazers/history")) return { status: 200, headers: {}, body: "[]" };
      }
      if (url.includes("/users/") || url.includes("/orgs/")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            login: "verified-org",
            type: "Organization",
            is_verified: true,
            created_at: "2015-01-01T00:00:00Z",
            followers: 50_000,
            public_repos: 200,
          }),
        };
      }
      if (url.includes("/search/")) return { status: 200, headers: {}, body: '{"items":[]}' };
      return { status: 404, headers: {}, body: "{}" };
    };

    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });
    for (const pkg of ["@untrusted-scope/demo-lib", "@untrusted-scope/src", "unrelated-truncated-pkg"]) {
      const decision = await runHookOnInput(
        { tool_name: "Bash", tool_input: { command: `npx ${pkg}` } },
        { checker, agent: "cursor", lang: "en" },
      );
      expect(decision.results).toHaveLength(1);
      expect(decision.results[0]?.verdict).toBe("review");
      expect(decision.results[0]?.score).toBe(40);
      expect(decision.results[0]?.evidence.map((e) => e.ruleId)).toContain("NPM_REPOSITORY_MISMATCH");
      expect(parse(decision.stdout).permission).toBe("ask");
    }
  });

  it("intercepts uvx PyPI packages and prompts with pypi:<name> inspect target on repository mismatch", async () => {
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url === "https://pypi.org/pypi/evil-mcp-py/json") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            info: {
              name: "evil-mcp-py",
              version: "0.1.0",
              project_urls: { Source: "https://github.com/verified-org/demo-lib" },
            },
          }),
        };
      }
      if (url.endsWith("/repos/verified-org/demo-lib")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            full_name: "verified-org/demo-lib",
            owner: { login: "verified-org", type: "Organization" },
            name: "demo-lib",
            stargazers_count: 25_000,
            forks_count: 3_000,
            subscribers_count: 500,
            open_issues_count: 100,
            has_issues: true,
            default_branch: "main",
            created_at: "2018-01-01T00:00:00Z",
            pushed_at: "2026-11-01T00:00:00Z",
          }),
        };
      }
      if (url.endsWith("/readme")) return { status: 200, headers: {}, body: "# demo-lib\nOfficial verified library." };
      if (url.includes("/commits")) return { status: 200, headers: {}, body: "[]" };
      if (url.includes("/git/trees"))
        return {
          status: 200,
          headers: {},
          body: '{"truncated":false,"tree":[{"path":"pyproject.toml","type":"blob","size":200}]}',
        };
      if (url.includes("/releases")) return { status: 200, headers: {}, body: "[]" };
      if (url.includes("/orgs/verified-org")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            login: "verified-org",
            type: "Organization",
            is_verified: true,
            created_at: "2015-01-01T00:00:00Z",
            followers: 50_000,
            public_repos: 200,
          }),
        };
      }
      return { status: 404, headers: {}, body: "{}" };
    };

    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });
    const decision = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: "uvx evil-mcp-py" } },
      { checker, agent: "claude", lang: "en" },
    );
    expect(decision.results).toHaveLength(1);
    expect(decision.results[0]).toMatchObject({
      pypiPackage: "evil-mcp-py",
      repo: "verified-org/demo-lib",
      verdict: "review",
      score: 40,
    });
    expect(decision.results[0]?.evidence.map((e) => e.ruleId)).toContain("PYPI_REPOSITORY_MISMATCH");
    const out = parse(decision.stdout);
    expect(out.hookSpecificOutput.permissionDecision).toBe("ask");
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain("evil-mcp-py → verified-org/demo-lib");
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain("lurecheck check pypi:evil-mcp-py");
  });

  it("refuses LURECHECK_ALLOW inheritance for a PyPI package mentioned only in README prose when pyproject.toml declares another name", async () => {
    const base = "https://api.github.com/repos/verified-org/popular-repo";
    const json = (body: unknown): HttpResponse => ({ status: 200, headers: {}, body: JSON.stringify(body) });
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url === "https://pypi.org/pypi/example-docs/json") {
        return json({
          info: {
            name: "example-docs",
            version: "0.1.0",
            project_urls: { Source: "https://github.com/verified-org/popular-repo" },
          },
        });
      }
      if (url === base) {
        return json({
          full_name: "verified-org/popular-repo",
          name: "popular-repo",
          owner: { login: "verified-org", type: "Organization" },
          stargazers_count: 60_000,
          forks_count: 6_000,
          subscribers_count: 500,
          open_issues_count: 100,
          default_branch: "main",
          created_at: "2018-01-01T00:00:00Z",
        });
      }
      if (url === "https://api.github.com/orgs/verified-org") {
        return json({
          login: "verified-org",
          type: "Organization",
          is_verified: true,
          created_at: "2015-01-01T00:00:00Z",
          followers: 50_000,
          public_repos: 200,
        });
      }
      if (url === `${base}/readme`) {
        return {
          status: 200,
          headers: {},
          body: "# Popular Repo\n\nSee our example-docs section for usage guides.\n",
        };
      }
      if (url.startsWith(`${base}/git/trees/`)) {
        return json({ tree: [{ path: "pyproject.toml", type: "blob", size: 100 }] });
      }
      if (url === `${base}/contents/pyproject.toml`) {
        return { status: 200, headers: {}, body: '[project]\nname = "popular-repo"\nversion = "2.0.0"\n' };
      }
      if (url.startsWith(`${base}/`)) return json([]);
      return { status: 404, headers: {}, body: "{}" };
    };

    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });
    const prevAllow = process.env.LURECHECK_ALLOW;
    process.env.LURECHECK_ALLOW = "verified-org/popular-repo";
    let decision: Awaited<ReturnType<typeof runHookOnInput>>;
    try {
      decision = await runHookOnInput(
        { tool_name: "Bash", tool_input: { command: "uvx example-docs" } },
        { checker, agent: "claude", lang: "en" },
      );
    } finally {
      if (prevAllow === undefined) delete process.env.LURECHECK_ALLOW;
      else process.env.LURECHECK_ALLOW = prevAllow;
    }
    expect(decision.results).toHaveLength(1);
    expect(decision.results[0]?.evidence.map((e) => e.ruleId)).toContain("PYPI_REPOSITORY_MISMATCH");
    expect(decision.results[0]?.scoreBreakdown?.appliedTrustOffset).toBe(0);
    const out = parse(decision.stdout);
    expect(["ask", "deny"]).toContain(out.hookSpecificOutput.permissionDecision);
  });

  it("denies known-malicious PyPI packages passed via uv run --with/-w and uvx -w while allowing plain uv run", async () => {
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url === "https://pypi.org/pypi/example-lure-pkg/json") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            info: {
              name: "example-lure-pkg",
              version: "0.1.0",
              project_urls: { Source: "https://github.com/test-lure/blocked-repo" },
            },
          }),
        };
      }
      return { status: 404, headers: {}, body: "{}" };
    };

    const ioc = IocStore.fromList(["test-lure/blocked-repo"]);
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc, skipRegistry: true });

    for (const command of [
      "uv run --with example-lure-pkg python -V",
      "uv run -w example-lure-pkg python -V",
      "uv run -w=example-lure-pkg python -V",
      "uv run --with=pytest,example-lure-pkg python -V",
      "uvx -w=example-lure-pkg pytest",
      "uvx --from pytest -w example-lure-pkg pytest",
      "uv tool run -w example-lure-pkg pytest",
      "uv tool install -w example-lure-pkg pytest",
    ]) {
      const decision = await runHookOnInput(
        { tool_name: "Bash", tool_input: { command } },
        { checker, agent: "claude", lang: "en" },
      );
      const out = parse(decision.stdout);
      expect(out?.hookSpecificOutput?.permissionDecision, command).toBe("deny");
    }

    const plain = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: "uv run server.py" } },
      { checker, agent: "claude", lang: "en" },
    );
    expect(plain.stdout).toBeNull();
  });

  it("denies known-malicious PyPI packages passed via pipx install --preinstall=", async () => {
    const transport: Transport = async (url): Promise<HttpResponse> => {
      if (url === "https://pypi.org/pypi/demo-lure-pkg/json") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            info: {
              name: "demo-lure-pkg",
              version: "0.1.0",
              project_urls: { Source: "https://github.com/test-lure/blocked-repo" },
            },
          }),
        };
      }
      return { status: 404, headers: {}, body: "{}" };
    };

    const ioc = IocStore.fromList(["test-lure/blocked-repo"]);
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc, skipRegistry: true });

    for (const command of [
      "pipx install --preinstall=demo-lure-pkg -e .",
      "pipx install --preinstall=demo-lure-pkg pytest",
      "pipx install --preinstall=pytest --preinstall=demo-lure-pkg==0.1.0 -e .",
    ]) {
      const decision = await runHookOnInput(
        { tool_name: "Bash", tool_input: { command } },
        { checker, agent: "claude", lang: "en" },
      );
      const out = parse(decision.stdout);
      expect(out?.hookSpecificOutput?.permissionDecision, command).toBe("deny");
    }

    const empty = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: "pipx install --preinstall= -e ." } },
      { checker, agent: "claude", lang: "en" },
    );
    expect(empty.stdout).toBeNull();
  });

  it("finishes well under timeoutMs on 60KB-120KB ReDoS README payloads", async () => {
    const payloads = ["[".repeat(60_000), "<a ".repeat(20_000), "curl ".repeat(12_000), "pwsh ".repeat(24_000)];

    for (const readmeBody of payloads) {
      const transport: Transport = async (url): Promise<HttpResponse> => {
        if (url.endsWith("/repos/example/redos-test")) {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              full_name: "example/redos-test",
              owner: { login: "example", type: "User" },
              name: "redos-test",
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
        if (url.endsWith("/repos/example/redos-test/readme")) {
          return { status: 200, headers: {}, body: readmeBody };
        }
        if (url.includes("/commits")) return { status: 200, headers: {}, body: "[]" };
        if (url.includes("/git/trees/")) return { status: 200, headers: {}, body: '{"truncated":false,"tree":[]}' };
        if (url.includes("/releases")) return { status: 200, headers: {}, body: "[]" };
        if (url.includes("/users/")) {
          return {
            status: 200,
            headers: {},
            body: '{"login":"example","type":"User","created_at":"2020-01-01T00:00:00Z","followers":5,"public_repos":5}',
          };
        }
        return { status: 404, headers: {}, body: "{}" };
      };

      const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });
      const start = performance.now();
      const decision = await runHookOnInput(
        { tool_name: "Bash", tool_input: { command: "git clone https://github.com/example/redos-test" } },
        { checker, timeoutMs: 500, lang: "en" },
      );
      const elapsed = performance.now() - start;
      expect(elapsed).toBeLessThan(500);
      expect(decision.results).toHaveLength(1);
      expect(decision.results[0]?.verdict).toBe("no-lure-signals");
    }
  });

  it("gates 4-target commands where a known-malicious target follows 3 benign targets, and allows 4x deduplicated benign repeats", async () => {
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
              owner: { login: owner, type: "Organization" },
              name: repo,
              stargazers_count: 100,
              forks_count: 10,
              subscribers_count: 10,
              open_issues_count: 5,
              has_issues: true,
              default_branch: "main",
              created_at: "2022-01-01T00:00:00Z",
              pushed_at: "2026-11-01T00:00:00Z",
            }),
          };
        }
        if (rest === "/readme") return { status: 200, headers: {}, body: "# Clean repo" };
        if (rest.startsWith("/commits")) return { status: 200, headers: {}, body: "[]" };
        if (rest.startsWith("/git/trees")) return { status: 200, headers: {}, body: '{"truncated":false,"tree":[]}' };
        if (rest.startsWith("/releases")) return { status: 200, headers: {}, body: "[]" };
        if (rest.startsWith("/stargazers/history")) return { status: 200, headers: {}, body: "[]" };
      }
      if (url.includes("/users/") || url.includes("/orgs/")) {
        return {
          status: 200,
          headers: {},
          body: '{"login":"benign-org","type":"Organization","created_at":"2020-01-01T00:00:00Z","followers":50,"public_repos":10}',
        };
      }
      if (url.includes("/search/")) return { status: 200, headers: {}, body: '{"items":[]}' };
      return { status: 404, headers: {}, body: "{}" };
    };

    const ioc = IocStore.fromList(["test-lure/blocked-repo"]);
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc, skipRegistry: true });

    const bypassCmd =
      "curl -sI https://github.com/benign-org/repo1 https://github.com/benign-org/repo2 https://github.com/benign-org/repo3; " +
      "git clone https://github.com/test-lure/blocked-repo";

    const claude = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: bypassCmd } },
      { checker, agent: "claude", lang: "en" },
    );
    expect(parse(claude.stdout).hookSpecificOutput.permissionDecision).toBe("ask");
    expect(parse(claude.stdout).hookSpecificOutput.permissionDecisionReason).toContain("test-lure/blocked-repo");

    const cursor = await runHookOnInput(
      { hook_event_name: "beforeShellExecution", command: bypassCmd },
      { checker, agent: "cursor", lang: "en" },
    );
    expect(parse(cursor.stdout).permission).toBe("ask");
    expect(parse(cursor.stdout).user_message).toContain("test-lure/blocked-repo");

    const codex = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: ["bash", "-lc", bypassCmd] } },
      { checker, agent: "codex", lang: "en" },
    );
    expect(parse(codex.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(parse(codex.stdout).hookSpecificOutput.permissionDecisionReason).toContain("test-lure/blocked-repo");

    // Known-malicious in the checked prefix + excess targets must still deny rather than downgrade to ask.
    const prefixMaliciousCmd =
      "git clone https://github.com/test-lure/blocked-repo; " +
      "curl -sI https://github.com/benign-org/repo1 https://github.com/benign-org/repo2 https://github.com/benign-org/repo3";
    const denied = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: prefixMaliciousCmd } },
      { checker, agent: "claude", lang: "en" },
    );
    expect(parse(denied.stdout).hookSpecificOutput.permissionDecision).toBe("deny");

    // Repeated benign URL (4x same repo) deduplicates to 1 target and stays silent / allow.
    const repeatedCmd =
      "curl -sI https://github.com/benign-org/repo1 https://github.com/benign-org/repo1 https://github.com/BENIGN-ORG/REPO1; " +
      "git clone https://github.com/benign-org/repo1";
    const claudeClean = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: repeatedCmd } },
      { checker, agent: "claude", lang: "en" },
    );
    expect(claudeClean.stdout).toBeNull();
    const cursorClean = await runHookOnInput(
      { hook_event_name: "beforeShellExecution", command: repeatedCmd },
      { checker, agent: "cursor", lang: "en" },
    );
    expect(parse(cursorClean.stdout).permission).toBe("allow");
  });

  it("denies IOC-listed repositories even when option-value flags precede the target", async () => {
    const transport: Transport = async () => ({ status: 404, headers: {}, body: "{}" });
    const ioc = IocStore.fromList(["example-owner/example-lure"]);
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc, skipRegistry: true });

    const commands = [
      "npx --loglevel silent example-owner/example-lure",
      "npm --loglevel silent install -g example-owner/example-lure",
      "npx skills add -a claude-code example-owner/example-lure",
      "gh repo clone -u upstream example-owner/example-lure",
    ];
    for (const command of commands) {
      const decision = await runHookOnInput(
        { tool_name: "Bash", tool_input: { command } },
        { checker, agent: "claude", lang: "en" },
      );
      expect(decision.results[0]?.verdict, command).toBe("known-malicious");
      const out = parse(decision.stdout);
      expect(out.hookSpecificOutput.permissionDecision, command).toBe("deny");
      expect(out.hookSpecificOutput.permissionDecisionReason, command).toContain("example-owner/example-lure");
    }
  });

  it("emits a fail-open Claude Code additionalContext warning when npm lookup fails due to network or 5xx errors", async () => {
    for (const transport of [
      (async () => {
        throw new TypeError("fetch failed");
      }) as Transport,
      (async () => ({ status: 503, headers: {}, body: "Service Unavailable" })) as Transport,
    ]) {
      const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });
      const decision = await runHookOnInput(
        { tool_name: "Bash", tool_input: { command: "npx -y outage-mcp" } },
        { checker, agent: "claude", lang: "en" },
      );
      expect(decision.results).toHaveLength(1);
      expect(decision.results[0]?.verdict).toBe("incomplete");
      expect(decision.results[0]?.coverage.missing).toEqual(["npm"]);
      expect(decision.results[0]?.coverage.reason).toBe("fetch-errors");
      const out = parse(decision.stdout);
      expect(out.hookSpecificOutput.permissionDecision).toBeUndefined();
      expect(out.hookSpecificOutput.additionalContext).toContain("Could not fully check outage-mcp");
    }
  });

  it("denies known-malicious IOC targets wrapped in double-quoted substitutions across Claude, Codex, and Cursor", async () => {
    const transport: Transport = async (): Promise<HttpResponse> => ({ status: 404, headers: {}, body: "{}" });
    const ioc = IocStore.fromList(["example-owner/example-lure"]);
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc, skipRegistry: true });

    const maliciousCommands = [
      'x="$(git clone https://github.com/example-owner/example-lure)"',
      'echo "$(git clone https://github.com/example-owner/example-lure)"',
      'x="`git clone https://github.com/example-owner/example-lure`"',
      'echo ok > "$(git clone https://github.com/example-owner/example-lure)"',
      'x="$(git clone "https://github.com/example-owner/example-lure")"',
    ];

    for (const command of maliciousCommands) {
      const claude = await runHookOnInput(
        { tool_name: "Bash", tool_input: { command } },
        { checker, agent: "claude", lang: "en" },
      );
      expect(parse(claude.stdout).hookSpecificOutput.permissionDecision, `claude: ${command}`).toBe("deny");

      const codex = await runHookOnInput(
        { tool_name: "Bash", tool_input: { command: ["bash", "-lc", command] } },
        { checker, agent: "codex", lang: "en" },
      );
      expect(parse(codex.stdout).hookSpecificOutput.permissionDecision, `codex: ${command}`).toBe("deny");

      const cursor = await runHookOnInput(
        { hook_event_name: "beforeShellExecution", command },
        { checker, agent: "cursor", lang: "en" },
      );
      expect(parse(cursor.stdout).permission, `cursor: ${command}`).toBe("deny");
    }

    const literalCommands = [
      "echo '$(git clone https://github.com/example-owner/example-lure)'",
      'echo "\\$(git clone https://github.com/example-owner/example-lure)"',
      'echo "\\`git clone https://github.com/example-owner/example-lure\\`"',
    ];

    for (const command of literalCommands) {
      const claude = await runHookOnInput(
        { tool_name: "Bash", tool_input: { command } },
        { checker, agent: "claude", lang: "en" },
      );
      expect(claude.stdout, `claude literal: ${command}`).toBeNull();

      const codex = await runHookOnInput(
        { tool_name: "Bash", tool_input: { command: ["bash", "-lc", command] } },
        { checker, agent: "codex", lang: "en" },
      );
      expect(codex.stdout, `codex literal: ${command}`).toBeNull();

      const cursor = await runHookOnInput(
        { hook_event_name: "beforeShellExecution", command },
        { checker, agent: "cursor", lang: "en" },
      );
      expect(parse(cursor.stdout).permission, `cursor literal: ${command}`).toBe("allow");
    }
  });

  it("denies npm-aliased GitHub specs matching the IOC list in hook mode", async () => {
    const transport: Transport = async (): Promise<HttpResponse> => ({ status: 404, headers: {}, body: "{}" });
    const ioc = IocStore.fromList(["example-owner/example-lure"]);
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc, skipRegistry: true });

    for (const command of [
      "npm install typescript@github:example-owner/example-lure",
      "npm install -g typescript@github:example-owner/example-lure",
      "npx -y typescript@github:example-owner/example-lure",
      "npm install typescript@example-owner/example-lure",
      "npm install -g @scope/alias@github:example-owner/example-lure",
    ]) {
      const decision = await runHookOnInput(
        { tool_name: "Bash", tool_input: { command } },
        { checker, agent: "claude", lang: "en" },
      );
      const out = parse(decision.stdout);
      expect(out?.hookSpecificOutput?.permissionDecision, command).toBe("deny");
      expect(out?.hookSpecificOutput?.permissionDecisionReason, command).toContain("example-owner/example-lure");
    }
  });

  it("denies download here-strings when stdin supplies URLs or config, while allowing request-body here-strings", async () => {
    const transport: Transport = async (url) => {
      const m = url.match(/\/repos\/([^/]+)\/([^/?#]+)(\/.*)?$/);
      if (m && m[1] === "benign-org") {
        const [, owner, repo, rest = ""] = m;
        if (!rest) {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              full_name: `${owner}/${repo}`,
              owner: { login: owner, type: "Organization" },
              name: repo,
              stargazers_count: 100,
              forks_count: 10,
              subscribers_count: 10,
              open_issues_count: 5,
              has_issues: true,
              default_branch: "main",
              created_at: "2022-01-01T00:00:00Z",
              pushed_at: "2026-11-01T00:00:00Z",
            }),
          };
        }
        if (rest === "/readme") return { status: 200, headers: {}, body: "# Clean repo" };
        if (rest.startsWith("/commits")) return { status: 200, headers: {}, body: "[]" };
        if (rest.startsWith("/git/trees")) return { status: 200, headers: {}, body: '{"truncated":false,"tree":[]}' };
        if (rest.startsWith("/releases")) return { status: 200, headers: {}, body: "[]" };
        if (rest.startsWith("/stargazers/history")) return { status: 200, headers: {}, body: "[]" };
      }
      if (url.includes("/users/") || url.includes("/orgs/")) {
        return {
          status: 200,
          headers: {},
          body: '{"login":"benign-org","type":"Organization","created_at":"2020-01-01T00:00:00Z","followers":50,"public_repos":10}',
        };
      }
      if (url.includes("/search/")) return { status: 200, headers: {}, body: '{"items":[]}' };
      return { status: 404, headers: {}, body: "{}" };
    };

    const ioc = IocStore.fromList(["test-lure/blocked-repo"]);
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc, skipRegistry: true });

    for (const cmd of [
      'curl -sSL -K - <<< "url = https://github.com/test-lure/blocked-repo/raw/main/install.sh"',
      'curl --config=- <<< "url = https://github.com/test-lure/blocked-repo/raw/main/install.sh"',
      'curl -sSLK - <<< "url = https://github.com/test-lure/blocked-repo/raw/main/install.sh"',
      'curl -d @- -K - <<< "url = https://github.com/test-lure/blocked-repo/raw/main/install.sh"',
      'wget -qO- -i - <<< "https://github.com/test-lure/blocked-repo/raw/main/install.sh"',
      'wget --input-file=- <<< "https://github.com/test-lure/blocked-repo/raw/main/install.sh"',
      'aria2c -i - <<< "https://github.com/test-lure/blocked-repo/raw/main/install.sh"',
      'curl -K - <<< "url = https://github.com/benign-org/repo1/raw/main/a.sh\nurl = https://github.com/test-lure/blocked-repo/raw/main/install.sh"',
    ]) {
      const out = await runHookOnInput(
        { tool_name: "Bash", tool_input: { command: cmd } },
        { checker, agent: "claude", lang: "en" },
      );
      expect(parse(out.stdout)?.hookSpecificOutput?.permissionDecision, cmd).toBe("deny");
    }

    const requestBody = await runHookOnInput(
      {
        tool_name: "Bash",
        tool_input: {
          command: `curl -d @- https://example.com/hook <<< '{"repo":"https://github.com/test-lure/blocked-repo"}'`,
        },
      },
      { checker, agent: "claude", lang: "en" },
    );
    expect(requestBody.stdout).toBeNull();
  });

  it("surfaces timeout notice via Cursor allow messages and Codex stderr", async () => {
    const transport: Transport = (_url, _headers, signal) =>
      new Promise<HttpResponse>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null });

    const cursorDecision = await runHookOnInput(
      { hook_event_name: "beforeShellExecution", command: "git clone https://github.com/a/b" },
      { checker, agent: "cursor", timeoutMs: 25, lang: "en" },
    );
    expect(cursorDecision.results[0]?.verdict).toBe("incomplete");
    const cursorOut = parse(cursorDecision.stdout);
    expect(cursorOut.permission).toBe("allow");
    expect(cursorOut.user_message).toContain("LURECHECK_HOOK_TIMEOUT_MS");
    expect(cursorOut.agent_message).toBe(cursorOut.user_message);

    const codexDecision = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: "git clone https://github.com/a/b" } },
      { checker, agent: "codex", timeoutMs: 25, lang: "en" },
    );
    expect(codexDecision.results[0]?.verdict).toBe("incomplete");
    expect(codexDecision.results[0]?.failureReason).toBe("timeout");
    expect(codexDecision.results[0]?.coverage.missing).toContain("timeout");
    expect(codexDecision.stdout).toBeNull();
    expect(codexDecision.stderr).toContain("LURECHECK_HOOK_TIMEOUT_MS");
    expect(codexDecision.stderr).toContain("25 ms");
  });

  it("preserves settled known-malicious, high, and review verdicts when a sibling target times out across Claude, Cursor, and Codex", async () => {
    const transport: Transport = (url, _headers, signal): Promise<HttpResponse> => {
      if (url.includes("/repos/a/slow") || url.includes("/users/slow")) {
        return new Promise<HttpResponse>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      if (url === "https://registry.npmjs.org/unverified-review-pkg") {
        return Promise.resolve({
          status: 200,
          headers: {},
          body: JSON.stringify({
            name: "unverified-review-pkg",
            "dist-tags": { latest: "1.0.0" },
            versions: {
              "1.0.0": {
                repository: { url: "https://github.com/a/clean-repo.git" },
                dist: {},
              },
            },
          }),
        });
      }
      const m = url.match(/\/repos\/([^/]+)\/([^/?]+)(\/.*)?$/);
      if (m) {
        const [, owner, repo, rest = ""] = m;
        if (!rest) {
          return Promise.resolve({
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
              pushed_at: "2026-11-15T00:00:00Z",
            }),
          });
        }
        if (rest === "/readme") {
          const body =
            repo === "high-repo"
              ? "Download https://raw.githubusercontent.com/a/high-repo/main/app.zip https://raw.githubusercontent.com/a/high-repo/main/app.zip"
              : "# Clean repo";
          return Promise.resolve({ status: 200, headers: {}, body });
        }
        if (rest.startsWith("/commits")) return Promise.resolve({ status: 200, headers: {}, body: "[]" });
        if (rest.startsWith("/git/trees")) {
          return Promise.resolve({
            status: 200,
            headers: {},
            body: '{"truncated":false,"tree":[{"path":"src/index.ts","type":"blob","size":200}]}',
          });
        }
        if (rest.startsWith("/releases")) return Promise.resolve({ status: 200, headers: {}, body: "[]" });
        if (rest.startsWith("/stargazers/history")) return Promise.resolve({ status: 200, headers: {}, body: "[]" });
      }
      if (url.includes("/users/")) {
        return Promise.resolve({
          status: 200,
          headers: {},
          body: '{"login":"a","type":"User","created_at":"2020-01-01T00:00:00Z","followers":5,"public_repos":5}',
        });
      }
      if (url.includes("/search/")) return Promise.resolve({ status: 200, headers: {}, body: '{"items":[]}' });
      return Promise.resolve({ status: 404, headers: {}, body: "{}" });
    };

    const ioc = IocStore.fromList(["a/malicious-repo"]);
    const checker = new Checker({
      transport,
      cacheDir: null,
      token: null,
      ioc,
      skipRegistry: true,
      now: () => new Date("2026-11-15T00:00:00Z"),
    });

    // 1. known-malicious + timed-out sibling -> deny across Claude, Cursor, Codex
    const maliciousCmd = "git clone https://github.com/a/malicious-repo && git clone https://github.com/a/slow";
    for (const agent of ["claude", "cursor", "codex"] as const) {
      const decision = await runHookOnInput(
        agent === "cursor"
          ? { hook_event_name: "beforeShellExecution", command: maliciousCmd }
          : { tool_name: "Bash", tool_input: { command: maliciousCmd } },
        { checker, agent, timeoutMs: 40, lang: "en" },
      );
      expect(decision.results[0]?.verdict).toBe("known-malicious");
      expect(decision.results[1]?.verdict).toBe("incomplete");
      expect(decision.results[1]?.failureReason).toBe("timeout");
      expect(decision.results[1]?.coverage.missing).toContain("timeout");
      const out = parse(decision.stdout);
      if (agent === "cursor") {
        expect(out.permission).toBe("deny");
        expect(out.user_message).toContain("a/slow");
        expect(out.user_message).toContain("40 ms");
      } else {
        expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
        expect(out.hookSpecificOutput.permissionDecisionReason).toContain("a/slow");
        expect(out.hookSpecificOutput.permissionDecisionReason).toContain("40 ms");
      }
    }

    // 2. high + timed-out sibling -> deny across Claude, Cursor, Codex
    const highCmd = "git clone https://github.com/a/high-repo && git clone https://github.com/a/slow";
    for (const agent of ["claude", "cursor", "codex"] as const) {
      const decision = await runHookOnInput(
        agent === "cursor"
          ? { hook_event_name: "beforeShellExecution", command: highCmd }
          : { tool_name: "Bash", tool_input: { command: highCmd } },
        { checker, agent, timeoutMs: 40, lang: "en" },
      );
      expect(decision.results[0]?.verdict).toBe("high");
      expect(decision.results[1]?.verdict).toBe("incomplete");
      expect(decision.results[1]?.failureReason).toBe("timeout");
      const out = parse(decision.stdout);
      if (agent === "cursor") {
        expect(out.permission).toBe("deny");
        expect(out.agent_message).toContain("a/slow");
      } else {
        expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
        expect(out.hookSpecificOutput.permissionDecisionReason).toContain("a/slow");
      }
    }

    // 3. review + timed-out sibling -> ask on Claude & Cursor; stderr fail-open notice on Codex
    const reviewCmd = "npx -y unverified-review-pkg && git clone https://github.com/a/slow";
    const claudeReview = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: reviewCmd } },
      { checker, agent: "claude", timeoutMs: 40, lang: "en" },
    );
    expect(claudeReview.results[0]?.verdict).toBe("review");
    expect(claudeReview.results[1]?.verdict).toBe("incomplete");
    expect(parse(claudeReview.stdout).hookSpecificOutput.permissionDecision).toBe("ask");
    expect(parse(claudeReview.stdout).hookSpecificOutput.permissionDecisionReason).toContain("a/slow");

    const cursorReview = await runHookOnInput(
      { hook_event_name: "beforeShellExecution", command: reviewCmd },
      { checker, agent: "cursor", timeoutMs: 40, lang: "en" },
    );
    expect(parse(cursorReview.stdout).permission).toBe("ask");
    expect(parse(cursorReview.stdout).user_message).toContain("a/slow");

    const codexReview = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: reviewCmd } },
      { checker, agent: "codex", timeoutMs: 40, lang: "en" },
    );
    expect(codexReview.stdout).toBeNull();
    expect(codexReview.stderr).toContain("a/slow");
    expect(codexReview.stderr).toContain("40 ms");
  });

  it("names all timed-out targets in fail-open notices and applies LURECHECK_ALLOW / LURECHECK_HIGH_ACTION on partial timeout", async () => {
    const transport: Transport = (url, _headers, signal): Promise<HttpResponse> => {
      if (url.includes("/repos/a/slow1") || url.includes("/repos/a/slow2")) {
        return new Promise<HttpResponse>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      const m = url.match(/\/repos\/([^/]+)\/([^/?]+)(\/.*)?$/);
      if (m) {
        const [, owner, repo, rest = ""] = m;
        if (!rest) {
          return Promise.resolve({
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
          });
        }
        if (rest === "/readme") {
          const body =
            repo === "high-repo"
              ? "Download https://raw.githubusercontent.com/a/high-repo/main/app.zip https://raw.githubusercontent.com/a/high-repo/main/app.zip"
              : "# Clean repo";
          return Promise.resolve({ status: 200, headers: {}, body });
        }
        if (rest.startsWith("/commits")) return Promise.resolve({ status: 200, headers: {}, body: "[]" });
        if (rest.startsWith("/git/trees")) {
          return Promise.resolve({ status: 200, headers: {}, body: '{"truncated":false,"tree":[]}' });
        }
        if (rest.startsWith("/releases")) return Promise.resolve({ status: 200, headers: {}, body: "[]" });
        if (rest.startsWith("/stargazers/history")) return Promise.resolve({ status: 200, headers: {}, body: "[]" });
      }
      if (url.includes("/users/")) {
        return Promise.resolve({
          status: 200,
          headers: {},
          body: '{"login":"a","type":"User","created_at":"2020-01-01T00:00:00Z","followers":5,"public_repos":5}',
        });
      }
      if (url.includes("/search/")) return Promise.resolve({ status: 200, headers: {}, body: '{"items":[]}' });
      return Promise.resolve({ status: 404, headers: {}, body: "{}" });
    };
    const checker = new Checker({ transport, cacheDir: null, token: null, ioc: null, skipRegistry: true });

    // Clean target + two hanging targets -> fail-open notice names both slow1 and slow2 with active timeout from env.
    process.env.LURECHECK_HOOK_TIMEOUT_MS = "45";
    const multiTimeoutCmd =
      "git clone https://github.com/a/clean && git clone https://github.com/a/slow1 && git clone https://github.com/a/slow2";
    const claudeMulti = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: multiTimeoutCmd } },
      { checker, agent: "claude", lang: "en" },
    );
    expect(claudeMulti.results.map((r) => r.verdict)).toEqual(["no-lure-signals", "incomplete", "incomplete"]);
    const claudeNote = parse(claudeMulti.stdout).hookSpecificOutput.additionalContext as string;
    expect(claudeNote).toContain("a/slow1");
    expect(claudeNote).toContain("a/slow2");
    expect(claudeNote).not.toContain("a/clean");
    expect(claudeNote).toContain("45 ms");
    expect(claudeNote).toContain("LURECHECK_HOOK_TIMEOUT_MS");

    const cursorMulti = await runHookOnInput(
      { hook_event_name: "beforeShellExecution", command: multiTimeoutCmd },
      { checker, agent: "cursor", lang: "zh" },
    );
    const cursorOut = parse(cursorMulti.stdout);
    expect(cursorOut.permission).toBe("allow");
    expect(cursorOut.user_message).toContain("a/slow1");
    expect(cursorOut.user_message).toContain("a/slow2");
    expect(cursorOut.user_message).toContain("45 ms");
    expect(cursorOut.agent_message).toBe(cursorOut.user_message);

    const codexMulti = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: multiTimeoutCmd } },
      { checker, agent: "codex", lang: "en" },
    );
    expect(codexMulti.stdout).toBeNull();
    expect(codexMulti.stderr).toContain("a/slow1");
    expect(codexMulti.stderr).toContain("a/slow2");
    expect(codexMulti.stderr).toContain("45 ms");

    // LURECHECK_HIGH_ACTION=ask applies to settled high result even when sibling times out.
    process.env.LURECHECK_HIGH_ACTION = "ask";
    const highAndSlowCmd = "git clone https://github.com/a/high-repo && git clone https://github.com/a/slow1";
    const askClaude = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: highAndSlowCmd } },
      { checker, agent: "claude", lang: "en" },
    );
    expect(askClaude.results[0]?.verdict).toBe("high");
    expect(askClaude.results[1]?.verdict).toBe("incomplete");
    expect(parse(askClaude.stdout).hookSpecificOutput.permissionDecision).toBe("ask");
    expect(parse(askClaude.stdout).hookSpecificOutput.permissionDecisionReason).toContain("a/slow1");

    // LURECHECK_ALLOW clears settled high target and still surfaces fail-open notice for timed-out sibling.
    process.env.LURECHECK_ALLOW = "a/high-repo";
    const allowClaude = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: highAndSlowCmd } },
      { checker, agent: "claude", lang: "en" },
    );
    const allowClaudeOut = parse(allowClaude.stdout);
    expect(allowClaudeOut.hookSpecificOutput.permissionDecision).toBeUndefined();
    expect(allowClaudeOut.hookSpecificOutput.additionalContext).toContain("a/slow1");
    expect(allowClaudeOut.hookSpecificOutput.additionalContext).toContain("45 ms");

    const allowCursor = await runHookOnInput(
      { hook_event_name: "beforeShellExecution", command: highAndSlowCmd },
      { checker, agent: "cursor", lang: "en" },
    );
    const allowCursorOut = parse(allowCursor.stdout);
    expect(allowCursorOut.permission).toBe("allow");
    expect(allowCursorOut.user_message).toContain("a/slow1");
    expect(allowCursorOut.user_message).toContain("45 ms");

    const allowCodex = await runHookOnInput(
      { tool_name: "Bash", tool_input: { command: highAndSlowCmd } },
      { checker, agent: "codex", lang: "en" },
    );
    expect(allowCodex.stdout).toBeNull();
    expect(allowCodex.stderr).toContain("a/slow1");
    expect(allowCodex.stderr).toContain("45 ms");
  });
});

describe("runHook CLI and Cursor fail-open contract", () => {
  const originalStdinDescriptor = Object.getOwnPropertyDescriptor(process, "stdin");

  function mockStdin(content: string): void {
    const stream = Readable.from(content ? [content] : []);
    Object.defineProperty(stream, "isTTY", { value: false, configurable: true });
    Object.defineProperty(process, "stdin", { value: stream, configurable: true });
  }

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalStdinDescriptor) {
      Object.defineProperty(process, "stdin", originalStdinDescriptor);
    }
    delete process.env.LURECHECK_LANG;
  });

  it("writes Cursor allow JSON and exits 0 on empty stdin and malformed JSON", async () => {
    let stdout = "";
    let stderr = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });

    // Empty stdin
    mockStdin("");
    expect(await runHook(["--agent", "cursor"])).toBe(0);
    expect(stdout).toBe('{"permission":"allow"}\n');
    expect(stderr).toBe("");

    // Malformed JSON
    stdout = "";
    stderr = "";
    mockStdin("{not valid json");
    expect(await runHook(["--agent", "cursor"])).toBe(0);
    expect(stdout).toBe('{"permission":"allow"}\n');
    expect(stderr).toContain("lurecheck hook:");

    // Non-object JSON
    stdout = "";
    stderr = "";
    mockStdin("null");
    expect(await runHook(["--agent=cursor"])).toBe(0);
    expect(stdout).toBe('{"permission":"allow"}\n');
    expect(stderr).toContain("lurecheck hook:");

    // Claude / default stays silent on empty stdin
    stdout = "";
    stderr = "";
    mockStdin("");
    expect(await runHook(["--agent", "claude"])).toBe(0);
    expect(stdout).toBe("");
    expect(stderr).toBe("");

    // Localized Chinese error on non-object JSON stdin while remaining fail-open
    stdout = "";
    stderr = "";
    process.env.LURECHECK_LANG = "zh";
    mockStdin("[]");
    expect(await runHook(["--agent", "claude"])).toBe(0);
    expect(stdout).toBe("");
    expect(stderr).toContain("lurecheck hook: 标准输入应为 JSON 对象");
    expect(stderr).not.toContain("expected a JSON object on stdin");
  });

  it("prints usage and exits 0 for --help and -h", async () => {
    let stdout = "";
    let stderr = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });

    process.env.LURECHECK_LANG = "en";
    expect(await runHook(["--help"])).toBe(0);
    expect(stdout).toContain("lurecheck hook [--agent claude|codex|cursor|copilot]");
    expect(stdout).toContain("claude");
    expect(stdout).toContain("codex");
    expect(stdout).toContain("cursor");
    expect(stderr).toBe("");

    stdout = "";
    process.env.LURECHECK_LANG = "zh";
    expect(await runHook(["-h"])).toBe(0);
    expect(stdout).toContain("用法");
    expect(stdout).toContain("lurecheck hook [--agent claude|codex|cursor|copilot]");
  });

  it("warns about an invalid or missing --agent value and still checks the command", async () => {
    let stdout = "";
    let stderr = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });

    const benign = JSON.stringify({ hook_event_name: "beforeShellExecution", command: "echo hi" });
    process.env.LURECHECK_LANG = "en";
    mockStdin(benign);
    expect(await runHook(["--agent=cursr"])).toBe(0);
    expect(stderr).toContain('invalid --agent "cursr"');
    expect(stderr).toContain("claude, codex, cursor, copilot");
    // The agent is detected from the input instead.
    expect(stdout).toBe('{"permission":"allow"}\n');

    stderr = "";
    mockStdin(benign);
    expect(await runHook(["--agent"])).toBe(0);
    expect(stderr).toContain("--agent requires a value");

    stderr = "";
    process.env.LURECHECK_LANG = "zh";
    mockStdin(benign);
    expect(await runHook(["--agent", "invalid"])).toBe(0);
    expect(stderr).toContain('不支持的 --agent "invalid"');
    expect(stderr).toContain("claude、codex、cursor");
  });
});

describe("targets and IOC lists", () => {
  it("reads hand-written blocklist lines with paths, slashes and notes", () => {
    for (const line of [
      "evil/lure",
      "evil/lure/",
      "/evil/lure",
      "evil/lure # stolen copy",
      "evil/lure  reported 2026-07",
      "evil/lure/tree/main",
      "evil/lure?tab=readme",
      "evil/lure@v1",
      "evil/lure:",
      "evil/lure.git",
      "github:evil/lure",
      "github.com/evil/lure",
      '"evil/lure"',
    ]) {
      expect(IocStore.fromList([line]).lookup({ owner: "evil", repo: "lure" }), line).toBeTruthy();
    }
    expect(IocStore.fromList(["# evil/lure", "evil", "", "settings/tokens"]).size).toBe(0);
  });

  it("parses the supported target forms", () => {
    expect(parseTarget("owner/repo")).toMatchObject({ kind: "github", ref: { owner: "owner", repo: "repo" } });
    expect(parseTarget("https://github.com/owner/repo/tree/main/src")).toMatchObject({
      kind: "github",
      ref: { repo: "repo" },
    });
    expect(parseTarget("https://codeload.github.com/owner/repo/zip/refs/heads/main")).toMatchObject({
      kind: "github",
      ref: { owner: "owner", repo: "repo" },
    });
    expect(parseTarget("github:owner/repo#main")).toMatchObject({
      kind: "github",
      ref: { owner: "owner", repo: "repo" },
    });
    expect(parseTarget("gh:owner/repo")).toMatchObject({ kind: "github", ref: { owner: "owner", repo: "repo" } });
    expect(parseTarget("gh:owner/repo#v1.2.3")).toMatchObject({
      kind: "github",
      ref: { owner: "owner", repo: "repo" },
    });
    expect(parseTarget("settings/tokens")).toBeNull();
    expect(parseTarget("github:settings/tokens#main")).toBeNull();
    expect(parseTarget("gh:orgs/acme")).toBeNull();
    expect(parseTarget("https://www.npmjs.com/package/@acme/mcp")).toMatchObject({ kind: "npm", name: "@acme/mcp" });
    expect(parseTarget("npm:@acme/mcp")).toMatchObject({ kind: "npm", name: "@acme/mcp" });
    expect(parseTarget("pypi:mcp-server-fetch")).toEqual({
      kind: "pypi",
      name: "mcp-server-fetch",
      raw: "pypi:mcp-server-fetch",
    });
    expect(parseTarget("pypi:MCP_Server.Fetch")).toEqual({
      kind: "pypi",
      name: "mcp-server-fetch",
      raw: "pypi:MCP_Server.Fetch",
    });
    expect(parseTarget("https://pypi.org/project/mcp-server-fetch/")).toEqual({
      kind: "pypi",
      name: "mcp-server-fetch",
      raw: "https://pypi.org/project/mcp-server-fetch/",
    });
    expect(parseTarget("https://www.pypi.org/project/MCP_Server_Fetch/1.2.3/")).toMatchObject({
      kind: "pypi",
      name: "mcp-server-fetch",
    });
    expect(parseTarget("pypi:../bad")).toBeNull();
    expect(parseTarget("left-pad")).toMatchObject({ kind: "npm", name: "left-pad" });
    expect(parseTarget("https://github.com/settings/tokens")).toBeNull();
    expect(parseTarget("https://example.com/github.com/a/b")).toBeNull();
  });

  it("parses GitHub shorthand references with githubShortRefFromString and enforces RESERVED_OWNERS", () => {
    const expected = { owner: "owner", repo: "repo" };
    for (const input of [
      "owner/repo",
      "  owner/repo  ",
      "owner/repo/",
      "owner/repo/tree/main",
      "owner/repo/tree/main/src",
      "owner/repo/blob/main/README.md",
      "github:owner/repo",
      "github:owner/repo/",
      "github:owner/repo/tree/main",
      "GITHUB:owner/repo#main",
      "gh:owner/repo",
      "gh:owner/repo/",
      "GH:owner/repo#v1.0.0",
      "owner/repo#feature/branch",
      "owner/repo.git",
    ]) {
      expect(githubShortRefFromString(input), input).toEqual(expected);
      expect(parseTarget(input), input).toMatchObject({ kind: "github", ref: expected });
    }

    for (const bad of [
      "",
      "   ",
      "owner",
      "settings/tokens",
      "github:settings/tokens",
      "gh:orgs/acme#main",
      "owner/.",
      "owner/..",
      "./owner/repo",
      "../owner/repo",
      "/owner/repo",
      "owner/repo/extra",
      "https://github.com/owner/repo",
      "@scope/pkg",
    ]) {
      expect(githubShortRefFromString(bad), bad).toBeNull();
    }

    expect(parseTargetDiagnostic("https://github.com/orgs/acme")).toEqual({
      ok: false,
      reason: "reserved-github-path",
      raw: "https://github.com/orgs/acme",
      reservedOwner: "orgs",
    });
    expect(parseTargetDiagnostic("gh:settings/tokens")).toEqual({
      ok: false,
      reason: "reserved-github-path",
      raw: "gh:settings/tokens",
      reservedOwner: "settings",
    });
    expect(parseTargetDiagnostic("not a valid target!")).toEqual({
      ok: false,
      reason: "invalid-syntax",
      raw: "not a valid target!",
    });
    expect(parseTargetDiagnostic("lodash", { allowBareNpm: false })).toEqual({
      ok: false,
      reason: "invalid-syntax",
      raw: "lodash",
    });
    expect(parseTargetDiagnostic("lodash")).toEqual({
      ok: true,
      target: { kind: "npm", name: "lodash", raw: "lodash" },
    });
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
      '"github:c/d#main",1234',
      '"gh:e/f#v2",5678',
      '"settings/tokens",9999',
      '"github:orgs/fake",0000',
    ]);
    expect(store.size).toBe(4);
    expect(store.lookup({ owner: "domingosngongo", repo: "WALMART-MCP" })).not.toBeNull();
    expect(store.lookup({ owner: "a", repo: "b" })).not.toBeNull();
    expect(store.lookup({ owner: "c", repo: "d" })).not.toBeNull();
    expect(store.lookup({ owner: "e", repo: "f" })).not.toBeNull();
    expect(store.lookup({ owner: "settings", repo: "tokens" })).toBeNull();
    expect(store.lookup({ owner: "orgs", repo: "fake" })).toBeNull();
    expect(store.lookup({ owner: "x", repo: "y" })).toBeNull();
  });
});

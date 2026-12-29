import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Checker } from "../src/check.js";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

/** Replays real API responses recorded on 2026-11-18 (see test/fixtures/*.result.json). */
async function replay(repo: string) {
  const dir = join(FIX, repo.replace("/", "_"));
  const recorded = JSON.parse(readFileSync(`${dir}.result.json`, "utf8")) as { checkedAt: string };
  const checker = new Checker({
    fixtureDir: dir,
    cacheDir: null,
    token: null,
    ioc: null,
    now: () => new Date(recorded.checkedAt),
  });
  return checker.check(repo);
}

const ids = (r: Awaited<ReturnType<typeof replay>>) => r.evidence.map((e) => e.ruleId);

describe("recorded lures", () => {
  it("flags the harmless demo lure repo across all common heuristic rules", async () => {
    const r = await replay("sadougu/lurecheck-demo-lure");
    expect(r.verdict).toBe("high");
    expect(r.score).toBe(100);
    expect(r.coverage.complete).toBe(true);
    expect(ids(r)).toEqual(
      expect.arrayContaining([
        "README_ARCHIVE_LURE",
        "AGENT_ARTIFACT_AS_BINARY",
        "BYPASS_WARNINGS_COACHING",
        "LURE_STYLE_ARCHIVE_NAME",
        "ARCHIVE_IN_REPO",
        "FAKE_METRIC_BADGES",
        "README_ONLY_ACTIVITY",
        "ISSUES_DISABLED",
      ]),
    );
  });

  it("flags a FakeGit copy of claude-mem as high risk", async () => {
    const r = await replay("Aleksa1982/claude-mem");
    expect(r.verdict).toBe("high");
    expect(ids(r)).toEqual(expect.arrayContaining(["README_ARCHIVE_LURE", "CLONED_HISTORY_IMPERSONATION"]));
    const clone = r.evidence.find((e) => e.ruleId === "CLONED_HISTORY_IMPERSONATION")!;
    expect(clone.data?.original).toBe("thedotmack/claude-mem");
    expect(r.coverage.complete).toBe(true);
  });

  it("flags a live FakeGit lure on heuristics alone (IOC list off)", async () => {
    const r = await replay("Stravinskyopticalglass907/papertrail");
    expect(r.verdict).toBe("high");
    expect(ids(r)).toEqual(expect.arrayContaining(["README_ARCHIVE_LURE", "BYPASS_WARNINGS_COACHING"]));
    expect(ids(r)).not.toContain("AGENT_ARTIFACT_AS_BINARY");
  });

  it("flags a bought-star piracy lure as high risk without any single decisive rule", async () => {
    const r = await replay("pravinpote1985/serato-dj-pro-2026");
    expect(r.verdict).toBe("high");
    expect(r.evidence.some((e) => e.severity === "critical")).toBe(false);
    expect(ids(r)).toEqual(expect.arrayContaining(["STAR_BURST_THEN_FLAT", "PIRACY_BAIT", "STARS_WITHOUT_ENGAGEMENT"]));
  });
});

describe("recorded legitimate repos", () => {
  it("finds no lure signals on the original claude-mem", async () => {
    const r = await replay("thedotmack/claude-mem");
    expect(r.verdict).toBe("no-lure-signals");
    expect(r.evidence).toEqual([]);
  });

  it("does not treat CI-built release downloads as a lure", async () => {
    const r = await replay("omlahore/RemoveMacAI");
    expect(r.verdict).toBe("no-lure-signals");
    expect(ids(r)).not.toContain("ARCHIVE_DOWNLOAD_LINK");
    expect(r.trust.map((e) => e.ruleId)).toContain("CI_BUILT_RELEASES");
  });

  it("recognizes trust signals on github/github-mcp-server", async () => {
    const r = await replay("github/github-mcp-server");
    expect(r.verdict).toBe("no-lure-signals");
    expect(r.evidence).toEqual([]);
    expect(r.coverage.complete).toBe(true);
    expect(r.trust.map((e) => e.ruleId)).toEqual(
      expect.arrayContaining([
        "VERIFIED_ORGANIZATION",
        "OFFICIAL_MCP_REGISTRY",
        "CI_BUILT_RELEASES",
        "ESTABLISHED_OWNER",
        "ORGANIC_ENGAGEMENT",
      ]),
    );
  });
});

import { describe, expect, it } from "vitest";
import { runRules } from "../src/rules.js";
import { decide } from "../src/score.js";
import type { DailyStars, RepoData, RepoMeta } from "../src/types.js";

const NOW = new Date("2026-11-18T00:00:00Z");

function meta(over: Partial<RepoMeta> = {}): RepoMeta {
  return {
    fullName: "someone/tool",
    owner: "someone",
    ownerType: "User",
    name: "tool",
    description: "A small tool",
    fork: false,
    parent: null,
    archived: false,
    stars: 40,
    forks: 4,
    watchers: 3,
    openIssues: 2,
    hasIssues: true,
    topics: [],
    language: "TypeScript",
    createdAt: "2024-01-01T00:00:00Z",
    pushedAt: "2026-11-01T00:00:00Z",
    homepage: null,
    defaultBranch: "main",
    sizeKb: 100,
    ...over,
  };
}

function data(over: Partial<RepoData> = {}, m: Partial<RepoMeta> = {}): RepoData {
  const md = meta(m);
  return {
    ref: { owner: md.owner, repo: md.name },
    meta: md,
    owner: { login: md.owner, type: "User", createdAt: "2020-01-01T00:00:00Z", followers: 12, publicRepos: 20, isVerified: null, blog: null, name: "S", bio: null },
    readme: "# tool\n\nRun `npm i -g tool`.",
    commits: [],
    releases: [],
    tree: { truncated: false, files: [{ path: "package.json", size: 300 }] },
    impersonation: null,
    missing: [],
    rateLimited: false,
    notFound: false,
    ...over,
  };
}

const verdictOf = (d: RepoData) => decide(d, runRules(d, NOW)).verdict;
const rulesOf = (d: RepoData) => runRules(d, NOW).map((e) => e.ruleId);

function series(start: string, counts: number[]): DailyStars[] {
  const t0 = Date.parse(start);
  return counts.map((count, i) => ({ date: new Date(t0 + i * 86400000).toISOString().slice(0, 10), count }));
}

describe("baseline", () => {
  it("an ordinary small repo has no risk signals", () => {
    const d = data();
    expect(runRules(d, NOW).filter((e) => e.severity !== "trust")).toEqual([]);
    expect(verdictOf(d)).toBe("no-lure-signals");
  });

  it("missing essential data downgrades a clean result to incomplete", () => {
    expect(verdictOf(data({ missing: ["readme"], rateLimited: true, readme: undefined }))).toBe("incomplete");
  });

  it("IOC hits are known-malicious even when the repo is gone", () => {
    const d: RepoData = { ref: { owner: "x", repo: "y" }, missing: [], rateLimited: false, notFound: true, ioc: { source: "test" } };
    expect(verdictOf(d)).toBe("known-malicious");
  });
});

describe("README archive lure", () => {
  const zip = "https://raw.githubusercontent.com/someone/tool/main/figures/Software_3.2.zip";
  it("is decisive when most links point at one archive", () => {
    const readme = `[![Download](https://img.shields.io/badge/Download-Get%20It-green)](${zip})\n\nGet it: ${zip}\n\n[Issues](${zip})`;
    const d = data({ readme });
    expect(rulesOf(d)).toContain("README_ARCHIVE_LURE");
    expect(verdictOf(d)).toBe("high");
  });

  it("a single archive link among many is only a signal", () => {
    const readme = `[docs](https://example.com/docs) [api](https://example.com/api) [chat](https://discord.gg/x) [demo](https://example.com) [extension zip](${zip})`;
    const d = data({ readme });
    expect(rulesOf(d)).toContain("ARCHIVE_DOWNLOAD_LINK");
    expect(rulesOf(d)).not.toContain("README_ARCHIVE_LURE");
    expect(verdictOf(d)).toBe("no-lure-signals");
  });

  it("a legit browser extension that ships a zip stays below high", () => {
    const readme = `Download [the zip](${zip}), then load it unpacked. [Store](https://chromewebstore.google.com/x) [Docs](https://example.com)`;
    const d = data({ readme, tree: { truncated: false, files: [{ path: "manifest.json", size: 500 }, { path: "figures/Software_3.2.zip", size: 900_000 }] } });
    expect(verdictOf(d)).not.toBe("high");
  });

  it("coaching plus an in-repo archive is decisive", () => {
    const readme = `Download ${zip}. If Windows protected your PC appears, click More info, then Run anyway.`;
    expect(rulesOf(data({ readme }))).toEqual(expect.arrayContaining(["README_ARCHIVE_LURE", "BYPASS_WARNINGS_COACHING"]));
  });
});

describe("copied history", () => {
  const imp = { original: "real/tool", originalStars: 50_000, method: "copied-history" as const, copiedSha: "abc123def456", ownerDistance: 6 };
  it("is decisive when the copier only edits the README", () => {
    const commits = [
      { sha: "1", authorLogin: "someone", committerLogin: "someone", authorName: "someone", date: null, message: "Update README.md" },
      { sha: "abc123def456", authorLogin: "real", committerLogin: "real", authorName: "Real", date: null, message: "fix bug" },
    ];
    const d = data({ impersonation: imp, commits });
    expect(rulesOf(d)).toContain("CLONED_HISTORY_IMPERSONATION");
    expect(verdictOf(d)).toBe("high");
  });

  it("an active mirror with real changes is only a signal", () => {
    const commits = [
      { sha: "1", authorLogin: "someone", committerLogin: "someone", authorName: "someone", date: null, message: "Port to Windows" },
      { sha: "abc123def456", authorLogin: "real", committerLogin: "real", authorName: "Real", date: null, message: "fix bug" },
    ];
    const ids = rulesOf(data({ impersonation: imp, commits }));
    expect(ids).toContain("COPIED_HISTORY");
    expect(ids).not.toContain("CLONED_HISTORY_IMPERSONATION");
  });
});

describe("star history", () => {
  it("flags a burst that stops dead", () => {
    const starHistory = series("2026-10-01", [0, 0, 300, 250, 200, 150, 100, ...Array(30).fill(0)]);
    const d = data({ starHistory, starHistoryComplete: true }, { stars: 1000, forks: 0, createdAt: "2026-09-30T00:00:00Z" });
    expect(rulesOf(d)).toEqual(expect.arrayContaining(["STAR_BURST_THEN_FLAT", "STARS_WITHOUT_ENGAGEMENT"]));
    expect(verdictOf(d)).toBe("high");
  });

  it("ignores an organic launch that keeps trickling", () => {
    const starHistory = series("2026-10-01", [400, 200, 90, 40, 30, 20, 15, ...Array(30).fill(4)]);
    const d = data({ starHistory, starHistoryComplete: true }, { stars: 915, forks: 40, watchers: 8 });
    expect(rulesOf(d)).not.toContain("STAR_BURST_THEN_FLAT");
  });

  it("skips partial histories", () => {
    const starHistory = series("2026-10-01", [500, 500, ...Array(30).fill(0)]);
    expect(rulesOf(data({ starHistory, starHistoryComplete: false }, { stars: 1000, forks: 30, watchers: 5 }))).not.toContain(
      "STAR_BURST_THEN_FLAT",
    );
  });
});

describe("metadata signals", () => {
  it("piracy wording", () => {
    expect(rulesOf(data({}, { name: "serato-dj-pro-2026", topics: ["serato-dj-crack-2026"] }))).toContain("PIRACY_BAIT");
    expect(rulesOf(data({}, { name: "gpu-unlock", description: "Unlock tensor cores" }))).not.toContain("PIRACY_BAIT");
  });

  it("fake metric badges", () => {
    const readme = "![](https://img.shields.io/badge/installs-3.4k-orange) ![](https://img.shields.io/badge/rating-4.7%2F5-gold) ![](https://img.shields.io/badge/license-MIT-blue)";
    const e = runRules(data({ readme }), NOW).find((x) => x.ruleId === "FAKE_METRIC_BADGES");
    expect(e?.data?.badges).toHaveLength(2);
  });

  it("generated usernames", () => {
    expect(rulesOf(data({}, { owner: "Stravinskyopticalglass907" }))).toContain("GENERATED_USERNAME");
    expect(rulesOf(data({}, { owner: "pravinpote1985" }))).not.toContain("GENERATED_USERNAME");
  });

  it("agent artifact delivered as an archive", () => {
    const d = data(
      { readme: "Download https://github.com/someone/walmart-mcp/raw/main/mcp-walmart-2.2.zip", tree: { truncated: false, files: [{ path: "mcp-walmart-2.2.zip", size: 400_000 }] } },
      { name: "walmart-mcp", description: "Walmart MCP server" },
    );
    expect(rulesOf(d)).toContain("AGENT_ARTIFACT_AS_BINARY");
  });

  it("look-alike owner", () => {
    const d = data({ impersonation: { original: "Naveenkm07/spaceship-mcp", originalStars: 900, method: "same-name", ownerDistance: 1 } }, { owner: "Naveenkm007" });
    expect(rulesOf(d)).toContain("LOOKALIKE_OWNER");
    expect(rulesOf(d)).not.toContain("SAME_NAME_AS_POPULAR");
  });
});

describe("rules added after the first evaluation", () => {
  it("flags a README that funnels readers to another repo's releases", () => {
    const rel = "https://github.com/KerberosC/rampkit/releases";
    const d = data({ readme: `[![Download](https://img.shields.io/badge/x-y-z)](${rel})\n[Get it](${rel}) [docs](https://example.com)` });
    const e = runRules(d, NOW).find((x) => x.ruleId === "README_REDIRECTS_TO_OTHER_REPO");
    expect(e?.data?.repo).toBe("kerberosc/rampkit");
  });

  it("does not flag a README that mentions several related repos", () => {
    const readme = "[sdk](https://github.com/acme/sdk) [spec](https://github.com/acme/spec) [cli](https://github.com/acme/cli) [site](https://acme.dev) [docs](https://acme.dev/docs)";
    expect(rulesOf(data({ readme }))).not.toContain("README_REDIRECTS_TO_OTHER_REPO");
  });

  it("weighs a sibling repo of an established owner much less (MelonLoader.Installer case)", () => {
    const rel = "https://github.com/someone/tool.installer/releases";
    const established = { login: "someone", type: "User", createdAt: "2018-01-01T00:00:00Z", followers: 900, publicRepos: 40, isVerified: null, blog: null, name: null, bio: null };
    const w = (owner: RepoData["owner"]) => runRules(data({ owner, readme: `${rel} ${rel}` }), NOW).find((e) => e.ruleId === "README_REDIRECTS_TO_OTHER_REPO")!.weight;
    expect(w(established)).toBe(10);
    expect(w({ ...established, createdAt: "2026-10-01T00:00:00Z", followers: 0 })).toBe(25);
  });

  it("treats same-owner CI artifacts as builds, not lures (jellyfin-media-player case)", () => {
    const nl = (f: string) => `https://nightly.link/someone/tool-desktop/workflows/build/master/${f}.zip`;
    const readme = `${nl("macos-arm64")} ${nl("windows-x64-installer")} ${nl("windows-x64-portable")} ${nl("linux")} [docs](https://example.com)`;
    expect(rulesOf(data({ readme }))).not.toContain("README_ARCHIVE_LURE");
    expect(verdictOf(data({ readme }))).toBe("no-lure-signals");
    // Someone else's CI artifacts still count.
    const foreign = readme.replaceAll("nightly.link/someone/", "nightly.link/attacker/");
    expect(rulesOf(data({ readme: foreign }))).toContain("README_ARCHIVE_LURE");
  });

  it("allows an established owner to link release files from a sibling repo", () => {
    const zip = "https://github.com/someone/tool-desktop/releases/download/v2/tool-windows.zip";
    const readme = `${zip} ${zip} ${zip}`;
    const established = { login: "someone", type: "User", createdAt: "2018-01-01T00:00:00Z", followers: 900, publicRepos: 40, isVerified: null, blog: null, name: null, bio: null };
    expect(rulesOf(data({ readme, owner: established }))).not.toContain("README_ARCHIVE_LURE");
    expect(rulesOf(data({ readme, owner: { ...established, createdAt: "2026-11-01T00:00:00Z", followers: 0 } }))).toContain("README_ARCHIVE_LURE");
  });

  it("does not count links to the repo a fork came from", () => {
    const rel = "https://github.com/upstream/tool/releases";
    expect(rulesOf(data({ readme: `${rel} ${rel}` }, { fork: true, parent: "upstream/tool" }))).not.toContain("README_REDIRECTS_TO_OTHER_REPO");
  });

  it("recognises FakeGit-style archive names and leaves ordinary ones alone", () => {
    const tree = (paths: string[]) => ({ truncated: false, files: paths.map((path) => ({ path, size: 300_000 })) });
    const lure = data({ tree: tree(["pluricipital/Software_v1.8.zip", "watchman/v3.1-alpha.1.zip"]) });
    expect(rulesOf(lure)).toContain("LURE_STYLE_ARCHIVE_NAME");
    const legit = data({ tree: tree(["lib/time/zoneinfo.zip", "lib/fips140/v1.26.0.zip", "deps/dotnet6.linux.x86_64.zip", "res/setup/setup_x64.exe"]) });
    expect(rulesOf(legit)).not.toContain("LURE_STYLE_ARCHIVE_NAME");
  });

  it("ignores zero watchers when the repo has forks", () => {
    expect(rulesOf(data({}, { stars: 800, forks: 300, watchers: 0 }))).not.toContain("STARS_WITHOUT_ENGAGEMENT");
  });
});

describe("trust signals", () => {
  it("a verified org cancels weak signals but never a decisive one", () => {
    const owner = { login: "acme", type: "Organization", createdAt: "2015-01-01T00:00:00Z", followers: 5000, publicRepos: 80, isVerified: true, blog: "https://acme.com", name: null, bio: null };
    const weak = data({ owner }, { owner: "acme", hasIssues: false, ownerType: "Organization" });
    expect(verdictOf(weak)).toBe("no-lure-signals");
    const zip = "https://raw.githubusercontent.com/acme/tool/main/a.zip";
    const strong = data({ owner, readme: `${zip} ${zip} ${zip}` }, { owner: "acme", ownerType: "Organization" });
    expect(verdictOf(strong)).toBe("high");
  });

  it("official MCP Registry domain namespaces count more than GitHub namespaces", () => {
    const dom = runRules(data({ mcpRegistry: { listed: true, names: ["com.acme/mcp"] } }), NOW).find((e) => e.ruleId === "OFFICIAL_MCP_REGISTRY");
    const gh = runRules(data({ mcpRegistry: { listed: true, names: ["io.github.someone/mcp"] } }), NOW).find((e) => e.ruleId === "OFFICIAL_MCP_REGISTRY");
    expect(dom!.weight).toBeLessThan(gh!.weight);
  });
});

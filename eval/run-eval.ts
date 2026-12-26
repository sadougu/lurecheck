/**
 * Evaluation harness.
 *
 *   node dist/eval.mjs sample --lures 200 --legit-file legit.txt   writes eval/samples.json
 *   node dist/eval.mjs run [--samples eval/samples.json]            prints recall / false-positive rates
 *
 * Lures come from the public IOC list (only repos that still exist are kept; the IOC rule is
 * switched off during the run so recall measures the heuristics alone). Legit repos come from a
 * plain-text list, one owner/repo per line, that you review by hand first.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Checker } from "../src/check.js";
import { discoverToken } from "../src/github/client.js";
import { Http, defaultCacheDir } from "../src/github/http.js";
import { IOC_SOURCES } from "../src/sources/ioc.js";
import { githubRefFromString } from "../src/target.js";
import type { CheckResult } from "../src/types.js";

interface Sample {
  target: string;
  label: "lure" | "legit";
}

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : fallback;
}

function shuffle<T>(xs: T[], seed = 42): T[] {
  const a = [...xs];
  let s = seed;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

async function sample(): Promise<void> {
  const nLures = Number(arg("lures", "200"));
  const http = new Http({ cacheDir: defaultCacheDir() });
  const { response } = await http.get(IOC_SOURCES[0]!.url, { Accept: "text/plain" }, 24 * 3600_000);
  const iocRepos = response.body
    .split("\n")
    .slice(1)
    .map((l) => githubRefFromString(l.split(",")[0] ?? ""))
    .filter((r): r is NonNullable<typeof r> => r !== null)
    .map((r) => `${r.owner}/${r.repo}`);
  const legitFile = arg("legit-file");
  const legit = legitFile
    ? readFileSync(legitFile, "utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#"))
    : [];
  // --exclude <samples.json>: keep a held-out set disjoint from a sample the rules were tuned on.
  const excludeFile = arg("exclude");
  const excluded = new Set<string>(
    excludeFile
      ? (JSON.parse(readFileSync(excludeFile, "utf8")) as { samples: Sample[] }).samples.map((s) =>
          s.target.toLowerCase(),
        )
      : [],
  );
  const seed = Number(arg("seed", "42"));
  const out = arg("out", "eval/samples.json")!;
  const pool = shuffle(iocRepos, seed).filter((t) => !excluded.has(t.toLowerCase()));
  const samples: Sample[] = [
    ...pool.slice(0, nLures * 3).map((t) => ({ target: t, label: "lure" as const })),
    ...legit.map((t) => ({ target: t, label: "legit" as const })),
  ];
  mkdirSync("eval", { recursive: true });
  writeFileSync(out, JSON.stringify({ nLures, seed, samples }, null, 1));
  console.log(
    `wrote ${out}: ${samples.length} candidates (${nLures} live lures wanted, ${legit.length} legit, ${excluded.size} excluded)`,
  );
}

async function run(): Promise<void> {
  if (!discoverToken() && !process.argv.includes("--allow-unauth")) {
    console.error(
      "The eval needs a GitHub token (GITHUB_TOKEN or `gh auth login`); 60 requests/hour is not enough.",
    );
    process.exit(1);
  }
  const file = arg("samples", "eval/samples.json")!;
  const { nLures, samples } = JSON.parse(readFileSync(file, "utf8")) as {
    nLures: number;
    samples: Sample[];
  };
  const checker = new Checker({ ioc: null, budget: 20, waitOnSearchLimit: true });
  const rows: { sample: Sample; result: CheckResult }[] = [];
  mkdirSync("eval/results", { recursive: true });
  const partial = "eval/results/partial.jsonl";
  writeFileSync(partial, "");

  // Alternate lures and legit repos so that a run cut short still gives balanced numbers.
  const lureQ = samples.filter((s) => s.label === "lure");
  const legitQ = samples.filter((s) => s.label === "legit");
  let lures = 0;
  let turn = 0;
  while ((lures < nLures && lureQ.length) || legitQ.length) {
    const takeLure =
      lures < nLures && lureQ.length > 0 && (turn++ % 2 === 0 || legitQ.length === 0);
    const s = takeLure ? lureQ.shift()! : legitQ.shift();
    if (!s) break;
    // Wait for the hourly reset rather than recording checks starved of quota.
    const resetAt = checker.gh.coreResetAt;
    if (
      checker.gh.remaining !== null &&
      checker.gh.remaining < 40 &&
      resetAt &&
      resetAt - Date.now() < 65 * 60_000
    ) {
      process.stderr.write(
        `waiting for GitHub quota reset at ${new Date(resetAt).toLocaleTimeString()}\n`,
      );
      await new Promise((r) => setTimeout(r, Math.max(0, resetAt - Date.now()) + 5000));
      checker.gh.resetLimits();
    }
    const result = await checker.check(s.target);
    if (checker.gh.rateLimited) {
      process.stderr.write(
        `stopping: GitHub quota exhausted (remaining ${checker.gh.remaining})\n`,
      );
      break;
    }
    if (result.verdict === "not-found") continue;
    if (s.label === "lure") lures++;
    rows.push({ sample: s, result });
    writeFileSync(partial, `${JSON.stringify({ sample: s, result })}\n`, { flag: "a" });
    process.stderr.write(
      `[${rows.length}] ${s.label.padEnd(5)} ${result.verdict.padEnd(16)} ${result.score.toString().padStart(3)} ${s.target}  ${result.evidence.map((e) => e.ruleId).join(",")}\n`,
    );
  }
  const pick = (label: Sample["label"]) => rows.filter((r) => r.sample.label === label);
  const rate = (xs: typeof rows, f: (r: CheckResult) => boolean) =>
    xs.length ? (100 * xs.filter((x) => f(x.result)).length) / xs.length : 0;
  const L = pick("lure");
  const G = pick("legit");
  const flagged = (r: CheckResult) => r.verdict === "high" || r.verdict === "review";
  console.log(`\nlures (live): ${L.length}   legit: ${G.length}`);
  console.log(`recall, high only:        ${rate(L, (r) => r.verdict === "high").toFixed(1)}%`);
  console.log(`recall, high or review:   ${rate(L, flagged).toFixed(1)}%`);
  console.log(`false positives, high:    ${rate(G, (r) => r.verdict === "high").toFixed(1)}%`);
  console.log(`false positives, review+: ${rate(G, flagged).toFixed(1)}%`);
  console.log(
    `incomplete:               ${rate(rows, (r) => r.verdict === "incomplete").toFixed(1)}%`,
  );
  const ruleCounts = new Map<string, { lure: number; legit: number }>();
  for (const { sample: s, result } of rows) {
    for (const e of [...result.evidence, ...result.trust]) {
      const c = ruleCounts.get(e.ruleId) ?? { lure: 0, legit: 0 };
      c[s.label]++;
      ruleCounts.set(e.ruleId, c);
    }
  }
  console.log("\nrule hits (lure / legit):");
  for (const [id, c] of [...ruleCounts].sort((a, b) => b[1].lure - a[1].lure))
    console.log(`  ${id.padEnd(30)} ${c.lure} / ${c.legit}`);
  mkdirSync("eval/results", { recursive: true });
  writeFileSync(
    `eval/results/${new Date().toISOString().slice(0, 10)}.json`,
    JSON.stringify(rows, null, 1),
  );
}

const cmd = process.argv[2];
if (cmd === "sample") await sample();
else if (cmd === "run") await run();
else console.log("usage: node dist/eval.mjs sample|run [options]");

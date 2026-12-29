import {
  incompleteNotice,
  isAllowlisted,
  parseAllowlist,
  parsePositiveMs
} from "./chunk-AQY2N2HZ.mjs";
import {
  detectLang,
  formatResult
} from "./chunk-TQCBWOKF.mjs";
import {
  Checker,
  EXIT_CODES,
  VERDICT_RANK,
  checkerOptionsFromEnv,
  cliLangError,
  cliUnknownOptionsError,
  emptyScoreBreakdown,
  extractTargetsFromArgvDetailed,
  parseLang,
  runHelpText,
  sanitizeInlineText
} from "./chunk-OOASKUQE.mjs";

// src/run.ts
import { spawn as nodeSpawn } from "child_process";
import { constants as osConstants } from "os";
import { createInterface } from "readline";
var LANG_TOKEN_RE = /^[a-z]{2,3}(?:[-_][a-z0-9]{2,4})*$/i;
function parseRunArgs(argv) {
  const parsed = {
    noIoc: false,
    lang: null,
    langError: null,
    help: false,
    unknown: [],
    command: []
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      parsed.command = argv.slice(i + 1);
      break;
    }
    if (!a.startsWith("-")) {
      parsed.command = argv.slice(i);
      break;
    }
    if (a === "--no-ioc") {
      parsed.noIoc = true;
    } else if (a === "--help" || a === "-h") {
      parsed.help = true;
    } else if (a === "--lang") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-") || !LANG_TOKEN_RE.test(next)) {
        parsed.langError = { kind: "missing" };
      } else {
        i++;
        const lang = parseLang(next);
        if (lang) {
          parsed.lang = lang;
          parsed.langError = null;
        } else {
          parsed.langError = { kind: "unsupported", value: next };
        }
      }
    } else if (a.startsWith("--lang=")) {
      const raw = a.slice(7);
      if (!raw.trim()) {
        parsed.langError = { kind: "missing" };
      } else {
        const lang = parseLang(raw);
        if (lang) {
          parsed.lang = lang;
          parsed.langError = null;
        } else {
          parsed.langError = { kind: "unsupported", value: raw };
        }
      }
    } else {
      parsed.unknown.push(a);
    }
  }
  return parsed;
}
function inspectTarget(r) {
  if (r.npmPackage) return `npm:${sanitizeInlineText(r.npmPackage)}`;
  if (r.pypiPackage) return `pypi:${sanitizeInlineText(r.pypiPackage)}`;
  return sanitizeInlineText(r.repo ?? r.target);
}
function formatTargetId(t) {
  return t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : `${t.kind}:${t.name}`;
}
function truncationNotice(checkedCount, uncheckedTargets, lang) {
  const total = checkedCount + uncheckedTargets.length;
  const shown = uncheckedTargets.slice(0, 5).map(formatTargetId);
  const extra = uncheckedTargets.length - shown.length;
  const list = extra > 0 ? lang === "zh" ? `${shown.join("\u3001")} \u7B49 ${uncheckedTargets.length} \u4E2A` : `${shown.join(", ")} (+${extra} more)` : shown.join(lang === "zh" ? "\u3001" : ", ");
  return lang === "zh" ? `[lurecheck] \u547D\u4EE4\u5305\u542B ${total} \u4E2A\u72EC\u7ACB\u76EE\u6807\uFF0C\u4EC5\u68C0\u67E5\u4E86\u524D ${checkedCount} \u4E2A\u3002\u672A\u68C0\u67E5\u7684\u76EE\u6807\uFF08${uncheckedTargets.length} \u4E2A\uFF09\uFF1A${list}\u3002` : `[lurecheck] Command contains ${total} unique targets; only the first ${checkedCount} were checked. Unchecked targets (${uncheckedTargets.length}): ${list}.`;
}
function overrideHint(allowTargets, lang) {
  return lang === "zh" ? `[lurecheck] \u5DF2\u62E6\u622A\u9AD8\u98CE\u9669\u76EE\u6807\u3002\u5982\u9700\u4EC5\u653E\u884C\u6B64\u76EE\u6807\uFF0C\u8BF7\u8BBE\u7F6E LURECHECK_ALLOW=${allowTargets}\uFF1B\u5982\u9700\u6539\u4E3A\u786E\u8BA4\u63D0\u793A\u800C\u975E\u76F4\u63A5\u62E6\u622A\uFF0C\u8BF7\u8BBE\u7F6E LURECHECK_HIGH_ACTION=ask\u3002` : `[lurecheck] Blocked a high-risk target. To bypass this target, set LURECHECK_ALLOW=${allowTargets}. To prompt instead of blocking, set LURECHECK_HIGH_ACTION=ask.`;
}
function nonTtyHighNotice(lang) {
  return lang === "zh" ? "[lurecheck] \u975E\u4EA4\u4E92\u7EC8\u7AEF\u65E0\u6CD5\u5F39\u51FA\u786E\u8BA4\u63D0\u793A\uFF0C\u5DF2\u9ED8\u8BA4\u62E6\u622A\u9AD8\u98CE\u9669\u76EE\u6807\u3002" : "[lurecheck] Non-interactive terminal detected; blocking high-risk target without prompting.";
}
function nonTtyReviewNotice(targets, lang) {
  const list = targets.join(lang === "zh" ? "\u3001" : ", ");
  return lang === "zh" ? `[lurecheck] \u8B66\u544A\uFF1A${list} \u9700\u8981\u4EBA\u5DE5\u6838\u5B9E\uFF0C\u4F46\u5F53\u524D\u4E3A\u975E\u4EA4\u4E92\u7EC8\u7AEF\uFF0C\u5DF2\u8DF3\u8FC7\u786E\u8BA4\u5E76\u7EE7\u7EED\u6267\u884C\u3002` : `[lurecheck] Warning: ${list} flagged for review, but stdin is not a TTY; continuing without prompting.`;
}
function promptQuestion(lang) {
  return lang === "zh" ? "[lurecheck] \u4ECD\u8981\u7EE7\u7EED\u6267\u884C\u6B64\u547D\u4EE4\u5417\uFF1F[y/N] " : "[lurecheck] Proceed anyway? [y/N] ";
}
function evaluateRunDecision(results, opts) {
  const unchecked = opts.uncheckedTargets ?? [];
  const isTruncated = unchecked.length > 0;
  const allow = opts.allow;
  const lang = opts.lang;
  const effective = allow.size > 0 ? results.filter((r) => !((r.verdict === "high" || r.verdict === "review") && isAllowlisted(r, allow))) : results;
  if (effective.length === 0 && !isTruncated) {
    return { action: "execute", warnings: [] };
  }
  const worst = effective.length > 0 ? effective.reduce((w, r) => VERDICT_RANK[r.verdict] > VERDICT_RANK[w.verdict] ? r : w) : null;
  const v = worst?.verdict;
  const truncationWarnings = isTruncated ? [truncationNotice(results.length, unchecked, lang)] : [];
  if (v === "known-malicious") {
    const risky = effective.filter((r) => VERDICT_RANK[r.verdict] >= VERDICT_RANK.review);
    return {
      action: "block",
      exitCode: EXIT_CODES["known-malicious"],
      resultsToShow: risky,
      hints: truncationWarnings
    };
  }
  if (v === "high") {
    const risky = effective.filter((r) => VERDICT_RANK[r.verdict] >= VERDICT_RANK.review);
    if (opts.highAction === "ask") {
      if (opts.isTTY) {
        return {
          action: "prompt",
          exitCodeIfDeclined: EXIT_CODES.high,
          resultsToShow: risky,
          promptText: promptQuestion(lang),
          warnings: truncationWarnings
        };
      }
      return {
        action: "block",
        exitCode: EXIT_CODES.high,
        resultsToShow: risky,
        hints: [...truncationWarnings, nonTtyHighNotice(lang)]
      };
    }
    const allowTargets = [...new Set(effective.filter((r) => r.verdict === "high").map(inspectTarget))].join(",");
    const hints = [...truncationWarnings];
    if (allowTargets) hints.push(overrideHint(allowTargets, lang));
    return {
      action: "block",
      exitCode: EXIT_CODES.high,
      resultsToShow: risky,
      hints
    };
  }
  if (v === "review" || isTruncated) {
    const risky = effective.filter((r) => VERDICT_RANK[r.verdict] >= VERDICT_RANK.review);
    if (opts.isTTY) {
      return {
        action: "prompt",
        exitCodeIfDeclined: EXIT_CODES.review,
        resultsToShow: risky,
        promptText: promptQuestion(lang),
        warnings: truncationWarnings
      };
    }
    const warnings = [...truncationWarnings];
    if (risky.length > 0) {
      warnings.push(nonTtyReviewNotice(risky.map(inspectTarget), lang));
    }
    return { action: "execute", warnings };
  }
  if (v === "incomplete") {
    const warnings = effective.filter((r) => r.verdict === "incomplete").map((r) => incompleteNotice(r, lang));
    return { action: "execute", warnings };
  }
  return { action: "execute", warnings: [] };
}
function spawnCommand(argv, stderr = process.stderr) {
  const [cmd, ...args] = argv;
  if (!cmd) return Promise.resolve(1);
  return new Promise((resolve) => {
    const child = nodeSpawn(cmd, args, { stdio: "inherit" });
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
    const handlers = /* @__PURE__ */ new Map();
    for (const sig of signals) {
      const handler = () => {
        if (!child.killed) {
          try {
            child.kill(sig);
          } catch {
          }
        }
      };
      handlers.set(sig, handler);
      process.on(sig, handler);
    }
    const cleanup = () => {
      for (const [sig, handler] of handlers) {
        process.off(sig, handler);
      }
    };
    child.once("error", (err) => {
      cleanup();
      stderr.write(`lurecheck run: ${err.message}
`);
      if (err.code === "ENOENT") resolve(127);
      else if (err.code === "EACCES") resolve(126);
      else resolve(1);
    });
    child.once("exit", (code, signal) => {
      cleanup();
      if (code !== null) {
        resolve(code);
      } else if (signal) {
        const sigNum = osConstants.signals[signal] ?? 1;
        resolve(128 + sigNum);
      } else {
        resolve(1);
      }
    });
  });
}
async function promptTTY(question) {
  return new Promise((resolve) => {
    const rl = createInterface({
      input: process.stdin,
      output: process.stderr
    });
    let settled = false;
    const finish = (answer) => {
      if (settled) return;
      settled = true;
      rl.close();
      resolve(answer);
    };
    rl.once("SIGINT", () => {
      process.stderr.write("\n");
      finish(false);
    });
    rl.once("close", () => finish(false));
    rl.question(question, (ans) => {
      const normalized = ans.trim().toLowerCase();
      finish(normalized === "y" || normalized === "yes");
    });
  });
}
async function runCommand(argv, deps = {}) {
  const env = deps.env ?? process.env;
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const spawnFn = deps.spawn ?? ((cmdArgv) => spawnCommand(cmdArgv, stderr));
  const confirmFn = deps.confirm ?? promptTTY;
  const parsed = parseRunArgs(argv);
  const lang = parsed.lang ?? detectLang(null, env);
  if (parsed.help) {
    stdout.write(`${runHelpText(lang)}
`);
    return 0;
  }
  if (parsed.langError) {
    stderr.write(`${cliLangError("run", parsed.langError.kind === "missing" ? null : parsed.langError.value, lang)}
`);
    return 1;
  }
  if (parsed.unknown.length > 0) {
    stderr.write(`${cliUnknownOptionsError("run", parsed.unknown, lang)}
`);
    return 1;
  }
  if (parsed.command.length === 0) {
    const msg = lang === "zh" ? "lurecheck run: \u8BF7\u63D0\u4F9B\u8981\u6267\u884C\u7684\u547D\u4EE4\uFF0C\u4F8B\u5982 lurecheck run -- git clone <url>" : "lurecheck run: give a command to run, e.g. lurecheck run -- git clone <url>";
    stderr.write(`${msg}
`);
    return 1;
  }
  let targets;
  let uncheckedTargets;
  try {
    const extracted = extractTargetsFromArgvDetailed(parsed.command, { skipCommon: false });
    targets = extracted.targets;
    uncheckedTargets = extracted.uncheckedTargets;
  } catch (err) {
    stderr.write(`[lurecheck] ${err instanceof Error ? err.message : String(err)}
`);
    return spawnFn(parsed.command);
  }
  if (targets.length === 0 && uncheckedTargets.length === 0) {
    return spawnFn(parsed.command);
  }
  const ownedChecker = !deps.checker;
  const checker = deps.checker ?? new Checker({ ...checkerOptionsFromEnv(env), ...parsed.noIoc ? { ioc: null } : {} });
  const timeoutMs = deps.timeoutMs ?? parsePositiveMs(env.LURECHECK_HOOK_TIMEOUT_MS, 15e3);
  const ac = new AbortController();
  let timer;
  let results = null;
  try {
    const run = Promise.all(targets.map((t) => checker.check(t, { signal: ac.signal })));
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        ac.abort();
        resolve(null);
      }, timeoutMs);
      timer.unref();
    });
    results = await Promise.race([run, timeout]);
    if (!results) {
      run.catch(() => {
      });
      const timedOut = targets.map((t) => ({
        target: t.raw,
        repo: t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : null,
        ...t.kind === "npm" ? { npmPackage: t.name } : {},
        ...t.kind === "pypi" ? { pypiPackage: t.name } : {},
        verdict: "incomplete",
        score: 0,
        scoreBreakdown: emptyScoreBreakdown(),
        evidence: [],
        trust: [],
        coverage: { complete: false, missing: ["timeout"], reason: "fetch-errors" },
        apiCalls: 0,
        checkedAt: (/* @__PURE__ */ new Date()).toISOString()
      }));
      for (const r of timedOut) {
        stderr.write(`${incompleteNotice(r, lang)}
`);
      }
      return spawnFn(parsed.command);
    }
  } catch (err) {
    stderr.write(`[lurecheck] ${err instanceof Error ? err.message : String(err)}
`);
    return spawnFn(parsed.command);
  } finally {
    clearTimeout(timer);
    if (ownedChecker) checker.dispose();
  }
  const isTTY = deps.isTTY ?? Boolean(process.stdin.isTTY);
  const color = deps.stderrColor ?? (!env.NO_COLOR && Boolean(process.stderr.isTTY));
  const highAction = env.LURECHECK_HIGH_ACTION === "ask" ? "ask" : "deny";
  const allow = parseAllowlist(env.LURECHECK_ALLOW);
  const decision = evaluateRunDecision(results, {
    lang,
    isTTY,
    highAction,
    allow,
    uncheckedTargets
  });
  if (decision.action === "execute") {
    for (const w of decision.warnings) {
      stderr.write(`${w}
`);
    }
    return spawnFn(parsed.command);
  }
  if (decision.action === "block") {
    if (decision.resultsToShow.length > 0) {
      stderr.write(`${decision.resultsToShow.map((r) => formatResult(r, lang, color)).join("\n\n")}
`);
    }
    for (const h of decision.hints) {
      stderr.write(`${h}
`);
    }
    return decision.exitCode;
  }
  if (decision.resultsToShow.length > 0) {
    stderr.write(`${decision.resultsToShow.map((r) => formatResult(r, lang, color)).join("\n\n")}
`);
  }
  for (const w of decision.warnings) {
    stderr.write(`${w}
`);
  }
  const approved = await confirmFn(decision.promptText);
  if (!approved) {
    return decision.exitCodeIfDeclined;
  }
  return spawnFn(parsed.command);
}

export {
  parseRunArgs,
  evaluateRunDecision,
  spawnCommand,
  runCommand
};

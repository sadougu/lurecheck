import { spawn as nodeSpawn } from "node:child_process";
import { constants as osConstants } from "node:os";
import { createInterface } from "node:readline";
import { Checker, checkerOptionsFromEnv } from "./check.js";
import { incompleteNotice, isAllowlisted, parseAllowlist, parsePositiveMs } from "./hook.js";
import { cliLangError, cliUnknownOptionsError, parseLang, runHelpText } from "./i18n.js";
import { extractTargetsFromArgvDetailed } from "./parse-command.js";
import { detectLang, formatResult } from "./report.js";
import { EXIT_CODES, emptyScoreBreakdown, VERDICT_RANK } from "./score.js";
import type { CheckResult, Lang, Target } from "./types.js";
import { sanitizeInlineText } from "./util.js";

const LANG_TOKEN_RE = /^[a-z]{2,3}(?:[-_][a-z0-9]{2,4})*$/i;

type LangError = { kind: "missing" } | { kind: "unsupported"; value: string };

export interface ParsedRunArgs {
  noIoc: boolean;
  lang: Lang | null;
  langError: LangError | null;
  help: boolean;
  unknown: string[];
  command: string[];
}

export function parseRunArgs(argv: string[]): ParsedRunArgs {
  const parsed: ParsedRunArgs = {
    noIoc: false,
    lang: null,
    langError: null,
    help: false,
    unknown: [],
    command: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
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

export interface RunDecisionOptions {
  lang: Lang;
  isTTY: boolean;
  highAction: "deny" | "ask";
  allow: ReadonlySet<string>;
  uncheckedTargets?: Target[];
}

export type RunDecision =
  | { action: "execute"; warnings: string[] }
  | { action: "block"; exitCode: number; resultsToShow: CheckResult[]; hints: string[] }
  | {
      action: "prompt";
      exitCodeIfDeclined: number;
      resultsToShow: CheckResult[];
      promptText: string;
      warnings: string[];
    };

function inspectTarget(r: CheckResult): string {
  if (r.npmPackage) return `npm:${sanitizeInlineText(r.npmPackage)}`;
  if (r.pypiPackage) return `pypi:${sanitizeInlineText(r.pypiPackage)}`;
  return sanitizeInlineText(r.repo ?? r.target);
}

function formatTargetId(t: Target): string {
  return t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : `${t.kind}:${t.name}`;
}

function truncationNotice(checkedCount: number, uncheckedTargets: Target[], lang: Lang): string {
  const total = checkedCount + uncheckedTargets.length;
  const shown = uncheckedTargets.slice(0, 5).map(formatTargetId);
  const extra = uncheckedTargets.length - shown.length;
  const list =
    extra > 0
      ? lang === "zh"
        ? `${shown.join("、")} 等 ${uncheckedTargets.length} 个`
        : `${shown.join(", ")} (+${extra} more)`
      : shown.join(lang === "zh" ? "、" : ", ");
  return lang === "zh"
    ? `[lurecheck] 命令包含 ${total} 个独立目标，仅检查了前 ${checkedCount} 个。未检查的目标（${uncheckedTargets.length} 个）：${list}。`
    : `[lurecheck] Command contains ${total} unique targets; only the first ${checkedCount} were checked. Unchecked targets (${uncheckedTargets.length}): ${list}.`;
}

function overrideHint(allowTargets: string, lang: Lang): string {
  return lang === "zh"
    ? `[lurecheck] 已拦截高风险目标。如需仅放行此目标，请设置 LURECHECK_ALLOW=${allowTargets}；如需改为确认提示而非直接拦截，请设置 LURECHECK_HIGH_ACTION=ask。`
    : `[lurecheck] Blocked a high-risk target. To bypass this target, set LURECHECK_ALLOW=${allowTargets}. To prompt instead of blocking, set LURECHECK_HIGH_ACTION=ask.`;
}

function nonTtyHighNotice(lang: Lang): string {
  return lang === "zh"
    ? "[lurecheck] 非交互终端无法弹出确认提示，已默认拦截高风险目标。"
    : "[lurecheck] Non-interactive terminal detected; blocking high-risk target without prompting.";
}

function nonTtyReviewNotice(targets: string[], lang: Lang): string {
  const list = targets.join(lang === "zh" ? "、" : ", ");
  return lang === "zh"
    ? `[lurecheck] 警告：${list} 需要人工核实，但当前为非交互终端，已跳过确认并继续执行。`
    : `[lurecheck] Warning: ${list} flagged for review, but stdin is not a TTY; continuing without prompting.`;
}

function promptQuestion(lang: Lang): string {
  return lang === "zh" ? "[lurecheck] 仍要继续执行此命令吗？[y/N] " : "[lurecheck] Proceed anyway? [y/N] ";
}

/** Pure gating decision logic for `lurecheck run`, shared with tests and `shell verify`. */
export function evaluateRunDecision(results: CheckResult[], opts: RunDecisionOptions): RunDecision {
  const unchecked = opts.uncheckedTargets ?? [];
  const isTruncated = unchecked.length > 0;
  const allow = opts.allow;
  const lang = opts.lang;

  // `LURECHECK_ALLOW` can bypass heuristic `high` or `review`, never `known-malicious`.
  const effective =
    allow.size > 0
      ? results.filter((r) => !((r.verdict === "high" || r.verdict === "review") && isAllowlisted(r, allow)))
      : results;

  if (effective.length === 0 && !isTruncated) {
    return { action: "execute", warnings: [] };
  }

  const worst =
    effective.length > 0
      ? effective.reduce((w, r) => (VERDICT_RANK[r.verdict] > VERDICT_RANK[w.verdict] ? r : w))
      : null;
  const v = worst?.verdict;
  const truncationWarnings = isTruncated ? [truncationNotice(results.length, unchecked, lang)] : [];

  if (v === "known-malicious") {
    const risky = effective.filter((r) => VERDICT_RANK[r.verdict] >= VERDICT_RANK.review);
    return {
      action: "block",
      exitCode: EXIT_CODES["known-malicious"],
      resultsToShow: risky,
      hints: truncationWarnings,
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
          warnings: truncationWarnings,
        };
      }
      return {
        action: "block",
        exitCode: EXIT_CODES.high,
        resultsToShow: risky,
        hints: [...truncationWarnings, nonTtyHighNotice(lang)],
      };
    }
    const allowTargets = [...new Set(effective.filter((r) => r.verdict === "high").map(inspectTarget))].join(",");
    const hints = [...truncationWarnings];
    if (allowTargets) hints.push(overrideHint(allowTargets, lang));
    return {
      action: "block",
      exitCode: EXIT_CODES.high,
      resultsToShow: risky,
      hints,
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
        warnings: truncationWarnings,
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

export function spawnCommand(
  argv: string[],
  stderr: Pick<NodeJS.WriteStream, "write"> = process.stderr,
): Promise<number> {
  const [cmd, ...args] = argv;
  if (!cmd) return Promise.resolve(1);

  return new Promise<number>((resolve) => {
    const child = nodeSpawn(cmd, args, { stdio: "inherit" });
    const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
    const handlers = new Map<NodeJS.Signals, () => void>();

    for (const sig of signals) {
      const handler = () => {
        if (!child.killed) {
          try {
            child.kill(sig);
          } catch {
            /* child may have already exited */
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

    child.once("error", (err: NodeJS.ErrnoException) => {
      cleanup();
      stderr.write(`lurecheck run: ${err.message}\n`);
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

async function promptTTY(question: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const rl = createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    let settled = false;
    const finish = (answer: boolean) => {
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

export interface RunDeps {
  checker?: Checker;
  env?: NodeJS.ProcessEnv;
  isTTY?: boolean;
  stderrColor?: boolean;
  stdout?: Pick<NodeJS.WriteStream, "write">;
  stderr?: Pick<NodeJS.WriteStream, "write">;
  spawn?: (argv: string[]) => Promise<number>;
  confirm?: (question: string) => Promise<boolean>;
  timeoutMs?: number;
}

export async function runCommand(argv: string[], deps: RunDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const spawnFn = deps.spawn ?? ((cmdArgv: string[]) => spawnCommand(cmdArgv, stderr));
  const confirmFn = deps.confirm ?? promptTTY;

  const parsed = parseRunArgs(argv);
  const lang = parsed.lang ?? detectLang(null, env);

  if (parsed.help) {
    stdout.write(`${runHelpText(lang)}\n`);
    return 0;
  }
  if (parsed.langError) {
    stderr.write(`${cliLangError("run", parsed.langError.kind === "missing" ? null : parsed.langError.value, lang)}\n`);
    return 1;
  }
  if (parsed.unknown.length > 0) {
    stderr.write(`${cliUnknownOptionsError("run", parsed.unknown, lang)}\n`);
    return 1;
  }
  if (parsed.command.length === 0) {
    const msg =
      lang === "zh"
        ? "lurecheck run: 请提供要执行的命令，例如 lurecheck run -- git clone <url>"
        : "lurecheck run: give a command to run, e.g. lurecheck run -- git clone <url>";
    stderr.write(`${msg}\n`);
    return 1;
  }

  let targets: Target[];
  let uncheckedTargets: Target[];
  try {
    // Use `skipCommon: false` so terminal installs like `npm install <pkg>` and `pip install <pkg>` are checked.
    const extracted = extractTargetsFromArgvDetailed(parsed.command, { skipCommon: false });
    targets = extracted.targets;
    uncheckedTargets = extracted.uncheckedTargets;
  } catch (err) {
    stderr.write(`[lurecheck] ${err instanceof Error ? err.message : String(err)}\n`);
    return spawnFn(parsed.command);
  }

  if (targets.length === 0 && uncheckedTargets.length === 0) {
    return spawnFn(parsed.command);
  }

  const ownedChecker = !deps.checker;
  const checker =
    deps.checker ?? new Checker({ ...checkerOptionsFromEnv(env), ...(parsed.noIoc ? { ioc: null } : {}) });
  const timeoutMs = deps.timeoutMs ?? parsePositiveMs(env.LURECHECK_HOOK_TIMEOUT_MS, 15000);
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let results: CheckResult[] | null = null;

  try {
    const run = Promise.all(targets.map((t) => checker.check(t, { signal: ac.signal })));
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        ac.abort();
        resolve(null);
      }, timeoutMs);
      timer.unref();
    });
    results = await Promise.race([run, timeout]);
    if (!results) {
      run.catch(() => {});
      const timedOut: CheckResult[] = targets.map((t) => ({
        target: t.raw,
        repo: t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : null,
        ...(t.kind === "npm" ? { npmPackage: t.name } : {}),
        ...(t.kind === "pypi" ? { pypiPackage: t.name } : {}),
        verdict: "incomplete",
        score: 0,
        scoreBreakdown: emptyScoreBreakdown(),
        evidence: [],
        trust: [],
        coverage: { complete: false, missing: ["timeout"], reason: "fetch-errors" },
        apiCalls: 0,
        checkedAt: new Date().toISOString(),
      }));
      for (const r of timedOut) {
        stderr.write(`${incompleteNotice(r, lang)}\n`);
      }
      return spawnFn(parsed.command);
    }
  } catch (err) {
    stderr.write(`[lurecheck] ${err instanceof Error ? err.message : String(err)}\n`);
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
    uncheckedTargets,
  });

  if (decision.action === "execute") {
    for (const w of decision.warnings) {
      stderr.write(`${w}\n`);
    }
    return spawnFn(parsed.command);
  }

  if (decision.action === "block") {
    if (decision.resultsToShow.length > 0) {
      stderr.write(`${decision.resultsToShow.map((r) => formatResult(r, lang, color)).join("\n\n")}\n`);
    }
    for (const h of decision.hints) {
      stderr.write(`${h}\n`);
    }
    return decision.exitCode;
  }

  // `action === "prompt"`
  if (decision.resultsToShow.length > 0) {
    stderr.write(`${decision.resultsToShow.map((r) => formatResult(r, lang, color)).join("\n\n")}\n`);
  }
  for (const w of decision.warnings) {
    stderr.write(`${w}\n`);
  }
  const approved = await confirmFn(decision.promptText);
  if (!approved) {
    return decision.exitCodeIfDeclined;
  }
  return spawnFn(parsed.command);
}

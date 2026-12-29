import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Checker, checkerOptionsFromEnv } from "./check.js";
import { parsePositiveMs } from "./hook.js";
import { cliLangError, cliUnknownOptionsError, parseLang, shellHelpText } from "./i18n.js";
import { extractTargetsFromArgvDetailed } from "./parse-command.js";
import { detectLang, formatResult } from "./report.js";
import { evaluateRunDecision } from "./run.js";
import { EXIT_CODES, emptyScoreBreakdown } from "./score.js";
import type { CheckResult, Lang } from "./types.js";

export type ShellKind = "bash" | "zsh" | "fish" | "pwsh";

export const SUPPORTED_SHELLS: readonly ShellKind[] = ["bash", "zsh", "fish", "pwsh"];

export const MARKER_START = "# >>> lurecheck shell integration >>>";
export const MARKER_END = "# <<< lurecheck shell integration <<<";

export const DEMO_LURE_REPO = "sadougu/lurecheck-demo-lure";
export const DEMO_LURE_URL = `https://github.com/${DEMO_LURE_REPO}`;

export const WRAPPED_COMMANDS = [
  "git",
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "bun",
  "bunx",
  "pip",
  "pip3",
  "uv",
  "uvx",
  "pipx",
  "claude",
  "codex",
] as const;

const DIRECT_WRAP_COMMANDS = ["npm", "npx", "pnpm", "yarn", "bun", "bunx", "pip", "pip3", "uv", "uvx", "pipx"] as const;

const LANG_TOKEN_RE = /^[a-z]{2,3}(?:[-_][a-z0-9]{2,4})*$/i;

export function isShellKind(value: string): value is ShellKind {
  return value === "bash" || value === "zsh" || value === "fish" || value === "pwsh";
}

export function detectShell(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): ShellKind {
  const raw = env.SHELL?.trim();
  if (raw) {
    const name = basename(raw)
      .toLowerCase()
      .replace(/\.exe$/, "");
    if (name === "zsh") return "zsh";
    if (name === "fish") return "fish";
    if (name === "bash") return "bash";
    if (name === "pwsh" || name === "powershell") return "pwsh";
  }
  if (platform === "win32") return "pwsh";
  return "bash";
}

export function rcFilePath(
  shell: ShellKind,
  homeDir: string = homedir(),
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  switch (shell) {
    case "bash":
      return join(homeDir, ".bashrc");
    case "zsh":
      return join(homeDir, ".zshrc");
    case "fish":
      return join(homeDir, ".config", "fish", "config.fish");
    case "pwsh": {
      const override = env.LURECHECK_PWSH_PROFILE?.trim();
      if (override) return override;
      if (platform === "win32") {
        return join(homeDir, "Documents", "PowerShell", "Microsoft.PowerShell_profile.ps1");
      }
      return join(homeDir, ".config", "powershell", "Microsoft.PowerShell_profile.ps1");
    }
  }
}

export function generateWrapperBlock(shell: ShellKind): string {
  if (shell === "bash" || shell === "zsh") {
    const directFns = DIRECT_WRAP_COMMANDS.map((cmd) => `${cmd}() { _lurecheck_wrap ${cmd} "$@"; }`).join("\n");
    return [
      MARKER_START,
      "export LURECHECK_SHELL_WRAPPER=1",
      "_lurecheck_wrap() {",
      "  if command -v lurecheck >/dev/null 2>&1; then",
      '    command lurecheck run -- "$@"',
      "  else",
      '    command "$@"',
      "  fi",
      "}",
      "git() {",
      `  if [ "\${1:-}" = "clone" ]; then`,
      '    _lurecheck_wrap git "$@"',
      "  else",
      '    command git "$@"',
      "  fi",
      "}",
      directFns,
      "claude() {",
      `  if [ "\${1:-}" = "mcp" ] && { [ "\${2:-}" = "add" ] || [ "\${2:-}" = "add-json" ]; }; then`,
      '    _lurecheck_wrap claude "$@"',
      "  else",
      '    command claude "$@"',
      "  fi",
      "}",
      "codex() {",
      `  if [ "\${1:-}" = "mcp" ] && { [ "\${2:-}" = "add" ] || [ "\${2:-}" = "add-json" ]; }; then`,
      '    _lurecheck_wrap codex "$@"',
      "  else",
      '    command codex "$@"',
      "  fi",
      "}",
      MARKER_END,
    ].join("\n");
  }

  if (shell === "fish") {
    const directFns = DIRECT_WRAP_COMMANDS.map(
      (cmd) => `function ${cmd} --wraps ${cmd}; _lurecheck_wrap ${cmd} $argv; end`,
    ).join("\n");
    return [
      MARKER_START,
      "set -gx LURECHECK_SHELL_WRAPPER 1",
      "function _lurecheck_wrap",
      "    if command -q lurecheck",
      "        command lurecheck run -- $argv",
      "    else",
      "        command $argv",
      "    end",
      "end",
      "function git --wraps git",
      '    if test (count $argv) -ge 1; and test "$argv[1]" = "clone"',
      "        _lurecheck_wrap git $argv",
      "    else",
      "        command git $argv",
      "    end",
      "end",
      directFns,
      "function claude --wraps claude",
      '    if test (count $argv) -ge 2; and test "$argv[1]" = "mcp"; and begin; test "$argv[2]" = "add"; or test "$argv[2]" = "add-json"; end',
      "        _lurecheck_wrap claude $argv",
      "    else",
      "        command claude $argv",
      "    end",
      "end",
      "function codex --wraps codex",
      '    if test (count $argv) -ge 2; and test "$argv[1]" = "mcp"; and begin; test "$argv[2]" = "add"; or test "$argv[2]" = "add-json"; end',
      "        _lurecheck_wrap codex $argv",
      "    else",
      "        command codex $argv",
      "    end",
      "end",
      MARKER_END,
    ].join("\n");
  }

  // PowerShell (`pwsh`)
  const directFns = DIRECT_WRAP_COMMANDS.map(
    (cmd) => `function ${cmd} { Invoke-LurecheckWrap -CommandName "${cmd}" -CommandArgs $args }`,
  ).join("\n");
  return [
    MARKER_START,
    '$env:LURECHECK_SHELL_WRAPPER = "1"',
    "function Invoke-LurecheckWrap {",
    "    param(",
    "        [Parameter(Mandatory = $true)][string]$CommandName,",
    "        [string[]]$CommandArgs = @()",
    "    )",
    '    $lurecheckBin = Get-Command -Name "lurecheck" -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1',
    "    if ($lurecheckBin) {",
    "        & $lurecheckBin.Source run -- $CommandName @CommandArgs",
    "    } else {",
    "        $native = Get-Command -Name $CommandName -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1",
    "        if ($native) { & $native.Source @CommandArgs }",
    "    }",
    "}",
    "function Invoke-LurecheckNative {",
    "    param(",
    "        [Parameter(Mandatory = $true)][string]$CommandName,",
    "        [string[]]$CommandArgs = @()",
    "    )",
    "    $native = Get-Command -Name $CommandName -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1",
    "    if ($native) { & $native.Source @CommandArgs }",
    "}",
    "function git {",
    '    if ($args.Count -ge 1 -and $args[0] -eq "clone") {',
    '        Invoke-LurecheckWrap -CommandName "git" -CommandArgs $args',
    "    } else {",
    '        Invoke-LurecheckNative -CommandName "git" -CommandArgs $args',
    "    }",
    "}",
    directFns,
    "function claude {",
    '    if ($args.Count -ge 2 -and $args[0] -eq "mcp" -and ($args[1] -eq "add" -or $args[1] -eq "add-json")) {',
    '        Invoke-LurecheckWrap -CommandName "claude" -CommandArgs $args',
    "    } else {",
    '        Invoke-LurecheckNative -CommandName "claude" -CommandArgs $args',
    "    }",
    "}",
    "function codex {",
    '    if ($args.Count -ge 2 -and $args[0] -eq "mcp" -and ($args[1] -eq "add" -or $args[1] -eq "add-json")) {',
    '        Invoke-LurecheckWrap -CommandName "codex" -CommandArgs $args',
    "    } else {",
    '        Invoke-LurecheckNative -CommandName "codex" -CommandArgs $args',
    "    }",
    "}",
    MARKER_END,
  ].join("\n");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const MARKER_BLOCK_RE = new RegExp(`${escapeRegExp(MARKER_START)}[\\s\\S]*?${escapeRegExp(MARKER_END)}`, "m");
const MARKER_BLOCK_REMOVE_RE = new RegExp(
  `${escapeRegExp(MARKER_START)}[\\s\\S]*?${escapeRegExp(MARKER_END)}\\r?\\n?`,
  "m",
);

export function hasWrapperBlock(content: string): boolean {
  return MARKER_BLOCK_RE.test(content);
}

export function upsertWrapperBlock(existing: string, block: string, eol?: "\n" | "\r\n"): string {
  const lineEnding: "\n" | "\r\n" = eol ?? (existing.includes("\r\n") ? "\r\n" : "\n");
  const normalizedBlock = block.replace(/\r?\n/g, lineEnding);

  if (MARKER_BLOCK_RE.test(existing)) {
    return existing.replace(MARKER_BLOCK_RE, () => normalizedBlock);
  }

  if (existing.length === 0) {
    return `${normalizedBlock}${lineEnding}`;
  }

  const sep = existing.endsWith("\n") ? "" : lineEnding;
  return `${existing}${sep}${normalizedBlock}${lineEnding}`;
}

export function removeWrapperBlock(existing: string): { content: string; removed: boolean } {
  if (!MARKER_BLOCK_RE.test(existing)) {
    return { content: existing, removed: false };
  }
  const content = existing.replace(MARKER_BLOCK_REMOVE_RE, "");
  return { content, removed: true };
}

function reloadHint(shell: ShellKind, rcPath: string, lang: Lang): string {
  const cmd = shell === "pwsh" ? `. "${rcPath}"` : `source "${rcPath}"`;
  return lang === "zh" ? `请重新打开终端或运行：${cmd}` : `Open a new shell or run: ${cmd}`;
}

type LangError = { kind: "missing" } | { kind: "unsupported"; value: string };
type ShellError = { kind: "missing" } | { kind: "invalid"; value: string };

interface ParsedShellArgs {
  subcommand: string | null;
  shell: ShellKind | null;
  shellError: ShellError | null;
  dryRun: boolean;
  offline: boolean;
  lang: Lang | null;
  langError: LangError | null;
  help: boolean;
  unknown: string[];
  extraPositional: string[];
}

function parseShellArgs(argv: string[]): ParsedShellArgs {
  const parsed: ParsedShellArgs = {
    subcommand: null,
    shell: null,
    shellError: null,
    dryRun: false,
    offline: false,
    lang: null,
    langError: null,
    help: false,
    unknown: [],
    extraPositional: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") {
      parsed.help = true;
    } else if (a === "--dry-run") {
      parsed.dryRun = true;
    } else if (a === "--offline") {
      parsed.offline = true;
    } else if (a === "--shell") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        parsed.shellError = { kind: "missing" };
      } else {
        i++;
        const v = next.trim().toLowerCase();
        if (isShellKind(v)) {
          parsed.shell = v;
          parsed.shellError = null;
        } else {
          parsed.shellError = { kind: "invalid", value: next };
        }
      }
    } else if (a.startsWith("--shell=")) {
      const raw = a.slice(8);
      const v = raw.trim().toLowerCase();
      if (!v) {
        parsed.shellError = { kind: "missing" };
      } else if (isShellKind(v)) {
        parsed.shell = v;
        parsed.shellError = null;
      } else {
        parsed.shellError = { kind: "invalid", value: raw };
      }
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
    } else if (a.startsWith("-")) {
      parsed.unknown.push(a);
    } else if (parsed.subcommand === null) {
      parsed.subcommand = a;
    } else {
      parsed.extraPositional.push(a);
    }
  }

  return parsed;
}

function invalidShellError(err: ShellError, lang: Lang): string {
  if (err.kind === "missing") {
    return lang === "zh"
      ? `lurecheck shell: --shell 需要指定 Shell 名称（可选：${SUPPORTED_SHELLS.join("、")}）。`
      : `lurecheck shell: --shell requires a value (supported: ${SUPPORTED_SHELLS.join(", ")}).`;
  }
  return lang === "zh"
    ? `lurecheck shell: 不支持的 --shell "${err.value}"（可选：${SUPPORTED_SHELLS.join("、")}）。`
    : `lurecheck shell: invalid --shell "${err.value}" (supported: ${SUPPORTED_SHELLS.join(", ")}).`;
}

function syntheticDemoLureResult(): CheckResult {
  const breakdown = {
    ...emptyScoreBreakdown(),
    riskTotal: 100,
    critical: true,
  };
  return {
    target: DEMO_LURE_URL,
    repo: DEMO_LURE_REPO,
    verdict: "high",
    score: 100,
    scoreBreakdown: breakdown,
    evidence: [
      {
        ruleId: "SYNTHETIC_VERIFY",
        severity: "critical",
        weight: 100,
        title: {
          en: "Offline verification test lure",
          zh: "离线验证测试诱饵",
        },
        detail: {
          en: "Synthetic high-risk verdict used by `lurecheck shell verify --offline` to confirm blocking.",
          zh: "由 `lurecheck shell verify --offline` 生成的离线高风险合成结论，用于验证拦截链路。",
        },
      },
    ],
    trust: [],
    coverage: { complete: true, missing: [] },
    apiCalls: 0,
    checkedAt: new Date().toISOString(),
  };
}

export interface ShellDeps {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  checker?: Checker;
  stdout?: Pick<NodeJS.WriteStream, "write">;
  stderr?: Pick<NodeJS.WriteStream, "write">;
  timeoutMs?: number;
}

export async function runShell(argv: string[], deps: ShellDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const homeDir = deps.homeDir ?? homedir();
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;

  const parsed = parseShellArgs(argv);
  const lang = parsed.lang ?? detectLang(null, env);

  if (parsed.help || parsed.subcommand === null) {
    stdout.write(`${shellHelpText(lang)}\n`);
    return 0;
  }

  if (parsed.langError) {
    stderr.write(
      `${cliLangError("shell", parsed.langError.kind === "missing" ? null : parsed.langError.value, lang)}\n`,
    );
    return 1;
  }

  if (parsed.shellError) {
    stderr.write(`${invalidShellError(parsed.shellError, lang)}\n`);
    return 1;
  }

  const sub = parsed.subcommand;
  if (sub !== "setup" && sub !== "teardown" && sub !== "verify") {
    const msg =
      lang === "zh"
        ? `lurecheck shell: 未知子命令 "${sub}"（可选：setup、teardown、verify）。`
        : `lurecheck shell: unknown subcommand "${sub}" (expected setup, teardown, or verify).`;
    stderr.write(`${msg}\n`);
    return 1;
  }

  const unknown = [...parsed.unknown];
  if (parsed.dryRun && sub !== "setup") unknown.push("--dry-run");
  if (parsed.offline && sub !== "verify") unknown.push("--offline");
  if (unknown.length > 0) {
    stderr.write(`${cliUnknownOptionsError(`shell ${sub}`, unknown, lang)}\n`);
    return 1;
  }

  if (parsed.extraPositional.length > 0) {
    const msg =
      lang === "zh"
        ? `lurecheck shell ${sub}: 多余的参数：${parsed.extraPositional.join(" ")}`
        : `lurecheck shell ${sub}: unexpected argument(s): ${parsed.extraPositional.join(" ")}`;
    stderr.write(`${msg}\n`);
    return 1;
  }

  const shell = parsed.shell ?? detectShell(env, platform);
  const targetPath = rcFilePath(shell, homeDir, env, platform);

  if (sub === "setup") {
    const block = generateWrapperBlock(shell);
    if (parsed.dryRun) {
      stdout.write(`${block}\n`);
      return 0;
    }
    const existed = existsSync(targetPath);
    const existing = existed ? readFileSync(targetPath, "utf8") : "";
    const alreadyPresent = hasWrapperBlock(existing);
    const eol: "\n" | "\r\n" = existing.includes("\r\n")
      ? "\r\n"
      : shell === "pwsh" && platform === "win32"
        ? "\r\n"
        : "\n";
    const next = upsertWrapperBlock(existing, block, eol);
    mkdirSync(dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, next, "utf8");
    const statusLine = alreadyPresent
      ? lang === "zh"
        ? `✓ 已更新 ${shell} 包装器配置：${targetPath}`
        : `✓ Updated lurecheck shell wrappers for ${shell} in ${targetPath}`
      : lang === "zh"
        ? `✓ 已安装 ${shell} 包装器配置：${targetPath}`
        : `✓ Installed lurecheck shell wrappers for ${shell} in ${targetPath}`;
    stdout.write(`${statusLine}\n${reloadHint(shell, targetPath, lang)}\n`);
    return 0;
  }

  if (sub === "teardown") {
    if (!existsSync(targetPath)) {
      const msg =
        lang === "zh"
          ? `未找到 ${shell} 配置文件（${targetPath}），无需卸载。`
          : `No ${shell} config file found at ${targetPath}; nothing to remove.`;
      stdout.write(`${msg}\n`);
      return 0;
    }
    const existing = readFileSync(targetPath, "utf8");
    const { content, removed } = removeWrapperBlock(existing);
    if (!removed) {
      const msg =
        lang === "zh"
          ? `在 ${targetPath} 中未找到 lurecheck 包装器区块。`
          : `No lurecheck shell wrapper block found in ${targetPath}.`;
      stdout.write(`${msg}\n`);
      return 0;
    }
    writeFileSync(targetPath, content, "utf8");
    const msg =
      lang === "zh"
        ? `✓ 已从 ${targetPath} 移除 lurecheck 包装器区块。`
        : `✓ Removed lurecheck shell wrapper block from ${targetPath}.`;
    stdout.write(`${msg}\n${reloadHint(shell, targetPath, lang)}\n`);
    return 0;
  }

  // `sub === "verify"`
  const active = env.LURECHECK_SHELL_WRAPPER === "1";
  const installed = existsSync(targetPath) && hasWrapperBlock(readFileSync(targetPath, "utf8"));

  if (!active) {
    if (installed) {
      const msg =
        lang === "zh"
          ? `✖ Shell 包装器已写入 ${targetPath}，但当前终端会话尚未加载。\n  ${reloadHint(shell, targetPath, lang)}\n  然后重新运行：lurecheck shell verify`
          : `✖ Shell wrappers are installed in ${targetPath}, but not active in this shell session.\n  ${reloadHint(shell, targetPath, lang)}\n  Then run: lurecheck shell verify`;
      stderr.write(`${msg}\n`);
    } else {
      const msg =
        lang === "zh"
          ? `✖ 未检测到激活的 lurecheck Shell 包装器（${shell}）。\n  请先运行：lurecheck shell setup --shell ${shell}\n  然后重新打开终端并运行：lurecheck shell verify`
          : `✖ lurecheck shell wrappers are not active for ${shell}.\n  Run: lurecheck shell setup --shell ${shell}\n  Then open a new shell and run: lurecheck shell verify`;
      stderr.write(`${msg}\n`);
    }
    return 1;
  }

  const demoCmd = ["git", "clone", DEMO_LURE_URL];
  const extracted = extractTargetsFromArgvDetailed(demoCmd, { skipCommon: false });
  if (extracted.targets.length === 0) {
    stderr.write("✖ Internal error: failed to extract target from demo verification command.\n");
    return 1;
  }

  let checkResult: CheckResult;
  if (parsed.offline) {
    checkResult = syntheticDemoLureResult();
  } else {
    const ownedChecker = !deps.checker;
    const checker = deps.checker ?? new Checker(checkerOptionsFromEnv(env));
    const timeoutMs = deps.timeoutMs ?? parsePositiveMs(env.LURECHECK_HOOK_TIMEOUT_MS, 15000);
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const run = checker.check(extracted.targets[0]!, { signal: ac.signal });
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          ac.abort();
          resolve(null);
        }, timeoutMs);
        timer.unref();
      });
      const res = await Promise.race([run, timeout]);
      if (!res) {
        run.catch(() => {});
        const msg =
          lang === "zh"
            ? "✖ 验证检查超时。请检查网络连接，或使用 `lurecheck shell verify --offline` 进行离线验证。"
            : "✖ Live verification check timed out. Check network connectivity or run `lurecheck shell verify --offline`.";
        stderr.write(`${msg}\n`);
        return 1;
      }
      checkResult = res;
    } catch (err) {
      stderr.write(`✖ ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    } finally {
      clearTimeout(timer);
      if (ownedChecker) checker.dispose();
    }
  }

  const decision = evaluateRunDecision([checkResult], {
    lang,
    isTTY: false,
    highAction: "deny",
    allow: new Set(),
  });

  if (decision.action !== "block" || decision.exitCode !== EXIT_CODES.high) {
    const msg =
      lang === "zh"
        ? `✖ 验证未得到预期的拦截结论（当前结论：${checkResult.verdict}）。如需离线验证，请运行 \`lurecheck shell verify --offline\`。`
        : `✖ Verification check did not return a blocking verdict (got: ${checkResult.verdict}). Run \`lurecheck shell verify --offline\` for an offline check.`;
    stderr.write(`${msg}\n`);
    return 1;
  }

  const color = !env.NO_COLOR && Boolean(process.stdout.isTTY);
  const modeLabel = parsed.offline
    ? lang === "zh"
      ? "离线合成测试"
      : "offline synthetic check"
    : lang === "zh"
      ? "实时端到端测试"
      : "live end-to-end check";
  const passHeader =
    lang === "zh"
      ? `✓ PASS：${shell} 包装器已激活，安全拦截测试通过（${modeLabel}，退出码 ${decision.exitCode}）。`
      : `✓ PASS: lurecheck shell wrappers are active for ${shell} and blocked the demo lure (${modeLabel}, exit code ${decision.exitCode}).`;
  stdout.write(`${passHeader}\n\n${formatResult(checkResult, lang, color)}\n`);
  return 0;
}

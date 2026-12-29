import {
  evaluateRunDecision
} from "./chunk-CORT4W7V.mjs";
import {
  parsePositiveMs
} from "./chunk-CPN7CWYW.mjs";
import {
  detectLang,
  formatResult
} from "./chunk-6ELAEG63.mjs";
import {
  Checker,
  EXIT_CODES,
  checkerOptionsFromEnv,
  cliLangError,
  cliUnknownOptionsError,
  emptyScoreBreakdown,
  extractTargetsFromArgvDetailed,
  parseLang,
  shellHelpText
} from "./chunk-KHXIOQPP.mjs";

// src/shell.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { homedir } from "os";
import { basename, dirname, join } from "path";
var SUPPORTED_SHELLS = ["bash", "zsh", "fish", "pwsh"];
var MARKER_START = "# >>> lurecheck shell integration >>>";
var MARKER_END = "# <<< lurecheck shell integration <<<";
var DEMO_LURE_REPO = "sadougu/lurecheck-demo-lure";
var DEMO_LURE_URL = `https://github.com/${DEMO_LURE_REPO}`;
var WRAPPED_COMMANDS = [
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
  "codex"
];
var DIRECT_WRAP_COMMANDS = ["npm", "npx", "pnpm", "yarn", "bun", "bunx", "pip", "pip3", "uv", "uvx", "pipx"];
var LANG_TOKEN_RE = /^[a-z]{2,3}(?:[-_][a-z0-9]{2,4})*$/i;
function isShellKind(value) {
  return value === "bash" || value === "zsh" || value === "fish" || value === "pwsh";
}
function detectShell(env = process.env, platform = process.platform) {
  const raw = env.SHELL?.trim();
  if (raw) {
    const name = basename(raw).toLowerCase().replace(/\.exe$/, "");
    if (name === "zsh") return "zsh";
    if (name === "fish") return "fish";
    if (name === "bash") return "bash";
    if (name === "pwsh" || name === "powershell") return "pwsh";
  }
  if (platform === "win32") return "pwsh";
  return "bash";
}
function rcFilePath(shell, homeDir = homedir(), env = process.env, platform = process.platform) {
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
function generateWrapperBlock(shell) {
  if (shell === "bash" || shell === "zsh") {
    const directFns2 = DIRECT_WRAP_COMMANDS.map((cmd) => `${cmd}() { _lurecheck_wrap ${cmd} "$@"; }`).join("\n");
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
      directFns2,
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
      MARKER_END
    ].join("\n");
  }
  if (shell === "fish") {
    const directFns2 = DIRECT_WRAP_COMMANDS.map(
      (cmd) => `function ${cmd} --wraps ${cmd}; _lurecheck_wrap ${cmd} $argv; end`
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
      directFns2,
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
      MARKER_END
    ].join("\n");
  }
  const directFns = DIRECT_WRAP_COMMANDS.map(
    (cmd) => `function ${cmd} { Invoke-LurecheckWrap -CommandName "${cmd}" -CommandArgs $args }`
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
    MARKER_END
  ].join("\n");
}
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
var MARKER_BLOCK_RE = new RegExp(`${escapeRegExp(MARKER_START)}[\\s\\S]*?${escapeRegExp(MARKER_END)}`, "m");
var MARKER_BLOCK_REMOVE_RE = new RegExp(
  `${escapeRegExp(MARKER_START)}[\\s\\S]*?${escapeRegExp(MARKER_END)}\\r?\\n?`,
  "m"
);
function hasWrapperBlock(content) {
  return MARKER_BLOCK_RE.test(content);
}
function upsertWrapperBlock(existing, block, eol) {
  const lineEnding = eol ?? (existing.includes("\r\n") ? "\r\n" : "\n");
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
function removeWrapperBlock(existing) {
  if (!MARKER_BLOCK_RE.test(existing)) {
    return { content: existing, removed: false };
  }
  const content = existing.replace(MARKER_BLOCK_REMOVE_RE, "");
  return { content, removed: true };
}
function reloadHint(shell, rcPath, lang) {
  const cmd = shell === "pwsh" ? `. "${rcPath}"` : `source "${rcPath}"`;
  return lang === "zh" ? `\u8BF7\u91CD\u65B0\u6253\u5F00\u7EC8\u7AEF\u6216\u8FD0\u884C\uFF1A${cmd}` : `Open a new shell or run: ${cmd}`;
}
function parseShellArgs(argv) {
  const parsed = {
    subcommand: null,
    shell: null,
    shellError: null,
    dryRun: false,
    offline: false,
    lang: null,
    langError: null,
    help: false,
    unknown: [],
    extraPositional: []
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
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
function invalidShellError(err, lang) {
  if (err.kind === "missing") {
    return lang === "zh" ? `lurecheck shell: --shell \u9700\u8981\u6307\u5B9A Shell \u540D\u79F0\uFF08\u53EF\u9009\uFF1A${SUPPORTED_SHELLS.join("\u3001")}\uFF09\u3002` : `lurecheck shell: --shell requires a value (supported: ${SUPPORTED_SHELLS.join(", ")}).`;
  }
  return lang === "zh" ? `lurecheck shell: \u4E0D\u652F\u6301\u7684 --shell "${err.value}"\uFF08\u53EF\u9009\uFF1A${SUPPORTED_SHELLS.join("\u3001")}\uFF09\u3002` : `lurecheck shell: invalid --shell "${err.value}" (supported: ${SUPPORTED_SHELLS.join(", ")}).`;
}
function syntheticDemoLureResult() {
  const breakdown = {
    ...emptyScoreBreakdown(),
    riskTotal: 100,
    critical: true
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
          zh: "\u79BB\u7EBF\u9A8C\u8BC1\u6D4B\u8BD5\u8BF1\u9975"
        },
        detail: {
          en: "Synthetic high-risk verdict used by `lurecheck shell verify --offline` to confirm blocking.",
          zh: "\u7531 `lurecheck shell verify --offline` \u751F\u6210\u7684\u79BB\u7EBF\u9AD8\u98CE\u9669\u5408\u6210\u7ED3\u8BBA\uFF0C\u7528\u4E8E\u9A8C\u8BC1\u62E6\u622A\u94FE\u8DEF\u3002"
        }
      }
    ],
    trust: [],
    coverage: { complete: true, missing: [] },
    apiCalls: 0,
    checkedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
}
async function runShell(argv, deps = {}) {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const homeDir = deps.homeDir ?? homedir();
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const parsed = parseShellArgs(argv);
  const lang = parsed.lang ?? detectLang(null, env);
  if (parsed.help || parsed.subcommand === null) {
    stdout.write(`${shellHelpText(lang)}
`);
    return 0;
  }
  if (parsed.langError) {
    stderr.write(
      `${cliLangError("shell", parsed.langError.kind === "missing" ? null : parsed.langError.value, lang)}
`
    );
    return 1;
  }
  if (parsed.shellError) {
    stderr.write(`${invalidShellError(parsed.shellError, lang)}
`);
    return 1;
  }
  const sub = parsed.subcommand;
  if (sub !== "setup" && sub !== "teardown" && sub !== "verify") {
    const msg = lang === "zh" ? `lurecheck shell: \u672A\u77E5\u5B50\u547D\u4EE4 "${sub}"\uFF08\u53EF\u9009\uFF1Asetup\u3001teardown\u3001verify\uFF09\u3002` : `lurecheck shell: unknown subcommand "${sub}" (expected setup, teardown, or verify).`;
    stderr.write(`${msg}
`);
    return 1;
  }
  const unknown = [...parsed.unknown];
  if (parsed.dryRun && sub !== "setup") unknown.push("--dry-run");
  if (parsed.offline && sub !== "verify") unknown.push("--offline");
  if (unknown.length > 0) {
    stderr.write(`${cliUnknownOptionsError(`shell ${sub}`, unknown, lang)}
`);
    return 1;
  }
  if (parsed.extraPositional.length > 0) {
    const msg = lang === "zh" ? `lurecheck shell ${sub}: \u591A\u4F59\u7684\u53C2\u6570\uFF1A${parsed.extraPositional.join(" ")}` : `lurecheck shell ${sub}: unexpected argument(s): ${parsed.extraPositional.join(" ")}`;
    stderr.write(`${msg}
`);
    return 1;
  }
  const shell = parsed.shell ?? detectShell(env, platform);
  const targetPath = rcFilePath(shell, homeDir, env, platform);
  if (sub === "setup") {
    const block = generateWrapperBlock(shell);
    if (parsed.dryRun) {
      stdout.write(`${block}
`);
      return 0;
    }
    const existed = existsSync(targetPath);
    const existing = existed ? readFileSync(targetPath, "utf8") : "";
    const alreadyPresent = hasWrapperBlock(existing);
    const eol = existing.includes("\r\n") ? "\r\n" : shell === "pwsh" && platform === "win32" ? "\r\n" : "\n";
    const next = upsertWrapperBlock(existing, block, eol);
    mkdirSync(dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, next, "utf8");
    const statusLine = alreadyPresent ? lang === "zh" ? `\u2713 \u5DF2\u66F4\u65B0 ${shell} \u5305\u88C5\u5668\u914D\u7F6E\uFF1A${targetPath}` : `\u2713 Updated lurecheck shell wrappers for ${shell} in ${targetPath}` : lang === "zh" ? `\u2713 \u5DF2\u5B89\u88C5 ${shell} \u5305\u88C5\u5668\u914D\u7F6E\uFF1A${targetPath}` : `\u2713 Installed lurecheck shell wrappers for ${shell} in ${targetPath}`;
    stdout.write(`${statusLine}
${reloadHint(shell, targetPath, lang)}
`);
    return 0;
  }
  if (sub === "teardown") {
    if (!existsSync(targetPath)) {
      const msg2 = lang === "zh" ? `\u672A\u627E\u5230 ${shell} \u914D\u7F6E\u6587\u4EF6\uFF08${targetPath}\uFF09\uFF0C\u65E0\u9700\u5378\u8F7D\u3002` : `No ${shell} config file found at ${targetPath}; nothing to remove.`;
      stdout.write(`${msg2}
`);
      return 0;
    }
    const existing = readFileSync(targetPath, "utf8");
    const { content, removed } = removeWrapperBlock(existing);
    if (!removed) {
      const msg2 = lang === "zh" ? `\u5728 ${targetPath} \u4E2D\u672A\u627E\u5230 lurecheck \u5305\u88C5\u5668\u533A\u5757\u3002` : `No lurecheck shell wrapper block found in ${targetPath}.`;
      stdout.write(`${msg2}
`);
      return 0;
    }
    writeFileSync(targetPath, content, "utf8");
    const msg = lang === "zh" ? `\u2713 \u5DF2\u4ECE ${targetPath} \u79FB\u9664 lurecheck \u5305\u88C5\u5668\u533A\u5757\u3002` : `\u2713 Removed lurecheck shell wrapper block from ${targetPath}.`;
    stdout.write(`${msg}
${reloadHint(shell, targetPath, lang)}
`);
    return 0;
  }
  const active = env.LURECHECK_SHELL_WRAPPER === "1";
  const installed = existsSync(targetPath) && hasWrapperBlock(readFileSync(targetPath, "utf8"));
  if (!active) {
    if (installed) {
      const msg = lang === "zh" ? `\u2716 Shell \u5305\u88C5\u5668\u5DF2\u5199\u5165 ${targetPath}\uFF0C\u4F46\u5F53\u524D\u7EC8\u7AEF\u4F1A\u8BDD\u5C1A\u672A\u52A0\u8F7D\u3002
  ${reloadHint(shell, targetPath, lang)}
  \u7136\u540E\u91CD\u65B0\u8FD0\u884C\uFF1Alurecheck shell verify` : `\u2716 Shell wrappers are installed in ${targetPath}, but not active in this shell session.
  ${reloadHint(shell, targetPath, lang)}
  Then run: lurecheck shell verify`;
      stderr.write(`${msg}
`);
    } else {
      const msg = lang === "zh" ? `\u2716 \u672A\u68C0\u6D4B\u5230\u6FC0\u6D3B\u7684 lurecheck Shell \u5305\u88C5\u5668\uFF08${shell}\uFF09\u3002
  \u8BF7\u5148\u8FD0\u884C\uFF1Alurecheck shell setup --shell ${shell}
  \u7136\u540E\u91CD\u65B0\u6253\u5F00\u7EC8\u7AEF\u5E76\u8FD0\u884C\uFF1Alurecheck shell verify` : `\u2716 lurecheck shell wrappers are not active for ${shell}.
  Run: lurecheck shell setup --shell ${shell}
  Then open a new shell and run: lurecheck shell verify`;
      stderr.write(`${msg}
`);
    }
    return 1;
  }
  const demoCmd = ["git", "clone", DEMO_LURE_URL];
  const extracted = extractTargetsFromArgvDetailed(demoCmd, { skipCommon: false });
  if (extracted.targets.length === 0) {
    stderr.write("\u2716 Internal error: failed to extract target from demo verification command.\n");
    return 1;
  }
  let checkResult;
  if (parsed.offline) {
    checkResult = syntheticDemoLureResult();
  } else {
    const ownedChecker = !deps.checker;
    const checker = deps.checker ?? new Checker(checkerOptionsFromEnv(env));
    const timeoutMs = deps.timeoutMs ?? parsePositiveMs(env.LURECHECK_HOOK_TIMEOUT_MS, 15e3);
    const ac = new AbortController();
    let timer;
    try {
      const run = checker.check(extracted.targets[0], { signal: ac.signal });
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => {
          ac.abort();
          resolve(null);
        }, timeoutMs);
        timer.unref();
      });
      const res = await Promise.race([run, timeout]);
      if (!res) {
        run.catch(() => {
        });
        const msg = lang === "zh" ? "\u2716 \u9A8C\u8BC1\u68C0\u67E5\u8D85\u65F6\u3002\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5\uFF0C\u6216\u4F7F\u7528 `lurecheck shell verify --offline` \u8FDB\u884C\u79BB\u7EBF\u9A8C\u8BC1\u3002" : "\u2716 Live verification check timed out. Check network connectivity or run `lurecheck shell verify --offline`.";
        stderr.write(`${msg}
`);
        return 1;
      }
      checkResult = res;
    } catch (err) {
      stderr.write(`\u2716 ${err instanceof Error ? err.message : String(err)}
`);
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
    allow: /* @__PURE__ */ new Set()
  });
  if (decision.action !== "block" || decision.exitCode !== EXIT_CODES.high) {
    const msg = lang === "zh" ? `\u2716 \u9A8C\u8BC1\u672A\u5F97\u5230\u9884\u671F\u7684\u62E6\u622A\u7ED3\u8BBA\uFF08\u5F53\u524D\u7ED3\u8BBA\uFF1A${checkResult.verdict}\uFF09\u3002\u5982\u9700\u79BB\u7EBF\u9A8C\u8BC1\uFF0C\u8BF7\u8FD0\u884C \`lurecheck shell verify --offline\`\u3002` : `\u2716 Verification check did not return a blocking verdict (got: ${checkResult.verdict}). Run \`lurecheck shell verify --offline\` for an offline check.`;
    stderr.write(`${msg}
`);
    return 1;
  }
  const color = !env.NO_COLOR && Boolean(process.stdout.isTTY);
  const modeLabel = parsed.offline ? lang === "zh" ? "\u79BB\u7EBF\u5408\u6210\u6D4B\u8BD5" : "offline synthetic check" : lang === "zh" ? "\u5B9E\u65F6\u7AEF\u5230\u7AEF\u6D4B\u8BD5" : "live end-to-end check";
  const passHeader = lang === "zh" ? `\u2713 PASS\uFF1A${shell} \u5305\u88C5\u5668\u5DF2\u6FC0\u6D3B\uFF0C\u5B89\u5168\u62E6\u622A\u6D4B\u8BD5\u901A\u8FC7\uFF08${modeLabel}\uFF0C\u9000\u51FA\u7801 ${decision.exitCode}\uFF09\u3002` : `\u2713 PASS: lurecheck shell wrappers are active for ${shell} and blocked the demo lure (${modeLabel}, exit code ${decision.exitCode}).`;
  stdout.write(`${passHeader}

${formatResult(checkResult, lang, color)}
`);
  return 0;
}
export {
  DEMO_LURE_REPO,
  DEMO_LURE_URL,
  MARKER_END,
  MARKER_START,
  SUPPORTED_SHELLS,
  WRAPPED_COMMANDS,
  detectShell,
  generateWrapperBlock,
  hasWrapperBlock,
  isShellKind,
  rcFilePath,
  removeWrapperBlock,
  runShell,
  upsertWrapperBlock
};

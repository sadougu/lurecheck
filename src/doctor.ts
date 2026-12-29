import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { ConfigSyntaxError, parseJsonConfig } from "./config-parse.js";
import { discoverTokenAsync } from "./github/client.js";
import { runHookOnInput } from "./hook.js";
import {
  findBinaryOnPath,
  getAgentConfigPaths,
  isEphemeralNpxPath,
  isLurecheckHookCommand,
  type SetupAgent,
  tokenizeHookCommand,
} from "./setup.js";
import type { Lang, ScanScope } from "./types.js";

export type DoctorStatus = "pass" | "warn" | "fail";

export interface DoctorCheck {
  id: string;
  category: "hook" | "token" | "env" | "smoke-test";
  agent?: SetupAgent;
  path?: string;
  status: DoctorStatus;
  title: { en: string; zh: string };
  detail: { en: string; zh: string };
  remediation?: { en: string; zh: string };
}

export interface DoctorReport {
  scope: ScanScope;
  checkedAt: string;
  summary: {
    pass: number;
    warn: number;
    fail: number;
  };
  checks: DoctorCheck[];
}

export interface DoctorOptions {
  scope?: ScanScope;
  cwd?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Override async token discovery (mainly for deterministic tests). */
  discoverGhToken?: (env: NodeJS.ProcessEnv) => Promise<string | null>;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function basenameLower(p: string): string {
  const base = p.split(/[\\/]/).pop() ?? p;
  return base.toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
}

function usesNpxLauncher(tokens: string[]): boolean {
  if (tokens.length === 0) return false;
  const bin = basenameLower(tokens[0]!);
  if (bin === "npx" || bin === "bunx") return true;
  if ((bin === "pnpm" || bin === "yarn") && tokens[1] === "dlx") return true;
  return false;
}

function extractHookCommands(agent: SetupAgent, parsed: unknown): string[] {
  if (!isPlainObject(parsed) || !isPlainObject(parsed.hooks)) return [];
  const commands: string[] = [];
  if (agent === "cursor") {
    const list = parsed.hooks.beforeShellExecution;
    if (!Array.isArray(list)) return [];
    for (const item of list) {
      if (isPlainObject(item) && typeof item.command === "string" && isLurecheckHookCommand(item.command)) {
        commands.push(item.command);
      }
    }
    return commands;
  }
  const preToolUse = parsed.hooks.PreToolUse;
  if (!Array.isArray(preToolUse)) return [];
  for (const matcherEntry of preToolUse) {
    if (!isPlainObject(matcherEntry) || !Array.isArray(matcherEntry.hooks)) continue;
    for (const sub of matcherEntry.hooks) {
      if (isPlainObject(sub) && typeof sub.command === "string" && isLurecheckHookCommand(sub.command)) {
        commands.push(sub.command);
      }
    }
  }
  return commands;
}

function verifyCommandTarget(
  tokens: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv; platform: NodeJS.Platform },
): { ok: true; ephemeralPath?: string } | { ok: false; missingTarget: string } {
  const bin = tokens[0]!;
  const hasPathSep = bin.includes("/") || bin.includes("\\");
  if (hasPathSep) {
    const fullBin = isAbsolute(bin) ? bin : resolve(opts.cwd, bin);
    if (!existsSync(fullBin)) return { ok: false, missingTarget: bin };
  } else {
    const found = findBinaryOnPath(bin, opts.env, opts.platform);
    if (!found) return { ok: false, missingTarget: bin };
    if (isEphemeralNpxPath(found)) return { ok: true, ephemeralPath: found };
  }

  const base = basenameLower(bin);
  if (base === "node" || base === "nodejs") {
    // First non-flag token after `node` is the script path.
    const script = tokens.slice(1).find((t) => !t.startsWith("-"));
    if (script) {
      const fullScript = isAbsolute(script) ? script : resolve(opts.cwd, script);
      if (!existsSync(fullScript)) return { ok: false, missingTarget: script };
      if (isEphemeralNpxPath(fullScript)) return { ok: true, ephemeralPath: fullScript };
    }
  }
  return { ok: true };
}

function inspectHookFile(
  agent: SetupAgent,
  scopeLabel: "user" | "project",
  filePath: string,
  opts: { cwd: string; env: NodeJS.ProcessEnv; platform: NodeJS.Platform },
): DoctorCheck {
  const agentName = agent === "cursor" ? "Cursor" : "Codex";
  const setupCmd = scopeLabel === "project" ? `lurecheck setup ${agent} --scope project` : `lurecheck setup ${agent}`;
  const id = `hook:${agent}:${scopeLabel}`;

  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code ?? "unreadable";
    return {
      id,
      category: "hook",
      agent,
      path: filePath,
      status: "fail",
      title: { en: `${agentName} hook (${scopeLabel})`, zh: `${agentName} 钩子（${scopeLabel}）` },
      detail: {
        en: `Cannot read ${filePath} (${code}).`,
        zh: `无法读取 ${filePath}（${code}）。`,
      },
      remediation: {
        en: `Check file permissions or re-run \`${setupCmd}\`.`,
        zh: `请检查文件权限或重新运行 \`${setupCmd}\`。`,
      },
    };
  }

  let parsed: unknown;
  try {
    parsed = parseJsonConfig(content);
  } catch (err) {
    const msg = err instanceof ConfigSyntaxError ? err.message : "syntax error";
    return {
      id,
      category: "hook",
      agent,
      path: filePath,
      status: "fail",
      title: { en: `${agentName} hook (${scopeLabel})`, zh: `${agentName} 钩子（${scopeLabel}）` },
      detail: {
        en: `Invalid JSON in ${filePath} (${msg}).`,
        zh: `${filePath} 的 JSON 语法无效（${msg}）。`,
      },
      remediation: {
        en: `Fix the JSON syntax in ${filePath}, then run \`${setupCmd}\`.`,
        zh: `请修复 ${filePath} 中的 JSON 语法错误，然后运行 \`${setupCmd}\`。`,
      },
    };
  }

  const commands = extractHookCommands(agent, parsed);
  if (commands.length === 0) {
    return {
      id,
      category: "hook",
      agent,
      path: filePath,
      status: "warn",
      title: { en: `${agentName} hook (${scopeLabel})`, zh: `${agentName} 钩子（${scopeLabel}）` },
      detail: {
        en: `${filePath} exists, but no lurecheck hook entry was found.`,
        zh: `${filePath} 已存在，但未找到 lurecheck 钩子条目。`,
      },
      remediation: {
        en: `Run \`${setupCmd}\` to register the hook.`,
        zh: `运行 \`${setupCmd}\` 注册钩子。`,
      },
    };
  }

  for (const cmd of commands) {
    const tokens = tokenizeHookCommand(cmd);
    if (usesNpxLauncher(tokens)) {
      return {
        id,
        category: "hook",
        agent,
        path: filePath,
        status: "warn",
        title: { en: `${agentName} hook (${scopeLabel})`, zh: `${agentName} 钩子（${scopeLabel}）` },
        detail: {
          en: `Hook in ${filePath} uses \`npx\` / \`dlx\`, adding ~650ms+ startup overhead per command.`,
          zh: `${filePath} 中的钩子使用了 \`npx\` / \`dlx\`，每次命令都会额外增加约 650ms 以上的启动延迟。`,
        },
        remediation: {
          en: `Run \`${setupCmd}\` to switch to direct local execution.`,
          zh: `运行 \`${setupCmd}\` 切换为本地直接执行。`,
        },
      };
    }

    const verified = verifyCommandTarget(tokens, opts);
    if (!verified.ok) {
      return {
        id,
        category: "hook",
        agent,
        path: filePath,
        status: "fail",
        title: { en: `${agentName} hook (${scopeLabel})`, zh: `${agentName} 钩子（${scopeLabel}）` },
        detail: {
          en: `Configured hook target does not exist: ${verified.missingTarget} (in ${filePath}).`,
          zh: `钩子配置指向的可执行文件或脚本不存在：${verified.missingTarget}（位于 ${filePath}）。`,
        },
        remediation: {
          en: `Run \`${setupCmd}\` to update the hook to a valid local binary.`,
          zh: `运行 \`${setupCmd}\` 将钩子更新为有效的本地可执行路径。`,
        },
      };
    }

    if (verified.ephemeralPath) {
      return {
        id,
        category: "hook",
        agent,
        path: filePath,
        status: "warn",
        title: { en: `${agentName} hook (${scopeLabel})`, zh: `${agentName} 钩子（${scopeLabel}）` },
        detail: {
          en: `Hook points to a temporary npx cache path (${verified.ephemeralPath}) that may be cleared.`,
          zh: `钩子指向临时 npx 缓存路径（${verified.ephemeralPath}），缓存清理后可能失效。`,
        },
        remediation: {
          en: `Install globally (\`npm install -g lurecheck\`) and re-run \`${setupCmd}\`.`,
          zh: `全局安装（\`npm install -g lurecheck\`）后重新运行 \`${setupCmd}\`。`,
        },
      };
    }
  }

  return {
    id,
    category: "hook",
    agent,
    path: filePath,
    status: "pass",
    title: { en: `${agentName} hook (${scopeLabel})`, zh: `${agentName} 钩子（${scopeLabel}）` },
    detail: {
      en: `Direct local hook active in ${filePath}.`,
      zh: `本地直接执行钩子已生效（${filePath}）。`,
    },
  };
}

const TOKEN_ENV_KEYS = ["LURECHECK_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"] as const;

async function checkGitHubToken(
  env: NodeJS.ProcessEnv,
  discoverGhToken: (env: NodeJS.ProcessEnv) => Promise<string | null>,
): Promise<DoctorCheck> {
  for (const key of TOKEN_ENV_KEYS) {
    if (env[key]?.trim()) {
      return {
        id: "token:github",
        category: "token",
        status: "pass",
        title: { en: "GitHub token", zh: "GitHub Token" },
        detail: {
          en: `Resolved via ${key} (5,000 requests/hour).`,
          zh: `已通过 ${key} 获取（每小时 5,000 次请求额度）。`,
        },
      };
    }
  }

  if (env.LURECHECK_NO_GH !== "1") {
    const ghToken = await discoverGhToken(env);
    if (ghToken) {
      return {
        id: "token:github",
        category: "token",
        status: "pass",
        title: { en: "GitHub token", zh: "GitHub Token" },
        detail: {
          en: "Resolved via `gh auth token` (5,000 requests/hour).",
          zh: "已通过 `gh auth token` 获取（每小时 5,000 次请求额度）。",
        },
      };
    }
  }

  return {
    id: "token:github",
    category: "token",
    status: "warn",
    title: { en: "GitHub token", zh: "GitHub Token" },
    detail: {
      en: "No GitHub token found; limited to 60 requests/hour.",
      zh: "未找到 GitHub Token，当前限额为每小时 60 次请求。",
    },
    remediation: {
      en: "Set GITHUB_TOKEN in your environment or run `gh auth login`.",
      zh: "请在环境变量中设置 GITHUB_TOKEN 或运行 `gh auth login`。",
    },
  };
}

function checkHookEnvVars(env: NodeJS.ProcessEnv): DoctorCheck {
  const active: string[] = [];
  if (env.LURECHECK_ALLOW?.trim()) active.push("LURECHECK_ALLOW");
  if (env.LURECHECK_HIGH_ACTION?.trim()) active.push(`LURECHECK_HIGH_ACTION=${env.LURECHECK_HIGH_ACTION.trim()}`);
  if (env.LURECHECK_HOOK_TIMEOUT_MS?.trim())
    active.push(`LURECHECK_HOOK_TIMEOUT_MS=${env.LURECHECK_HOOK_TIMEOUT_MS.trim()}`);

  if (active.length > 0) {
    return {
      id: "env:hook-vars",
      category: "env",
      status: "pass",
      title: { en: "Hook environment variables", zh: "钩子环境变量" },
      detail: {
        en: `Active in current shell: ${active.join(", ")}.`,
        zh: `当前环境已设置：${active.join("、")}。`,
      },
    };
  }
  return {
    id: "env:hook-vars",
    category: "env",
    status: "pass",
    title: { en: "Hook environment variables", zh: "钩子环境变量" },
    detail: {
      en: "Using defaults (LURECHECK_HIGH_ACTION=deny, LURECHECK_HOOK_TIMEOUT_MS=15000).",
      zh: "使用默认配置（LURECHECK_HIGH_ACTION=deny，LURECHECK_HOOK_TIMEOUT_MS=15000）。",
    },
  };
}

async function runOfflineSmokeTest(): Promise<DoctorCheck> {
  const start = performance.now();
  try {
    const cursorRes = await runHookOnInput(
      { hook_event_name: "beforeShellExecution", command: "git status" },
      { agent: "cursor" },
    );
    const codexRes = await runHookOnInput(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git status" } },
      { agent: "codex" },
    );
    const elapsedMs = Math.round((performance.now() - start) * 10) / 10;
    const cursorOk = cursorRes.stdout === JSON.stringify({ permission: "allow" }) && cursorRes.results.length === 0;
    const codexOk = codexRes.stdout === null && codexRes.results.length === 0;
    if (!cursorOk || !codexOk) {
      return {
        id: "smoke-test:hook",
        category: "smoke-test",
        status: "fail",
        title: { en: "Offline hook smoke test", zh: "离线钩子冒烟测试" },
        detail: {
          en: `Unexpected hook response for no-op command (${elapsedMs}ms).`,
          zh: `无害命令的钩子返回结果异常（${elapsedMs}ms）。`,
        },
        remediation: {
          en: "Reinstall lurecheck or verify your local build with `npm test`.",
          zh: "请重新安装 lurecheck 或运行 `npm test` 检查本地构建。",
        },
      };
    }
    return {
      id: "smoke-test:hook",
      category: "smoke-test",
      status: "pass",
      title: { en: "Offline hook smoke test", zh: "离线钩子冒烟测试" },
      detail: {
        en: `Cursor and Codex hook handlers passed offline no-op test in ${elapsedMs}ms.`,
        zh: `Cursor 与 Codex 钩子处理函数均通过离线无害命令测试（耗时 ${elapsedMs}ms）。`,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      id: "smoke-test:hook",
      category: "smoke-test",
      status: "fail",
      title: { en: "Offline hook smoke test", zh: "离线钩子冒烟测试" },
      detail: {
        en: `Hook smoke test threw an error: ${msg}`,
        zh: `钩子冒烟测试发生错误：${msg}`,
      },
      remediation: {
        en: "Reinstall lurecheck or check your Node.js runtime (>=20).",
        zh: "请重新安装 lurecheck 或确认 Node.js 版本（>=20）。",
      },
    };
  }
}

/** Runs read-only diagnostics on local Cursor/Codex hook configs, GitHub token resolution, and the hook handler. */
export async function runDoctor(opts: DoctorOptions = {}): Promise<DoctorReport> {
  const scope: ScanScope = opts.scope ?? "all";
  const cwd = opts.cwd ?? process.cwd();
  const homeDir = opts.homeDir ?? homedir();
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const discoverGhToken = opts.discoverGhToken ?? discoverTokenAsync;

  const checks: DoctorCheck[] = [];
  const agents: SetupAgent[] = ["cursor", "codex"];

  for (const agent of agents) {
    const agentName = agent === "cursor" ? "Cursor" : "Codex";
    const userPath = getAgentConfigPaths(agent, "user", { cwd, homeDir, env }).hooksPath;
    const projectPath = getAgentConfigPaths(agent, "project", { cwd, homeDir, env }).hooksPath;

    if (scope === "user") {
      if (existsSync(userPath)) {
        checks.push(inspectHookFile(agent, "user", userPath, { cwd, env, platform }));
      } else {
        checks.push({
          id: `hook:${agent}:user`,
          category: "hook",
          agent,
          path: userPath,
          status: "warn",
          title: { en: `${agentName} hook (user)`, zh: `${agentName} 钩子（user）` },
          detail: {
            en: `Hook config not found at ${userPath}.`,
            zh: `未在 ${userPath} 找到钩子配置文件。`,
          },
          remediation: {
            en: `Run \`lurecheck setup ${agent}\` to install the hook.`,
            zh: `运行 \`lurecheck setup ${agent}\` 安装钩子。`,
          },
        });
      }
    } else if (scope === "project") {
      if (existsSync(projectPath)) {
        checks.push(inspectHookFile(agent, "project", projectPath, { cwd, env, platform }));
      } else {
        checks.push({
          id: `hook:${agent}:project`,
          category: "hook",
          agent,
          path: projectPath,
          status: "warn",
          title: { en: `${agentName} hook (project)`, zh: `${agentName} 钩子（project）` },
          detail: {
            en: `Hook config not found at ${projectPath}.`,
            zh: `未在 ${projectPath} 找到钩子配置文件。`,
          },
          remediation: {
            en: `Run \`lurecheck setup ${agent} --scope project\` to install the project hook.`,
            zh: `运行 \`lurecheck setup ${agent} --scope project\` 安装项目级钩子。`,
          },
        });
      }
    } else {
      const hasUser = existsSync(userPath);
      const hasProject = existsSync(projectPath);
      if (hasUser) checks.push(inspectHookFile(agent, "user", userPath, { cwd, env, platform }));
      if (hasProject) checks.push(inspectHookFile(agent, "project", projectPath, { cwd, env, platform }));
      if (!hasUser && !hasProject) {
        checks.push({
          id: `hook:${agent}:missing`,
          category: "hook",
          agent,
          path: userPath,
          status: "warn",
          title: { en: `${agentName} hook`, zh: `${agentName} 钩子` },
          detail: {
            en: `No hook config found at ${userPath} or ${projectPath}.`,
            zh: `未在 ${userPath} 或 ${projectPath} 找到钩子配置。`,
          },
          remediation: {
            en: `Run \`lurecheck setup ${agent}\` to install the hook.`,
            zh: `运行 \`lurecheck setup ${agent}\` 安装钩子。`,
          },
        });
      }
    }
  }

  checks.push(await checkGitHubToken(env, discoverGhToken));
  checks.push(checkHookEnvVars(env));
  checks.push(await runOfflineSmokeTest());

  const summary = {
    pass: checks.filter((c) => c.status === "pass").length,
    warn: checks.filter((c) => c.status === "warn").length,
    fail: checks.filter((c) => c.status === "fail").length,
  };

  return {
    scope,
    checkedAt: new Date().toISOString(),
    summary,
    checks,
  };
}

// ---- Human-readable formatting --------------------------------------------

const COLORS = {
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  green: "\x1b[32m",
  dim: "\x1b[2m",
  bold: "\x1b[1m",
  reset: "\x1b[0m",
};

function paint(color: keyof typeof COLORS, text: string, enabled: boolean): string {
  return enabled ? `${COLORS[color]}${text}${COLORS.reset}` : text;
}

export function formatDoctorReport(report: DoctorReport, lang: Lang, color = false): string {
  const lines: string[] = [];
  lines.push(paint("bold", `lurecheck doctor · ${report.scope}`, color));
  const summaryLine =
    lang === "zh"
      ? `${report.summary.pass} 项通过 · ${report.summary.warn} 项警告 · ${report.summary.fail} 项失败`
      : `${report.summary.pass} passed · ${report.summary.warn} warning(s) · ${report.summary.fail} failed`;
  lines.push(paint("dim", summaryLine, color));
  lines.push("");

  for (const check of report.checks) {
    const icon =
      check.status === "pass"
        ? paint("green", "✓", color)
        : check.status === "warn"
          ? paint("yellow", "!", color)
          : paint("red", "✖", color);
    lines.push(`  ${icon} ${paint("bold", check.title[lang], color)} — ${check.detail[lang]}`);
    if (check.remediation) {
      const fixLabel = lang === "zh" ? "建议：" : "Fix: ";
      lines.push(`      ${paint("dim", `${fixLabel}${check.remediation[lang]}`, color)}`);
    }
  }

  return lines.join("\n");
}

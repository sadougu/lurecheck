import type { CheckResult, FailureReason, Lang, Localized } from "./types.js";
import { sanitizeInlineText } from "./util.js";

export const SUPPORTED_LANGS: readonly Lang[] = ["en", "zh"];

/** Strictly parses an explicit language code (e.g. from `--lang`). Returns null if unsupported. */
export function parseLang(raw: string | null | undefined): Lang | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === "en" || v.startsWith("en-") || v.startsWith("en_")) return "en";
  if (v === "zh" || v.startsWith("zh-") || v.startsWith("zh_")) return "zh";
  return null;
}

/** Human-readable localized names for internal collector keys in `coverage.missing`. */
export const COLLECTOR_LABELS: Record<string, Localized> = {
  meta: { en: "repository metadata", zh: "仓库元数据" },
  readme: { en: "README", zh: "README 文档" },
  commits: { en: "commit history", zh: "提交历史" },
  tree: { en: "file tree", zh: "文件目录树" },
  releases: { en: "releases", zh: "发布版本" },
  starHistory: { en: "star history", zh: "星标历史" },
  owner: { en: "owner profile", zh: "作者资料" },
  impersonation: { en: "impersonation check", zh: "仿冒检测" },
  mcpRegistry: { en: "MCP Registry", zh: "官方 MCP Registry" },
  npm: { en: "npm registry", zh: "npm 仓库" },
  npmLinkFiles: { en: "package files in the repository", zh: "仓库内的包描述文件" },
  pypi: { en: "PyPI registry", zh: "PyPI 仓库" },
  ioc: { en: "known-malicious list", zh: "已知恶意仓库列表" },
  repository: { en: "linked GitHub repository", zh: "关联的 GitHub 仓库" },
  timeout: { en: "timed-out checks", zh: "超时未完成的检查" },
};

export function formatCollectorName(key: string, lang: Lang): string {
  return COLLECTOR_LABELS[key]?.[lang] ?? key;
}

/** Plain-language descriptions for obfuscated install command pattern IDs. */
export const OBFUSCATED_INSTALL_LABELS: Record<string, Localized> = {
  "base64-pipe-shell": {
    en: "a base64-encoded command piped into a shell",
    zh: "将 base64 解码后通过管道交给 shell 执行的命令",
  },
  "base64-herestring-shell": {
    en: "a base64-encoded here-string piped into a shell",
    zh: "将 base64 解码后的 here-string 交给 shell 执行的命令",
  },
  "download-base64-shell": {
    en: "a downloaded base64 payload piped into a shell",
    zh: "下载 base64 编码内容并解码后交给 shell 执行的命令",
  },
  "powershell-encoded": {
    en: "an encoded PowerShell command",
    zh: "经过编码的 PowerShell 命令",
  },
};

/** Plain-language descriptions for warning-bypass coaching pattern IDs. */
export const RUN_ANYWAY_LABELS: Record<string, Localized> = {
  "run-anyway": {
    en: 'clicking "More info" / "Run anyway"',
    zh: '点击"更多信息"/"仍要运行"',
  },
  smartscreen: {
    en: "ignoring Windows SmartScreen warnings",
    zh: "忽略 Windows SmartScreen 安全提示",
  },
  "disable-av": {
    en: "disabling antivirus or firewall protection",
    zh: "关闭杀毒软件或防火墙",
  },
  "av-exclusion": {
    en: "adding an antivirus exclusion or allowlist entry",
    zh: "将文件或目录加入杀毒软件白名单/排除项",
  },
  "no-tech-skill": {
    en: 'claiming "no technical knowledge needed"',
    zh: '宣称"不需要任何技术知识"',
  },
  "archive-password": {
    en: "providing a password to unlock a downloaded archive",
    zh: "提供密码来解压下载的压缩包",
  },
  "double-click-exe": {
    en: "double-clicking a downloaded executable or script",
    zh: "双击运行下载的可执行文件或脚本",
  },
};

export function formatPatternList(ids: string[], labels: Record<string, Localized>, lang: Lang): string {
  const sep = lang === "zh" ? "、" : ", ";
  return ids.map((id) => labels[id]?.[lang] ?? id).join(sep);
}

// ---- CheckResult localized errors -----------------------------------------

export type Ecosystem = "npm" | "PyPI";

export function localizedInvalidTargetError(raw: string): Localized {
  return {
    en: `Not a GitHub repository, npm package or PyPI package: ${raw}`,
    zh: `不是有效的 GitHub 仓库、npm 包或 PyPI 包：${raw}`,
  };
}

export function localizedLookupError(
  ecosystem: Ecosystem,
  name: string,
  reason: FailureReason,
  status?: number,
): Localized {
  switch (reason) {
    case "timeout":
      return {
        en: `Timed out while looking up ${ecosystem} package "${name}". Check your network connection and retry.`,
        zh: `查询 ${ecosystem} 包 "${name}" 超时。请检查网络连接后重试。`,
      };
    case "server-error":
      return {
        en: `${ecosystem} registry returned HTTP ${status ?? "5xx"} while looking up "${name}". Wait a moment and retry.`,
        zh: `查询 ${ecosystem} 包 "${name}" 时，${ecosystem} 服务器返回了 HTTP ${status ?? "5xx"} 错误。请稍后重试。`,
      };
    case "rate-limit":
      return {
        en: `${ecosystem} registry rate-limited the lookup for "${name}". Wait a moment and retry.`,
        zh: `查询 ${ecosystem} 包 "${name}" 时触发了限流。请稍后重试。`,
      };
    default:
      return {
        en: `Network error while looking up ${ecosystem} package "${name}". Check your internet connection or proxy settings and retry.`,
        zh: `查询 ${ecosystem} 包 "${name}" 时发生网络错误。请检查网络连接或代理设置后重试。`,
      };
  }
}

export function localizedPackageNotFound(ecosystem: Ecosystem): Localized {
  return { en: `${ecosystem} package not found`, zh: `未找到该 ${ecosystem} 包` };
}

export function localizedPackageWithoutRepo(ecosystem: Ecosystem): Localized {
  return {
    en: `The ${ecosystem} package does not name a GitHub repository, so its source cannot be checked.`,
    zh: `该 ${ecosystem} 包没有写明对应的 GitHub 仓库，因此无法检查其来源。`,
  };
}

export function localizedNpmWithoutRepo(opts: {
  host?: string;
  latest: string | null;
  hasProvenance: boolean;
}): Localized {
  const latest = opts.latest ? sanitizeInlineText(opts.latest, 80) : "";
  const latestEn = latest || "unknown";
  const latestZh = latest || "未知";
  const provEn = opts.hasProvenance ? "yes" : "no";
  const provZh = opts.hasProvenance ? "有" : "无";
  if (opts.host) {
    const host = sanitizeInlineText(opts.host, 120);
    return {
      en: `The npm package points to a non-GitHub repository on ${host} (latest: ${latestEn}, provenance: ${provEn}), so its source cannot be checked.`,
      zh: `该 npm 包指向非 GitHub 仓库（主机：${host}，最新版本：${latestZh}，npm provenance：${provZh}），因此无法检查其来源。`,
    };
  }
  return {
    en: `The npm package is missing repository metadata (latest: ${latestEn}, provenance: ${provEn}), so its source cannot be checked.`,
    zh: `该 npm 包缺少仓库元数据（最新版本：${latestZh}，npm provenance：${provZh}），因此无法检查其来源。`,
  };
}

/** The error of a result in the reader's language. */
export function localizeCheckError(r: Pick<CheckResult, "error" | "errorLocalized">, lang: Lang): string | undefined {
  return r.errorLocalized?.[lang] ?? r.error;
}

// ---- CLI help & usage errors ----------------------------------------------

export function cliHelpText(version: string, lang: Lang): string {
  if (lang === "zh") {
    return `lurecheck ${version} —— 检查 GitHub 仓库、skill 或 MCP server 是否名副其实

用法
  lurecheck check <目标...> [--json] [--lang en|zh] [--no-ioc]
      目标：owner/repo、GitHub URL、github:owner/repo、npm:<包名>、pypi:<包名> 或直接写 npm 包名
  lurecheck scan [路径...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc]
      审计本地 MCP 配置文件与 skill 目录（不传路径时自动发现）
  lurecheck allow <add|remove|list> [目标...] [--yes] [--json] [--lang en|zh]
      管理 hook 持久化放行列表（对 high 和 review 生效，不影响 known-malicious）
  lurecheck parse "<shell 命令>"        列出命令将安装或拉取的仓库/包
  lurecheck hook [--agent claude|codex|cursor]
      Agent 钩子：从标准输入读取 hook JSON
  lurecheck mcp                         启动 MCP 服务（stdio）
  lurecheck update-ioc                  刷新公开的已知恶意仓库列表

退出码：0 未发现诱饵信号 · 1 出错/未找到 · 2 需要核实 · 3 高风险 · 4 数据不全
GitHub Token：设置 GITHUB_TOKEN、GH_TOKEN 或运行 \`gh auth login\`（每小时 60 → 5,000 次请求）。`;
  }
  return `lurecheck ${version} — is this repo, skill or MCP server what it claims to be?

Usage
  lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc]
      target: owner/repo, a GitHub URL, github:owner/repo, npm:<package>, pypi:<package> or a package name
  lurecheck scan [path...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc]
      audit local MCP configs and skill directories (auto-discovers when no paths are given)
  lurecheck allow <add|remove|list> [target...] [--yes] [--json] [--lang en|zh]
      manage the persistent hook allowlist (applies to high and review, never known-malicious)
  lurecheck parse "<shell command>"     show which repos/packages a command would install
  lurecheck hook [--agent claude|codex|cursor]
      agent hook: reads the hook JSON on stdin
  lurecheck mcp                         run the MCP server (stdio)
  lurecheck update-ioc                  refresh the public malicious-repo lists

Exit codes: 0 no lure signals · 1 error/not found · 2 review · 3 high risk · 4 incomplete
GitHub token: GITHUB_TOKEN, GH_TOKEN or \`gh auth login\` (60 → 5,000 requests/hour).`;
}

export function allowHelpText(lang: Lang): string {
  if (lang === "zh") {
    return `用法
  lurecheck allow add <目标...> [--yes] [--json] [--lang en|zh]
  lurecheck allow remove <目标...> [--json] [--lang en|zh]
  lurecheck allow list [--json] [--lang en|zh]

说明
  管理 hook 的持久化放行列表。放行目标可跳过 high 与 review 提示，但无法绕过 known-malicious。
  非交互式终端下执行 \`add\` 需显式传入 --yes。

环境变量
  LURECHECK_ALLOW_FILE   放行列表文件路径（默认：$XDG_CONFIG_HOME/lurecheck/allowlist 或 ~/.config/lurecheck/allowlist）`;
  }
  return `Usage
  lurecheck allow add <target...> [--yes] [--json] [--lang en|zh]
  lurecheck allow remove <target...> [--json] [--lang en|zh]
  lurecheck allow list [--json] [--lang en|zh]

Description
  Manage the persistent hook allowlist. Allowlisted targets bypass high and review prompts,
  but known-malicious targets are never bypassed.
  Running \`add\` without an interactive terminal requires --yes.

Environment
  LURECHECK_ALLOW_FILE   Allowlist file path (default: $XDG_CONFIG_HOME/lurecheck/allowlist or ~/.config/lurecheck/allowlist)`;
}

export function cliAllowUnknownActionError(action: string, lang: Lang): string {
  return lang === "zh"
    ? `lurecheck allow: 不支持的子命令 "${action}"（应为 add、remove 或 list）。`
    : `lurecheck allow: unknown action "${action}" (expected add, remove, or list).`;
}

export function cliAllowMissingTargetError(action: "add" | "remove", lang: Lang): string {
  return lang === "zh"
    ? `lurecheck allow ${action}: 请至少提供一个目标，例如 lurecheck allow ${action} owner/repo`
    : `lurecheck allow ${action}: give at least one target, e.g. lurecheck allow ${action} owner/repo`;
}

export function cliAllowInvalidTargetError(raw: string, lang: Lang): string {
  return lang === "zh"
    ? `lurecheck allow: 无效目标 "${raw}"（应为 owner/repo、GitHub URL、npm:<包名> 或 pypi:<包名>）。`
    : `lurecheck allow: invalid target "${raw}" (expected owner/repo, a GitHub URL, npm:<package>, or pypi:<package>).`;
}

export function cliAllowNonInteractiveError(lang: Lang): string {
  return lang === "zh"
    ? "lurecheck allow add: 需要在交互式终端中运行，或显式传入 --yes 以修改放行列表。"
    : "lurecheck allow add: requires an interactive terminal or --yes to modify the allowlist.";
}

export function hookHelpText(lang: Lang): string {
  if (lang === "zh") {
    return `用法
  lurecheck hook [--agent claude|codex|cursor] [--plugin]

说明
  从标准输入读取 Agent 的 PreToolUse / beforeShellExecution hook JSON，检查命令或 URL 中的目标来源。
  检查出错、超时或数据不全时保持 fail-open（不阻塞命令）。

选项
  --agent <name>   指定 Agent 协议：claude、codex 或 cursor（默认自动识别）
  --plugin         以 Claude Code 插件模式输出排查建议
  -h, --help       显示此帮助信息

环境变量
  GITHUB_TOKEN / GH_TOKEN     提高 GitHub API 额度（60 → 5,000 次/小时）
  LURECHECK_HOOK_TIMEOUT_MS   钩子超时毫秒数（默认 15000）
  LURECHECK_HIGH_ACTION       高风险处理方式：deny（默认）或 ask
  LURECHECK_ALLOW             逗号分隔的放行目标列表（对 high 和 review 生效，不影响 known-malicious）
  LURECHECK_ALLOW_FILE        持久化放行列表文件路径（默认：~/.config/lurecheck/allowlist，可用 lurecheck allow 管理）`;
  }
  return `Usage
  lurecheck hook [--agent claude|codex|cursor] [--plugin]

Description
  Reads agent PreToolUse / beforeShellExecution hook JSON from stdin and checks target provenance.
  Stays fail-open on runtime errors, timeouts, or incomplete checks.

Options
  --agent <name>   Agent protocol: claude, codex, or cursor (auto-detected by default)
  --plugin         Format inspection hints for Claude Code plugin mode
  -h, --help       Show this help message

Environment
  GITHUB_TOKEN / GH_TOKEN     Raise GitHub API quota (60 → 5,000 requests/hour)
  LURECHECK_HOOK_TIMEOUT_MS   Hook timeout in milliseconds (default: 15000)
  LURECHECK_HIGH_ACTION       Action on heuristic high risk: deny (default) or ask
  LURECHECK_ALLOW             Comma-separated allowlist for high and review targets (never known-malicious)
  LURECHECK_ALLOW_FILE        Persistent allowlist file path (default: ~/.config/lurecheck/allowlist, managed by lurecheck allow)`;
}

export function cliInvalidAgentError(value: string | null, validAgents: readonly string[], lang: Lang): string {
  if (value === null) {
    return lang === "zh"
      ? `lurecheck hook: --agent 需要指定 Agent 名称（可选：${validAgents.join("、")}）。`
      : `lurecheck hook: --agent requires a value (valid agents: ${validAgents.join(", ")}).`;
  }
  return lang === "zh"
    ? `lurecheck hook: 不支持的 --agent "${value}"（可选：${validAgents.join("、")}）。`
    : `lurecheck hook: invalid --agent "${value}" (valid agents: ${validAgents.join(", ")}).`;
}

export function cliUnknownOptionsError(command: string, unknown: string[], lang: Lang): string {
  return lang === "zh"
    ? `lurecheck ${command}: 未知选项：${unknown.join(", ")}`
    : `lurecheck ${command}: unknown option(s): ${unknown.join(", ")}`;
}

export function cliMissingTargetError(lang: Lang): string {
  return lang === "zh"
    ? "lurecheck check: 请至少提供一个检查目标，例如 lurecheck check owner/repo"
    : "lurecheck check: give at least one target, e.g. lurecheck check owner/repo";
}

export function cliInvalidScopeError(value: string, lang: Lang): string {
  return lang === "zh"
    ? `lurecheck scan: --scope 的值 "${value}" 无效（应为 user、project 或 all）`
    : `lurecheck scan: invalid --scope "${value}" (expected user, project, or all)`;
}

/** `value` is null when `--lang` came without one. */
export function cliLangError(command: string, value: string | null, lang: Lang): string {
  if (value === null) {
    return lang === "zh"
      ? `lurecheck ${command}: --lang 需要指定语言（支持：${SUPPORTED_LANGS.join("、")}）。`
      : `lurecheck ${command}: --lang requires a language value (supported: ${SUPPORTED_LANGS.join(", ")}).`;
  }
  return lang === "zh"
    ? `lurecheck ${command}: 不支持的语言 "${value}"（支持：${SUPPORTED_LANGS.join("、")}）。`
    : `lurecheck ${command}: unsupported language "${value}" (supported: ${SUPPORTED_LANGS.join(", ")}).`;
}

import type { TargetParseFailureReason } from "./target.js";
import type { CheckResult, FailureReason, Lang, Localized, ScanScope, UnreadableSource } from "./types.js";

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
  pypiLinkFiles: { en: "Python package files in the repository", zh: "仓库内的 Python 包描述文件" },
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

const TARGET_EXAMPLES_EN =
  "Expected e.g. owner/repo, https://github.com/owner/repo, gh:owner/repo, npm:<package>, or pypi:<package>. Run `lurecheck --help` for all formats.";
const TARGET_EXAMPLES_ZH =
  "支持格式如 owner/repo、https://github.com/owner/repo、gh:owner/repo、npm:<包名> 或 pypi:<包名>。运行 `lurecheck --help` 查看全部格式。";

export function localizedInvalidTargetError(
  raw: string,
  diagnostic?: { reason: TargetParseFailureReason; reservedOwner?: string },
): Localized {
  if (diagnostic?.reason === "reserved-github-path" && diagnostic.reservedOwner) {
    return {
      en: `"${diagnostic.reservedOwner}" is a GitHub page, not a repository: ${raw}. ${TARGET_EXAMPLES_EN}`,
      zh: `"${diagnostic.reservedOwner}" 是 GitHub 页面路径而非仓库：${raw}。${TARGET_EXAMPLES_ZH}`,
    };
  }
  return {
    en: `Not a GitHub repository, npm package or PyPI package: ${raw}. ${TARGET_EXAMPLES_EN}`,
    zh: `不是有效的 GitHub 仓库、npm 包或 PyPI 包：${raw}。${TARGET_EXAMPLES_ZH}`,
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

export function localizedPypiWithoutRepo(opts: { host?: string; latest: string | null }): Localized {
  const latest = opts.latest ? sanitizeInlineText(opts.latest, 80) : "";
  const latestEn = latest || "unknown";
  const latestZh = latest || "未知";
  if (opts.host) {
    const host = sanitizeInlineText(opts.host, 120);
    return {
      en: `The PyPI package points to a non-GitHub repository on ${host} (latest: ${latestEn}), so its source cannot be checked.`,
      zh: `该 PyPI 包指向非 GitHub 仓库（主机：${host}，最新版本：${latestZh}），因此无法检查其来源。`,
    };
  }
  return {
    en: `The PyPI package is missing repository metadata (latest: ${latestEn}), so its source cannot be checked.`,
    zh: `该 PyPI 包缺少仓库元数据（最新版本：${latestZh}），因此无法检查其来源。`,
  };
}

/** The error of a result in the reader's language. */
export function localizeCheckError(r: Pick<CheckResult, "error" | "errorLocalized">, lang: Lang): string | undefined {
  return r.errorLocalized?.[lang] ?? r.error;
}

// ---- Local scan & config localized labels / errors ------------------------

export const SCAN_SCOPE_LABELS: Record<ScanScope | "explicit", Localized> = {
  all: { en: "all", zh: "全部" },
  user: { en: "user", zh: "用户级" },
  project: { en: "project", zh: "项目级" },
  explicit: { en: "explicit paths", zh: "指定路径" },
};

export function formatScanScope(scope: ScanScope | "explicit", lang: Lang): string {
  return SCAN_SCOPE_LABELS[scope][lang];
}

export function localizedConfigSyntaxError(line: number | null): Localized {
  return line === null
    ? { en: "syntax error", zh: "语法错误" }
    : { en: `syntax error at line ${line}`, zh: `第 ${line} 行语法错误` };
}

export function localizedScanPathNotFound(rawPath: string): Localized {
  return {
    en: `Path does not exist or cannot be accessed: ${rawPath}`,
    zh: `路径不存在或无法访问：${rawPath}`,
  };
}

export function localizedScanUnsupportedPathType(rawPath: string): Localized {
  return {
    en: `Unsupported path type (not a file or directory): ${rawPath}`,
    zh: `不支持的路径类型（既不是文件也不是目录）：${rawPath}`,
  };
}

export function localizedConfigTopLevelObjectError(): Localized {
  return {
    en: "expected an object at the top level",
    zh: "配置文件顶层应为对象",
  };
}

export function localizedUnexpectedContentError(): Localized {
  return {
    en: "unexpected content",
    zh: "内容格式异常",
  };
}

export function localizedScanCwdEmpty(): Localized {
  return { en: "Project directory (cwd) must not be empty.", zh: "项目目录（cwd）不能为空。" };
}

export function localizedScanCwdNotFound(rawCwd: string): Localized {
  return {
    en: `Project directory (cwd) does not exist or cannot be accessed: ${rawCwd}`,
    zh: `项目目录（cwd）不存在或无法访问：${rawCwd}`,
  };
}

export function localizedScanCwdNotDirectory(rawCwd: string): Localized {
  return {
    en: `Project directory (cwd) is not a directory: ${rawCwd}`,
    zh: `项目目录（cwd）不是目录：${rawCwd}`,
  };
}

export function localizeUnreadableError(u: Pick<UnreadableSource, "error" | "errorLocalized">, lang: Lang): string {
  return u.errorLocalized?.[lang] ?? u.error;
}

export function formatUpdateIocSummary(size: number, loaded: string[], stale: string[], lang: Lang): string {
  const count = size.toLocaleString("en");
  if (lang === "zh") {
    const sources = [...loaded, ...stale.map((id) => `${id}（已过期）`)];
    return `IOC 条目：${count} 条（来源：${sources.join("、") || "无"}）`;
  }
  const sources = [...loaded, ...stale.map((id) => `${id} (stale)`)];
  return `IOC entries: ${count} from ${sources.join(", ") || "none"}`;
}

export function hookExpectedJsonObjectError(lang: Lang): string {
  return lang === "zh" ? "标准输入应为 JSON 对象" : "expected a JSON object on stdin";
}

// ---- CLI help & usage errors ----------------------------------------------

export function cliHelpText(version: string, lang: Lang): string {
  if (lang === "zh") {
    return `lurecheck ${version} —— 检查 GitHub 仓库、skill 或 MCP server 是否名副其实

用法
  lurecheck check <目标...> [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <小时>] [--config <路径>] [--no-repo-config] [--ignore-rule <规则>]
  lurecheck <目标...> [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <小时>] [--config <路径>] [--no-repo-config] [--ignore-rule <规则>]
      显式目标快捷方式：owner/repo、GitHub URL、github:owner/repo、gh:owner/repo、
      npmjs.com / pypi.org URL、npm:<包名>、pypi:<包名> 或 @scope/package
      （不带前缀的 npm 包名请使用 \`lurecheck check <包名>\`）
  lurecheck scan [路径...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <小时>] [--config <路径>] [--no-repo-config] [--ignore-rule <规则>]
      审计本地 MCP 配置文件与 skill 目录（不传路径时自动发现）
  lurecheck parse [--hook|--all] "<shell 命令>"
      预览 hook 会检查的仓库/包（默认 --hook；传 --all 查看全部目标）
  lurecheck hook [--agent claude|codex|cursor|copilot] [--config <路径>] [--no-repo-config] [--ignore-rule <规则>]
      Agent 钩子：从标准输入读取 hook JSON
  lurecheck mcp                         启动 MCP 服务（stdio）
  lurecheck update-ioc [--lang en|zh]   刷新公开的已知恶意仓库列表
  lurecheck -v, --version               显示 CLI 版本号
  lurecheck -h, --help                  显示此帮助信息

退出码：0 未发现诱饵信号 · 1 出错/未找到 · 2 需要核实 · 3 高风险 · 4 数据不全
GitHub Token：设置 GITHUB_TOKEN、GH_TOKEN 或运行 \`gh auth login\`（每小时 60 → 5,000 次请求）。`;
  }
  return `lurecheck ${version} — is this repo, skill or MCP server what it claims to be?

Usage
  lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <hours>] [--config <path>] [--no-repo-config] [--ignore-rule <ruleId>]
  lurecheck <target...> [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <hours>] [--config <path>] [--no-repo-config] [--ignore-rule <ruleId>]
      shortcut for explicit targets: owner/repo, GitHub URLs, github:owner/repo, gh:owner/repo,
      npmjs.com / pypi.org URLs, npm:<package>, pypi:<package>, or @scope/package
      (use \`lurecheck check <package>\` for bare npm package names)
  lurecheck scan [path...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <hours>] [--config <path>] [--no-repo-config] [--ignore-rule <ruleId>]
      audit local MCP configs and skill directories (auto-discovers when no paths are given)
  lurecheck parse [--hook|--all] "<shell command>"
      preview what the hook would inspect (default --hook; pass --all for all targets)
  lurecheck hook [--agent claude|codex|cursor|copilot] [--config <path>] [--no-repo-config] [--ignore-rule <ruleId>]
      agent hook: reads the hook JSON on stdin
  lurecheck mcp                         run the MCP server (stdio)
  lurecheck update-ioc [--lang en|zh]   refresh the public malicious-repo lists
  lurecheck -v, --version               print the CLI version
  lurecheck -h, --help                  show this help message

Exit codes: 0 no lure signals · 1 error/not found · 2 review · 3 high risk · 4 incomplete
GitHub token: GITHUB_TOKEN, GH_TOKEN or \`gh auth login\` (60 → 5,000 requests/hour).`;
}

export function hookHelpText(lang: Lang): string {
  if (lang === "zh") {
    return `用法
  lurecheck hook [--agent claude|codex|cursor|copilot] [--plugin] [--config <路径>] [--no-repo-config] [--ignore-rule <规则>]

说明
  从标准输入读取 Agent 的 PreToolUse / beforeShellExecution / preToolUse hook JSON，检查命令或 URL 中的目标来源。
  检查出错、超时或数据不全时保持 fail-open（不阻塞命令）。

选项
  --agent <name>          指定 Agent 协议：claude、codex、cursor 或 copilot（默认自动识别）
  --plugin                以 Claude Code 插件模式输出排查建议
  --config <path>         指定用户配置文件路径（覆盖 LURECHECK_CONFIG 与默认路径）
  --no-repo-config        忽略仓库内的 .lurecheck.json 配置
  --ignore-rule <ruleId>  忽略指定的非关键启发式规则（可重复传入）
  -h, --help              显示此帮助信息

环境变量
  GITHUB_TOKEN / GH_TOKEN     提高 GitHub API 额度（60 → 5,000 次/小时）
  LURECHECK_CONFIG            用户配置文件路径
  LURECHECK_HOOK_TIMEOUT_MS   钩子超时毫秒数（默认 15000）
  LURECHECK_HIGH_ACTION       高风险处理方式：deny（默认）或 ask
  LURECHECK_ALLOW             逗号分隔的放行目标列表（仅对启发式高风险生效）`;
  }
  return `Usage
  lurecheck hook [--agent claude|codex|cursor|copilot] [--plugin] [--config <path>] [--no-repo-config] [--ignore-rule <ruleId>]

Description
  Reads agent PreToolUse / beforeShellExecution / preToolUse hook JSON from stdin and checks target provenance.
  Stays fail-open on runtime errors, timeouts, or incomplete checks.

Options
  --agent <name>          Agent protocol: claude, codex, cursor, or copilot (auto-detected by default)
  --plugin                Format inspection hints for Claude Code plugin mode
  --config <path>         Path to user config file (overrides LURECHECK_CONFIG and default path)
  --no-repo-config        Disable repository .lurecheck.json discovery
  --ignore-rule <ruleId>  Suppress a non-critical heuristic rule (repeatable)
  -h, --help              Show this help message

Environment
  GITHUB_TOKEN / GH_TOKEN     Raise GitHub API quota (60 → 5,000 requests/hour)
  LURECHECK_CONFIG            Path to user config file
  LURECHECK_HOOK_TIMEOUT_MS   Hook timeout in milliseconds (default: 15000)
  LURECHECK_HIGH_ACTION       Action on heuristic high risk: deny (default) or ask
  LURECHECK_ALLOW             Comma-separated allowlist for heuristic high-risk targets`;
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

export function cliMissingParseCommandError(lang: Lang): string {
  return lang === "zh"
    ? 'lurecheck parse: 请提供要解析的 shell 命令，例如 lurecheck parse "npx -y some-mcp-server"'
    : 'lurecheck parse: provide a shell command to inspect, e.g. lurecheck parse "npx -y some-mcp-server"';
}

export function cliUnknownCommandError(cmd: string, suggestion: string | null, lang: Lang): string {
  const safeCmd = sanitizeInlineText(cmd, 80);
  if (lang === "zh") {
    const headline = suggestion
      ? `lurecheck: 未知命令 "${safeCmd}"。你是不是想运行 \`lurecheck ${suggestion}\`？`
      : `lurecheck: 未知命令 "${safeCmd}"。`;
    return `${headline}\n如果要检查不带前缀的 npm 包名，请运行 \`lurecheck check <package>\`。\n运行 \`lurecheck --help\` 查看用法。`;
  }
  const headline = suggestion
    ? `lurecheck: unknown command "${safeCmd}". Did you mean \`lurecheck ${suggestion}\`?`
    : `lurecheck: unknown command "${safeCmd}".`;
  return `${headline}\nTo check a bare npm package name, run \`lurecheck check <package>\`.\nRun \`lurecheck --help\` for usage.`;
}

export function cliInvalidScopeError(value: string, lang: Lang): string {
  return lang === "zh"
    ? `lurecheck scan: --scope 的值 "${value}" 无效（应为 user、project 或 all）`
    : `lurecheck scan: invalid --scope "${value}" (expected user, project, or all)`;
}

/** `value` is null when `--min-package-age-hours` came without one. */
export function cliMinPackageAgeError(command: string, value: string | null, lang: Lang): string {
  if (value === null) {
    return lang === "zh"
      ? `lurecheck ${command}: --min-package-age-hours 需要指定非负小时数（默认 48，0 表示禁用）。`
      : `lurecheck ${command}: --min-package-age-hours requires a non-negative number of hours (default 48, 0 disables).`;
  }
  return lang === "zh"
    ? `lurecheck ${command}: --min-package-age-hours 的值 "${value}" 无效（应为非负小时数，0 表示禁用）。`
    : `lurecheck ${command}: invalid --min-package-age-hours "${value}" (expected a non-negative number of hours, 0 disables).`;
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

export function cliMissingFlagValueError(command: string, flag: string, lang: Lang): string {
  return lang === "zh"
    ? `lurecheck ${command}: ${flag} 需要指定参数值。`
    : `lurecheck ${command}: ${flag} requires a value.`;
}

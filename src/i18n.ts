import type { CheckResult, FailureReason, Lang, Localized } from "./types.js";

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
    zh: "提供解压密码以绕过安全扫描",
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

export function localizedInvalidTargetError(raw: string): Localized {
  return {
    en: `Not a GitHub repository or npm package: ${raw}`,
    zh: `不是有效的 GitHub 仓库或 npm 包：${raw}`,
  };
}

export function localizedNpmLookupError(pkgName: string, reason: FailureReason, status?: number): Localized {
  switch (reason) {
    case "timeout":
      return {
        en: `Timed out while looking up npm package "${pkgName}". Check your network connection and retry.`,
        zh: `查询 npm 包 "${pkgName}" 超时。请检查网络连接后重试。`,
      };
    case "server-error":
      return {
        en: `npm registry returned HTTP ${status ?? "5xx"} while looking up "${pkgName}". Wait a moment and retry.`,
        zh: `查询 npm 包 "${pkgName}" 时，npm 仓库返回了 HTTP ${status ?? "5xx"} 错误。请稍后重试。`,
      };
    case "rate-limit":
      return {
        en: `npm registry rate-limited the lookup for "${pkgName}". Wait a moment and retry.`,
        zh: `查询 npm 包 "${pkgName}" 时触发了 npm 仓库限流。请稍后重试。`,
      };
    default:
      return {
        en: `Network error while looking up npm package "${pkgName}". Check your internet connection or proxy settings and retry.`,
        zh: `查询 npm 包 "${pkgName}" 时发生网络错误。请检查网络连接或代理设置后重试。`,
      };
  }
}

export function localizedNpmNotFoundError(): Localized {
  return {
    en: "npm package not found",
    zh: "未找到该 npm 包",
  };
}

export function localizedNpmNoRepoError(): Localized {
  return {
    en: "The npm package does not name a GitHub repository, so its source cannot be checked.",
    zh: "该 npm 包未声明关联的 GitHub 仓库，因此无法检查其源码来源。",
  };
}

/**
 * Returns a localized error string for a CheckResult.
 * Prefers `r.errorLocalized`, and falls back to translating known English error patterns
 * for synthetic or serialized CheckResults that only carry `r.error`.
 */
export function localizeCheckError(r: Pick<CheckResult, "error" | "errorLocalized">, lang: Lang): string | undefined {
  if (r.errorLocalized) return r.errorLocalized[lang];
  if (!r.error) return undefined;
  if (lang === "en") return r.error;

  const raw = r.error;
  if (raw === "npm package not found") return localizedNpmNotFoundError().zh;
  if (raw === "The npm package does not name a GitHub repository, so its source cannot be checked.") {
    return localizedNpmNoRepoError().zh;
  }
  const notTarget = raw.match(/^Not a GitHub repository or npm package: (.+)$/);
  if (notTarget) return localizedInvalidTargetError(notTarget[1]!).zh;

  const npmTimeout = raw.match(/^Timed out while looking up npm package "([^"]+)"/);
  if (npmTimeout) return localizedNpmLookupError(npmTimeout[1]!, "timeout").zh;

  const npmServer = raw.match(/^npm registry returned HTTP (\d+|5xx) while looking up "([^"]+)"/);
  if (npmServer) {
    const status = /^\d+$/.test(npmServer[1]!) ? Number(npmServer[1]) : undefined;
    return localizedNpmLookupError(npmServer[2]!, "server-error", status).zh;
  }

  const npmRate = raw.match(/^npm registry rate-limited the lookup for "([^"]+)"/);
  if (npmRate) return localizedNpmLookupError(npmRate[1]!, "rate-limit").zh;

  const npmNet = raw.match(/^Network error while looking up npm package "([^"]+)"/);
  if (npmNet) return localizedNpmLookupError(npmNet[1]!, "network").zh;

  return raw;
}

// ---- CLI help & usage errors ----------------------------------------------

export function cliHelpText(version: string, lang: Lang): string {
  if (lang === "zh") {
    return `lurecheck ${version} —— 检查 GitHub 仓库、skill 或 MCP server 是否名副其实

用法
  lurecheck check <目标...> [--json] [--lang en|zh] [--no-ioc]
      目标：owner/repo、GitHub URL、github:owner/repo、npm:<包名> 或裸 npm 包名
  lurecheck scan [路径...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc]
      审计本地 MCP 配置文件与 skill 目录（不传路径时自动发现）
  lurecheck parse "<shell 命令>"        列出命令将安装或拉取的仓库/包
  lurecheck hook                        Agent 钩子：从标准输入读取 hook JSON
  lurecheck mcp                         启动 MCP 服务（stdio）
  lurecheck update-ioc                  刷新公开的已知恶意仓库列表

退出码：0 未发现诱饵信号 · 1 出错/未找到 · 2 需要核实 · 3 高风险 · 4 数据不全
GitHub Token：设置 GITHUB_TOKEN、GH_TOKEN 或运行 \`gh auth login\`（每小时 60 → 5,000 次请求）。`;
  }
  return `lurecheck ${version} — is this repo, skill or MCP server what it claims to be?

Usage
  lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc]
      target: owner/repo, a GitHub URL, github:owner/repo, npm:<package> or a package name
  lurecheck scan [path...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc]
      audit local MCP configs and skill directories (auto-discovers when no paths are given)
  lurecheck parse "<shell command>"     show which repos/packages a command would install
  lurecheck hook                        agent hook: reads the hook JSON on stdin
  lurecheck mcp                         run the MCP server (stdio)
  lurecheck update-ioc                  refresh the public malicious-repo lists

Exit codes: 0 no lure signals · 1 error/not found · 2 review · 3 high risk · 4 incomplete
GitHub token: GITHUB_TOKEN, GH_TOKEN or \`gh auth login\` (60 → 5,000 requests/hour).`;
}

export function cliUnknownOptionsError(unknown: string[], lang: Lang): string {
  return lang === "zh"
    ? `lurecheck check: 未知选项：${unknown.join(", ")}`
    : `lurecheck check: unknown option(s): ${unknown.join(", ")}`;
}

export function cliMissingTargetError(lang: Lang): string {
  return lang === "zh"
    ? "lurecheck check: 请至少提供一个检查目标，例如 lurecheck check owner/repo"
    : "lurecheck check: give at least one target, e.g. lurecheck check owner/repo";
}

export function cliMissingLangError(lang: Lang): string {
  return lang === "zh"
    ? `lurecheck check: --lang 需要指定语言参数（支持的语言：${SUPPORTED_LANGS.join("、")}）。`
    : `lurecheck check: --lang requires a language value (supported: ${SUPPORTED_LANGS.join(", ")}).`;
}

export function cliUnsupportedLangError(value: string, lang: Lang): string {
  return lang === "zh"
    ? `lurecheck check: 不支持的语言 "${value}"（支持的语言：${SUPPORTED_LANGS.join("、")}）。`
    : `lurecheck check: unsupported language "${value}" (supported: ${SUPPORTED_LANGS.join(", ")}).`;
}

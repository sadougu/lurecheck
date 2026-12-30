import {
  formatCollectorName,
  formatScanScope,
  localizeCheckError,
  localizeUnreadableError,
  parseLang,
} from "./i18n.js";
import { deriveScoreBreakdown } from "./score.js";
import type {
  CheckResult,
  Evidence,
  FailureReason,
  Lang,
  ScanReport,
  ScoreBreakdown,
  SkipReason,
  Verdict,
} from "./types.js";
import { sanitizeInlineText } from "./util.js";

export { parseLang };

export function detectLang(argLang?: string | null, env: NodeJS.ProcessEnv = process.env): Lang {
  const explicit = parseLang(argLang);
  if (explicit) return explicit;
  const v = (env.LURECHECK_LANG ?? env.LC_ALL ?? env.LANG ?? "").toLowerCase();
  return v.startsWith("zh") ? "zh" : "en";
}

export const VERDICT_LABEL: Record<Verdict, { en: string; zh: string }> = {
  "known-malicious": { en: "KNOWN MALICIOUS — do not install", zh: "已知恶意 —— 不要安装" },
  high: { en: "HIGH RISK — do not install", zh: "高风险 —— 不要安装" },
  review: { en: "REVIEW — check before installing", zh: "需要核实 —— 安装前请人工确认" },
  "no-lure-signals": { en: "NO LURE SIGNALS FOUND", zh: "未发现诱饵信号" },
  incomplete: { en: "INCOMPLETE — not enough data for a verdict", zh: "数据不全 —— 无法给出结论" },
  "not-found": { en: "NOT FOUND", zh: "找不到该仓库或包" },
  error: { en: "ERROR", zh: "出错" },
};

/**
 * `no-lure-signals` also covers a score below the review threshold. The label then says how it got there instead of
 * claiming that nothing was found, and does not call the repository safe: trust signals can outweigh real findings.
 */
const BELOW_THRESHOLD_LABEL = {
  weak: {
    en: "BELOW REVIEW THRESHOLD — weak signals only, listed below",
    zh: "未达到核实标准 —— 只有较弱的信号，见下文",
  },
  offset: {
    en: "BELOW REVIEW THRESHOLD — risk signals offset by trust signals, both listed below",
    zh: "未达到核实标准 —— 有风险信号，但被信任信号抵消，见下文",
  },
};

export function verdictLabel(
  r: Pick<CheckResult, "verdict" | "evidence" | "trust" | "scoreBreakdown" | "allowlistedBy">,
  lang: Lang,
): string {
  if (r.verdict === "no-lure-signals" && r.allowlistedBy) {
    return lang === "zh" ? "未发现诱饵信号（白名单放行）" : "NO LURE SIGNALS FOUND (allowlisted)";
  }
  if (r.verdict !== "no-lure-signals" || r.evidence.length === 0) return VERDICT_LABEL[r.verdict][lang];
  const { riskTotal, thresholds } = r.scoreBreakdown ?? deriveScoreBreakdown(r);
  return BELOW_THRESHOLD_LABEL[riskTotal >= thresholds.review ? "offset" : "weak"][lang];
}

const COLORS = {
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  green: "\x1b[32m",
  dim: "\x1b[2m",
  bold: "\x1b[1m",
  reset: "\x1b[0m",
};

function painter(enabled: boolean) {
  return (color: keyof typeof COLORS, s: string) => (enabled ? `${COLORS[color]}${s}${COLORS.reset}` : s);
}

function verdictColor(r: Pick<CheckResult, "verdict" | "evidence">): keyof typeof COLORS {
  const v = r.verdict;
  if (v === "known-malicious" || v === "high") return "red";
  if (v === "review" || v === "incomplete" || v === "error") return "yellow";
  if (v === "no-lure-signals") return r.evidence.length > 0 ? "yellow" : "green";
  return "dim";
}

function formatWeightTag(e: Evidence, lang: Lang, ignored = false): string {
  if (e.severity === "critical") {
    return lang === "zh" ? `[+${e.weight} 决定性]` : `[+${e.weight} decisive]`;
  }
  if (e.severity === "trust") {
    if (ignored) {
      return lang === "zh" ? `[${e.weight} 已忽略]` : `[${e.weight} ignored]`;
    }
    return `[${e.weight}]`;
  }
  return `[+${e.weight}]`;
}

function evidenceLine(e: Evidence, lang: Lang, paint: ReturnType<typeof painter>, ignored = false): string[] {
  const weightTag = paint("dim", formatWeightTag(e, lang, ignored));
  const title = sanitizeInlineText(e.title[lang], 240);
  const detail = sanitizeInlineText(e.detail[lang], 600);
  if (e.severity === "trust" && ignored) {
    const mark = paint("dim", "–");
    return [`  ${mark} ${paint("dim", title)}  ${weightTag}`, paint("dim", `    ${detail}`)];
  }
  const mark =
    e.severity === "critical" ? paint("red", "✖") : e.severity === "trust" ? paint("green", "✓") : paint("yellow", "!");
  return [`  ${mark} ${title}  ${weightTag}`, paint("dim", `    ${detail}`)];
}

function formatScoreBreakdownLine(b: ScoreBreakdown, lang: Lang): string {
  const { review, high } = b.thresholds;
  if (b.critical) {
    return lang === "zh"
      ? `评分：命中决定性规则（100/100）· 阈值：核实 ≥ ${review}，高风险 ≥ ${high}`
      : `Score: decisive rule triggered (100/100) · thresholds: review ≥ ${review}, high ≥ ${high}`;
  }
  // The score itself stops at 0 and 99.
  const capped = b.riskTotal + b.appliedTrustOffset > 99;
  if (lang === "zh") {
    const trust = b.trustIgnoredReason ? `0（已忽略 ${b.trustOffset}）` : `${b.appliedTrustOffset}`;
    return `评分：风险 +${b.riskTotal}，信任 ${trust}${capped ? "，最高计 99" : ""} · 阈值：核实 ≥ ${review}，高风险 ≥ ${high}`;
  }
  const trust = b.trustIgnoredReason ? `0 trust (${b.trustOffset} ignored)` : `${b.appliedTrustOffset} trust`;
  return `Score: +${b.riskTotal} risk, ${trust}${capped ? ", capped at 99" : ""} · thresholds: review ≥ ${review}, high ≥ ${high}`;
}

export function resultSubject(r: CheckResult): string {
  const pkg = r.npmPackage ?? r.pypiPackage;
  const cleanPkg = pkg ? sanitizeInlineText(pkg) : undefined;
  const repo = r.repo ? sanitizeInlineText(r.repo) : null;
  if (cleanPkg) return repo ? `${cleanPkg} → ${repo}` : cleanPkg;
  return repo ?? sanitizeInlineText(r.target);
}

export function failureHint(
  reason: FailureReason,
  lang: Lang,
  resetAt?: string,
  tokenInvalidAlreadyShown = false,
): string | null {
  switch (reason) {
    case "rate-limit":
      if (resetAt) {
        return lang === "zh"
          ? `GitHub API 额度不够（将于 ${resetAt} 重置）。运行 \`gh auth login\`（运行中的 MCP 服务会自动生效）或设置 GITHUB_TOKEN（MCP 需重启生效），额度会从每小时 60 次提高到 5,000 次。`
          : `Ran out of GitHub API quota (resets at ${resetAt}). Run \`gh auth login\` (picked up automatically by a running MCP server) or set GITHUB_TOKEN (requires restart for MCP) to go from 60 to 5,000 requests per hour.`;
      }
      return lang === "zh"
        ? "GitHub API 额度不够。运行 `gh auth login`（运行中的 MCP 服务会自动生效）或设置 GITHUB_TOKEN（MCP 需重启生效），额度会从每小时 60 次提高到 5,000 次。"
        : "Ran out of GitHub API quota. Run `gh auth login` (picked up automatically by a running MCP server) or set GITHUB_TOKEN (requires restart for MCP) to go from 60 to 5,000 requests per hour.";
    case "budget":
      return lang === "zh"
        ? "本次检查的 GitHub API 调用预算已用完，部分数据未采集完成。请稍后重试或单独检查该仓库。"
        : "Reached the per-check GitHub API call budget before all collectors finished. Retry later or check a single repository.";
    case "token-invalid":
      if (tokenInvalidAlreadyShown) return null;
      return lang === "zh"
        ? "GitHub 认证失败（HTTP 401）。请运行 `gh auth login`（运行中的 MCP 服务会自动生效）或设置有效的 GITHUB_TOKEN（MCP 需重启生效）。"
        : "GitHub authentication failed (HTTP 401). Run `gh auth login` (picked up automatically by a running MCP server) or set a valid GITHUB_TOKEN (requires restart for MCP).";
    case "forbidden":
      return lang === "zh"
        ? "访问该仓库或接口受限（HTTP 403）。请检查仓库权限、SSO 授权，或设置 GITHUB_TOKEN / 运行 `gh auth login`。"
        : "Access to this repository or endpoint is restricted (HTTP 403). Check permissions, SSO authorization, or set GITHUB_TOKEN / run `gh auth login`.";
    case "legal-unavailable":
      return lang === "zh"
        ? "该仓库因法律原因不可用（HTTP 451，例如 DMCA 下架），无法检查。"
        : "This repository is unavailable for legal reasons (HTTP 451, such as a DMCA takedown) and cannot be inspected.";
    case "timeout":
      return lang === "zh"
        ? "网络请求超时未能完成。请检查网络连接后重试。"
        : "A network request timed out before completing. Check your network connection and retry.";
    case "server-error":
      return lang === "zh"
        ? "远程服务返回了 5xx 错误，通常是临时故障，请稍后重试。"
        : "The remote service returned a 5xx server error. This is usually temporary — wait a moment and retry.";
    case "network":
      return lang === "zh"
        ? "因网络错误无法连接远程服务。请检查网络连接或代理设置后重试。"
        : "Could not reach the remote service due to a network error. Check your internet connection or proxy settings and retry.";
  }
}

function isStaleResult(r: CheckResult): boolean {
  return Boolean(r.stale || r.coverage.stale);
}

function isTokenInvalidResult(r: CheckResult): boolean {
  return Boolean(r.tokenInvalid || r.coverage.tokenInvalid);
}

function isUnauthenticatedPrivateRepo404(r: CheckResult): boolean {
  return r.verdict === "not-found" && Boolean(r.unauthenticated) && !r.npmPackage && !r.pypiPackage;
}

function resolveFailureReason(r: CheckResult): FailureReason | undefined {
  return r.failureReason ?? (r.coverage.reason && r.coverage.reason !== "fetch-errors" ? r.coverage.reason : undefined);
}

function resolveResetAt(r: CheckResult): string | undefined {
  const raw = r.resetAt ?? r.coverage.resetAt;
  return raw ? sanitizeInlineText(raw, 80) : undefined;
}

function pickEarliestTimestamp(timestamps: Array<string | undefined>): string | undefined {
  let bestRaw: string | undefined;
  let bestMs = Number.POSITIVE_INFINITY;
  for (const raw of timestamps) {
    if (!raw) continue;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) {
      if (ms < bestMs) {
        bestMs = ms;
        bestRaw = raw;
      }
    } else if (!bestRaw) {
      bestRaw = raw;
    }
  }
  return bestRaw ? sanitizeInlineText(bestRaw, 80) : undefined;
}

function trustIgnoredNote(lang: Lang): string {
  return lang === "zh"
    ? "说明：该包声称的仓库未经验证，所以以上信任信号不计入评分。"
    : "Note: these trust signals do not count, because the package's link to this repository is unverified.";
}

function formatMissingCollectors(missing: string[], lang: Lang): string | null {
  if (missing.length === 0) return null;
  const missingNames = missing.map((k) => sanitizeInlineText(formatCollectorName(k, lang), 80));
  return lang === "zh" ? `缺少：${missingNames.join("、")}` : `missing: ${missingNames.join(", ")}`;
}

function staleCacheWarning(lang: Lang, staleFetchedAt?: string): string {
  const ts = staleFetchedAt ? sanitizeInlineText(staleFetchedAt, 80) : undefined;
  if (ts) {
    return lang === "zh"
      ? `实时请求失败，本次结果来自过期缓存（抓取于 ${ts}），信号可能已过期。`
      : `Served from stale cache (fetched ${ts}) because a live request failed; results may be outdated.`;
  }
  return lang === "zh"
    ? "实时请求失败，本次结果来自过期缓存，信号可能已过期。"
    : "Served from stale cache because a live request failed; results may be outdated.";
}

function missingIocWarning(lang: Lang): string {
  return lang === "zh"
    ? "未能加载已知恶意仓库（IOC）列表；请运行 `lurecheck update-ioc` 刷新。"
    : "Known-malicious IOC list could not be loaded; run `lurecheck update-ioc` to refresh it.";
}

function staleIocWarning(lang: Lang, iocStaleFetchedAt?: string): string {
  const ts = iocStaleFetchedAt ? sanitizeInlineText(iocStaleFetchedAt, 80) : undefined;
  if (ts) {
    return lang === "zh"
      ? `已知恶意仓库（IOC）列表已过期（缓存于 ${ts}），刷新失败后使用了本地缓存；联网后请运行 \`lurecheck update-ioc\` 更新。`
      : `Known-malicious IOC list is stale (cached ${ts}) because refresh failed; run \`lurecheck update-ioc\` when online.`;
  }
  return lang === "zh"
    ? "已知恶意仓库（IOC）列表已过期，刷新失败后使用了本地缓存；联网后请运行 `lurecheck update-ioc` 更新。"
    : "Known-malicious IOC list is stale because refresh failed; run `lurecheck update-ioc` when online.";
}

function tokenInvalidWarning(lang: Lang): string {
  return lang === "zh"
    ? "配置的 GitHub Token 被拒绝（HTTP 401），已降级为匿名请求（每小时 60 次）。请运行 `gh auth login`（运行中的 MCP 服务会自动生效）或更新 GITHUB_TOKEN（MCP 需重启生效）。"
    : "Configured GitHub token was rejected (HTTP 401); fell back to unauthenticated requests (60/hour). Run `gh auth login` (picked up automatically by a running MCP server) or refresh GITHUB_TOKEN (requires restart for MCP).";
}

function privateRepoHint(lang: Lang): string {
  return lang === "zh"
    ? "未认证时，GitHub 对私有仓库也会返回 404。如果这是私有仓库，请设置 GITHUB_TOKEN 或运行 `gh auth login`。"
    : "GitHub also returns 404 for private repositories when unauthenticated. If this is a private repo, set GITHUB_TOKEN or run `gh auth login`.";
}

function provenanceDisclaimer(lang: Lang): string {
  return lang === "zh"
    ? "lurecheck 检查的是来源和诱饵信号，不扫描代码内容；安装不熟悉的代码前仍建议用内容扫描器或沙箱。"
    : "lurecheck checks provenance and lure signals, not code. Unfamiliar code still deserves a content scanner or a sandbox.";
}

function scanDisclaimer(lang: Lang): string {
  return lang === "zh"
    ? "lurecheck 检查的是来源和本地 SKILL.md 诱饵信号，不扫描任意源码内容；安装不熟悉的代码前仍建议用内容扫描器或沙箱。"
    : "lurecheck checks provenance and local SKILL.md lure signals, not arbitrary source code. Unfamiliar code still deserves a content scanner or a sandbox.";
}

function formatScanEntryDiagnostics(r: CheckResult, lang: Lang): string[] {
  if (r.verdict !== "incomplete" && r.verdict !== "error" && r.verdict !== "not-found") return [];
  const diagnostics: string[] = [];
  const error = localizeCheckError(r, lang);
  if (error) {
    diagnostics.push(sanitizeInlineText(error, 300));
  }

  if (r.verdict === "incomplete" || r.verdict === "error") {
    if (!error) {
      const reason = resolveFailureReason(r);
      if (reason) {
        const hint = failureHint(reason, lang, resolveResetAt(r), false);
        if (hint) diagnostics.push(hint);
      }
    }
    if (r.verdict === "incomplete") {
      const missingSummary = formatMissingCollectors(r.coverage.missing, lang);
      if (missingSummary) diagnostics.push(missingSummary);
      if (diagnostics.length === 0 && isStaleResult(r)) {
        diagnostics.push(staleCacheWarning(lang, r.coverage.staleFetchedAt));
      }
    }
  }

  if (isUnauthenticatedPrivateRepo404(r)) {
    diagnostics.push(privateRepoHint(lang));
  }

  return diagnostics;
}

export function formatResult(r: CheckResult, lang: Lang, color = false): string {
  const paint = painter(color);
  const lines: string[] = [];
  const noRepoLabel = lang === "zh" ? "未找到关联仓库" : "no repository found";
  const pkg = r.npmPackage ?? r.pypiPackage;
  const cleanPkg = pkg ? sanitizeInlineText(pkg) : undefined;
  const repo = r.repo ? sanitizeInlineText(r.repo) : null;
  const subject = cleanPkg ? `${cleanPkg} → ${repo ?? noRepoLabel}` : (repo ?? sanitizeInlineText(r.target));
  lines.push(`${paint("bold", "lurecheck")} · ${subject}`);
  const label = paint(verdictColor(r), paint("bold", verdictLabel(r, lang)));
  const scoreText = lang === "zh" ? `风险分 ${r.score}/100` : `score ${r.score}/100`;
  const hideScore = r.verdict === "error" || r.verdict === "not-found" || r.verdict === "incomplete";
  const breakdown = r.scoreBreakdown ?? deriveScoreBreakdown(r);
  lines.push(hideScore ? label : `${label}   ${paint("dim", scoreText)}`);
  if (!hideScore) {
    lines.push(paint("dim", formatScoreBreakdownLine(breakdown, lang)));
  }
  if (r.allowlistedBy) {
    const by = sanitizeInlineText(r.allowlistedBy, 120);
    lines.push(paint("dim", lang === "zh" ? `策略：命中白名单 ${by}` : `Policy: allowlisted by ${by}`));
  }
  if (r.suppressedRules && r.suppressedRules.length > 0) {
    const rules = r.suppressedRules.map((id) => sanitizeInlineText(id, 80)).join(lang === "zh" ? "、" : ", ");
    lines.push(paint("dim", lang === "zh" ? `策略：已忽略规则 ${rules}` : `Policy: suppressed rules ${rules}`));
  }
  const localizedError = localizeCheckError(r, lang);
  if (localizedError) lines.push(paint("dim", `  ${sanitizeInlineText(localizedError, 300)}`));
  lines.push("");

  const trustIgnored = breakdown.trustIgnoredReason !== undefined;

  for (const e of r.evidence) lines.push(...evidenceLine(e, lang, paint));
  if (r.trust.length) {
    if (r.evidence.length) lines.push("");
    for (const e of r.trust) lines.push(...evidenceLine(e, lang, paint, trustIgnored));
    if (trustIgnored) {
      lines.push(paint("dim", `  ${trustIgnoredNote(lang)}`));
    }
  }
  if (r.evidence.length || r.trust.length) lines.push("");

  if (r.verdict !== "not-found" && r.verdict !== "error") {
    const cov = r.coverage.complete
      ? lang === "zh"
        ? "数据完整"
        : "complete"
      : (formatMissingCollectors(r.coverage.missing, lang) ?? (lang === "zh" ? "缺少：" : "missing: "));
    lines.push(
      paint(
        "dim",
        lang === "zh"
          ? `覆盖：${cov} · 调用 GitHub API ${r.apiCalls} 次`
          : `Coverage: ${cov} · ${r.apiCalls} GitHub API calls`,
      ),
    );
  }

  if (isStaleResult(r)) {
    lines.push(paint("yellow", staleCacheWarning(lang, r.coverage.staleFetchedAt)));
  }

  if (r.verdict !== "error") {
    if (r.coverage.missing.includes("ioc")) {
      lines.push(paint("yellow", missingIocWarning(lang)));
    } else if (r.coverage.iocStale) {
      lines.push(paint("yellow", staleIocWarning(lang, r.coverage.iocStaleFetchedAt)));
    }
  }

  const isTokenInvalid = isTokenInvalidResult(r);
  if (isTokenInvalid) {
    lines.push(paint("yellow", tokenInvalidWarning(lang)));
  }

  const reason = resolveFailureReason(r);
  if (reason) {
    const hint = failureHint(reason, lang, resolveResetAt(r), isTokenInvalid);
    if (hint) lines.push(paint("yellow", hint));
  }

  if (isUnauthenticatedPrivateRepo404(r)) {
    lines.push(paint("yellow", privateRepoHint(lang)));
  }

  if (r.verdict === "no-lure-signals") {
    lines.push(paint("dim", provenanceDisclaimer(lang)));
  }
  return lines.join("\n");
}

function skipReasonLabel(reason: SkipReason, lang: Lang): string {
  switch (reason) {
    case "local-only":
      return lang === "zh" ? "仅本地命令/目录（已跳过）" : "local-only (skipped)";
    case "unsupported-source":
      return lang === "zh"
        ? "容器镜像或暂不支持的启动方式（未检查）"
        : "container image or unsupported launcher, which lurecheck cannot check (NOT checked)";
    case "non-github-url":
      return lang === "zh" ? "非 GitHub 远程地址（已跳过）" : "non-GitHub remote URL (skipped)";
    case "no-targets":
      return lang === "zh" ? "未发现可检查目标（已跳过）" : "no checkable targets (skipped)";
  }
}

export function formatScanReport(report: ScanReport, lang: Lang, color = false): string {
  const paint = painter(color);
  const lines: string[] = [];

  const scopeText = formatScanScope(report.scope, lang);
  lines.push(`${paint("bold", "lurecheck scan")} · ${scopeText}`);

  for (const u of report.unreadable) {
    const errText = sanitizeInlineText(localizeUnreadableError(u, lang), 300);
    lines.push(
      paint(
        "yellow",
        lang === "zh"
          ? `无法读取，其中内容未检查：${sanitizeInlineText(u.source, Infinity)} [${u.agent}]（${errText}）`
          : `Could not read, nothing in it was checked: ${sanitizeInlineText(u.source, Infinity)} [${u.agent}] (${errText})`,
      ),
    );
  }

  if (report.sources.length === 0) {
    if (report.unreadable.length > 0) return lines.join("\n");
    const includesProject = report.scope === "project" || report.scope === "all";
    const scannedCwd = includesProject && report.cwd ? sanitizeInlineText(report.cwd, Infinity) : undefined;
    const emptyMsg = scannedCwd
      ? lang === "zh"
        ? `未发现本地 MCP 配置文件或技能目录（已扫描项目目录：${scannedCwd}）。`
        : `No local MCP config files or skill directories found (project directory: ${scannedCwd}).`
      : lang === "zh"
        ? "未发现本地 MCP 配置文件或技能目录。"
        : "No local MCP config files or skill directories found.";
    lines.push(paint("dim", emptyMsg));
    return lines.join("\n");
  }

  const s = report.summary;
  const summaryLine =
    lang === "zh"
      ? `发现 ${s.sources} 个配置/技能源 · 检查 ${s.targets} 个目标（去重后 ${s.uniqueTargets} 个）· 跳过 ${s.skipped} 项`
      : `Scanned ${s.sources} source(s) · ${s.targets} target(s) (${s.uniqueTargets} unique) · ${s.skipped} skipped`;
  lines.push(paint("dim", summaryLine));

  if (s.targets === 0 && s.skipped === 0) {
    lines.push("");
    lines.push(
      paint(
        "dim",
        lang === "zh"
          ? "已扫描的配置文件或技能目录中未发现可检查的 GitHub 仓库、npm 包或 PyPI 包。"
          : "No checkable GitHub repositories, npm packages, or PyPI packages were found in the scanned configs or skill directories.",
      ),
    );
    return lines.join("\n");
  }

  for (const src of report.sources) {
    if (src.entries.length === 0 && src.skipped.length === 0) continue;
    lines.push("");
    lines.push(`${paint("bold", sanitizeInlineText(src.path, Infinity))} ${paint("dim", `[${src.agent}]`)}`);

    for (const entry of src.entries) {
      const r = entry.result;
      const hideScore = r.verdict === "error" || r.verdict === "not-found" || r.verdict === "incomplete";
      const label = paint(verdictColor(r), paint("bold", verdictLabel(r, lang)));
      const scorePart = hideScore
        ? ""
        : ` ${paint("dim", lang === "zh" ? `(${r.score}/100)` : `(score ${r.score}/100)`)}`;
      const subject =
        entry.target === "local:SKILL.md" ? (lang === "zh" ? "本地 SKILL.md" : "local SKILL.md") : resultSubject(r);
      const kindTag = entry.kind === "skill" ? (lang === "zh" ? "技能" : "skill") : "mcp";
      lines.push(
        `  • ${paint("bold", sanitizeInlineText(entry.name))} ${paint("dim", `(${kindTag}: ${subject})`)} — ${label}${scorePart}`,
      );

      for (const e of r.evidence.slice(0, 3)) {
        const mark = e.severity === "critical" ? paint("red", "✖") : paint("yellow", "!");
        lines.push(`      ${mark} ${sanitizeInlineText(e.title[lang], 240)}`);
      }
      const remainingRisk = r.evidence.length - 3;
      if (remainingRisk > 0) {
        lines.push(
          paint(
            "dim",
            lang === "zh"
              ? `      ……另有 ${remainingRisk} 条风险信号`
              : `      ... and ${remainingRisk} more risk signal${remainingRisk === 1 ? "" : "s"}`,
          ),
        );
      }

      const breakdown = r.scoreBreakdown ?? deriveScoreBreakdown(r);
      const trustIgnored = breakdown.trustIgnoredReason !== undefined;
      if (r.trust.length > 0 && (r.evidence.length > 0 || trustIgnored)) {
        for (const e of r.trust) {
          const title = sanitizeInlineText(e.title[lang], 240);
          if (trustIgnored) {
            const weightTag = paint("dim", formatWeightTag(e, lang, true));
            lines.push(`      ${paint("dim", "–")} ${paint("dim", title)}  ${weightTag}`);
          } else {
            lines.push(`      ${paint("green", "✓")} ${title}`);
          }
        }
        if (trustIgnored) {
          lines.push(paint("dim", `      ${trustIgnoredNote(lang)}`));
        }
      }

      for (const diag of formatScanEntryDiagnostics(r, lang)) {
        lines.push(paint("dim", `      ${diag}`));
      }
    }

    for (const sk of src.skipped) {
      const kindTag = sk.kind === "skill" ? (lang === "zh" ? "技能" : "skill") : "mcp";
      lines.push(paint("dim", `  · ${sanitizeInlineText(sk.name)} (${kindTag}) — ${skipReasonLabel(sk.reason, lang)}`));
    }
  }

  // Surface shared scan-wide warnings once at the bottom of the scan report.
  const rateLimitedEntries = report.results.filter(
    (e) => e.result.failureReason === "rate-limit" || e.result.coverage.reason === "rate-limit",
  );
  const tokenInvalid = report.results.some((e) => isTokenInvalidResult(e.result));
  const staleEntries = report.results.filter((e) => isStaleResult(e.result));
  const nonErrorResults = report.results.filter((e) => e.result.verdict !== "error");
  const missingIoc = nonErrorResults.some((e) => e.result.coverage.missing.includes("ioc"));
  const staleIocEntries = nonErrorResults.filter(
    (e) => !e.result.coverage.missing.includes("ioc") && e.result.coverage.iocStale,
  );
  const hasUnauthPrivateRepo404 = report.results.some((e) => isUnauthenticatedPrivateRepo404(e.result));
  const warnings: string[] = [];

  if (report.truncated && report.uncheckedTargets.length > 0) {
    const unchecked = report.uncheckedTargets.map((t) => sanitizeInlineText(t));
    warnings.push(
      lang === "zh"
        ? `警告：部分配置或技能的目标数超过单次提取上限，以下 ${unchecked.length} 个目标未检查：${unchecked.join("、")}。请使用 \`lurecheck check\` 单独检查。`
        : `WARNING: Some configs or skills exceeded the per-entry target extraction limit; ${unchecked.length} target(s) were NOT checked: ${unchecked.join(", ")}. Check them individually with \`lurecheck check\`.`,
    );
  }
  if (tokenInvalid) {
    warnings.push(tokenInvalidWarning(lang));
  }
  if (rateLimitedEntries.length > 0) {
    const earliestResetAt = pickEarliestTimestamp(
      rateLimitedEntries.map((e) => e.result.resetAt ?? e.result.coverage.resetAt),
    );
    const hint = failureHint("rate-limit", lang, earliestResetAt, tokenInvalid);
    if (hint) warnings.push(hint);
  }
  if (staleEntries.length > 0) {
    const oldestStaleAt = pickEarliestTimestamp(staleEntries.map((e) => e.result.coverage.staleFetchedAt));
    warnings.push(staleCacheWarning(lang, oldestStaleAt));
  }
  if (missingIoc) {
    warnings.push(missingIocWarning(lang));
  }
  if (staleIocEntries.length > 0) {
    const oldestIocStaleAt = pickEarliestTimestamp(staleIocEntries.map((e) => e.result.coverage.iocStaleFetchedAt));
    warnings.push(staleIocWarning(lang, oldestIocStaleAt));
  }
  if (hasUnauthPrivateRepo404) {
    warnings.push(privateRepoHint(lang));
  }

  if (warnings.length > 0) {
    lines.push("");
    for (const w of warnings) lines.push(paint("yellow", w));
  }

  if (s.targets > 0 && s.worstVerdict === "no-lure-signals") {
    lines.push("");
    lines.push(paint("dim", scanDisclaimer(lang)));
  }

  return lines.join("\n");
}

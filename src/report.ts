import type { CheckResult, Evidence, FailureReason, Lang, ScanReport, SkipReason, Verdict } from "./types.js";
import { sanitizeInlineText } from "./util.js";

export function detectLang(argLang?: string | null, env: NodeJS.ProcessEnv = process.env): Lang {
  const v = (argLang ?? env.LURECHECK_LANG ?? env.LC_ALL ?? env.LANG ?? "").toLowerCase();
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

const COLORS = { red: "\x1b[31m", yellow: "\x1b[33m", green: "\x1b[32m", dim: "\x1b[2m", bold: "\x1b[1m", reset: "\x1b[0m" };

function painter(enabled: boolean) {
  return (color: keyof typeof COLORS, s: string) => (enabled ? `${COLORS[color]}${s}${COLORS.reset}` : s);
}

function verdictColor(v: Verdict): keyof typeof COLORS {
  if (v === "known-malicious" || v === "high") return "red";
  if (v === "review" || v === "incomplete" || v === "error") return "yellow";
  if (v === "no-lure-signals") return "green";
  return "dim";
}

function evidenceLine(e: Evidence, lang: Lang, paint: ReturnType<typeof painter>): string[] {
  const mark = e.severity === "critical" ? paint("red", "✖") : e.severity === "trust" ? paint("green", "✓") : paint("yellow", "!");
  const title = sanitizeInlineText(e.title[lang], 240);
  const detail = sanitizeInlineText(e.detail[lang], 600);
  return [`  ${mark} ${title}`, paint("dim", `    ${detail}`)];
}

export function resultSubject(r: CheckResult): string {
  const pkg = r.npmPackage ?? r.pypiPackage;
  const cleanPkg = pkg ? sanitizeInlineText(pkg) : undefined;
  const repo = r.repo ? sanitizeInlineText(r.repo) : null;
  if (cleanPkg) return repo ? `${cleanPkg} → ${repo}` : cleanPkg;
  return repo ?? sanitizeInlineText(r.target);
}

export function oneLineReason(r: CheckResult, lang: Lang): string {
  const top = r.evidence.slice(0, 3).map((e) => sanitizeInlineText(e.title[lang], 240));
  const label = VERDICT_LABEL[r.verdict][lang];
  const subject = resultSubject(r);
  return top.length ? `${subject}: ${label}. ${top.join("; ")}.` : `${subject}: ${label}.`;
}

function failureHint(reason: FailureReason, lang: Lang, resetAt?: string, tokenInvalidAlreadyShown = false): string | null {
  switch (reason) {
    case "rate-limit":
      if (resetAt) {
        return lang === "zh"
          ? `GitHub API 额度不够（将于 ${resetAt} 重置）。设置 GITHUB_TOKEN 或运行 \`gh auth login\`，额度会从每小时 60 次提高到 5,000 次。`
          : `Ran out of GitHub API quota (resets at ${resetAt}). Set GITHUB_TOKEN or run \`gh auth login\` to go from 60 to 5,000 requests per hour.`;
      }
      return lang === "zh"
        ? "GitHub API 额度不够。设置 GITHUB_TOKEN 或运行 `gh auth login`，额度会从每小时 60 次提高到 5,000 次。"
        : "Ran out of GitHub API quota. Set GITHUB_TOKEN or run `gh auth login` to go from 60 to 5,000 requests per hour.";
    case "budget":
      return lang === "zh"
        ? "本次检查的 GitHub API 调用预算已用完，部分数据未采集完成。请稍后重试或单独检查该仓库。"
        : "Reached the per-check GitHub API call budget before all collectors finished. Retry later or check a single repository.";
    case "token-invalid":
      if (tokenInvalidAlreadyShown) return null;
      return lang === "zh"
        ? "GitHub 认证失败（HTTP 401）。请设置有效的 GITHUB_TOKEN 或运行 `gh auth login`。"
        : "GitHub authentication failed (HTTP 401). Set a valid GITHUB_TOKEN or run `gh auth login`.";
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

export function formatResult(r: CheckResult, lang: Lang, color = false): string {
  const paint = painter(color);
  const lines: string[] = [];
  const pkg = r.npmPackage ?? r.pypiPackage;
  const cleanPkg = pkg ? sanitizeInlineText(pkg) : undefined;
  const repo = r.repo ? sanitizeInlineText(r.repo) : null;
  const subject = cleanPkg ? `${cleanPkg} → ${repo ?? "?"}` : (repo ?? sanitizeInlineText(r.target));
  lines.push(`${paint("bold", "lurecheck")} · ${subject}`);
  const label = paint(verdictColor(r.verdict), paint("bold", VERDICT_LABEL[r.verdict][lang]));
  const scoreText = lang === "zh" ? `风险分 ${r.score}/100` : `score ${r.score}/100`;
  const hideScore = r.verdict === "error" || r.verdict === "not-found" || r.verdict === "incomplete";
  lines.push(hideScore ? label : `${label}   ${paint("dim", scoreText)}`);
  if (r.error) lines.push(paint("dim", `  ${sanitizeInlineText(r.error, 300)}`));
  lines.push("");

  for (const e of r.evidence) lines.push(...evidenceLine(e, lang, paint));
  if (r.trust.length) {
    if (r.evidence.length) lines.push("");
    for (const e of r.trust) lines.push(...evidenceLine(e, lang, paint));
  }
  if (r.evidence.length || r.trust.length) lines.push("");

  if (r.verdict !== "not-found" && r.verdict !== "error") {
    const missing = r.coverage.missing.map((m) => sanitizeInlineText(m, 80)).join(", ");
    const cov = r.coverage.complete
      ? lang === "zh" ? "数据完整" : "complete"
      : lang === "zh" ? `缺少：${missing}` : `missing: ${missing}`;
    lines.push(
      paint("dim", lang === "zh" ? `覆盖：${cov} · 调用 GitHub API ${r.apiCalls} 次` : `Coverage: ${cov} · ${r.apiCalls} GitHub API calls`),
    );
  }

  const isStale = Boolean(r.stale || r.coverage.stale);
  if (isStale) {
    const ts = r.coverage.staleFetchedAt ? sanitizeInlineText(r.coverage.staleFetchedAt, 80) : undefined;
    const staleMsg = ts
      ? lang === "zh"
        ? `实时请求失败，本次结果来自过期缓存（抓取于 ${ts}），信号可能已过期。`
        : `Served from stale cache (fetched ${ts}) because a live request failed; results may be outdated.`
      : lang === "zh"
        ? "实时请求失败，本次结果来自过期缓存，信号可能已过期。"
        : "Served from stale cache because a live request failed; results may be outdated.";
    lines.push(paint("yellow", staleMsg));
  }

  if (r.verdict !== "error") {
    if (r.coverage.missing.includes("ioc")) {
      lines.push(
        paint(
          "yellow",
          lang === "zh"
            ? "未能加载已知恶意仓库（IOC）列表；请运行 `lurecheck update-ioc` 刷新。"
            : "Known-malicious IOC list could not be loaded; run `lurecheck update-ioc` to refresh it.",
        ),
      );
    } else if (r.coverage.iocStale) {
      const iocTs = r.coverage.iocStaleFetchedAt;
      const iocStaleMsg = iocTs
        ? lang === "zh"
          ? `已知恶意仓库（IOC）列表已过期（缓存于 ${iocTs}），刷新失败后使用了本地缓存；联网后请运行 \`lurecheck update-ioc\` 更新。`
          : `Known-malicious IOC list is stale (cached ${iocTs}) because refresh failed; run \`lurecheck update-ioc\` when online.`
        : lang === "zh"
          ? "已知恶意仓库（IOC）列表已过期，刷新失败后使用了本地缓存；联网后请运行 `lurecheck update-ioc` 更新。"
          : "Known-malicious IOC list is stale because refresh failed; run `lurecheck update-ioc` when online.";
      lines.push(paint("yellow", iocStaleMsg));
    }
  }

  const isTokenInvalid = Boolean(r.tokenInvalid || r.coverage.tokenInvalid);
  if (isTokenInvalid) {
    lines.push(
      paint(
        "yellow",
        lang === "zh"
          ? "配置的 GitHub Token 被拒绝（HTTP 401），已降级为匿名请求（每小时 60 次）。请更新 GITHUB_TOKEN 或运行 `gh auth login`。"
          : "Configured GitHub token was rejected (HTTP 401); fell back to unauthenticated requests (60/hour). Refresh GITHUB_TOKEN or run `gh auth login`.",
      ),
    );
  }

  const reason = r.failureReason ?? (r.coverage.reason && r.coverage.reason !== "fetch-errors" ? r.coverage.reason : undefined);
  const rawResetAt = r.resetAt ?? r.coverage.resetAt;
  const resetAt = rawResetAt ? sanitizeInlineText(rawResetAt, 80) : undefined;
  if (reason) {
    const hint = failureHint(reason, lang, resetAt, isTokenInvalid);
    if (hint) lines.push(paint("yellow", hint));
  }

  if (r.verdict === "not-found" && r.unauthenticated && !r.npmPackage && !r.pypiPackage) {
    lines.push(
      paint(
        "yellow",
        lang === "zh"
          ? "未认证时，GitHub 对私有仓库也会返回 404。如果这是私有仓库，请设置 GITHUB_TOKEN 或运行 `gh auth login`。"
          : "GitHub also returns 404 for private repositories when unauthenticated. If this is a private repo, set GITHUB_TOKEN or run `gh auth login`.",
      ),
    );
  }

  if (r.verdict === "no-lure-signals") {
    lines.push(
      paint(
        "dim",
        lang === "zh"
          ? "lurecheck 检查的是来源和诱饵信号，不扫描代码内容；安装不熟悉的代码前仍建议用内容扫描器或沙箱。"
          : "lurecheck checks provenance and lure signals, not code. Unfamiliar code still deserves a content scanner or a sandbox.",
      ),
    );
  }
  return lines.join("\n");
}

function skipReasonLabel(reason: SkipReason, lang: Lang): string {
  switch (reason) {
    case "local-only":
      return lang === "zh" ? "仅本地命令/目录（已跳过）" : "local-only (skipped)";
    case "unsupported-source":
      return lang === "zh" ? "容器镜像或暂不支持的启动器，暂不支持检查（未检查）" : "container image or unsupported launcher, which lurecheck cannot check (NOT checked)";
    case "non-github-url":
      return lang === "zh" ? "非 GitHub 远程地址（已跳过）" : "non-GitHub remote URL (skipped)";
    case "no-targets":
      return lang === "zh" ? "未发现可检查目标（已跳过）" : "no checkable targets (skipped)";
  }
}

export function formatScanReport(report: ScanReport, lang: Lang, color = false): string {
  const paint = painter(color);
  const lines: string[] = [];

  const scopeText =
    report.scope === "explicit"
      ? lang === "zh" ? "指定路径" : "explicit paths"
      : report.scope;
  lines.push(`${paint("bold", "lurecheck scan")} · ${scopeText}`);

  for (const u of report.unreadable) {
    lines.push(
      paint(
        "yellow",
        lang === "zh"
          ? `无法读取，其中内容未检查：${sanitizeInlineText(u.source, Infinity)} [${u.agent}]（${u.error}）`
          : `Could not read, nothing in it was checked: ${sanitizeInlineText(u.source, Infinity)} [${u.agent}] (${u.error})`,
      ),
    );
  }

  if (report.sources.length === 0) {
    if (report.unreadable.length > 0) return lines.join("\n");
    lines.push(
      paint(
        "dim",
        lang === "zh"
          ? "未发现本地 MCP 配置文件或技能目录。"
          : "No local MCP config files or skill directories found.",
      ),
    );
    return lines.join("\n");
  }

  const s = report.summary;
  const summaryLine =
    lang === "zh"
      ? `发现 ${s.sources} 个配置/技能源 · 检查 ${s.targets} 个目标（去重后 ${s.uniqueTargets} 个）· 跳过 ${s.skipped} 个本地项`
      : `Scanned ${s.sources} source(s) · ${s.targets} target(s) (${s.uniqueTargets} unique) · ${s.skipped} skipped`;
  lines.push(paint("dim", summaryLine));

  if (s.targets === 0 && s.skipped === 0) {
    lines.push("");
    lines.push(
      paint(
        "dim",
        lang === "zh"
          ? "已扫描的配置文件中未发现可检查的 GitHub 仓库或 npm 包。"
          : "No GitHub repositories or npm packages were found in the scanned configs.",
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
      const label = paint(verdictColor(r.verdict), paint("bold", VERDICT_LABEL[r.verdict][lang]));
      const scorePart = hideScore
        ? ""
        : ` ${paint("dim", lang === "zh" ? `(${r.score}/100)` : `(score ${r.score}/100)`)}`;
      const subject = resultSubject(r);
      const kindTag = entry.kind === "skill" ? (lang === "zh" ? "技能" : "skill") : "mcp";
      lines.push(`  • ${paint("bold", sanitizeInlineText(entry.name))} ${paint("dim", `(${kindTag}: ${subject})`)} — ${label}${scorePart}`);

      for (const e of r.evidence.slice(0, 3)) {
        const mark = e.severity === "critical" ? paint("red", "✖") : paint("yellow", "!");
        lines.push(`      ${mark} ${sanitizeInlineText(e.title[lang], 240)}`);
      }
      if (r.verdict === "incomplete" || r.verdict === "error") {
        if (r.error) lines.push(paint("dim", `      ${sanitizeInlineText(r.error, 300)}`));
      }
    }

    for (const sk of src.skipped) {
      const kindTag = sk.kind === "skill" ? (lang === "zh" ? "技能" : "skill") : "mcp";
      lines.push(paint("dim", `  · ${sanitizeInlineText(sk.name)} (${kindTag}) — ${skipReasonLabel(sk.reason, lang)}`));
    }
  }

  // Surface shared rate-limit / token-invalid warnings once at the bottom of the scan report.
  const rateLimitedEntry = report.results.find(
    (e) => e.result.failureReason === "rate-limit" || e.result.coverage.reason === "rate-limit",
  );
  const tokenInvalid = report.results.some((e) => e.result.tokenInvalid || e.result.coverage.tokenInvalid);
  const warnings: string[] = [];

  if (tokenInvalid) {
    warnings.push(
      lang === "zh"
        ? "配置的 GitHub Token 被拒绝（HTTP 401），已降级为匿名请求（每小时 60 次）。请更新 GITHUB_TOKEN 或运行 `gh auth login`。"
        : "Configured GitHub token was rejected (HTTP 401); fell back to unauthenticated requests (60/hour). Refresh GITHUB_TOKEN or run `gh auth login`.",
    );
  }
  if (rateLimitedEntry) {
    const rawResetAt = rateLimitedEntry.result.resetAt ?? rateLimitedEntry.result.coverage.resetAt;
    const resetAt = rawResetAt ? sanitizeInlineText(rawResetAt, 80) : undefined;
    const hint = failureHint("rate-limit", lang, resetAt, tokenInvalid);
    if (hint) warnings.push(hint);
  }

  if (warnings.length > 0) {
    lines.push("");
    for (const w of warnings) lines.push(paint("yellow", w));
  }

  if (s.targets > 0 && s.worstVerdict === "no-lure-signals") {
    lines.push("");
    lines.push(
      paint(
        "dim",
        lang === "zh"
          ? "lurecheck 检查的是来源和诱饵信号，不扫描代码内容；安装不熟悉的代码前仍建议用内容扫描器或沙箱。"
          : "lurecheck checks provenance and lure signals, not code. Unfamiliar code still deserves a content scanner or a sandbox.",
      ),
    );
  }

  return lines.join("\n");
}

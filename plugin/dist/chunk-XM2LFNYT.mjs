import {
  Checker,
  VERDICT_RANK,
  checkerOptionsFromEnv,
  cliInvalidAgentError,
  deriveScoreBreakdown,
  emptyScoreBreakdown,
  extractTargetsDetailed,
  extractTargetsFromArgvDetailed,
  formatCollectorName,
  githubWebUrlRef,
  hookHelpText,
  localizeCheckError,
  parseLang,
  parseTarget,
  refKey,
  sanitizeInlineText
} from "./chunk-7OPMN5QL.mjs";

// src/report.ts
function detectLang(argLang, env = process.env) {
  const explicit = parseLang(argLang);
  if (explicit) return explicit;
  const v = (env.LURECHECK_LANG ?? env.LC_ALL ?? env.LANG ?? "").toLowerCase();
  return v.startsWith("zh") ? "zh" : "en";
}
var VERDICT_LABEL = {
  "known-malicious": { en: "KNOWN MALICIOUS \u2014 do not install", zh: "\u5DF2\u77E5\u6076\u610F \u2014\u2014 \u4E0D\u8981\u5B89\u88C5" },
  high: { en: "HIGH RISK \u2014 do not install", zh: "\u9AD8\u98CE\u9669 \u2014\u2014 \u4E0D\u8981\u5B89\u88C5" },
  review: { en: "REVIEW \u2014 check before installing", zh: "\u9700\u8981\u6838\u5B9E \u2014\u2014 \u5B89\u88C5\u524D\u8BF7\u4EBA\u5DE5\u786E\u8BA4" },
  "no-lure-signals": { en: "NO LURE SIGNALS FOUND", zh: "\u672A\u53D1\u73B0\u8BF1\u9975\u4FE1\u53F7" },
  incomplete: { en: "INCOMPLETE \u2014 not enough data for a verdict", zh: "\u6570\u636E\u4E0D\u5168 \u2014\u2014 \u65E0\u6CD5\u7ED9\u51FA\u7ED3\u8BBA" },
  "not-found": { en: "NOT FOUND", zh: "\u627E\u4E0D\u5230\u8BE5\u4ED3\u5E93\u6216\u5305" },
  error: { en: "ERROR", zh: "\u51FA\u9519" }
};
var BELOW_THRESHOLD_LABEL = {
  weak: {
    en: "BELOW REVIEW THRESHOLD \u2014 weak signals only, listed below",
    zh: "\u672A\u8FBE\u5230\u6838\u5B9E\u6807\u51C6 \u2014\u2014 \u53EA\u6709\u8F83\u5F31\u7684\u4FE1\u53F7\uFF0C\u89C1\u4E0B\u6587"
  },
  offset: {
    en: "BELOW REVIEW THRESHOLD \u2014 risk signals offset by trust signals, both listed below",
    zh: "\u672A\u8FBE\u5230\u6838\u5B9E\u6807\u51C6 \u2014\u2014 \u6709\u98CE\u9669\u4FE1\u53F7\uFF0C\u4F46\u88AB\u4FE1\u4EFB\u4FE1\u53F7\u62B5\u6D88\uFF0C\u89C1\u4E0B\u6587"
  }
};
function verdictLabel(r, lang) {
  if (r.verdict !== "no-lure-signals" || r.evidence.length === 0) return VERDICT_LABEL[r.verdict][lang];
  const { riskTotal, thresholds } = deriveScoreBreakdown(r);
  return BELOW_THRESHOLD_LABEL[riskTotal >= thresholds.review ? "offset" : "weak"][lang];
}
var COLORS = {
  red: "\x1B[31m",
  yellow: "\x1B[33m",
  green: "\x1B[32m",
  dim: "\x1B[2m",
  bold: "\x1B[1m",
  reset: "\x1B[0m"
};
function painter(enabled) {
  return (color, s) => enabled ? `${COLORS[color]}${s}${COLORS.reset}` : s;
}
function verdictColor(r) {
  const v = r.verdict;
  if (v === "known-malicious" || v === "high") return "red";
  if (v === "review" || v === "incomplete" || v === "error") return "yellow";
  if (v === "no-lure-signals") return r.evidence.length > 0 ? "yellow" : "green";
  return "dim";
}
function formatWeightTag(e, lang, ignored = false) {
  if (e.severity === "critical") {
    return lang === "zh" ? `[+${e.weight} \u51B3\u5B9A\u6027]` : `[+${e.weight} decisive]`;
  }
  if (e.severity === "trust") {
    if (ignored) {
      return lang === "zh" ? `[${e.weight} \u5DF2\u5FFD\u7565]` : `[${e.weight} ignored]`;
    }
    return `[${e.weight}]`;
  }
  return `[+${e.weight}]`;
}
function evidenceLine(e, lang, paint, ignored = false) {
  const weightTag = paint("dim", formatWeightTag(e, lang, ignored));
  const title = sanitizeInlineText(e.title[lang], 240);
  const detail = sanitizeInlineText(e.detail[lang], 600);
  if (e.severity === "trust" && ignored) {
    const mark2 = paint("dim", "\u2013");
    return [`  ${mark2} ${paint("dim", title)}  ${weightTag}`, paint("dim", `    ${detail}`)];
  }
  const mark = e.severity === "critical" ? paint("red", "\u2716") : e.severity === "trust" ? paint("green", "\u2713") : paint("yellow", "!");
  return [`  ${mark} ${title}  ${weightTag}`, paint("dim", `    ${detail}`)];
}
function formatScoreBreakdownLine(b, lang) {
  const { review, high } = b.thresholds;
  if (b.critical) {
    return lang === "zh" ? `\u8BC4\u5206\uFF1A\u547D\u4E2D\u51B3\u5B9A\u6027\u89C4\u5219\uFF08100/100\uFF09\xB7 \u9608\u503C\uFF1A\u6838\u5B9E \u2265 ${review}\uFF0C\u9AD8\u98CE\u9669 \u2265 ${high}` : `Score: decisive rule triggered (100/100) \xB7 thresholds: review \u2265 ${review}, high \u2265 ${high}`;
  }
  const capped = b.riskTotal + b.appliedTrustOffset > 99;
  if (lang === "zh") {
    const trust2 = b.trustIgnoredReason ? `0\uFF08\u5DF2\u5FFD\u7565 ${b.trustOffset}\uFF09` : `${b.appliedTrustOffset}`;
    return `\u8BC4\u5206\uFF1A\u98CE\u9669 +${b.riskTotal}\uFF0C\u4FE1\u4EFB ${trust2}${capped ? "\uFF0C\u6700\u9AD8\u8BA1 99" : ""} \xB7 \u9608\u503C\uFF1A\u6838\u5B9E \u2265 ${review}\uFF0C\u9AD8\u98CE\u9669 \u2265 ${high}`;
  }
  const trust = b.trustIgnoredReason ? `0 trust (${b.trustOffset} ignored)` : `${b.appliedTrustOffset} trust`;
  return `Score: +${b.riskTotal} risk, ${trust}${capped ? ", capped at 99" : ""} \xB7 thresholds: review \u2265 ${review}, high \u2265 ${high}`;
}
function resultSubject(r) {
  const pkg = r.npmPackage ?? r.pypiPackage;
  const cleanPkg = pkg ? sanitizeInlineText(pkg) : void 0;
  const repo = r.repo ? sanitizeInlineText(r.repo) : null;
  if (cleanPkg) return repo ? `${cleanPkg} \u2192 ${repo}` : cleanPkg;
  return repo ?? sanitizeInlineText(r.target);
}
function failureHint(reason, lang, resetAt, tokenInvalidAlreadyShown = false) {
  switch (reason) {
    case "rate-limit":
      if (resetAt) {
        return lang === "zh" ? `GitHub API \u989D\u5EA6\u4E0D\u591F\uFF08\u5C06\u4E8E ${resetAt} \u91CD\u7F6E\uFF09\u3002\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C \`gh auth login\`\uFF0C\u989D\u5EA6\u4F1A\u4ECE\u6BCF\u5C0F\u65F6 60 \u6B21\u63D0\u9AD8\u5230 5,000 \u6B21\u3002` : `Ran out of GitHub API quota (resets at ${resetAt}). Set GITHUB_TOKEN or run \`gh auth login\` to go from 60 to 5,000 requests per hour.`;
      }
      return lang === "zh" ? "GitHub API \u989D\u5EA6\u4E0D\u591F\u3002\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\uFF0C\u989D\u5EA6\u4F1A\u4ECE\u6BCF\u5C0F\u65F6 60 \u6B21\u63D0\u9AD8\u5230 5,000 \u6B21\u3002" : "Ran out of GitHub API quota. Set GITHUB_TOKEN or run `gh auth login` to go from 60 to 5,000 requests per hour.";
    case "budget":
      return lang === "zh" ? "\u672C\u6B21\u68C0\u67E5\u7684 GitHub API \u8C03\u7528\u9884\u7B97\u5DF2\u7528\u5B8C\uFF0C\u90E8\u5206\u6570\u636E\u672A\u91C7\u96C6\u5B8C\u6210\u3002\u8BF7\u7A0D\u540E\u91CD\u8BD5\u6216\u5355\u72EC\u68C0\u67E5\u8BE5\u4ED3\u5E93\u3002" : "Reached the per-check GitHub API call budget before all collectors finished. Retry later or check a single repository.";
    case "token-invalid":
      if (tokenInvalidAlreadyShown) return null;
      return lang === "zh" ? "GitHub \u8BA4\u8BC1\u5931\u8D25\uFF08HTTP 401\uFF09\u3002\u8BF7\u8BBE\u7F6E\u6709\u6548\u7684 GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\u3002" : "GitHub authentication failed (HTTP 401). Set a valid GITHUB_TOKEN or run `gh auth login`.";
    case "forbidden":
      return lang === "zh" ? "\u8BBF\u95EE\u8BE5\u4ED3\u5E93\u6216\u63A5\u53E3\u53D7\u9650\uFF08HTTP 403\uFF09\u3002\u8BF7\u68C0\u67E5\u4ED3\u5E93\u6743\u9650\u3001SSO \u6388\u6743\uFF0C\u6216\u8BBE\u7F6E GITHUB_TOKEN / \u8FD0\u884C `gh auth login`\u3002" : "Access to this repository or endpoint is restricted (HTTP 403). Check permissions, SSO authorization, or set GITHUB_TOKEN / run `gh auth login`.";
    case "legal-unavailable":
      return lang === "zh" ? "\u8BE5\u4ED3\u5E93\u56E0\u6CD5\u5F8B\u539F\u56E0\u4E0D\u53EF\u7528\uFF08HTTP 451\uFF0C\u4F8B\u5982 DMCA \u4E0B\u67B6\uFF09\uFF0C\u65E0\u6CD5\u68C0\u67E5\u3002" : "This repository is unavailable for legal reasons (HTTP 451, such as a DMCA takedown) and cannot be inspected.";
    case "timeout":
      return lang === "zh" ? "\u7F51\u7EDC\u8BF7\u6C42\u8D85\u65F6\u672A\u80FD\u5B8C\u6210\u3002\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5\u540E\u91CD\u8BD5\u3002" : "A network request timed out before completing. Check your network connection and retry.";
    case "server-error":
      return lang === "zh" ? "\u8FDC\u7A0B\u670D\u52A1\u8FD4\u56DE\u4E86 5xx \u9519\u8BEF\uFF0C\u901A\u5E38\u662F\u4E34\u65F6\u6545\u969C\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002" : "The remote service returned a 5xx server error. This is usually temporary \u2014 wait a moment and retry.";
    case "network":
      return lang === "zh" ? "\u56E0\u7F51\u7EDC\u9519\u8BEF\u65E0\u6CD5\u8FDE\u63A5\u8FDC\u7A0B\u670D\u52A1\u3002\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5\u6216\u4EE3\u7406\u8BBE\u7F6E\u540E\u91CD\u8BD5\u3002" : "Could not reach the remote service due to a network error. Check your internet connection or proxy settings and retry.";
  }
}
function formatResult(r, lang, color = false) {
  const paint = painter(color);
  const lines = [];
  const noRepoLabel = lang === "zh" ? "\u672A\u627E\u5230\u5173\u8054\u4ED3\u5E93" : "no repository found";
  const pkg = r.npmPackage ?? r.pypiPackage;
  const cleanPkg = pkg ? sanitizeInlineText(pkg) : void 0;
  const repo = r.repo ? sanitizeInlineText(r.repo) : null;
  const subject = cleanPkg ? `${cleanPkg} \u2192 ${repo ?? noRepoLabel}` : repo ?? sanitizeInlineText(r.target);
  lines.push(`${paint("bold", "lurecheck")} \xB7 ${subject}`);
  const label = paint(verdictColor(r), paint("bold", verdictLabel(r, lang)));
  const scoreText = lang === "zh" ? `\u98CE\u9669\u5206 ${r.score}/100` : `score ${r.score}/100`;
  const hideScore = r.verdict === "error" || r.verdict === "not-found" || r.verdict === "incomplete";
  const breakdown = r.scoreBreakdown ?? deriveScoreBreakdown(r);
  lines.push(hideScore ? label : `${label}   ${paint("dim", scoreText)}`);
  if (!hideScore) {
    lines.push(paint("dim", formatScoreBreakdownLine(breakdown, lang)));
  }
  const localizedError = localizeCheckError(r, lang);
  if (localizedError) lines.push(paint("dim", `  ${sanitizeInlineText(localizedError, 300)}`));
  lines.push("");
  const trustIgnored = breakdown.trustIgnoredReason !== void 0;
  for (const e of r.evidence) lines.push(...evidenceLine(e, lang, paint));
  if (r.trust.length) {
    if (r.evidence.length) lines.push("");
    for (const e of r.trust) lines.push(...evidenceLine(e, lang, paint, trustIgnored));
    if (trustIgnored) {
      const note = lang === "zh" ? "  \u8BF4\u660E\uFF1A\u8BE5\u5305\u58F0\u79F0\u7684\u4ED3\u5E93\u672A\u7ECF\u9A8C\u8BC1\uFF0C\u6240\u4EE5\u4EE5\u4E0A\u4FE1\u4EFB\u4FE1\u53F7\u4E0D\u8BA1\u5165\u8BC4\u5206\u3002" : "  Note: these trust signals do not count, because the package's link to this repository is unverified.";
      lines.push(paint("dim", note));
    }
  }
  if (r.evidence.length || r.trust.length) lines.push("");
  if (r.verdict !== "not-found" && r.verdict !== "error") {
    const missingNames = r.coverage.missing.map((k) => sanitizeInlineText(formatCollectorName(k, lang), 80));
    const cov = r.coverage.complete ? lang === "zh" ? "\u6570\u636E\u5B8C\u6574" : "complete" : lang === "zh" ? `\u7F3A\u5C11\uFF1A${missingNames.join("\u3001")}` : `missing: ${missingNames.join(", ")}`;
    lines.push(
      paint(
        "dim",
        lang === "zh" ? `\u8986\u76D6\uFF1A${cov} \xB7 \u8C03\u7528 GitHub API ${r.apiCalls} \u6B21` : `Coverage: ${cov} \xB7 ${r.apiCalls} GitHub API calls`
      )
    );
  }
  const isStale = Boolean(r.stale || r.coverage.stale);
  if (isStale) {
    const ts = r.coverage.staleFetchedAt ? sanitizeInlineText(r.coverage.staleFetchedAt, 80) : void 0;
    const staleMsg = ts ? lang === "zh" ? `\u5B9E\u65F6\u8BF7\u6C42\u5931\u8D25\uFF0C\u672C\u6B21\u7ED3\u679C\u6765\u81EA\u8FC7\u671F\u7F13\u5B58\uFF08\u6293\u53D6\u4E8E ${ts}\uFF09\uFF0C\u4FE1\u53F7\u53EF\u80FD\u5DF2\u8FC7\u671F\u3002` : `Served from stale cache (fetched ${ts}) because a live request failed; results may be outdated.` : lang === "zh" ? "\u5B9E\u65F6\u8BF7\u6C42\u5931\u8D25\uFF0C\u672C\u6B21\u7ED3\u679C\u6765\u81EA\u8FC7\u671F\u7F13\u5B58\uFF0C\u4FE1\u53F7\u53EF\u80FD\u5DF2\u8FC7\u671F\u3002" : "Served from stale cache because a live request failed; results may be outdated.";
    lines.push(paint("yellow", staleMsg));
  }
  if (r.verdict !== "error") {
    if (r.coverage.missing.includes("ioc")) {
      lines.push(
        paint(
          "yellow",
          lang === "zh" ? "\u672A\u80FD\u52A0\u8F7D\u5DF2\u77E5\u6076\u610F\u4ED3\u5E93\uFF08IOC\uFF09\u5217\u8868\uFF1B\u8BF7\u8FD0\u884C `lurecheck update-ioc` \u5237\u65B0\u3002" : "Known-malicious IOC list could not be loaded; run `lurecheck update-ioc` to refresh it."
        )
      );
    } else if (r.coverage.iocStale) {
      const iocTs = r.coverage.iocStaleFetchedAt;
      const iocStaleMsg = iocTs ? lang === "zh" ? `\u5DF2\u77E5\u6076\u610F\u4ED3\u5E93\uFF08IOC\uFF09\u5217\u8868\u5DF2\u8FC7\u671F\uFF08\u7F13\u5B58\u4E8E ${iocTs}\uFF09\uFF0C\u5237\u65B0\u5931\u8D25\u540E\u4F7F\u7528\u4E86\u672C\u5730\u7F13\u5B58\uFF1B\u8054\u7F51\u540E\u8BF7\u8FD0\u884C \`lurecheck update-ioc\` \u66F4\u65B0\u3002` : `Known-malicious IOC list is stale (cached ${iocTs}) because refresh failed; run \`lurecheck update-ioc\` when online.` : lang === "zh" ? "\u5DF2\u77E5\u6076\u610F\u4ED3\u5E93\uFF08IOC\uFF09\u5217\u8868\u5DF2\u8FC7\u671F\uFF0C\u5237\u65B0\u5931\u8D25\u540E\u4F7F\u7528\u4E86\u672C\u5730\u7F13\u5B58\uFF1B\u8054\u7F51\u540E\u8BF7\u8FD0\u884C `lurecheck update-ioc` \u66F4\u65B0\u3002" : "Known-malicious IOC list is stale because refresh failed; run `lurecheck update-ioc` when online.";
      lines.push(paint("yellow", iocStaleMsg));
    }
  }
  const isTokenInvalid = Boolean(r.tokenInvalid || r.coverage.tokenInvalid);
  if (isTokenInvalid) {
    lines.push(
      paint(
        "yellow",
        lang === "zh" ? "\u914D\u7F6E\u7684 GitHub Token \u88AB\u62D2\u7EDD\uFF08HTTP 401\uFF09\uFF0C\u5DF2\u964D\u7EA7\u4E3A\u533F\u540D\u8BF7\u6C42\uFF08\u6BCF\u5C0F\u65F6 60 \u6B21\uFF09\u3002\u8BF7\u66F4\u65B0 GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\u3002" : "Configured GitHub token was rejected (HTTP 401); fell back to unauthenticated requests (60/hour). Refresh GITHUB_TOKEN or run `gh auth login`."
      )
    );
  }
  const reason = r.failureReason ?? (r.coverage.reason && r.coverage.reason !== "fetch-errors" ? r.coverage.reason : void 0);
  const rawResetAt = r.resetAt ?? r.coverage.resetAt;
  const resetAt = rawResetAt ? sanitizeInlineText(rawResetAt, 80) : void 0;
  if (reason) {
    const hint = failureHint(reason, lang, resetAt, isTokenInvalid);
    if (hint) lines.push(paint("yellow", hint));
  }
  if (r.verdict === "not-found" && r.unauthenticated && !r.npmPackage && !r.pypiPackage) {
    lines.push(
      paint(
        "yellow",
        lang === "zh" ? "\u672A\u8BA4\u8BC1\u65F6\uFF0CGitHub \u5BF9\u79C1\u6709\u4ED3\u5E93\u4E5F\u4F1A\u8FD4\u56DE 404\u3002\u5982\u679C\u8FD9\u662F\u79C1\u6709\u4ED3\u5E93\uFF0C\u8BF7\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\u3002" : "GitHub also returns 404 for private repositories when unauthenticated. If this is a private repo, set GITHUB_TOKEN or run `gh auth login`."
      )
    );
  }
  if (r.verdict === "no-lure-signals") {
    lines.push(
      paint(
        "dim",
        lang === "zh" ? "lurecheck \u68C0\u67E5\u7684\u662F\u6765\u6E90\u548C\u8BF1\u9975\u4FE1\u53F7\uFF0C\u4E0D\u626B\u63CF\u4EE3\u7801\u5185\u5BB9\uFF1B\u5B89\u88C5\u4E0D\u719F\u6089\u7684\u4EE3\u7801\u524D\u4ECD\u5EFA\u8BAE\u7528\u5185\u5BB9\u626B\u63CF\u5668\u6216\u6C99\u7BB1\u3002" : "lurecheck checks provenance and lure signals, not code. Unfamiliar code still deserves a content scanner or a sandbox."
      )
    );
  }
  return lines.join("\n");
}
function skipReasonLabel(reason, lang) {
  switch (reason) {
    case "local-only":
      return lang === "zh" ? "\u4EC5\u672C\u5730\u547D\u4EE4/\u76EE\u5F55\uFF08\u5DF2\u8DF3\u8FC7\uFF09" : "local-only (skipped)";
    case "unsupported-source":
      return lang === "zh" ? "\u5BB9\u5668\u955C\u50CF\u6216\u6682\u4E0D\u652F\u6301\u7684\u542F\u52A8\u65B9\u5F0F\uFF08\u672A\u68C0\u67E5\uFF09" : "container image or unsupported launcher, which lurecheck cannot check (NOT checked)";
    case "non-github-url":
      return lang === "zh" ? "\u975E GitHub \u8FDC\u7A0B\u5730\u5740\uFF08\u5DF2\u8DF3\u8FC7\uFF09" : "non-GitHub remote URL (skipped)";
    case "no-targets":
      return lang === "zh" ? "\u672A\u53D1\u73B0\u53EF\u68C0\u67E5\u76EE\u6807\uFF08\u5DF2\u8DF3\u8FC7\uFF09" : "no checkable targets (skipped)";
  }
}
function formatScanReport(report, lang, color = false) {
  const paint = painter(color);
  const lines = [];
  const scopeText = report.scope === "explicit" ? lang === "zh" ? "\u6307\u5B9A\u8DEF\u5F84" : "explicit paths" : report.scope;
  lines.push(`${paint("bold", "lurecheck scan")} \xB7 ${scopeText}`);
  for (const u of report.unreadable) {
    lines.push(
      paint(
        "yellow",
        lang === "zh" ? `\u65E0\u6CD5\u8BFB\u53D6\uFF0C\u5176\u4E2D\u5185\u5BB9\u672A\u68C0\u67E5\uFF1A${sanitizeInlineText(u.source, Infinity)} [${u.agent}]\uFF08${u.error}\uFF09` : `Could not read, nothing in it was checked: ${sanitizeInlineText(u.source, Infinity)} [${u.agent}] (${u.error})`
      )
    );
  }
  if (report.sources.length === 0) {
    if (report.unreadable.length > 0) return lines.join("\n");
    lines.push(
      paint(
        "dim",
        lang === "zh" ? "\u672A\u53D1\u73B0\u672C\u5730 MCP \u914D\u7F6E\u6587\u4EF6\u6216\u6280\u80FD\u76EE\u5F55\u3002" : "No local MCP config files or skill directories found."
      )
    );
    return lines.join("\n");
  }
  const s = report.summary;
  const summaryLine = lang === "zh" ? `\u53D1\u73B0 ${s.sources} \u4E2A\u914D\u7F6E/\u6280\u80FD\u6E90 \xB7 \u68C0\u67E5 ${s.targets} \u4E2A\u76EE\u6807\uFF08\u53BB\u91CD\u540E ${s.uniqueTargets} \u4E2A\uFF09\xB7 \u8DF3\u8FC7 ${s.skipped} \u4E2A\u672C\u5730\u9879` : `Scanned ${s.sources} source(s) \xB7 ${s.targets} target(s) (${s.uniqueTargets} unique) \xB7 ${s.skipped} skipped`;
  lines.push(paint("dim", summaryLine));
  if (s.targets === 0 && s.skipped === 0) {
    lines.push("");
    lines.push(
      paint(
        "dim",
        lang === "zh" ? "\u5DF2\u626B\u63CF\u7684\u914D\u7F6E\u6587\u4EF6\u4E2D\u672A\u53D1\u73B0\u53EF\u68C0\u67E5\u7684 GitHub \u4ED3\u5E93\u6216 npm \u5305\u3002" : "No GitHub repositories or npm packages were found in the scanned configs."
      )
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
      const scorePart = hideScore ? "" : ` ${paint("dim", lang === "zh" ? `(${r.score}/100)` : `(score ${r.score}/100)`)}`;
      const subject = resultSubject(r);
      const kindTag = entry.kind === "skill" ? lang === "zh" ? "\u6280\u80FD" : "skill" : "mcp";
      lines.push(
        `  \u2022 ${paint("bold", sanitizeInlineText(entry.name))} ${paint("dim", `(${kindTag}: ${subject})`)} \u2014 ${label}${scorePart}`
      );
      for (const e of r.evidence.slice(0, 3)) {
        const mark = e.severity === "critical" ? paint("red", "\u2716") : paint("yellow", "!");
        lines.push(`      ${mark} ${sanitizeInlineText(e.title[lang], 240)}`);
      }
      if (r.verdict === "incomplete" || r.verdict === "error") {
        const error = localizeCheckError(r, lang);
        if (error) lines.push(paint("dim", `      ${sanitizeInlineText(error, 300)}`));
      }
    }
    for (const sk of src.skipped) {
      const kindTag = sk.kind === "skill" ? lang === "zh" ? "\u6280\u80FD" : "skill" : "mcp";
      lines.push(paint("dim", `  \xB7 ${sanitizeInlineText(sk.name)} (${kindTag}) \u2014 ${skipReasonLabel(sk.reason, lang)}`));
    }
  }
  const rateLimitedEntry = report.results.find(
    (e) => e.result.failureReason === "rate-limit" || e.result.coverage.reason === "rate-limit"
  );
  const tokenInvalid = report.results.some((e) => e.result.tokenInvalid || e.result.coverage.tokenInvalid);
  const warnings = [];
  if (report.truncated && report.uncheckedTargets.length > 0) {
    const unchecked = report.uncheckedTargets.map((t) => sanitizeInlineText(t));
    warnings.push(
      lang === "zh" ? `\u8B66\u544A\uFF1A\u90E8\u5206\u914D\u7F6E\u6216\u6280\u80FD\u7684\u76EE\u6807\u6570\u8D85\u8FC7\u5355\u6B21\u63D0\u53D6\u4E0A\u9650\uFF0C\u4EE5\u4E0B ${unchecked.length} \u4E2A\u76EE\u6807\u672A\u68C0\u67E5\uFF1A${unchecked.join("\u3001")}\u3002\u8BF7\u4F7F\u7528 \`lurecheck check\` \u5355\u72EC\u68C0\u67E5\u3002` : `WARNING: Some configs or skills exceeded the per-entry target extraction limit; ${unchecked.length} target(s) were NOT checked: ${unchecked.join(", ")}. Check them individually with \`lurecheck check\`.`
    );
  }
  if (tokenInvalid) {
    warnings.push(
      lang === "zh" ? "\u914D\u7F6E\u7684 GitHub Token \u88AB\u62D2\u7EDD\uFF08HTTP 401\uFF09\uFF0C\u5DF2\u964D\u7EA7\u4E3A\u533F\u540D\u8BF7\u6C42\uFF08\u6BCF\u5C0F\u65F6 60 \u6B21\uFF09\u3002\u8BF7\u66F4\u65B0 GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\u3002" : "Configured GitHub token was rejected (HTTP 401); fell back to unauthenticated requests (60/hour). Refresh GITHUB_TOKEN or run `gh auth login`."
    );
  }
  if (rateLimitedEntry) {
    const rawResetAt = rateLimitedEntry.result.resetAt ?? rateLimitedEntry.result.coverage.resetAt;
    const resetAt = rawResetAt ? sanitizeInlineText(rawResetAt, 80) : void 0;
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
        lang === "zh" ? "lurecheck \u68C0\u67E5\u7684\u662F\u6765\u6E90\u548C\u8BF1\u9975\u4FE1\u53F7\uFF0C\u4E0D\u626B\u63CF\u4EE3\u7801\u5185\u5BB9\uFF1B\u5B89\u88C5\u4E0D\u719F\u6089\u7684\u4EE3\u7801\u524D\u4ECD\u5EFA\u8BAE\u7528\u5185\u5BB9\u626B\u63CF\u5668\u6216\u6C99\u7BB1\u3002" : "lurecheck checks provenance and lure signals, not code. Unfamiliar code still deserves a content scanner or a sandbox."
      )
    );
  }
  return lines.join("\n");
}

// src/hook.ts
var VALID_AGENTS = ["claude", "codex", "cursor"];
var CURSOR_ALLOW_JSON = JSON.stringify({ permission: "allow" });
function rawCommandOf(input) {
  const c = input.tool_input?.command ?? input.command;
  if (Array.isArray(c)) return c.filter((x) => typeof x === "string");
  return typeof c === "string" ? c : null;
}
function hookTargets(input) {
  const tool = input.tool_name ?? "";
  if (/^(WebFetch|web_fetch|fetch)$/i.test(tool) && typeof input.tool_input?.url === "string") {
    const url = input.tool_input.url;
    const ref = githubWebUrlRef(url);
    const targets = ref ? [{ kind: "github", ref, raw: url }] : [];
    return { targets, mode: "context", truncated: false, totalCount: targets.length, uncheckedTargets: [] };
  }
  const cmd = rawCommandOf(input);
  if (!cmd || Array.isArray(cmd) && cmd.length === 0) {
    return { targets: [], mode: "gate", truncated: false, totalCount: 0, uncheckedTargets: [] };
  }
  const opts = { skipCommon: true, limit: 3 };
  const extracted = Array.isArray(cmd) ? extractTargetsFromArgvDetailed(cmd, opts) : extractTargetsDetailed(cmd, opts);
  return { ...extracted, mode: "gate" };
}
function inspectTarget(r) {
  if (r.npmPackage) return `npm:${sanitizeInlineText(r.npmPackage)}`;
  if (r.pypiPackage) return `pypi:${sanitizeInlineText(r.pypiPackage)}`;
  return sanitizeInlineText(r.repo ?? r.target);
}
function formatTargetId(t) {
  return t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : `${t.kind}:${t.name}`;
}
function inspectTail(targets, lang, plugin) {
  const joined = targets.join(" ");
  return plugin ? lang === "zh" ? `\u8BE6\u60C5\uFF1A\u4F7F\u7528 check_repo MCP \u5DE5\u5177\u6216\u8FD0\u884C npx lurecheck check ${joined}` : `Details: use the check_repo MCP tool or run npx lurecheck check ${joined}` : lang === "zh" ? `\u8BE6\u60C5\uFF1Alurecheck check ${joined}` : `Details: lurecheck check ${joined}`;
}
function truncationLine(checkedCount, uncheckedTargets, lang) {
  const total = checkedCount + uncheckedTargets.length;
  const shown = uncheckedTargets.slice(0, 5).map(formatTargetId);
  const extra = uncheckedTargets.length - shown.length;
  const list = extra > 0 ? lang === "zh" ? `${shown.join("\u3001")} \u7B49 ${uncheckedTargets.length} \u4E2A` : `${shown.join(", ")} (+${extra} more)` : shown.join(lang === "zh" ? "\u3001" : ", ");
  return lang === "zh" ? `\u547D\u4EE4\u5305\u542B ${total} \u4E2A\u72EC\u7ACB\u76EE\u6807\uFF0C\u4EC5\u68C0\u67E5\u4E86\u524D ${checkedCount} \u4E2A\u3002\u672A\u68C0\u67E5\u7684\u76EE\u6807\uFF08${uncheckedTargets.length} \u4E2A\uFF09\uFF1A${list}\u3002` : `Command contains ${total} unique targets; only the first ${checkedCount} were checked. Unchecked targets (${uncheckedTargets.length}): ${list}.`;
}
function truncationReasonText(checkedCount, uncheckedTargets, lang, opts = {}) {
  const line = truncationLine(checkedCount, uncheckedTargets, lang);
  const tail = inspectTail(uncheckedTargets.slice(0, 5).map(formatTargetId), lang, opts.plugin);
  return `[lurecheck]
${line}
${tail}`;
}
function isPluginEnv(env = process.env) {
  return Boolean(env.CLAUDE_PLUGIN_ROOT?.trim());
}
function reasonText(results, lang, opts = {}) {
  const bad = results.filter((r) => VERDICT_RANK[r.verdict] >= VERDICT_RANK.review);
  const lines = bad.map((r) => {
    const header = `${resultSubject(r)}: ${VERDICT_LABEL[r.verdict][lang]}`;
    const details = r.evidence.slice(0, 3).map((e) => `- ${sanitizeInlineText(e.title[lang], 240)}: ${sanitizeInlineText(e.detail[lang], 600)}`);
    return [header, ...details].join("\n");
  });
  const unchecked = opts.uncheckedTargets ?? [];
  if (unchecked.length > 0) {
    lines.push(truncationLine(opts.checkedCount ?? results.length, unchecked, lang));
  }
  const targets = bad.map(inspectTarget);
  const tail = inspectTail(targets, lang, opts.plugin);
  return `[lurecheck]
${lines.join("\n\n")}
${tail}`;
}
function canonicalAllowKey(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = parseTarget(trimmed);
  if (!parsed) return null;
  return parsed.kind === "github" ? refKey(parsed.ref) : `${parsed.kind}:${parsed.name}`;
}
function parseAllowlist(raw) {
  const allow = /* @__PURE__ */ new Set();
  if (!raw) return allow;
  for (const part of raw.split(",")) {
    const key = canonicalAllowKey(part);
    if (key) allow.add(key);
  }
  return allow;
}
function isAllowlisted(r, allow) {
  if (allow.size === 0) return false;
  if (r.npmPackage) {
    if (allow.has(`npm:${r.npmPackage.toLowerCase()}`)) return true;
    const unproven = r.evidence.some((e) => e.ruleId === "NPM_REPOSITORY_MISMATCH") || ["readme", "tree"].some((part) => r.coverage.missing.includes(part));
    return r.repo !== null && !unproven && allow.has(r.repo.toLowerCase());
  }
  if (r.pypiPackage) {
    if (allow.has(`pypi:${r.pypiPackage.toLowerCase()}`)) return true;
    const unproven = r.evidence.some((e) => e.ruleId === "PYPI_REPOSITORY_MISMATCH") || ["readme", "tree"].some((part) => r.coverage.missing.includes(part));
    return r.repo !== null && !unproven && allow.has(r.repo.toLowerCase());
  }
  if (r.repo && allow.has(r.repo.toLowerCase())) return true;
  const asked = parseTarget(r.target);
  return asked?.kind === "github" && allow.has(refKey(asked.ref));
}
function overrideHint(allowTargets, lang) {
  return lang === "zh" ? `[lurecheck] \u5DF2\u62E6\u622A\u9AD8\u98CE\u9669\u76EE\u6807\u3002\u5982\u9700\u4EC5\u653E\u884C\u6B64\u76EE\u6807\uFF0C\u8BF7\u8BBE\u7F6E LURECHECK_ALLOW=${allowTargets}\uFF1B\u5982\u9700\u6539\u4E3A\u786E\u8BA4\u63D0\u793A\u800C\u975E\u76F4\u63A5\u62E6\u622A\uFF0C\u8BF7\u8BBE\u7F6E LURECHECK_HIGH_ACTION=ask\u3002` : `[lurecheck] Blocked a high-risk target. To bypass this target, set LURECHECK_ALLOW=${allowTargets}. To prompt instead of blocking, set LURECHECK_HIGH_ACTION=ask.`;
}
function incompleteNotice(r, lang) {
  const subject = resultSubject(r);
  const prefix = lang === "zh" ? `[lurecheck] \u672A\u80FD\u5B8C\u6574\u68C0\u67E5 ${subject}\uFF08${VERDICT_LABEL.incomplete.zh}\uFF09\u3002` : `[lurecheck] Could not fully check ${subject} (${VERDICT_LABEL.incomplete.en}). `;
  const reason = r.coverage.reason ?? r.failureReason;
  const missing = r.coverage.missing ?? [];
  if (reason === "rate-limit" || r.failureReason === "rate-limit") {
    const rawResetAt = r.resetAt ?? r.coverage.resetAt;
    const resetAt = rawResetAt ? sanitizeInlineText(rawResetAt, 80) : void 0;
    const detail = resetAt ? lang === "zh" ? `GitHub API \u989D\u5EA6\u4E0D\u591F\uFF08\u5C06\u4E8E ${resetAt} \u91CD\u7F6E\uFF09\u3002\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C \`gh auth login\`\uFF0C\u989D\u5EA6\u4F1A\u4ECE\u6BCF\u5C0F\u65F6 60 \u6B21\u63D0\u9AD8\u5230 5,000 \u6B21\u3002` : `Ran out of GitHub API quota (resets at ${resetAt}). Set GITHUB_TOKEN or run \`gh auth login\` to go from 60 to 5,000 requests per hour.` : lang === "zh" ? "GitHub API \u989D\u5EA6\u4E0D\u591F\u3002\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\uFF0C\u989D\u5EA6\u4F1A\u4ECE\u6BCF\u5C0F\u65F6 60 \u6B21\u63D0\u9AD8\u5230 5,000 \u6B21\u3002" : "Ran out of GitHub API quota. Set GITHUB_TOKEN or run `gh auth login` to go from 60 to 5,000 requests per hour.";
    return `${prefix}${detail}`;
  }
  if (missing.includes("timeout") || reason === "timeout" || r.failureReason === "timeout") {
    const detail = lang === "zh" ? "\u94A9\u5B50\u68C0\u67E5\u8D85\u65F6\u672A\u80FD\u5B8C\u6210\u3002\u5982\u679C\u7F51\u7EDC\u8F83\u6162\uFF0C\u53EF\u8C03\u5927 LURECHECK_HOOK_TIMEOUT_MS\uFF1B\u5982\u679C\u6765\u6E90\u4E0D\u719F\u6089\uFF0C\u8BF7\u5148\u8BA9\u7528\u6237\u786E\u8BA4\u3002" : "The hook check timed out before completing. Adjust LURECHECK_HOOK_TIMEOUT_MS on slow networks, or ask the user before installing unfamiliar sources.";
    return `${prefix}${detail}`;
  }
  if (missing.includes("repository")) {
    const ecosystem = r.pypiPackage && !r.npmPackage ? "PyPI" : "npm";
    const detail = lang === "zh" ? `\u8BE5 ${ecosystem} \u5305\u672A\u5217\u51FA\u5BF9\u5E94\u7684 GitHub \u4ED3\u5E93\uFF0C\u56E0\u6B64\u65E0\u6CD5\u6838\u9A8C\u5176\u6765\u6E90\u3002\u5B89\u88C5\u524D\u8BF7\u4EBA\u5DE5\u68C0\u67E5\u8BE5\u5305\u3002` : `The ${ecosystem} package lists no GitHub repository, so its source could not be verified. Inspect the package manually before installing.`;
    return `${prefix}${detail}`;
  }
  if (missing.length > 0) {
    const missingNames = missing.map((k) => sanitizeInlineText(formatCollectorName(k, lang), 80));
    const list = missingNames.join(lang === "zh" ? "\u3001" : ", ");
    const detail = lang === "zh" ? `\u7F3A\u5C11\u68C0\u67E5\u9879\uFF1A${list}\u3002\u5982\u679C\u6765\u6E90\u4E0D\u719F\u6089\uFF0C\u8BF7\u5148\u8BA9\u7528\u6237\u786E\u8BA4\u3002` : `Missing checks: ${list}. If the source is unfamiliar, ask the user before installing.`;
    return `${prefix}${detail}`;
  }
  const fallback = lang === "zh" ? "\u5982\u679C\u6765\u6E90\u4E0D\u719F\u6089\uFF0C\u8BF7\u5148\u8BA9\u7528\u6237\u786E\u8BA4\u3002" : "If the source is unfamiliar, ask the user before installing.";
  return `${prefix}${fallback}`;
}
function decideHookWithStderr(results, opts) {
  const unchecked = opts.uncheckedTargets ?? [];
  const isTruncated = unchecked.length > 0;
  const allow = opts.allow;
  const effective = opts.mode === "gate" && allow && allow.size > 0 ? results.filter((r) => !(r.verdict === "high" && isAllowlisted(r, allow))) : results;
  if (effective.length === 0 && !isTruncated) {
    return { stdout: opts.agent === "cursor" ? CURSOR_ALLOW_JSON : null, stderr: null };
  }
  const worst = effective.length > 0 ? effective.reduce((w, r) => VERDICT_RANK[r.verdict] > VERDICT_RANK[w.verdict] ? r : w) : null;
  const v = worst?.verdict;
  const reasonOpts = { plugin: opts.plugin, uncheckedTargets: unchecked, checkedCount: results.length };
  const lang = opts.lang;
  const isKnownMalicious = v === "known-malicious";
  const isHeuristicHigh = v === "high";
  const isReview = v === "review";
  if (opts.mode === "context") {
    if (!isKnownMalicious && !isHeuristicHigh && !isReview && !isTruncated) return { stdout: null, stderr: null };
    const ctx = isKnownMalicious || isHeuristicHigh || isReview ? reasonText(effective, lang, reasonOpts) : truncationReasonText(results.length, unchecked, lang, { plugin: opts.plugin });
    return {
      stdout: opts.agent === "claude" ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: ctx } }) : null,
      stderr: null
    };
  }
  if (isKnownMalicious || isHeuristicHigh || isReview) {
    const action = isKnownMalicious ? "deny" : isHeuristicHigh ? opts.highAction ?? "deny" : "ask";
    const reason = reasonText(effective, lang, reasonOpts);
    const allowTargets = isHeuristicHigh ? [...new Set(effective.filter((r) => r.verdict === "high").map(inspectTarget))].join(",") : "";
    const userHint = isHeuristicHigh && action === "deny" && allowTargets ? overrideHint(allowTargets, lang) : null;
    if (opts.agent === "cursor") {
      const userMessage = userHint ? `${reason}
${userHint}` : reason;
      return {
        stdout: JSON.stringify({ permission: action, user_message: userMessage, agent_message: reason }),
        stderr: null
      };
    }
    if (opts.agent === "codex") {
      return {
        stdout: isKnownMalicious || isHeuristicHigh || isTruncated ? JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: reason
          }
        }) : null,
        stderr: null
      };
    }
    return {
      stdout: JSON.stringify({
        ...userHint ? { systemMessage: userHint } : {},
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: action,
          permissionDecisionReason: reason
        }
      }),
      stderr: null
    };
  }
  if (isTruncated) {
    const reason = truncationReasonText(results.length, unchecked, lang, { plugin: opts.plugin });
    if (opts.agent === "cursor") {
      return {
        stdout: JSON.stringify({ permission: "ask", user_message: reason, agent_message: reason }),
        stderr: null
      };
    }
    if (opts.agent === "codex") {
      return {
        stdout: JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: reason
          }
        }),
        stderr: null
      };
    }
    return {
      stdout: JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "ask",
          permissionDecisionReason: reason
        }
      }),
      stderr: null
    };
  }
  if (v === "incomplete" && worst) {
    const note = incompleteNotice(worst, lang);
    if (opts.agent === "claude") {
      return {
        stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: note } }),
        stderr: null
      };
    }
    if (opts.agent === "cursor") {
      return {
        stdout: JSON.stringify({ permission: "allow", user_message: note, agent_message: note }),
        stderr: null
      };
    }
    return { stdout: null, stderr: note };
  }
  return { stdout: opts.agent === "cursor" ? CURSOR_ALLOW_JSON : null, stderr: null };
}
function decideHook(results, opts) {
  return decideHookWithStderr(results, opts).stdout;
}
async function readStdin(timeoutMs = 3e3) {
  if (process.stdin.isTTY) return "";
  return new Promise((resolve) => {
    let buf = "";
    let done = false;
    const onData = (d) => {
      buf += typeof d === "string" ? d : d.toString("utf8");
    };
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.stdin.off("data", onData);
      process.stdin.off("end", finish);
      process.stdin.off("error", finish);
      process.stdin.pause();
      resolve(buf);
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", onData);
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
  });
}
function parsePositiveMs(raw, fallback) {
  if (!raw?.trim()) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
async function runHookOnInput(input, opts = {}) {
  const agent = opts.agent ?? (input.hook_event_name === "beforeShellExecution" ? "cursor" : "claude");
  const lang = opts.lang ?? detectLang(null);
  const plugin = opts.plugin ?? isPluginEnv();
  const { targets, mode, uncheckedTargets } = hookTargets(input);
  if (targets.length === 0 && uncheckedTargets.length === 0) {
    const { stdout: stdout2, stderr: stderr2 } = decideHookWithStderr([], { agent, mode, lang, plugin });
    return { stdout: stdout2, ...stderr2 ? { stderr: stderr2 } : {}, results: [] };
  }
  const checker = opts.checker ?? new Checker(checkerOptionsFromEnv());
  const timeoutMs = opts.timeoutMs ?? parsePositiveMs(process.env.LURECHECK_HOOK_TIMEOUT_MS, 15e3);
  const ac = new AbortController();
  const run = Promise.all(targets.map((t) => checker.check(t, { signal: ac.signal })));
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      ac.abort();
      resolve(null);
    }, timeoutMs);
    timer.unref();
  });
  let results;
  try {
    results = await Promise.race([run, timeout]);
  } finally {
    clearTimeout(timer);
  }
  if (!results) {
    run.catch(() => {
    });
    if (!opts.checker) checker.dispose();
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
    const { stdout: stdout2, stderr: stderr2 } = decideHookWithStderr(timedOut, { agent, mode, lang, plugin, uncheckedTargets });
    return { stdout: stdout2, ...stderr2 ? { stderr: stderr2 } : {}, results: timedOut };
  }
  const highAction = process.env.LURECHECK_HIGH_ACTION === "ask" ? "ask" : "deny";
  const allow = parseAllowlist(process.env.LURECHECK_ALLOW);
  const { stdout, stderr } = decideHookWithStderr(results, {
    agent,
    mode,
    lang,
    highAction,
    plugin,
    allow,
    uncheckedTargets
  });
  return { stdout, ...stderr ? { stderr } : {}, results };
}
function isValidAgent(value) {
  return value === "claude" || value === "codex" || value === "cursor";
}
function parseHookArgs(argv) {
  const parsed = { plugin: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") {
      parsed.help = true;
    } else if (a === "--plugin") {
      parsed.plugin = true;
    } else if (a === "--agent") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        parsed.agentError = { kind: "missing" };
      } else {
        i++;
        if (isValidAgent(next)) {
          parsed.agent = next;
          parsed.agentError = void 0;
        } else {
          parsed.agentError = { kind: "invalid", value: next };
        }
      }
    } else if (a.startsWith("--agent=")) {
      const val = a.slice(8);
      if (!val.trim()) {
        parsed.agentError = { kind: "missing" };
      } else if (isValidAgent(val)) {
        parsed.agent = val;
        parsed.agentError = void 0;
      } else {
        parsed.agentError = { kind: "invalid", value: val };
      }
    }
  }
  return parsed;
}
async function runHook(argv = process.argv.slice(3)) {
  const args = parseHookArgs(argv);
  const lang = detectLang(null);
  if (args.help) {
    process.stdout.write(`${hookHelpText(lang)}
`);
    return 0;
  }
  if (args.agentError) {
    const msg = cliInvalidAgentError(
      args.agentError.kind === "missing" ? null : args.agentError.value,
      VALID_AGENTS,
      lang
    );
    process.stderr.write(`${msg}
`);
  }
  const agent = args.agent;
  const plugin = args.plugin || isPluginEnv();
  let effectiveAgent = agent;
  try {
    const raw = await readStdin();
    if (!raw.trim()) {
      if (effectiveAgent === "cursor") process.stdout.write(`${CURSOR_ALLOW_JSON}
`);
      return 0;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("expected a JSON object on stdin");
    }
    const input = parsed;
    if (!effectiveAgent && input.hook_event_name === "beforeShellExecution") {
      effectiveAgent = "cursor";
    }
    const { stdout, stderr } = await runHookOnInput(input, { agent: effectiveAgent, plugin });
    if (stderr) process.stderr.write(`${stderr}
`);
    const out = stdout ?? (effectiveAgent === "cursor" ? CURSOR_ALLOW_JSON : null);
    if (out) process.stdout.write(`${out}
`);
  } catch (err) {
    process.stderr.write(`lurecheck hook: ${err instanceof Error ? err.message : String(err)}
`);
    if (effectiveAgent === "cursor") process.stdout.write(`${CURSOR_ALLOW_JSON}
`);
  }
  return 0;
}

export {
  detectLang,
  VERDICT_LABEL,
  formatResult,
  formatScanReport,
  VALID_AGENTS,
  hookTargets,
  parseAllowlist,
  incompleteNotice,
  decideHookWithStderr,
  decideHook,
  runHookOnInput,
  runHook
};

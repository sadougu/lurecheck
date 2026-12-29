import {
  VERDICT_RANK,
  deriveScoreBreakdown,
  extractTargetsDetailed,
  extractTargetsFromArgvDetailed,
  formatCollectorName,
  githubRefFromString,
  localizeCheckError,
  mapLimited,
  parseLang,
  parseTarget,
  refKey,
  sanitizeInlineText
} from "./chunk-ZJGU7VPR.mjs";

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

// src/scan.ts
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "fs";
import { homedir } from "os";
import { basename, dirname, extname, join, resolve } from "path";

// src/config-parse.ts
var ConfigSyntaxError = class extends Error {
  constructor(line) {
    super(line === null ? "syntax error" : `syntax error at line ${line}`);
    this.line = line;
    this.name = "ConfigSyntaxError";
  }
  line;
};
function stripJsonExtras(s) {
  const out = s.split("");
  let last = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      for (i++; i < s.length && s[i] !== '"'; i++) if (s[i] === "\\") i++;
      last = i;
    } else if (c === "/" && (s[i + 1] === "/" || s[i + 1] === "*")) {
      const line = s[i + 1] === "/";
      const found = s.indexOf(line ? "\n" : "*/", i + 2);
      const end = found === -1 ? s.length : line ? found : found + 2;
      for (; i < end; i++) if (s[i] !== "\n") out[i] = " ";
      i--;
    } else if (!/\s/.test(c)) {
      if ((c === "]" || c === "}") && out[last] === ",") out[last] = " ";
      last = i;
    }
  }
  return out.join("");
}
function parseJsonConfig(content) {
  const text = content.replace(/^\ufeff/, "");
  try {
    return JSON.parse(text);
  } catch {
    try {
      return JSON.parse(stripJsonExtras(text));
    } catch (err) {
      const at = /position (\d+)/.exec(err instanceof Error ? err.message : "")?.[1];
      throw new ConfigSyntaxError(at ? text.slice(0, Number(at)).split("\n").length : null);
    }
  }
}
var TOML_ESCAPES = {
  b: "\b",
  t: "	",
  n: "\n",
  f: "\f",
  r: "\r",
  e: "\x1B",
  '"': '"',
  "\\": "\\"
};
var TOML_MAX_DEPTH = 50;
var TomlReader = class {
  constructor(s) {
    this.s = s;
  }
  s;
  i = 0;
  read() {
    const root = /* @__PURE__ */ Object.create(null);
    let table = root;
    for (this.skipBlank(); this.i < this.s.length; this.skipBlank()) {
      if (this.take("[[")) {
        const path = this.key();
        this.expect("]]");
        const parent = this.descend(root, path.slice(0, -1));
        const name = path[path.length - 1];
        if (!Array.isArray(parent[name])) parent[name] = [];
        table = /* @__PURE__ */ Object.create(null);
        parent[name].push(table);
      } else if (this.take("[")) {
        const path = this.key();
        this.expect("]");
        table = this.descend(root, path);
      } else {
        this.pair(table, 0);
      }
      this.skipSpace();
      if (this.i < this.s.length && !/[\r\n#]/.test(this.s[this.i])) this.fail();
    }
    return root;
  }
  fail() {
    throw new ConfigSyntaxError(this.s.slice(0, this.i).split("\n").length);
  }
  take(token) {
    if (!this.s.startsWith(token, this.i)) return false;
    this.i += token.length;
    return true;
  }
  expect(token) {
    this.skipSpace();
    if (!this.take(token)) this.fail();
  }
  skipSpace() {
    while (this.s[this.i] === " " || this.s[this.i] === "	") this.i++;
  }
  skipBlank() {
    for (; this.i < this.s.length; this.i++) {
      if (this.s[this.i] === "#") {
        const end = this.s.indexOf("\n", this.i);
        this.i = end === -1 ? this.s.length : end;
      }
      if (this.i < this.s.length && !/\s/.test(this.s[this.i])) return;
    }
  }
  descend(from, path) {
    let t = from;
    for (const part of path) {
      let next = t[part];
      if (Array.isArray(next)) next = next[next.length - 1];
      if (next === void 0) next = t[part] = /* @__PURE__ */ Object.create(null);
      if (next === null || typeof next !== "object") this.fail();
      t = next;
    }
    return t;
  }
  key() {
    const path = [];
    do {
      this.skipSpace();
      const c = this.s[this.i];
      if (c === '"' || c === "'") {
        path.push(this.string());
      } else {
        const start = this.i;
        while (/[\w-]/.test(this.s[this.i] ?? "")) this.i++;
        if (this.i === start) this.fail();
        path.push(this.s.slice(start, this.i));
      }
      this.skipSpace();
    } while (this.take("."));
    return path;
  }
  pair(table, depth) {
    const path = this.key();
    this.expect("=");
    this.skipSpace();
    this.descend(table, path.slice(0, -1))[path[path.length - 1]] = this.value(depth);
  }
  value(depth) {
    if (depth > TOML_MAX_DEPTH) this.fail();
    const c = this.s[this.i];
    if (c === '"' || c === "'") return this.string();
    if (this.take("[")) {
      const items = [];
      for (this.skipBlank(); !this.take("]"); this.skipBlank()) {
        items.push(this.value(depth + 1));
        this.skipBlank();
        if (!this.take(",") && this.s[this.i] !== "]") this.fail();
      }
      return items;
    }
    if (this.take("{")) {
      const table = /* @__PURE__ */ Object.create(null);
      for (this.skipBlank(); !this.take("}"); this.skipBlank()) {
        this.pair(table, depth + 1);
        this.skipBlank();
        if (!this.take(",") && this.s[this.i] !== "}") this.fail();
      }
      return table;
    }
    const start = this.i;
    while (this.i < this.s.length && !/[,\]}\r\n#]/.test(this.s[this.i])) this.i++;
    const raw = this.s.slice(start, this.i).trim();
    if (!raw) this.fail();
    return raw;
  }
  string() {
    const quote = this.s[this.i];
    const multiline = this.s.startsWith(quote.repeat(3), this.i);
    const close = multiline ? quote.repeat(3) : quote;
    this.i += close.length;
    if (multiline && !this.take("\n")) this.take("\r\n");
    let out = "";
    while (!this.s.startsWith(close, this.i)) {
      const c = this.s[this.i];
      if (c === void 0 || c === "\n" && !multiline) this.fail();
      this.i++;
      out += c === "\\" && quote === '"' ? this.escape() : c;
    }
    this.i += close.length;
    for (; multiline && this.s[this.i] === quote; this.i++) out += quote;
    return out;
  }
  escape() {
    const c = this.s[this.i++] ?? this.fail();
    const known = TOML_ESCAPES[c];
    if (known !== void 0) return known;
    if (c === "u" || c === "U") {
      const start = this.i;
      this.i += c === "u" ? 4 : 8;
      const hex = this.s.slice(start, this.i);
      const code = /^[0-9a-f]+$/i.test(hex) ? parseInt(hex, 16) : Infinity;
      if (code > 1114111) this.fail();
      return String.fromCodePoint(code);
    }
    if (!/\s/.test(c)) this.fail();
    while (/\s/.test(this.s[this.i] ?? "")) this.i++;
    return "";
  }
};
function parseTomlConfig(content) {
  return new TomlReader(content.replace(/^\ufeff/, "")).read();
}

// src/scan.ts
var ScanPathError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "ScanPathError";
  }
};
function appConfigBase(home, platform, env) {
  if (platform === "darwin") return join(home, "Library", "Application Support");
  if (platform === "win32") return env.APPDATA || join(home, "AppData", "Roaming");
  return env.XDG_CONFIG_HOME || join(home, ".config");
}
function userCandidates(home, platform, env) {
  const cfgBase = appConfigBase(home, platform, env);
  const codexHome = env.CODEX_HOME || join(home, ".codex");
  return [
    // Claude Code
    { path: join(home, ".claude.json"), agent: "Claude Code", kind: "mcp-config" },
    { path: join(home, ".claude", "mcp.json"), agent: "Claude Code", kind: "mcp-config" },
    { path: join(home, ".claude", "skills"), agent: "Claude Code", kind: "skills-root" },
    // Claude Desktop
    { path: join(cfgBase, "Claude", "claude_desktop_config.json"), agent: "Claude Desktop", kind: "mcp-config" },
    // Cursor
    { path: join(home, ".cursor", "mcp.json"), agent: "Cursor", kind: "mcp-config" },
    { path: join(home, ".cursor", "skills"), agent: "Cursor", kind: "skills-root" },
    // VS Code (Stable & Insiders)
    { path: join(cfgBase, "Code", "User", "mcp.json"), agent: "VS Code", kind: "mcp-config" },
    { path: join(cfgBase, "Code - Insiders", "User", "mcp.json"), agent: "VS Code Insiders", kind: "mcp-config" },
    // Codex
    { path: join(codexHome, "config.toml"), agent: "Codex", kind: "mcp-config" },
    { path: join(codexHome, "skills"), agent: "Codex", kind: "skills-root" },
    // Windsurf
    { path: join(home, ".codeium", "windsurf", "mcp_config.json"), agent: "Windsurf", kind: "mcp-config" },
    { path: join(home, ".codeium", "windsurf", "skills"), agent: "Windsurf", kind: "skills-root" },
    // Gemini CLI
    { path: join(home, ".gemini", "settings.json"), agent: "Gemini CLI", kind: "mcp-config" },
    { path: join(home, ".gemini", "skills"), agent: "Gemini CLI", kind: "skills-root" },
    // Shared cross-agent skills directory
    { path: join(home, ".agents", "skills"), agent: "Agents", kind: "skills-root" }
  ];
}
function projectCandidates(cwd) {
  return [
    { path: join(cwd, ".mcp.json"), agent: "Claude Code", kind: "mcp-config" },
    { path: join(cwd, ".claude", "skills"), agent: "Claude Code", kind: "skills-root" },
    { path: join(cwd, ".cursor", "mcp.json"), agent: "Cursor", kind: "mcp-config" },
    { path: join(cwd, ".cursor", "skills"), agent: "Cursor", kind: "skills-root" },
    { path: join(cwd, ".vscode", "mcp.json"), agent: "VS Code", kind: "mcp-config" },
    { path: join(cwd, ".codex", "config.toml"), agent: "Codex", kind: "mcp-config" },
    { path: join(cwd, ".codex", "skills"), agent: "Codex", kind: "skills-root" },
    { path: join(cwd, ".windsurf", "mcp.json"), agent: "Windsurf", kind: "mcp-config" },
    { path: join(cwd, ".windsurf", "skills"), agent: "Windsurf", kind: "skills-root" },
    { path: join(cwd, ".gemini", "settings.json"), agent: "Gemini CLI", kind: "mcp-config" },
    { path: join(cwd, ".gemini", "skills"), agent: "Gemini CLI", kind: "skills-root" },
    { path: join(cwd, ".agents", "skills"), agent: "Agents", kind: "skills-root" },
    { path: join(cwd, "skills"), agent: "Project", kind: "skills-root" }
  ];
}
function safeStat(p) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}
function canonicalPath(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}
function isSkillDirectory(dir) {
  return existsSync(join(dir, "SKILL.md")) || existsSync(join(dir, ".git", "config"));
}
function collectSkillDirsFromRoot(rootDir, agent, seen, out) {
  const st = safeStat(rootDir);
  if (!st?.isDirectory()) return;
  let entries;
  try {
    entries = readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const child = join(rootDir, entry.name);
    const childStat = entry.isSymbolicLink() ? safeStat(child) : null;
    const isDir = entry.isDirectory() || Boolean(childStat?.isDirectory());
    if (!isDir) continue;
    if (!isSkillDirectory(child)) continue;
    const key = canonicalPath(child);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path: child, agent, kind: "skill-dir" });
  }
}
function discoverLocalSources(opts = {}) {
  const scope = opts.scope ?? "all";
  const cwd = opts.cwd ?? process.cwd();
  const home = opts.homeDir ?? homedir();
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const candidates = [];
  if (scope === "user" || scope === "all") candidates.push(...userCandidates(home, platform, env));
  if (scope === "project" || scope === "all") candidates.push(...projectCandidates(cwd));
  const seen = /* @__PURE__ */ new Set();
  const sources = [];
  for (const c of candidates) {
    const st = safeStat(c.path);
    if (!st) continue;
    if (c.kind === "mcp-config") {
      if (!st.isFile()) continue;
      const key = canonicalPath(c.path);
      if (seen.has(key)) continue;
      seen.add(key);
      sources.push({ path: c.path, agent: c.agent, kind: "mcp-config" });
    } else if (st.isDirectory()) {
      collectSkillDirsFromRoot(c.path, c.agent, seen, sources);
    }
  }
  return sources;
}
function resolveExplicitSources(paths, cwd = process.cwd()) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  const pushUnique = (src) => {
    const key = canonicalPath(src.path);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(src);
  };
  for (const rawPath of paths) {
    const full = resolve(cwd, rawPath);
    let st;
    try {
      st = statSync(full);
    } catch {
      throw new ScanPathError(`Path does not exist or cannot be accessed: ${rawPath}`);
    }
    if (st.isFile()) {
      const name = basename(full);
      if (name.toLowerCase() === "skill.md") {
        pushUnique({ path: full, agent: "Skill", kind: "skill-file" });
      } else {
        pushUnique({ path: full, agent: inferAgentFromPath(full), kind: "mcp-config" });
      }
      continue;
    }
    if (st.isDirectory()) {
      if (existsSync(join(full, "SKILL.md"))) {
        pushUnique({ path: full, agent: "Skill", kind: "skill-dir" });
        continue;
      }
      const beforeCount = out.length;
      for (const c of projectCandidates(full)) {
        const cst = safeStat(c.path);
        if (!cst) continue;
        if (c.kind === "mcp-config" && cst.isFile()) {
          pushUnique({ path: c.path, agent: c.agent, kind: "mcp-config" });
        } else if (c.kind === "skills-root" && cst.isDirectory()) {
          collectSkillDirsFromRoot(c.path, c.agent, seen, out);
        }
      }
      collectSkillDirsFromRoot(full, "Skill", seen, out);
      if (out.length === beforeCount && existsSync(join(full, ".git", "config"))) {
        pushUnique({ path: full, agent: "Skill", kind: "skill-dir" });
      }
      continue;
    }
    throw new ScanPathError(`Unsupported path type (not a file or directory): ${rawPath}`);
  }
  return out;
}
function inferAgentFromPath(filePath) {
  const lower = filePath.replace(/\\/g, "/").toLowerCase();
  if (lower.includes("claude_desktop_config.json")) return "Claude Desktop";
  if (lower.includes("/.claude") || lower.endsWith("/.mcp.json")) return "Claude Code";
  if (lower.includes("/.cursor/")) return "Cursor";
  if (lower.includes("/.vscode/") || lower.includes("/code/user/") || lower.includes("/code - insiders/user/"))
    return "VS Code";
  if (lower.includes("/.codex/") || lower.endsWith(".toml")) return "Codex";
  if (lower.includes("windsurf")) return "Windsurf";
  if (lower.includes("/.gemini/")) return "Gemini CLI";
  return "MCP Config";
}
function targetKey(t) {
  return t.kind === "github" ? `gh:${refKey(t.ref)}` : `${t.kind}:${t.name}`;
}
function targetLabel(t) {
  return t.kind === "github" ? `${t.ref.owner}/${t.ref.repo}` : `${t.kind}:${t.name}`;
}
function sanitizeTarget(t) {
  if (t.kind === "github") {
    const clean = `${t.ref.owner}/${t.ref.repo}`;
    return { kind: "github", ref: t.ref, raw: clean };
  }
  return { kind: t.kind, name: t.name, raw: `${t.kind}:${t.name}` };
}
function dedupeTargetList(targets) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const t of targets) {
    const clean = sanitizeTarget(t);
    const key = targetKey(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}
function dedupeUncheckedTargets(unchecked, checked) {
  const seen = /* @__PURE__ */ new Set();
  for (const t of checked) {
    seen.add(targetKey(sanitizeTarget(t)));
  }
  const out = [];
  for (const t of unchecked) {
    const clean = sanitizeTarget(t);
    const key = targetKey(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}
function pickSafeServerSpec(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw;
  const spec = {};
  if (typeof obj.command === "string" && obj.command.trim()) {
    spec.command = obj.command.trim();
  }
  if (Array.isArray(obj.args)) {
    spec.args = obj.args.filter((x) => typeof x === "string");
  }
  for (const key of ["url", "serverUrl", "httpUrl", "http_url", "server_url"]) {
    const v = obj[key];
    if (typeof v === "string" && v.trim()) {
      spec.url = v.trim();
      break;
    }
  }
  return spec.command || spec.url ? spec : null;
}
var UNSUPPORTED_LAUNCHERS = {
  docker: /^(run|pull)$/,
  podman: /^(run|pull)$/,
  dnx: /^/
};
function usesUnsupportedLauncher(argv) {
  const words = argv.flatMap((a) => a.split(/\s+/)).filter(Boolean);
  return words.slice(0, 4).some((w, i) => {
    const name = (w.split(/[\\/]/).pop() ?? w).toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
    const fetches = Object.hasOwn(UNSUPPORTED_LAUNCHERS, name) ? UNSUPPORTED_LAUNCHERS[name] : void 0;
    return fetches !== void 0 && words.slice(i + 1).some((arg) => fetches.test(arg));
  });
}
function extractTargetsFromServerSpec(spec) {
  const found = [];
  const unchecked = [];
  if (spec.command) {
    const argv = [spec.command, ...spec.args ?? []];
    const detailed = extractTargetsFromArgvDetailed(argv, { skipCommon: false, limit: 10 });
    found.push(...detailed.targets);
    unchecked.push(...detailed.uncheckedTargets);
  }
  if (spec.url) {
    const ref = githubRefFromString(spec.url);
    if (ref) {
      found.push({ kind: "github", ref, raw: `${ref.owner}/${ref.repo}` });
    }
  }
  const unique = dedupeTargetList(found);
  const uncheckedUnique = dedupeUncheckedTargets(unchecked, unique);
  if (unique.length > 0) {
    return { targets: unique, truncated: uncheckedUnique.length > 0, uncheckedTargets: uncheckedUnique };
  }
  if (spec.command && usesUnsupportedLauncher([spec.command, ...spec.args ?? []])) {
    return { targets: [], truncated: false, uncheckedTargets: [], skipReason: "unsupported-source" };
  }
  return {
    targets: [],
    truncated: false,
    uncheckedTargets: [],
    skipReason: spec.url && !spec.command ? "non-github-url" : "local-only"
  };
}
function collectServerMap(map, source, out, namePrefix = "") {
  if (!map || typeof map !== "object" || Array.isArray(map)) return;
  for (const [name, raw] of Object.entries(map)) {
    const spec = pickSafeServerSpec(raw);
    const fullName = sanitizeInlineText(namePrefix ? `${namePrefix}:${name}` : name);
    if (!spec) {
      out.push({ source, kind: "mcp-server", name: fullName, targets: [], skipReason: "local-only" });
      continue;
    }
    const { targets, truncated, uncheckedTargets, skipReason } = extractTargetsFromServerSpec(spec);
    out.push({
      source,
      kind: "mcp-server",
      name: fullName,
      targets,
      ...truncated ? { truncated, uncheckedTargets } : {},
      ...skipReason ? { skipReason } : {}
    });
  }
}
function parseMcpConfig(parsed, source) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new ScanPathError("expected an object at the top level");
  const root = parsed;
  const items = [];
  if (root.mcpServers) collectServerMap(root.mcpServers, source, items);
  if (root.mcp_servers) collectServerMap(root.mcp_servers, source, items);
  if (root.servers) collectServerMap(root.servers, source, items);
  if (root.mcp && typeof root.mcp === "object" && !Array.isArray(root.mcp)) {
    const nested = root.mcp.servers;
    if (nested) collectServerMap(nested, source, items);
  }
  if (root.projects && typeof root.projects === "object" && !Array.isArray(root.projects)) {
    for (const [projPath, projVal] of Object.entries(root.projects)) {
      if (projVal && typeof projVal === "object" && !Array.isArray(projVal)) {
        const projServers = projVal.mcpServers;
        if (projServers) collectServerMap(projServers, source, items, basename(projPath) || projPath);
      }
    }
  }
  return items;
}
function extractTargetsFromGitConfig(content) {
  const out = [];
  let inRemote = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      inRemote = /^\[remote\s+"[^"]+"\]/i.test(line);
      continue;
    }
    if (!inRemote) continue;
    const m = /^url\s*=\s*(.+)$/i.exec(line);
    if (m?.[1]) {
      const ref = githubRefFromString(m[1].trim());
      if (ref) out.push({ kind: "github", ref, raw: `${ref.owner}/${ref.repo}` });
    }
  }
  return dedupeTargetList(out);
}
var FRONTMATTER_PROVENANCE_KEYS = /* @__PURE__ */ new Set([
  "repository",
  "repo",
  "source",
  "homepage",
  "url",
  "github",
  "package",
  "npm",
  "install"
]);
function extractTargetsFromFrontmatter(frontmatter) {
  const targets = [];
  const unchecked = [];
  let name;
  for (const rawLine of frontmatter.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim().replace(/^["']|["']$/g, "");
    if (!val) continue;
    if (key === "name" && !name) {
      name = val;
      continue;
    }
    if (!FRONTMATTER_PROVENANCE_KEYS.has(key)) continue;
    if (key === "install") {
      const detailed = extractTargetsDetailed(val, { skipCommon: true, limit: 10 });
      targets.push(...detailed.targets);
      unchecked.push(...detailed.uncheckedTargets);
      continue;
    }
    const ref = githubRefFromString(val);
    if (ref) {
      targets.push({ kind: "github", ref, raw: `${ref.owner}/${ref.repo}` });
      continue;
    }
    if (key === "npm" || key === "package") {
      const t = parseTarget(val.startsWith("npm:") ? val : `npm:${val}`);
      if (t) targets.push(t);
      continue;
    }
    if (key === "repository" || key === "repo" || key === "source" || key === "github") {
      const t = parseTarget(val);
      if (t?.kind === "github") targets.push(t);
    }
  }
  const unique = dedupeTargetList(targets);
  const uncheckedUnique = dedupeUncheckedTargets(unchecked, unique);
  return { name, targets: unique, truncated: uncheckedUnique.length > 0, uncheckedTargets: uncheckedUnique };
}
var ALLOWED_FENCE_LANGS = /* @__PURE__ */ new Set(["sh", "bash", "shell", "zsh", "console", "pwsh", "powershell", "cmd", "text"]);
var OPEN_FENCE_RE = /^[ \t]*(`{3,}|~{3,})(.*)$/;
var CLOSE_FENCE_RE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;
function extractFencedCodeBlocks(body) {
  const blocks = [];
  let openChar = null;
  let openLen = 0;
  let openLang = "";
  let currentLines = [];
  for (const line of body.split(/\r?\n/)) {
    if (openChar === null) {
      const m = OPEN_FENCE_RE.exec(line);
      if (!m) continue;
      const fence = m[1];
      const char = fence[0];
      const info = m[2] ?? "";
      if (char === "`" && info.includes("`")) continue;
      const firstToken = info.trim().split(/\s+/)[0] ?? "";
      openChar = char;
      openLen = fence.length;
      openLang = firstToken.toLowerCase();
      currentLines = [];
      continue;
    }
    const closeMatch = CLOSE_FENCE_RE.exec(line);
    if (closeMatch && closeMatch[1][0] === openChar && closeMatch[1].length >= openLen) {
      blocks.push({ lang: openLang, content: currentLines.join("\n") });
      openChar = null;
      openLen = 0;
      openLang = "";
      currentLines = [];
      continue;
    }
    currentLines.push(line);
  }
  if (openChar !== null) {
    blocks.push({ lang: openLang, content: currentLines.join("\n") });
  }
  return blocks;
}
function parseSkillMarkdown(content) {
  const targets = [];
  const unchecked = [];
  let name;
  let body = content;
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (fmMatch?.[1]) {
    const fm = extractTargetsFromFrontmatter(fmMatch[1]);
    name = fm.name;
    targets.push(...fm.targets);
    unchecked.push(...fm.uncheckedTargets);
    body = content.slice(fmMatch[0].length);
  }
  for (const { lang, content: block } of extractFencedCodeBlocks(body)) {
    if (lang && !ALLOWED_FENCE_LANGS.has(lang)) {
      continue;
    }
    const normalized = block.split(/\r?\n/).map((l) => l.replace(/^\s*\$\s+/, "")).join("\n");
    const detailed = extractTargetsDetailed(normalized, { skipCommon: true, limit: 10 });
    targets.push(...detailed.targets);
    unchecked.push(...detailed.uncheckedTargets);
  }
  const unique = dedupeTargetList(targets);
  const uncheckedUnique = dedupeUncheckedTargets(unchecked, unique);
  return { name, targets: unique, truncated: uncheckedUnique.length > 0, uncheckedTargets: uncheckedUnique };
}
function parseSkillSource(source) {
  const targets = [];
  const unchecked = [];
  let skillName;
  if (source.kind === "skill-file") {
    const md = readFileSync(source.path, "utf8");
    const parsed = parseSkillMarkdown(md);
    skillName = parsed.name ?? basename(dirname(source.path));
    targets.push(...parsed.targets);
    unchecked.push(...parsed.uncheckedTargets);
    const gitCfg = join(dirname(source.path), ".git", "config");
    if (existsSync(gitCfg)) {
      try {
        targets.push(...extractTargetsFromGitConfig(readFileSync(gitCfg, "utf8")));
      } catch {
      }
    }
  } else {
    skillName = basename(source.path);
    const gitCfg = join(source.path, ".git", "config");
    if (existsSync(gitCfg)) {
      try {
        targets.push(...extractTargetsFromGitConfig(readFileSync(gitCfg, "utf8")));
      } catch {
      }
    }
    const skillMd = join(source.path, "SKILL.md");
    if (existsSync(skillMd)) {
      const parsed = parseSkillMarkdown(readFileSync(skillMd, "utf8"));
      if (parsed.name) skillName = parsed.name;
      targets.push(...parsed.targets);
      unchecked.push(...parsed.uncheckedTargets);
    }
  }
  skillName = sanitizeInlineText(skillName);
  const unique = dedupeTargetList(targets);
  const uncheckedUnique = dedupeUncheckedTargets(unchecked, unique);
  if (unique.length === 0) {
    return [{ source, kind: "skill", name: skillName, targets: [], skipReason: "local-only" }];
  }
  return [
    {
      source,
      kind: "skill",
      name: skillName,
      targets: unique,
      ...uncheckedUnique.length > 0 ? { truncated: true, uncheckedTargets: uncheckedUnique } : {}
    }
  ];
}
function readFailure(err) {
  if (err instanceof ConfigSyntaxError || err instanceof ScanPathError) return err.message;
  const code = err?.code;
  return typeof code === "string" ? code : "unexpected content";
}
function parseDiscoveredSource(source) {
  if (source.kind === "skill-dir" || source.kind === "skill-file") return parseSkillSource(source);
  const content = readFileSync(source.path, "utf8");
  const toml = extname(source.path).toLowerCase() === ".toml";
  return parseMcpConfig(toml ? parseTomlConfig(content) : parseJsonConfig(content), source);
}
async function scanLocalConfigs(checker, opts = {}) {
  const explicit = Boolean(opts.paths && opts.paths.length > 0);
  const sources = explicit ? resolveExplicitSources(opts.paths, opts.cwd) : discoverLocalSources(opts);
  const itemsBySource = /* @__PURE__ */ new Map();
  const uniqueTargets = /* @__PURE__ */ new Map();
  const rawUnchecked = [];
  const unreadable = [];
  for (const src of sources) {
    let items;
    try {
      items = parseDiscoveredSource(src);
    } catch (err) {
      const error = readFailure(err);
      if (explicit) throw new ScanPathError(`Cannot read ${src.path}: ${error}`);
      unreadable.push({ source: src.path, agent: src.agent, error });
      continue;
    }
    itemsBySource.set(src.path, { source: src, items });
    for (const item of items) {
      for (const t of item.targets) {
        const key = targetKey(t);
        if (!uniqueTargets.has(key)) uniqueTargets.set(key, t);
      }
      if (item.uncheckedTargets && item.uncheckedTargets.length > 0) {
        rawUnchecked.push(...item.uncheckedTargets);
      }
    }
  }
  const uncheckedTargets = dedupeUncheckedTargets(rawUnchecked, uniqueTargets.values()).map((t) => targetLabel(t));
  const truncated = uncheckedTargets.length > 0;
  const targetEntries = [...uniqueTargets.entries()];
  const concurrency = opts.concurrency ?? 4;
  const checkedList = await mapLimited(targetEntries, concurrency, async ([key, target]) => {
    const result = await checker.check(target);
    return [key, result];
  });
  const resultMap = new Map(checkedList);
  const sourceReports = [];
  const allResults = [];
  const allSkipped = [];
  const verdictCounts = {};
  let worstVerdict = null;
  let totalEntries = 0;
  for (const { source, items } of itemsBySource.values()) {
    const entries = [];
    const skipped = [];
    for (const item of items) {
      totalEntries++;
      if (item.targets.length === 0) {
        const sk = {
          source: source.path,
          agent: source.agent,
          kind: item.kind,
          name: item.name,
          reason: item.skipReason ?? "no-targets"
        };
        skipped.push(sk);
        allSkipped.push(sk);
        continue;
      }
      for (const t of item.targets) {
        const res = resultMap.get(targetKey(t));
        const entry = {
          source: source.path,
          agent: source.agent,
          kind: item.kind,
          name: item.name,
          target: targetLabel(t),
          repo: res.repo,
          ...res.npmPackage ? { npmPackage: res.npmPackage } : {},
          ...res.pypiPackage ? { pypiPackage: res.pypiPackage } : {},
          verdict: res.verdict,
          score: res.score,
          result: res
        };
        entries.push(entry);
        allResults.push(entry);
        verdictCounts[res.verdict] = (verdictCounts[res.verdict] ?? 0) + 1;
        if (!worstVerdict || VERDICT_RANK[res.verdict] > VERDICT_RANK[worstVerdict]) {
          worstVerdict = res.verdict;
        }
      }
    }
    sourceReports.push({
      path: source.path,
      agent: source.agent,
      kind: source.kind,
      entries,
      skipped
    });
  }
  return {
    scope: explicit ? "explicit" : opts.scope ?? "all",
    scannedAt: (opts.now ? opts.now() : /* @__PURE__ */ new Date()).toISOString(),
    summary: {
      sources: sourceReports.length,
      unreadable: unreadable.length,
      entries: totalEntries,
      targets: allResults.length,
      uniqueTargets: uniqueTargets.size,
      skipped: allSkipped.length,
      truncated,
      uncheckedTargets: uncheckedTargets.length,
      verdicts: verdictCounts,
      worstVerdict
    },
    sources: sourceReports,
    results: allResults,
    skipped: allSkipped,
    unreadable,
    truncated,
    uncheckedTargets
  };
}

export {
  detectLang,
  VERDICT_LABEL,
  resultSubject,
  formatResult,
  formatScanReport,
  ScanPathError,
  scanLocalConfigs
};

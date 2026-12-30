import {
  deriveScoreBreakdown,
  formatCollectorName,
  formatScanScope,
  localizeCheckError,
  localizeUnreadableError,
  parseLang,
  sanitizeInlineText
} from "./chunk-6PZNSWA2.mjs";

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
  if (r.verdict === "no-lure-signals" && r.allowlistedBy) {
    return lang === "zh" ? "\u672A\u53D1\u73B0\u8BF1\u9975\u4FE1\u53F7\uFF08\u767D\u540D\u5355\u653E\u884C\uFF09" : "NO LURE SIGNALS FOUND (allowlisted)";
  }
  if (r.verdict !== "no-lure-signals" || r.evidence.length === 0) return VERDICT_LABEL[r.verdict][lang];
  const { riskTotal, thresholds } = r.scoreBreakdown ?? deriveScoreBreakdown(r);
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
        return lang === "zh" ? `GitHub API \u989D\u5EA6\u4E0D\u591F\uFF08\u5C06\u4E8E ${resetAt} \u91CD\u7F6E\uFF09\u3002\u8FD0\u884C \`gh auth login\`\uFF08\u8FD0\u884C\u4E2D\u7684 MCP \u670D\u52A1\u4F1A\u81EA\u52A8\u751F\u6548\uFF09\u6216\u8BBE\u7F6E GITHUB_TOKEN\uFF08MCP \u9700\u91CD\u542F\u751F\u6548\uFF09\uFF0C\u989D\u5EA6\u4F1A\u4ECE\u6BCF\u5C0F\u65F6 60 \u6B21\u63D0\u9AD8\u5230 5,000 \u6B21\u3002` : `Ran out of GitHub API quota (resets at ${resetAt}). Run \`gh auth login\` (picked up automatically by a running MCP server) or set GITHUB_TOKEN (requires restart for MCP) to go from 60 to 5,000 requests per hour.`;
      }
      return lang === "zh" ? "GitHub API \u989D\u5EA6\u4E0D\u591F\u3002\u8FD0\u884C `gh auth login`\uFF08\u8FD0\u884C\u4E2D\u7684 MCP \u670D\u52A1\u4F1A\u81EA\u52A8\u751F\u6548\uFF09\u6216\u8BBE\u7F6E GITHUB_TOKEN\uFF08MCP \u9700\u91CD\u542F\u751F\u6548\uFF09\uFF0C\u989D\u5EA6\u4F1A\u4ECE\u6BCF\u5C0F\u65F6 60 \u6B21\u63D0\u9AD8\u5230 5,000 \u6B21\u3002" : "Ran out of GitHub API quota. Run `gh auth login` (picked up automatically by a running MCP server) or set GITHUB_TOKEN (requires restart for MCP) to go from 60 to 5,000 requests per hour.";
    case "budget":
      return lang === "zh" ? "\u672C\u6B21\u68C0\u67E5\u7684 GitHub API \u8C03\u7528\u9884\u7B97\u5DF2\u7528\u5B8C\uFF0C\u90E8\u5206\u6570\u636E\u672A\u91C7\u96C6\u5B8C\u6210\u3002\u8BF7\u7A0D\u540E\u91CD\u8BD5\u6216\u5355\u72EC\u68C0\u67E5\u8BE5\u4ED3\u5E93\u3002" : "Reached the per-check GitHub API call budget before all collectors finished. Retry later or check a single repository.";
    case "token-invalid":
      if (tokenInvalidAlreadyShown) return null;
      return lang === "zh" ? "GitHub \u8BA4\u8BC1\u5931\u8D25\uFF08HTTP 401\uFF09\u3002\u8BF7\u8FD0\u884C `gh auth login`\uFF08\u8FD0\u884C\u4E2D\u7684 MCP \u670D\u52A1\u4F1A\u81EA\u52A8\u751F\u6548\uFF09\u6216\u8BBE\u7F6E\u6709\u6548\u7684 GITHUB_TOKEN\uFF08MCP \u9700\u91CD\u542F\u751F\u6548\uFF09\u3002" : "GitHub authentication failed (HTTP 401). Run `gh auth login` (picked up automatically by a running MCP server) or set a valid GITHUB_TOKEN (requires restart for MCP).";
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
function isStaleResult(r) {
  return Boolean(r.stale || r.coverage.stale);
}
function isTokenInvalidResult(r) {
  return Boolean(r.tokenInvalid || r.coverage.tokenInvalid);
}
function isUnauthenticatedPrivateRepo404(r) {
  return r.verdict === "not-found" && Boolean(r.unauthenticated) && !r.npmPackage && !r.pypiPackage;
}
function resolveFailureReason(r) {
  return r.failureReason ?? (r.coverage.reason && r.coverage.reason !== "fetch-errors" ? r.coverage.reason : void 0);
}
function resolveResetAt(r) {
  const raw = r.resetAt ?? r.coverage.resetAt;
  return raw ? sanitizeInlineText(raw, 80) : void 0;
}
function pickEarliestTimestamp(timestamps) {
  let bestRaw;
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
  return bestRaw ? sanitizeInlineText(bestRaw, 80) : void 0;
}
function trustIgnoredNote(lang) {
  return lang === "zh" ? "\u8BF4\u660E\uFF1A\u8BE5\u5305\u58F0\u79F0\u7684\u4ED3\u5E93\u672A\u7ECF\u9A8C\u8BC1\uFF0C\u6240\u4EE5\u4EE5\u4E0A\u4FE1\u4EFB\u4FE1\u53F7\u4E0D\u8BA1\u5165\u8BC4\u5206\u3002" : "Note: these trust signals do not count, because the package's link to this repository is unverified.";
}
function formatMissingCollectors(missing, lang) {
  if (missing.length === 0) return null;
  const missingNames = missing.map((k) => sanitizeInlineText(formatCollectorName(k, lang), 80));
  return lang === "zh" ? `\u7F3A\u5C11\uFF1A${missingNames.join("\u3001")}` : `missing: ${missingNames.join(", ")}`;
}
function staleCacheWarning(lang, staleFetchedAt) {
  const ts = staleFetchedAt ? sanitizeInlineText(staleFetchedAt, 80) : void 0;
  if (ts) {
    return lang === "zh" ? `\u5B9E\u65F6\u8BF7\u6C42\u5931\u8D25\uFF0C\u672C\u6B21\u7ED3\u679C\u6765\u81EA\u8FC7\u671F\u7F13\u5B58\uFF08\u6293\u53D6\u4E8E ${ts}\uFF09\uFF0C\u4FE1\u53F7\u53EF\u80FD\u5DF2\u8FC7\u671F\u3002` : `Served from stale cache (fetched ${ts}) because a live request failed; results may be outdated.`;
  }
  return lang === "zh" ? "\u5B9E\u65F6\u8BF7\u6C42\u5931\u8D25\uFF0C\u672C\u6B21\u7ED3\u679C\u6765\u81EA\u8FC7\u671F\u7F13\u5B58\uFF0C\u4FE1\u53F7\u53EF\u80FD\u5DF2\u8FC7\u671F\u3002" : "Served from stale cache because a live request failed; results may be outdated.";
}
function missingIocWarning(lang) {
  return lang === "zh" ? "\u672A\u80FD\u52A0\u8F7D\u5DF2\u77E5\u6076\u610F\u4ED3\u5E93\uFF08IOC\uFF09\u5217\u8868\uFF1B\u8BF7\u8FD0\u884C `lurecheck update-ioc` \u5237\u65B0\u3002" : "Known-malicious IOC list could not be loaded; run `lurecheck update-ioc` to refresh it.";
}
function staleIocWarning(lang, iocStaleFetchedAt) {
  const ts = iocStaleFetchedAt ? sanitizeInlineText(iocStaleFetchedAt, 80) : void 0;
  if (ts) {
    return lang === "zh" ? `\u5DF2\u77E5\u6076\u610F\u4ED3\u5E93\uFF08IOC\uFF09\u5217\u8868\u5DF2\u8FC7\u671F\uFF08\u7F13\u5B58\u4E8E ${ts}\uFF09\uFF0C\u5237\u65B0\u5931\u8D25\u540E\u4F7F\u7528\u4E86\u672C\u5730\u7F13\u5B58\uFF1B\u8054\u7F51\u540E\u8BF7\u8FD0\u884C \`lurecheck update-ioc\` \u66F4\u65B0\u3002` : `Known-malicious IOC list is stale (cached ${ts}) because refresh failed; run \`lurecheck update-ioc\` when online.`;
  }
  return lang === "zh" ? "\u5DF2\u77E5\u6076\u610F\u4ED3\u5E93\uFF08IOC\uFF09\u5217\u8868\u5DF2\u8FC7\u671F\uFF0C\u5237\u65B0\u5931\u8D25\u540E\u4F7F\u7528\u4E86\u672C\u5730\u7F13\u5B58\uFF1B\u8054\u7F51\u540E\u8BF7\u8FD0\u884C `lurecheck update-ioc` \u66F4\u65B0\u3002" : "Known-malicious IOC list is stale because refresh failed; run `lurecheck update-ioc` when online.";
}
function tokenInvalidWarning(lang) {
  return lang === "zh" ? "\u914D\u7F6E\u7684 GitHub Token \u88AB\u62D2\u7EDD\uFF08HTTP 401\uFF09\uFF0C\u5DF2\u964D\u7EA7\u4E3A\u533F\u540D\u8BF7\u6C42\uFF08\u6BCF\u5C0F\u65F6 60 \u6B21\uFF09\u3002\u8BF7\u8FD0\u884C `gh auth login`\uFF08\u8FD0\u884C\u4E2D\u7684 MCP \u670D\u52A1\u4F1A\u81EA\u52A8\u751F\u6548\uFF09\u6216\u66F4\u65B0 GITHUB_TOKEN\uFF08MCP \u9700\u91CD\u542F\u751F\u6548\uFF09\u3002" : "Configured GitHub token was rejected (HTTP 401); fell back to unauthenticated requests (60/hour). Run `gh auth login` (picked up automatically by a running MCP server) or refresh GITHUB_TOKEN (requires restart for MCP).";
}
function privateRepoHint(lang) {
  return lang === "zh" ? "\u672A\u8BA4\u8BC1\u65F6\uFF0CGitHub \u5BF9\u79C1\u6709\u4ED3\u5E93\u4E5F\u4F1A\u8FD4\u56DE 404\u3002\u5982\u679C\u8FD9\u662F\u79C1\u6709\u4ED3\u5E93\uFF0C\u8BF7\u8BBE\u7F6E GITHUB_TOKEN \u6216\u8FD0\u884C `gh auth login`\u3002" : "GitHub also returns 404 for private repositories when unauthenticated. If this is a private repo, set GITHUB_TOKEN or run `gh auth login`.";
}
function provenanceDisclaimer(lang) {
  return lang === "zh" ? "lurecheck \u68C0\u67E5\u7684\u662F\u6765\u6E90\u548C\u8BF1\u9975\u4FE1\u53F7\uFF0C\u4E0D\u626B\u63CF\u4EE3\u7801\u5185\u5BB9\uFF1B\u5B89\u88C5\u4E0D\u719F\u6089\u7684\u4EE3\u7801\u524D\u4ECD\u5EFA\u8BAE\u7528\u5185\u5BB9\u626B\u63CF\u5668\u6216\u6C99\u7BB1\u3002" : "lurecheck checks provenance and lure signals, not code. Unfamiliar code still deserves a content scanner or a sandbox.";
}
function scanDisclaimer(lang) {
  return lang === "zh" ? "lurecheck \u68C0\u67E5\u7684\u662F\u6765\u6E90\u548C\u672C\u5730 SKILL.md \u8BF1\u9975\u4FE1\u53F7\uFF0C\u4E0D\u626B\u63CF\u4EFB\u610F\u6E90\u7801\u5185\u5BB9\uFF1B\u5B89\u88C5\u4E0D\u719F\u6089\u7684\u4EE3\u7801\u524D\u4ECD\u5EFA\u8BAE\u7528\u5185\u5BB9\u626B\u63CF\u5668\u6216\u6C99\u7BB1\u3002" : "lurecheck checks provenance and local SKILL.md lure signals, not arbitrary source code. Unfamiliar code still deserves a content scanner or a sandbox.";
}
function formatScanEntryDiagnostics(r, lang) {
  if (r.verdict !== "incomplete" && r.verdict !== "error" && r.verdict !== "not-found") return [];
  const diagnostics = [];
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
  if (r.allowlistedBy) {
    const by = sanitizeInlineText(r.allowlistedBy, 120);
    lines.push(paint("dim", lang === "zh" ? `\u7B56\u7565\uFF1A\u547D\u4E2D\u767D\u540D\u5355 ${by}` : `Policy: allowlisted by ${by}`));
  }
  if (r.suppressedRules && r.suppressedRules.length > 0) {
    const rules = r.suppressedRules.map((id) => sanitizeInlineText(id, 80)).join(lang === "zh" ? "\u3001" : ", ");
    lines.push(paint("dim", lang === "zh" ? `\u7B56\u7565\uFF1A\u5DF2\u5FFD\u7565\u89C4\u5219 ${rules}` : `Policy: suppressed rules ${rules}`));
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
      lines.push(paint("dim", `  ${trustIgnoredNote(lang)}`));
    }
  }
  if (r.evidence.length || r.trust.length) lines.push("");
  if (r.verdict !== "not-found" && r.verdict !== "error") {
    const cov = r.coverage.complete ? lang === "zh" ? "\u6570\u636E\u5B8C\u6574" : "complete" : formatMissingCollectors(r.coverage.missing, lang) ?? (lang === "zh" ? "\u7F3A\u5C11\uFF1A" : "missing: ");
    lines.push(
      paint(
        "dim",
        lang === "zh" ? `\u8986\u76D6\uFF1A${cov} \xB7 \u8C03\u7528 GitHub API ${r.apiCalls} \u6B21` : `Coverage: ${cov} \xB7 ${r.apiCalls} GitHub API calls`
      )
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
  const scopeText = formatScanScope(report.scope, lang);
  lines.push(`${paint("bold", "lurecheck scan")} \xB7 ${scopeText}`);
  for (const u of report.unreadable) {
    const errText = sanitizeInlineText(localizeUnreadableError(u, lang), 300);
    lines.push(
      paint(
        "yellow",
        lang === "zh" ? `\u65E0\u6CD5\u8BFB\u53D6\uFF0C\u5176\u4E2D\u5185\u5BB9\u672A\u68C0\u67E5\uFF1A${sanitizeInlineText(u.source, Infinity)} [${u.agent}]\uFF08${errText}\uFF09` : `Could not read, nothing in it was checked: ${sanitizeInlineText(u.source, Infinity)} [${u.agent}] (${errText})`
      )
    );
  }
  if (report.sources.length === 0) {
    if (report.unreadable.length > 0) return lines.join("\n");
    const includesProject = report.scope === "project" || report.scope === "all";
    const scannedCwd = includesProject && report.cwd ? sanitizeInlineText(report.cwd, Infinity) : void 0;
    const emptyMsg = scannedCwd ? lang === "zh" ? `\u672A\u53D1\u73B0\u672C\u5730 MCP \u914D\u7F6E\u6587\u4EF6\u6216\u6280\u80FD\u76EE\u5F55\uFF08\u5DF2\u626B\u63CF\u9879\u76EE\u76EE\u5F55\uFF1A${scannedCwd}\uFF09\u3002` : `No local MCP config files or skill directories found (project directory: ${scannedCwd}).` : lang === "zh" ? "\u672A\u53D1\u73B0\u672C\u5730 MCP \u914D\u7F6E\u6587\u4EF6\u6216\u6280\u80FD\u76EE\u5F55\u3002" : "No local MCP config files or skill directories found.";
    lines.push(paint("dim", emptyMsg));
    return lines.join("\n");
  }
  const s = report.summary;
  const summaryLine = lang === "zh" ? `\u53D1\u73B0 ${s.sources} \u4E2A\u914D\u7F6E/\u6280\u80FD\u6E90 \xB7 \u68C0\u67E5 ${s.targets} \u4E2A\u76EE\u6807\uFF08\u53BB\u91CD\u540E ${s.uniqueTargets} \u4E2A\uFF09\xB7 \u8DF3\u8FC7 ${s.skipped} \u9879` : `Scanned ${s.sources} source(s) \xB7 ${s.targets} target(s) (${s.uniqueTargets} unique) \xB7 ${s.skipped} skipped`;
  lines.push(paint("dim", summaryLine));
  if (s.targets === 0 && s.skipped === 0) {
    lines.push("");
    lines.push(
      paint(
        "dim",
        lang === "zh" ? "\u5DF2\u626B\u63CF\u7684\u914D\u7F6E\u6587\u4EF6\u6216\u6280\u80FD\u76EE\u5F55\u4E2D\u672A\u53D1\u73B0\u53EF\u68C0\u67E5\u7684 GitHub \u4ED3\u5E93\u3001npm \u5305\u6216 PyPI \u5305\u3002" : "No checkable GitHub repositories, npm packages, or PyPI packages were found in the scanned configs or skill directories."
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
      const subject = entry.target === "local:SKILL.md" ? lang === "zh" ? "\u672C\u5730 SKILL.md" : "local SKILL.md" : resultSubject(r);
      const kindTag = entry.kind === "skill" ? lang === "zh" ? "\u6280\u80FD" : "skill" : "mcp";
      lines.push(
        `  \u2022 ${paint("bold", sanitizeInlineText(entry.name))} ${paint("dim", `(${kindTag}: ${subject})`)} \u2014 ${label}${scorePart}`
      );
      for (const e of r.evidence.slice(0, 3)) {
        const mark = e.severity === "critical" ? paint("red", "\u2716") : paint("yellow", "!");
        lines.push(`      ${mark} ${sanitizeInlineText(e.title[lang], 240)}`);
      }
      const remainingRisk = r.evidence.length - 3;
      if (remainingRisk > 0) {
        lines.push(
          paint(
            "dim",
            lang === "zh" ? `      \u2026\u2026\u53E6\u6709 ${remainingRisk} \u6761\u98CE\u9669\u4FE1\u53F7` : `      ... and ${remainingRisk} more risk signal${remainingRisk === 1 ? "" : "s"}`
          )
        );
      }
      const breakdown = r.scoreBreakdown ?? deriveScoreBreakdown(r);
      const trustIgnored = breakdown.trustIgnoredReason !== void 0;
      if (r.trust.length > 0 && (r.evidence.length > 0 || trustIgnored)) {
        for (const e of r.trust) {
          const title = sanitizeInlineText(e.title[lang], 240);
          if (trustIgnored) {
            const weightTag = paint("dim", formatWeightTag(e, lang, true));
            lines.push(`      ${paint("dim", "\u2013")} ${paint("dim", title)}  ${weightTag}`);
          } else {
            lines.push(`      ${paint("green", "\u2713")} ${title}`);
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
      const kindTag = sk.kind === "skill" ? lang === "zh" ? "\u6280\u80FD" : "skill" : "mcp";
      lines.push(paint("dim", `  \xB7 ${sanitizeInlineText(sk.name)} (${kindTag}) \u2014 ${skipReasonLabel(sk.reason, lang)}`));
    }
  }
  const rateLimitedEntries = report.results.filter(
    (e) => e.result.failureReason === "rate-limit" || e.result.coverage.reason === "rate-limit"
  );
  const tokenInvalid = report.results.some((e) => isTokenInvalidResult(e.result));
  const staleEntries = report.results.filter((e) => isStaleResult(e.result));
  const nonErrorResults = report.results.filter((e) => e.result.verdict !== "error");
  const missingIoc = nonErrorResults.some((e) => e.result.coverage.missing.includes("ioc"));
  const staleIocEntries = nonErrorResults.filter(
    (e) => !e.result.coverage.missing.includes("ioc") && e.result.coverage.iocStale
  );
  const hasUnauthPrivateRepo404 = report.results.some((e) => isUnauthenticatedPrivateRepo404(e.result));
  const warnings = [];
  if (report.truncated && report.uncheckedTargets.length > 0) {
    const unchecked = report.uncheckedTargets.map((t) => sanitizeInlineText(t));
    warnings.push(
      lang === "zh" ? `\u8B66\u544A\uFF1A\u90E8\u5206\u914D\u7F6E\u6216\u6280\u80FD\u7684\u76EE\u6807\u6570\u8D85\u8FC7\u5355\u6B21\u63D0\u53D6\u4E0A\u9650\uFF0C\u4EE5\u4E0B ${unchecked.length} \u4E2A\u76EE\u6807\u672A\u68C0\u67E5\uFF1A${unchecked.join("\u3001")}\u3002\u8BF7\u4F7F\u7528 \`lurecheck check\` \u5355\u72EC\u68C0\u67E5\u3002` : `WARNING: Some configs or skills exceeded the per-entry target extraction limit; ${unchecked.length} target(s) were NOT checked: ${unchecked.join(", ")}. Check them individually with \`lurecheck check\`.`
    );
  }
  if (tokenInvalid) {
    warnings.push(tokenInvalidWarning(lang));
  }
  if (rateLimitedEntries.length > 0) {
    const earliestResetAt = pickEarliestTimestamp(
      rateLimitedEntries.map((e) => e.result.resetAt ?? e.result.coverage.resetAt)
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

export {
  detectLang,
  VERDICT_LABEL,
  verdictLabel,
  resultSubject,
  failureHint,
  formatResult,
  formatScanReport
};

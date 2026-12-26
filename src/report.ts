import type { CheckResult, Evidence, Lang, Verdict } from "./types.js";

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
  return [`  ${mark} ${e.title[lang]}`, paint("dim", `    ${e.detail[lang]}`)];
}

export function resultSubject(r: CheckResult): string {
  if (r.npmPackage) return r.repo ? `${r.npmPackage} → ${r.repo}` : r.npmPackage;
  return r.repo ?? r.target;
}

export function oneLineReason(r: CheckResult, lang: Lang): string {
  const top = r.evidence.slice(0, 3).map((e) => e.title[lang]);
  const label = VERDICT_LABEL[r.verdict][lang];
  const subject = resultSubject(r);
  return top.length ? `${subject}: ${label}. ${top.join("; ")}.` : `${subject}: ${label}.`;
}

export function formatResult(r: CheckResult, lang: Lang, color = false): string {
  const paint = painter(color);
  const lines: string[] = [];
  const subject = r.npmPackage ? `${r.npmPackage} → ${r.repo ?? "?"}` : (r.repo ?? r.target);
  lines.push(`${paint("bold", "lurecheck")} · ${subject}`);
  const label = paint(verdictColor(r.verdict), paint("bold", VERDICT_LABEL[r.verdict][lang]));
  const scoreText = lang === "zh" ? `风险分 ${r.score}/100` : `score ${r.score}/100`;
  lines.push(r.verdict === "error" || r.verdict === "not-found" ? label : `${label}   ${paint("dim", scoreText)}`);
  if (r.error) lines.push(paint("dim", `  ${r.error}`));
  lines.push("");

  for (const e of r.evidence) lines.push(...evidenceLine(e, lang, paint));
  if (r.trust.length) {
    if (r.evidence.length) lines.push("");
    for (const e of r.trust) lines.push(...evidenceLine(e, lang, paint));
  }
  if (r.evidence.length || r.trust.length) lines.push("");

  const cov = r.coverage.complete
    ? lang === "zh" ? "数据完整" : "complete"
    : lang === "zh" ? `缺少：${r.coverage.missing.join(", ")}` : `missing: ${r.coverage.missing.join(", ")}`;
  lines.push(
    paint("dim", lang === "zh" ? `覆盖：${cov} · 调用 GitHub API ${r.apiCalls} 次` : `Coverage: ${cov} · ${r.apiCalls} GitHub API calls`),
  );
  if (r.coverage.reason === "rate-limit") {
    lines.push(
      paint(
        "yellow",
        lang === "zh"
          ? "GitHub API 额度不够。设置 GITHUB_TOKEN 或运行 `gh auth login`，额度会从每小时 60 次提高到 5,000 次。"
          : "Ran out of GitHub API quota. Set GITHUB_TOKEN or run `gh auth login` to go from 60 to 5,000 requests per hour.",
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

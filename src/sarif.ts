import { createHash } from "node:crypto";
import { localizeCheckError } from "./i18n.js";
import { worstResult } from "./score.js";
import type { CheckResult, Evidence, Lang, Verdict } from "./types.js";
import { sanitizeInlineText } from "./util.js";

export const SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";
export const SARIF_VERSION = "2.1.0";
export const LURECHECK_INFO_URI = "https://github.com/sadougu/lurecheck";

export type SarifLevel = "error" | "warning" | "note" | "none";

export interface SarifMessage {
  text: string;
}

export interface SarifReportingDescriptor {
  id: string;
  name?: string;
  shortDescription: SarifMessage;
  fullDescription?: SarifMessage;
  helpUri?: string;
  defaultConfiguration?: {
    level: SarifLevel;
  };
  properties?: Record<string, unknown>;
}

export interface SarifArtifactLocation {
  uri: string;
}

export interface SarifRegion {
  startLine: number;
}

export interface SarifPhysicalLocation {
  artifactLocation: SarifArtifactLocation;
  region?: SarifRegion;
}

export interface SarifLogicalLocation {
  name: string;
  fullyQualifiedName?: string;
  kind?: string;
}

export interface SarifLocation {
  physicalLocation: SarifPhysicalLocation;
  logicalLocations?: SarifLogicalLocation[];
}

export interface SarifResult {
  ruleId: string;
  level: SarifLevel;
  message: SarifMessage;
  locations: SarifLocation[];
  partialFingerprints?: Record<string, string>;
  properties?: Record<string, unknown>;
}

export interface SarifRun {
  tool: {
    driver: {
      name: string;
      version: string;
      informationUri: string;
      rules: SarifReportingDescriptor[];
    };
  };
  results: SarifResult[];
  properties?: Record<string, unknown>;
}

export interface SarifLog {
  $schema: string;
  version: "2.1.0";
  runs: SarifRun[];
}

export interface TargetOrigin {
  file: string;
  line: number;
}

export interface FormatSarifOptions {
  version: string;
  lang?: Lang;
  targetOrigins?: ReadonlyMap<string, TargetOrigin>;
}

const INFO_RULE_META: Record<"incomplete" | "not-found" | "error", { id: string; title: Record<Lang, string> }> = {
  incomplete: {
    id: "LURECHECK_INCOMPLETE",
    title: {
      en: "Check incomplete — not enough data for a verdict",
      zh: "检查未完成 —— 数据不全，无法给出结论",
    },
  },
  "not-found": {
    id: "LURECHECK_NOT_FOUND",
    title: {
      en: "Target repository or package not found",
      zh: "找不到目标仓库或包",
    },
  },
  error: {
    id: "LURECHECK_ERROR",
    title: {
      en: "Check failed with an error",
      zh: "检查过程中出错",
    },
  },
};

function evidenceToSarifLevel(e: Evidence): SarifLevel {
  return e.severity === "critical" ? "error" : "warning";
}

function normalizeArtifactUri(raw: string): string {
  const cleaned = raw
    .replace(/\\/g, "/")
    .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "")
    .replace(/^\/+/, "")
    .replace(/\.\.(\/|$)/g, "");
  return cleaned || "lurecheck-target";
}

function buildLocation(result: CheckResult, origin?: TargetOrigin): SarifLocation {
  const canonical = result.repo ?? result.target;
  const logicalKind = result.npmPackage || result.pypiPackage ? "package" : "repository";
  const physicalLocation: SarifPhysicalLocation = origin
    ? {
        artifactLocation: { uri: normalizeArtifactUri(origin.file) },
        region: { startLine: Math.max(1, origin.line) },
      }
    : {
        artifactLocation: { uri: normalizeArtifactUri(canonical) },
        region: { startLine: 1 },
      };

  return {
    physicalLocation,
    logicalLocations: [
      {
        name: result.target,
        fullyQualifiedName: canonical,
        kind: logicalKind,
      },
    ],
  };
}

function fingerprint(ruleId: string, canonicalTarget: string): string {
  return createHash("sha256").update(`${ruleId}\0${canonicalTarget}`).digest("hex").slice(0, 32);
}

export function formatSarif(results: readonly CheckResult[], opts: FormatSarifOptions): SarifLog {
  const lang: Lang = opts.lang ?? "en";
  const rulesById = new Map<string, SarifReportingDescriptor>();
  const sarifResults: SarifResult[] = [];
  const verdictCounts: Partial<Record<Verdict, number>> = {};

  for (const result of results) {
    verdictCounts[result.verdict] = (verdictCounts[result.verdict] ?? 0) + 1;
    const origin = opts.targetOrigins?.get(result.target);
    const canonical = result.repo ?? result.target;
    const location = buildLocation(result, origin);

    const riskEvidence = result.evidence.filter((e) => e.severity !== "trust");
    for (const ev of riskEvidence) {
      const level = evidenceToSarifLevel(ev);
      const title = sanitizeInlineText(ev.title[lang], 240);
      const detail = sanitizeInlineText(ev.detail[lang], 600);

      if (!rulesById.has(ev.ruleId)) {
        rulesById.set(ev.ruleId, {
          id: ev.ruleId,
          name: ev.ruleId,
          shortDescription: { text: title },
          helpUri: `${LURECHECK_INFO_URI}#detection-rules`,
          defaultConfiguration: { level },
          properties: {
            tags: ["security", "supply-chain"],
            severity: ev.severity,
            weight: ev.weight,
          },
        });
      }

      sarifResults.push({
        ruleId: ev.ruleId,
        level,
        message: { text: `${canonical}: ${title}. ${detail}` },
        locations: [location],
        partialFingerprints: {
          primaryLocationLineHash: fingerprint(ev.ruleId, canonical),
        },
        properties: {
          target: result.target,
          repo: result.repo,
          verdict: result.verdict,
          score: result.score,
          severity: ev.severity,
          weight: ev.weight,
          ...(ev.data ? { data: ev.data } : {}),
        },
      });
    }

    if (
      riskEvidence.length === 0 &&
      (result.verdict === "incomplete" || result.verdict === "not-found" || result.verdict === "error")
    ) {
      const meta = INFO_RULE_META[result.verdict];
      const title = meta.title[lang];
      if (!rulesById.has(meta.id)) {
        rulesById.set(meta.id, {
          id: meta.id,
          name: meta.id,
          shortDescription: { text: title },
          helpUri: LURECHECK_INFO_URI,
          defaultConfiguration: { level: "note" },
          properties: {
            tags: ["security", "supply-chain"],
          },
        });
      }

      const localizedErr = localizeCheckError(result, lang);
      const missingText =
        result.verdict === "incomplete" && result.coverage.missing.length > 0
          ? `missing: ${result.coverage.missing.join(", ")}`
          : undefined;
      const detail = localizedErr ?? missingText ?? title;

      sarifResults.push({
        ruleId: meta.id,
        level: "note",
        message: { text: `${canonical}: ${sanitizeInlineText(detail, 600)}` },
        locations: [location],
        partialFingerprints: {
          primaryLocationLineHash: fingerprint(meta.id, canonical),
        },
        properties: {
          target: result.target,
          repo: result.repo,
          verdict: result.verdict,
          score: result.score,
          ...(result.failureReason ? { failureReason: result.failureReason } : {}),
        },
      });
    }
  }

  const worst = worstResult(results);

  return {
    $schema: SARIF_SCHEMA,
    version: SARIF_VERSION,
    runs: [
      {
        tool: {
          driver: {
            name: "lurecheck",
            version: opts.version,
            informationUri: LURECHECK_INFO_URI,
            rules: [...rulesById.values()],
          },
        },
        results: sarifResults,
        properties: {
          worstVerdict: worst?.verdict ?? null,
          checkedTargets: results.length,
          verdicts: verdictCounts,
        },
      },
    ],
  };
}

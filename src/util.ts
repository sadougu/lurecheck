import type { RepoMeta } from "./types.js";

export function levenshtein(a: string, b: string): number {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  if (s === t) return 0;
  const prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= t.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (s[i - 1] === t[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[t.length]!;
}

// Deliberately narrow: lures stuff topics with generic words like "plugin", so those do not count.
const AGENT_WORDS =
  /\b(mcp|skills?|claude|codex|cursor rules|copilot|gemini cli|openclaw|ai agents?|coding agents?|agent skills?)\b/i;

/** True when the repo presents itself as an agent skill, MCP server or agent plugin. */
export function looksLikeAgentArtifact(meta: Pick<RepoMeta, "name" | "description" | "topics">): boolean {
  const text = `${meta.name.replace(/[-_]/g, " ")} ${meta.description} ${meta.topics.join(" ").replace(/-/g, " ")}`;
  return AGENT_WORDS.test(text);
}

export function daysBetween(a: string | Date, b: string | Date): number {
  return (new Date(b).getTime() - new Date(a).getTime()) / 86_400_000;
}

export async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const concurrency = Math.min(Math.max(1, limit), items.length);
  const workers = Array.from({ length: concurrency }, async () => {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await fn(items[idx]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// Structured terminal sequences: OSC and DCS/SOS/PM/APC strings, then CSI, each in 7-bit (ESC x) and 8-bit form.
// Payloads stop at any control character, so an unterminated opener is never scanned past the next one.
const STRUCTURED_ESCAPE_RE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
  /(?:\x1b[\]PX^_]|[\x90\x98\x9d-\x9f])[^\x07\x1b\x80-\x9f]*(?:\x07|\x1b\\|\x9c)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;
// Remaining 2-byte/nF ESC sequences (e.g. ESC c, ESC ( B).
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const SIMPLE_ESCAPE_RE = /\x1b[ -/]*[@-~]/g;
// Characters that render as nothing or reorder text: bidi controls, zero-width characters, variation selectors, and
// the tag block, which can carry whole sentences that a model reads and a person never sees.
const INVISIBLE_RE = /[\p{Default_Ignorable_Code_Point}\ufff9-\ufffb]/gu;
const LINE_BREAK_OR_TAB_RE = /[\r\n\t\u0085\u2028\u2029]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f]/g;
/** Removing a sequence can join the halves of another. Deeper nesting only leaves visible text, never a control character. */
const MAX_ESCAPE_PASSES = 4;

/** True when `s` is printable ASCII (0x20-0x7e) with no leading/trailing spaces and no consecutive spaces. */
function isCleanPrintableAscii(s: string): boolean {
  const len = s.length;
  if (s.charCodeAt(0) === 32 || s.charCodeAt(len - 1) === 32) return false;
  let prevSpace = false;
  for (let i = 0; i < len; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
    if (code === 32) {
      if (prevSpace) return false;
      prevSpace = true;
    } else {
      prevSpace = false;
    }
  }
  return true;
}

/**
 * Neutralizes untrusted text for single-line rendering in terminals, AI hooks, and MCP outputs.
 * Strips ANSI/C1 escape sequences, invisible and bidi characters, and control characters; collapses
 * line breaks and whitespace; and enforces a safe maximum character length. Linear in the input.
 */
export function sanitizeInlineText(input: string, maxLen = 160): string {
  if (!input) return "";
  if (isCleanPrintableAscii(input)) {
    if (Number.isFinite(maxLen) && maxLen > 0 && input.length > maxLen) {
      return maxLen <= 1 ? "…" : `${input.slice(0, maxLen - 1).trimEnd()}…`;
    }
    return input;
  }
  let out = input;
  for (let pass = 0; pass < MAX_ESCAPE_PASSES; pass++) {
    const next = out.replace(STRUCTURED_ESCAPE_RE, "");
    if (next === out) break;
    out = next;
  }
  out = out
    .replace(SIMPLE_ESCAPE_RE, "")
    .replace(INVISIBLE_RE, "")
    .replace(LINE_BREAK_OR_TAB_RE, " ")
    .replace(CONTROL_CHAR_RE, "")
    .replace(/\s+/g, " ")
    .trim();
  if (Number.isFinite(maxLen) && maxLen > 0) {
    const chars = Array.from(out);
    if (chars.length > maxLen) {
      return maxLen <= 1
        ? "…"
        : `${chars
            .slice(0, maxLen - 1)
            .join("")
            .trimEnd()}…`;
    }
  }
  return out;
}

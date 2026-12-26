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
const AGENT_WORDS = /\b(mcp|skills?|claude|codex|cursor rules|copilot|gemini cli|openclaw|ai agents?|coding agents?|agent skills?)\b/i;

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

// CSI (7-bit ESC[ and 8-bit 0x9b), OSC (7-bit ESC] and 8-bit 0x9d),
// and DCS/SOS/PM/APC (7-bit ESC P/X/^/_ and 8-bit 0x90/0x98/0x9e/0x9f).
const STRUCTURED_ESCAPE_RE =
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x9d[^\x07\x9c]*(?:\x07|\x9c)|\x1b[PX^_][^\x07\x1b]*(?:\x07|\x1b\\)|[\x90\x98\x9e\x9f][^\x9c]*\x9c|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;
// Remaining 2-byte/nF ESC sequences (e.g. ESC c, ESC ( B).
const SIMPLE_ESCAPE_RE = /\x1b[ -/]*[@-~]/g;
const BIDI_CONTROL_RE = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const LINE_BREAK_OR_TAB_RE = /[\r\n\t\u0085\u2028\u2029]/g;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f]/g;

/**
 * Neutralizes untrusted text for single-line rendering in terminals, AI hooks, and MCP outputs.
 * Strips ANSI/C1 escape sequences, Unicode bidi overrides, and control characters; collapses
 * line breaks and whitespace; and enforces a safe maximum character length.
 */
export function sanitizeInlineText(input: string, maxLen = 160): string {
  if (!input) return "";
  let out = input;
  let prev: string;
  do {
    prev = out;
    out = out.replace(STRUCTURED_ESCAPE_RE, "");
  } while (out !== prev);
  out = out
    .replace(SIMPLE_ESCAPE_RE, "")
    .replace(BIDI_CONTROL_RE, "")
    .replace(LINE_BREAK_OR_TAB_RE, " ")
    .replace(CONTROL_CHAR_RE, "")
    .replace(/\s+/g, " ")
    .trim();
  if (Number.isFinite(maxLen) && maxLen > 0) {
    const chars = Array.from(out);
    if (chars.length > maxLen) {
      return maxLen <= 1 ? "…" : `${chars.slice(0, maxLen - 1).join("").trimEnd()}…`;
    }
  }
  return out;
}

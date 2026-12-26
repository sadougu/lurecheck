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
export function looksLikeAgentArtifact(
  meta: Pick<RepoMeta, "name" | "description" | "topics">,
): boolean {
  const text = `${meta.name.replace(/[-_]/g, " ")} ${meta.description} ${meta.topics.join(" ").replace(/-/g, " ")}`;
  return AGENT_WORDS.test(text);
}

export function daysBetween(a: string | Date, b: string | Date): number {
  return (new Date(b).getTime() - new Date(a).getTime()) / 86_400_000;
}

export async function mapLimited<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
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

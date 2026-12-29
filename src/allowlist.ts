import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { parseTarget, refKey } from "./target.js";

/** Resolves the persistent user allowlist file path (`LURECHECK_ALLOW_FILE` > `$XDG_CONFIG_HOME` > `~/.config`). */
export function defaultAllowlistFile(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.LURECHECK_ALLOW_FILE?.trim();
  if (explicit) return explicit;
  const base = env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
  return join(base, "lurecheck", "allowlist");
}

/** Canonicalizes a single allowlist target into its lowercase key, or null if invalid. */
export function canonicalAllowKey(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = parseTarget(trimmed);
  if (!parsed) return null;
  return parsed.kind === "github" ? refKey(parsed.ref) : `${parsed.kind}:${parsed.name}`;
}

/** Parses `LURECHECK_ALLOW` (comma-separated targets) into canonical lowercase keys. */
export function parseAllowlist(raw: string | undefined): Set<string> {
  const allow = new Set<string>();
  if (!raw) return allow;
  for (const part of raw.split(",")) {
    const key = canonicalAllowKey(part);
    if (key) allow.add(key);
  }
  return allow;
}

/**
 * Parses a line-delimited allowlist file, ignoring blank lines and `#` comments,
 * and returning deduplicated canonical keys in encounter order.
 */
export function parseAllowlistFileContent(content: string): string[] {
  const seen = new Set<string>();
  const entries: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    // Strip inline `# ...` comments preceded by whitespace while keeping URL fragments like `github:a/b#main`.
    const candidate = trimmed.replace(/\s+#.*$/, "").trim();
    const key = canonicalAllowKey(candidate);
    if (key && !seen.has(key)) {
      seen.add(key);
      entries.push(key);
    }
  }
  return entries;
}

/** Reads canonical entries from the allowlist file. Returns `[]` if the file does not exist. */
export function readAllowlistFile(filePath: string = defaultAllowlistFile()): string[] {
  try {
    return parseAllowlistFileContent(readFileSync(filePath, "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw err;
  }
}

/**
 * Loads allowlist entries from both `LURECHECK_ALLOW` and the persistent user allowlist file.
 * Always fails open if the file is missing, unreadable, or malformed.
 */
export function loadAllowlist(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const allow = parseAllowlist(env.LURECHECK_ALLOW);
  const filePath = defaultAllowlistFile(env);
  try {
    const entries = parseAllowlistFileContent(readFileSync(filePath, "utf8"));
    for (const key of entries) allow.add(key);
  } catch {
    // Fail-open: a missing, unreadable, or malformed allowlist file must never break or block a hook.
  }
  return allow;
}

/** Atomically writes canonical allowlist entries with owner-only file permissions (`0o600`). */
export function writeAllowlistFile(entries: readonly string[], filePath: string = defaultAllowlistFile()): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32" && basename(dir) === "lurecheck") {
    try {
      chmodSync(dir, 0o700);
    } catch {
      /* ignore */
    }
  }
  const unique = [...new Set(entries)].sort();
  const body = unique.length > 0 ? `${unique.join("\n")}\n` : "";
  const tmp = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600 });
    if (process.platform !== "win32") {
      try {
        chmodSync(tmp, 0o600);
      } catch {
        /* ignore */
      }
    }
    renameSync(tmp, filePath);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw err;
  }
}

import { localizedConfigSyntaxError } from "./i18n.js";
import type { Localized } from "./types.js";

/** A config file that is not valid JSON or TOML. Carries a line number only: the text may contain secrets. */
export class ConfigSyntaxError extends Error {
  readonly localized: Localized;

  constructor(readonly line: number | null) {
    const localized = localizedConfigSyntaxError(line);
    super(localized.en);
    this.name = "ConfigSyntaxError";
    this.localized = localized;
  }
}

/** Blanks comments and trailing commas, which VS Code and other editors accept in their JSON files. */
function stripJsonExtras(s: string): string {
  const out = s.split("");
  let last = -1; // index of the last character that is neither whitespace nor comment
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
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

/** Parses JSON, also with comments and trailing commas. */
export function parseJsonConfig(content: string): unknown {
  const text = content.replace(/^\ufeff/, "");
  try {
    return JSON.parse(text);
  } catch {
    try {
      return JSON.parse(stripJsonExtras(text));
    } catch (err) {
      // The engine's own message quotes the file, so only the position is taken from it.
      const at = /position (\d+)/.exec(err instanceof Error ? err.message : "")?.[1];
      throw new ConfigSyntaxError(at ? text.slice(0, Number(at)).split("\n").length : null);
    }
  }
}

type TomlTable = { [key: string]: unknown };

const TOML_ESCAPES: Record<string, string> = {
  b: "\b",
  t: "\t",
  n: "\n",
  f: "\f",
  r: "\r",
  e: "\x1b",
  '"': '"',
  "\\": "\\",
};
const TOML_MAX_DEPTH = 50;

/** Reads TOML tables, dotted keys, strings, arrays and inline tables. Numbers, dates and booleans stay raw text. */
class TomlReader {
  private i = 0;

  constructor(private readonly s: string) {}

  read(): TomlTable {
    const root: TomlTable = Object.create(null);
    let table = root;
    for (this.skipBlank(); this.i < this.s.length; this.skipBlank()) {
      if (this.take("[[")) {
        const path = this.key();
        this.expect("]]");
        const parent = this.descend(root, path.slice(0, -1));
        const name = path[path.length - 1]!;
        if (!Array.isArray(parent[name])) parent[name] = [];
        table = Object.create(null) as TomlTable;
        (parent[name] as unknown[]).push(table);
      } else if (this.take("[")) {
        const path = this.key();
        this.expect("]");
        table = this.descend(root, path);
      } else {
        this.pair(table, 0);
      }
      this.skipSpace();
      if (this.i < this.s.length && !/[\r\n#]/.test(this.s[this.i]!)) this.fail();
    }
    return root;
  }

  private fail(): never {
    throw new ConfigSyntaxError(this.s.slice(0, this.i).split("\n").length);
  }

  private take(token: string): boolean {
    if (!this.s.startsWith(token, this.i)) return false;
    this.i += token.length;
    return true;
  }

  private expect(token: string): void {
    this.skipSpace();
    if (!this.take(token)) this.fail();
  }

  private skipSpace(): void {
    while (this.s[this.i] === " " || this.s[this.i] === "\t") this.i++;
  }

  private skipBlank(): void {
    for (; this.i < this.s.length; this.i++) {
      if (this.s[this.i] === "#") {
        const end = this.s.indexOf("\n", this.i);
        this.i = end === -1 ? this.s.length : end;
      }
      if (this.i < this.s.length && !/\s/.test(this.s[this.i]!)) return;
    }
  }

  private descend(from: TomlTable, path: string[]): TomlTable {
    let t = from;
    for (const part of path) {
      let next = t[part];
      if (Array.isArray(next)) next = next[next.length - 1];
      if (next === undefined) next = t[part] = Object.create(null);
      if (next === null || typeof next !== "object") this.fail();
      t = next as TomlTable;
    }
    return t;
  }

  private key(): string[] {
    const path: string[] = [];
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

  private pair(table: TomlTable, depth: number): void {
    const path = this.key();
    this.expect("=");
    this.skipSpace();
    this.descend(table, path.slice(0, -1))[path[path.length - 1]!] = this.value(depth);
  }

  private value(depth: number): unknown {
    if (depth > TOML_MAX_DEPTH) this.fail();
    const c = this.s[this.i];
    if (c === '"' || c === "'") return this.string();
    if (this.take("[")) {
      const items: unknown[] = [];
      for (this.skipBlank(); !this.take("]"); this.skipBlank()) {
        items.push(this.value(depth + 1));
        this.skipBlank();
        if (!this.take(",") && this.s[this.i] !== "]") this.fail();
      }
      return items;
    }
    if (this.take("{")) {
      const table: TomlTable = Object.create(null);
      for (this.skipBlank(); !this.take("}"); this.skipBlank()) {
        this.pair(table, depth + 1);
        this.skipBlank();
        if (!this.take(",") && this.s[this.i] !== "}") this.fail();
      }
      return table;
    }
    const start = this.i;
    while (this.i < this.s.length && !/[,\]}\r\n#]/.test(this.s[this.i]!)) this.i++;
    const raw = this.s.slice(start, this.i).trim();
    if (!raw) this.fail();
    return raw;
  }

  private string(): string {
    const quote = this.s[this.i]!;
    const multiline = this.s.startsWith(quote.repeat(3), this.i);
    const close = multiline ? quote.repeat(3) : quote;
    this.i += close.length;
    if (multiline && !this.take("\n")) this.take("\r\n");
    let out = "";
    while (!this.s.startsWith(close, this.i)) {
      const c = this.s[this.i];
      if (c === undefined || (c === "\n" && !multiline)) this.fail();
      this.i++;
      out += c === "\\" && quote === '"' ? this.escape() : c;
    }
    this.i += close.length;
    // A multi-line string may end in one or two quotes of its own: `""""` is a quote, then the end.
    for (; multiline && this.s[this.i] === quote; this.i++) out += quote;
    return out;
  }

  private escape(): string {
    const c = this.s[this.i++] ?? this.fail();
    const known = TOML_ESCAPES[c];
    if (known !== undefined) return known;
    if (c === "u" || c === "U") {
      const start = this.i;
      this.i += c === "u" ? 4 : 8;
      const hex = this.s.slice(start, this.i);
      const code = /^[0-9a-f]+$/i.test(hex) ? parseInt(hex, 16) : Infinity;
      if (code > 0x10ffff) this.fail();
      return String.fromCodePoint(code);
    }
    // A backslash at the end of a line joins it with the next text.
    if (!/\s/.test(c)) this.fail();
    while (/\s/.test(this.s[this.i] ?? "")) this.i++;
    return "";
  }
}

/** Parses the parts of TOML that agent configs use. */
export function parseTomlConfig(content: string): unknown {
  return new TomlReader(content.replace(/^\ufeff/, "")).read();
}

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

export {
  ConfigSyntaxError,
  parseJsonConfig,
  parseTomlConfig
};

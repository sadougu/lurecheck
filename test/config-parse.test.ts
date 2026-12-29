import { describe, expect, it } from "vitest";
import { ConfigSyntaxError, parseJsonConfig, parseTomlConfig } from "../src/config-parse.js";

describe("parseJsonConfig", () => {
  it("accepts comments, trailing commas and a BOM, and leaves strings alone", () => {
    const text = '\ufeff{ // c\n "a": "http://x/*y*/,]", /* , */ "b": [1, 2, ], "c": "q\\"//", }';
    expect(parseJsonConfig(text)).toEqual({ a: "http://x/*y*/,]", b: [1, 2], c: 'q"//' });
    expect(parseJsonConfig('{"a":[]}')).toEqual({ a: [] });
  });

  it("still rejects broken JSON", () => {
    for (const bad of ["", "{", '{"a" 1}', "[1,,2]", '{"a":1}}', "/* open"])
      expect(() => parseJsonConfig(bad), bad).toThrow(ConfigSyntaxError);

    const noLine = new ConfigSyntaxError(null);
    expect(noLine.message).toBe("syntax error");
    expect(noLine.localized).toEqual({ en: "syntax error", zh: "语法错误" });

    const withLine = new ConfigSyntaxError(4);
    expect(withLine.message).toBe("syntax error at line 4");
    expect(withLine.localized).toEqual({ en: "syntax error at line 4", zh: "第 4 行语法错误" });
  });
});

describe("parseTomlConfig", () => {
  const plain = (s: string) => JSON.parse(JSON.stringify(parseTomlConfig(s)));

  it("reads tables, dotted keys, every kind of string, arrays and inline tables", () => {
    expect(
      plain(`a.b."c d" = "x\\t\\u00e9\\"" # note
n = 1_000
[t]
lit = 'C:\\dir'
multi = """
one \\
  two"""
raw = '''it's # fine'''
arr = [ "]", ["}"], { k = "v" }, ]
[t.sub]
x = true
[[list]]
i = "1"
[[list]]
i = "2"
[list.in]
y = "z"
`),
    ).toEqual({
      a: { b: { "c d": 'x\té"' } },
      n: "1_000",
      t: { lit: "C:\\dir", multi: "one two", raw: "it's # fine", arr: ["]", ["}"], { k: "v" }], sub: { x: "true" } },
      list: [{ i: "1" }, { i: "2", in: { y: "z" } }],
    });
  });

  it("rejects broken TOML with a line number and does not overflow on deep nesting", () => {
    expect(() => parseTomlConfig('a = "x"\nb = "open\n')).toThrow("line 2");
    for (const bad of ["a", "a =", "[a", "a = [1", "a = {b = 1", 'a = "x" y', "= 1", 'a = "\\q"', "a = 1\na.b = 2"]) {
      expect(() => parseTomlConfig(bad), bad).toThrow(ConfigSyntaxError);
    }
    expect(() => parseTomlConfig(`a = ${"[".repeat(100_000)}`)).toThrow(ConfigSyntaxError);
    expect(plain('__proto__ = "x"')).toBeDefined();
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
});

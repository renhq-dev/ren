import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadLanguage,
  normalizeLanguage,
  tokenize,
  type CodeToken,
  type Language,
} from "./highlight";

const textOf = (tokens: CodeToken[]) => tokens.map((token) => token.text).join("");

async function highlight(lang: string, code: string): Promise<CodeToken[]> {
  const language = normalizeLanguage(lang) as Language;
  await loadLanguage(language);
  return tokenize(language, code);
}

describe("normalizeLanguage", () => {
  it.each([
    ["ts", "typescript"],
    ["TSX", "typescript"],
    ["mjs", "javascript"],
    ["jsx", "javascript"],
    ["sh", "bash"],
    ["console", "bash"],
    ["yml", "yaml"],
    ["py", "python"],
    ["c++", "cpp"],
    ["svg", "xml"],
    ["jsonc", "json"],
    ["patch", "diff"],
    ["docker", "dockerfile"],
    ["gql", "graphql"],
    ["toml", "ini"],
    ["  Rust  ", "rust"],
    ['ts title="app.ts"', "typescript"],
    ["ts{1,3}", "typescript"],
    ["rust,ignore", "rust"],
    ["ts:src/app.ts", "typescript"],
  ])("maps %j to %s", (info, language) => {
    expect(normalizeLanguage(info)).toBe(language);
  });

  it.each(["", "   ", "text", "plaintext", "txt", "unknown", "constructor", "__proto__"])(
    "has no grammar for %j",
    (info) => {
      expect(normalizeLanguage(info)).toBeNull();
    },
  );
});

describe("tokenize", () => {
  it("returns one plain token without a language", () => {
    expect(tokenize(null, "const a = 1;")).toEqual([{ kind: null, text: "const a = 1;" }]);
  });

  it.each([
    ["ts", "const total: number = 42;", { kind: "keyword", text: "const" }],
    ["ts", "const total: number = 42;", { kind: "type", text: "number" }],
    ["py", "def f(a: int): pass", { kind: "type", text: "int" }],
    ["py", "any(flags)", { kind: "function", text: "any" }],
    ["bash", "set -eu", { kind: "function", text: "set" }],
    ["ts", "setTimeout(run)", { kind: "function", text: "setTimeout" }],
    ["c", "struct Point { int x; };", { kind: "type", text: "Point" }],
    ["tsx", "const a = <App name='x' />;", { kind: "type", text: "App" }],
    ["json", '{ "ready": true }', { kind: "function", text: '"ready"' }],
    ["json", '{ "ready": true }', { kind: "constant", text: "true" }],
    ["bash", 'echo "hi" # greet', { kind: "comment", text: "# greet" }],
    ["diff", "-old\n+new", { kind: "addition", text: "+new" }],
    ["docker", 'RUN echo "hi"', { kind: "string", text: '"hi"' }],
    ["html", "<style>a { color: red }</style>", { kind: "function", text: "color" }],
  ] satisfies [string, string, CodeToken][])("highlights %s", async (lang, code, expected) => {
    const tokens = await highlight(lang, code);
    expect(tokens).toContainEqual(expected);
    expect(textOf(tokens)).toBe(code);
  });

  it("bypasses highlighting for oversized fences and very long lines without truncating", async () => {
    await loadLanguage("typescript");
    const { default: core } = await import("highlight.js/lib/core");
    const highlightCode = vi.spyOn(core, "highlight").mockImplementation(() => {
      throw new Error("unexpected highlight");
    });
    try {
      for (const code of ["const a = 1;\n".repeat(16_000), "const data = " + "x".repeat(10_000)]) {
        expect(tokenize("typescript", code)).toEqual([{ kind: null, text: code }]);
      }
      expect(highlightCode).not.toHaveBeenCalled();
    } finally {
      highlightCode.mockRestore();
    }
  });

  it("keeps interpolations out of the string color", async () => {
    expect(await highlight("ts", "`a${b}c`")).toEqual([
      { kind: "string", text: "`a" },
      { kind: null, text: "${b}" },
      { kind: "string", text: "c`" },
    ]);
  });

  it("keeps unfinished streaming code highlighted and intact", async () => {
    await loadLanguage("typescript");
    const code = 'const label = "a < b";\n/* note */ function run() { return `x${label}`; }\n';
    for (let end = 6; end <= code.length; end++) {
      const tokens = tokenize("typescript", code.slice(0, end));
      expect(tokens[0]).toEqual({ kind: "keyword", text: "const" });
      expect(textOf(tokens)).toBe(code.slice(0, end));
    }
  });

  it.each(["ts", "js", "html", "md", "json", "bash", "diff", "css", "yaml", "docker"])(
    "keeps hostile markup as literal text in %s",
    async (lang) => {
      const code = [
        "<script>alert(1)</script>",
        "<img src=x onerror=alert(1)>",
        "& < > \" ' &lt;b&gt; &amp;",
        '"></span><svg onload=alert(1)>',
        "\r\n\u0000 ",
      ].join("\n");
      const tokens = await highlight(lang, code);
      expect(textOf(tokens)).toBe(code);
      for (const { kind } of tokens) expect(kind ?? "comment").toMatch(/^[a-z]+$/);
    },
  );
});

describe("loadLanguage", () => {
  beforeEach(async () => {
    vi.resetModules();
    const { default: core } = await import("highlight.js/lib/core");
    core.listLanguages().forEach((name) => core.unregisterLanguage(name));
    vi.doUnmock("highlight.js/lib/languages/python");
  });

  it("stays plain until the grammar arrives, then highlights synchronously", async () => {
    const fresh = await import("./highlight");
    const code = "return None";
    expect(fresh.tokenize("python", code)).toEqual([{ kind: null, text: code }]);
    await fresh.loadLanguage("python");
    expect(fresh.isLanguageLoaded("python")).toBe(true);
    expect(fresh.tokenize("python", code)[0]).toEqual({ kind: "keyword", text: "return" });
  });

  it.each([
    ["typescript", "gql`query { id }`", { kind: "keyword", text: "query" }],
    ["yaml", 'a: <%= fetch("b") %>', { kind: "string", text: '"b"' }],
  ] satisfies [Language, string, CodeToken][])(
    "brings the grammars embedded in %s along",
    async (language, code, expected) => {
      const fresh = await import("./highlight");
      await fresh.loadLanguage(language);
      expect(fresh.tokenize(language, code)).toContainEqual(expected);
    },
  );

  it("colors markdown the same whichever grammars loaded before it", async () => {
    const fresh = await import("./highlight");
    const code = "<style>\na <b> { color: red }\n</style>\n\n<script>const a = <b>1</b></script>";
    await fresh.loadLanguage("markdown");
    const alone = fresh.tokenize("markdown", code);
    await fresh.loadLanguage("xml");
    expect(fresh.tokenize("markdown", code)).toEqual(alone);
  });

  it("registers each shared grammar once across concurrent and later loads", async () => {
    const fresh = await import("./highlight");
    const { default: core } = await import("highlight.js/lib/core");
    const register = vi.spyOn(core, "registerLanguage");
    try {
      await Promise.all([fresh.loadLanguage("typescript"), fresh.loadLanguage("xml")]);
      await fresh.loadLanguage("javascript");
      const names = register.mock.calls.map(([name]) => name);
      expect(names.sort()).toEqual(["css", "graphql", "javascript", "typescript", "xml"]);
    } finally {
      register.mockRestore();
    }
  });

  it("highlights an embedded grammar synchronously", async () => {
    const fresh = await import("./highlight");
    await fresh.loadLanguage("dockerfile");
    expect(fresh.tokenize("bash", "echo")).toEqual([{ kind: "function", text: "echo" }]);
  });

  it("stays plain when a grammar fails to load and recovers on the next try", async () => {
    vi.doMock("highlight.js/lib/languages/python", () => {
      throw new Error("offline");
    });
    const fresh = await import("./highlight");
    await fresh.loadLanguage("python");
    expect(fresh.isLanguageLoaded("python")).toBe(false);
    expect(fresh.tokenize("python", "return")).toEqual([{ kind: null, text: "return" }]);
    vi.doUnmock("highlight.js/lib/languages/python");
    await fresh.loadLanguage("python");
    expect(fresh.tokenize("python", "return")).toEqual([{ kind: "keyword", text: "return" }]);
  });

  it("loads every supported grammar", async () => {
    const fresh = await import("./highlight");
    const names =
      "bash c cpp css diff dockerfile go graphql ini java javascript json markdown python ruby rust scss sql swift typescript xml yaml";
    for (const name of names.split(" ")) {
      const language = normalizeLanguage(name) as Language;
      await fresh.loadLanguage(language);
      expect(fresh.isLanguageLoaded(language), name).toBe(true);
    }
  });
});

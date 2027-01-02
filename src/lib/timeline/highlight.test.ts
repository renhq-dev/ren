import { beforeEach, describe, expect, it, vi } from "vitest";
import { splitCodeTokenLines } from "./codeLines";
import {
  loadLanguage,
  normalizeLanguage,
  tokenize,
  type CodeToken,
  type Language,
} from "./highlight";
import {
  decodeSpansToCodeLines,
  decodeSpansToPreviewLines,
  parseHighlightWorkerResponse,
  type HighlightWorkerResponse,
} from "./highlightSpans";
import { createHighlightWorkerClient, type HighlightWorkerPort } from "./highlightWorkerClient";
import { createHighlightWorkerHandler } from "./highlightWorkerRuntime";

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

function coalesceTokens(tokens: readonly CodeToken[]): CodeToken[] {
  const merged: CodeToken[] = [];
  for (const token of tokens) {
    if (!token.text) continue;
    const last = merged.at(-1);
    if (last?.kind === token.kind) last.text += token.text;
    else merged.push({ kind: token.kind, text: token.text });
  }
  return merged;
}

function stripLineNewlines(codeLines: readonly CodeToken[][]): CodeToken[][] {
  if (codeLines.length === 0) return [[]];
  return codeLines.map((line) => {
    const out: CodeToken[] = [];
    for (const token of line) {
      const text = token.text.endsWith("\n") ? token.text.slice(0, -1) : token.text;
      if (text) out.push({ kind: token.kind, text });
    }
    return out;
  });
}

describe("highlight worker spans and parity", () => {
  it("produces byte-for-byte identical tokens, code lines, and preview lines across languages and embedded grammars", async () => {
    const samples: readonly [Language, string][] = [
      [
        "typescript",
        [
          "/* block",
          " * comment */",
          "const count: number = 42;",
          "type AnyVal = unknown | never | void;",
          "const query = gql`query User($id: ID!) { user(id: $id) { name } }`;",
          "const el = <div className='x'>{`hello ${count}`}</div>;",
          "const cssText = css`.btn { color: #fff; }`;",
          "",
        ].join("\n"),
      ],
      [
        "xml",
        '<style>.a { color: red; }</style>\n<script>const x = 1 + 2;</script>\n<div data-id="1">&amp;</div>',
      ],
      ["css", "@media (min-width: 768px) {\n  .card:hover > #title { color: #0e1116; }\n}\n"],
      ["rust", "pub fn fib(n: usize) -> usize {\n  match n { 0 | 1 => n, _ => fib(n - 1) }\n}"],
      [
        "python",
        '"""multi\nline\ndoc"""\ndef run(items: list[int], flag: bool) -> dict[str, str]:\n    return {"ok": str(any(items))}\n',
      ],
      [
        "diff",
        "--- a/app.ts\n+++ b/app.ts\n@@ -1,3 +1,3 @@\n const keep = 1;\n-const oldVal = 2;\n+const newVal = 3;\n",
      ],
      [
        "markdown",
        "# Title\n\n- item `code`\n\n<style>a { color: blue }</style>\n<script>const n = 1;</script>\n",
      ],
      ["typescript", ""],
      ["typescript", "\n"],
      ["typescript", "a\n\nb"],
    ];

    const responses: { response: HighlightWorkerResponse; transfer: Transferable[] }[] = [];
    const handleMessage = createHighlightWorkerHandler((response, transfer) => {
      responses.push({ response, transfer });
    });

    let id = 0;
    for (const [language, code] of samples) {
      await loadLanguage(language);
      const syncTokens = tokenize(language, code);
      responses.length = 0;
      await handleMessage({ id: ++id, language, code });
      expect(responses).toHaveLength(1);
      const posted = responses[0]!;
      expect(posted.response.kind).toBe("spans");
      if (posted.response.kind !== "spans") continue;
      expect(posted.transfer).toEqual([posted.response.buffer]);
      const parsed = parseHighlightWorkerResponse(posted.response);
      expect(parsed).toEqual(posted.response);
      const spans = new Uint32Array(posted.response.buffer, 0, posted.response.length);
      const workerCodeLines = decodeSpansToCodeLines(code, spans);
      const workerPreviewLines = decodeSpansToPreviewLines(code, spans);
      const expectedCodeLines = splitCodeTokenLines(syncTokens);
      expect(workerCodeLines).toEqual(expectedCodeLines);
      expect(workerPreviewLines).toEqual(stripLineNewlines(expectedCodeLines));
      expect(coalesceTokens(workerCodeLines!.flat())).toEqual(code.length > 0 ? syncTokens : []);
    }
  });

  it("bypasses highlighting in the worker when exceeding budget limits", async () => {
    const posted: HighlightWorkerResponse[] = [];
    const handleMessage = createHighlightWorkerHandler((response) => {
      posted.push(response);
    });
    const oversized = "const a = 1;\n".repeat(16_000);
    const longLine = "const x = " + "a".repeat(5_000);
    await handleMessage({ id: 1, language: "typescript", code: oversized });
    await handleMessage({ id: 2, language: "typescript", code: longLine });
    expect(posted).toEqual([
      { kind: "plain", id: 1 },
      { kind: "plain", id: 2 },
    ]);
  });

  it("rejects malformed spans safely", () => {
    expect(decodeSpansToCodeLines("abc", new Uint32Array([10]))).toBeNull();
    expect(decodeSpansToCodeLines("abc", new Uint32Array([2]))).toBeNull();
    expect(decodeSpansToCodeLines("abc", new Uint32Array([((15 << 28) | 3) >>> 0]))).toBeNull();
    expect(decodeSpansToPreviewLines("", new Uint32Array([1]))).toBeNull();
    expect(
      parseHighlightWorkerResponse({ kind: "spans", id: 1, buffer: new ArrayBuffer(4), length: 2 }),
    ).toBeNull();
    expect(parseHighlightWorkerResponse({ kind: "unknown", id: 1 })).toBeNull();
  });
});

function createFakeWorkerPort() {
  const sent: { id: number; language: Language; code: string }[] = [];
  const messageListeners: ((event: MessageEvent<unknown>) => void)[] = [];
  const errorListeners: (() => void)[] = [];
  let terminated = false;
  const port: HighlightWorkerPort = {
    postMessage(message) {
      sent.push(message);
    },
    addEventListener(type: "message" | "error" | "messageerror", listener: unknown) {
      if (type === "message") {
        messageListeners.push(listener as (event: MessageEvent<unknown>) => void);
      } else {
        errorListeners.push(listener as () => void);
      }
    },
    terminate() {
      terminated = true;
    },
  };
  return {
    port,
    sent,
    isTerminated: () => terminated,
    emitMessage(data: unknown) {
      const event = { data } as MessageEvent<unknown>;
      for (const listener of messageListeners) listener(event);
    },
    emitError() {
      for (const listener of errorListeners) listener();
    },
  };
}

describe("highlight worker client scheduling", () => {
  it("instantiates the worker lazily, coalesces latest-wins per slot, and discards stale responses", () => {
    const fake = createFakeWorkerPort();
    const createWorker = vi.fn(() => fake.port);
    const client = createHighlightWorkerClient(createWorker, () => true);

    expect(createWorker).not.toHaveBeenCalled();

    const received: (CodeToken[][] | null)[] = [];
    const fallback = vi.fn();

    expect(
      client.schedule(1, "typescript", "const a = 1;", "code", {
        onLines: (lines) => received.push(lines),
        onFallback: fallback,
      }),
    ).toBe(true);
    expect(createWorker).toHaveBeenCalledTimes(1);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.code).toBe("const a = 1;");

    client.schedule(1, "typescript", "const a = 1;\nconst b = 2;", "code", {
      onLines: (lines) => received.push(lines),
      onFallback: fallback,
    });
    client.schedule(1, "typescript", "const a = 1;\nconst b = 2;\nconst c = 3;", "code", {
      onLines: (lines) => received.push(lines),
      onFallback: fallback,
    });
    expect(fake.sent).toHaveLength(1);

    const staleBuf = new Uint32Array([12]).buffer;
    fake.emitMessage({ kind: "spans", id: fake.sent[0]!.id, buffer: staleBuf, length: 1 });
    expect(received).toEqual([]);
    expect(fake.sent).toHaveLength(2);
    expect(fake.sent[1]?.code).toBe("const a = 1;\nconst b = 2;\nconst c = 3;");

    const latestCode = fake.sent[1]!.code;
    const latestBuf = new Uint32Array([((2 << 28) | 5) >>> 0, latestCode.length - 5]).buffer;
    fake.emitMessage({ kind: "spans", id: fake.sent[1]!.id, buffer: latestBuf, length: 2 });
    expect(received).toHaveLength(1);
    expect(received[0]?.[0]?.[0]).toEqual({ kind: "keyword", text: "const" });
    expect(fallback).not.toHaveBeenCalled();
  });

  it("cancels in-flight jobs without blocking other slots and falls back cleanly on worker failure", () => {
    const fake = createFakeWorkerPort();
    const client = createHighlightWorkerClient(
      () => fake.port,
      () => true,
    );

    const slot1Lines = vi.fn();
    const slot2Lines = vi.fn();
    const slot1Fallback = vi.fn();
    const slot2Fallback = vi.fn();

    client.schedule(1, "typescript", "const a = 1;", "preview", {
      onLines: slot1Lines,
      onFallback: slot1Fallback,
    });
    client.schedule(2, "typescript", "const b = 2;", "preview", {
      onLines: slot2Lines,
      onFallback: slot2Fallback,
    });
    client.cancel(1);

    fake.emitMessage({
      kind: "spans",
      id: fake.sent[0]!.id,
      buffer: new Uint32Array([12]).buffer,
      length: 1,
    });
    expect(slot1Lines).not.toHaveBeenCalled();
    expect(fake.sent).toHaveLength(2);
    expect(fake.sent[1]?.code).toBe("const b = 2;");

    fake.emitError();
    expect(fake.isTerminated()).toBe(true);
    expect(slot1Fallback).not.toHaveBeenCalled();
    expect(slot2Fallback).toHaveBeenCalledTimes(1);
    expect(
      client.schedule(3, "typescript", "const c = 3;", "preview", {
        onLines: vi.fn(),
        onFallback: vi.fn(),
      }),
    ).toBe(false);
  });

  it("keeps the worker alive on per-request plain/error responses, falls back on worker error responses, and falls back when worker construction throws", () => {
    const throwingClient = createHighlightWorkerClient(
      () => {
        throw new Error("blocked by CSP");
      },
      () => true,
    );
    expect(
      throwingClient.schedule(1, "typescript", "const a = 1;", "code", {
        onLines: vi.fn(),
        onFallback: vi.fn(),
      }),
    ).toBe(false);

    const fake = createFakeWorkerPort();
    const client = createHighlightWorkerClient(
      () => fake.port,
      () => true,
    );
    const firstLines = vi.fn();
    const firstFallback = vi.fn();
    const plainLines = vi.fn();
    const plainFallback = vi.fn();
    const secondLines = vi.fn();
    client.schedule(1, "typescript", "const a = 1;", "code", {
      onLines: firstLines,
      onFallback: firstFallback,
    });
    fake.emitMessage({ kind: "error", id: fake.sent[0]!.id });
    expect(firstLines).not.toHaveBeenCalled();
    expect(firstFallback).toHaveBeenCalledTimes(1);
    expect(client.isAvailable()).toBe(true);

    client.schedule(2, "typescript", "const p = 1;", "code", {
      onLines: plainLines,
      onFallback: plainFallback,
    });
    fake.emitMessage({ kind: "plain", id: fake.sent[1]!.id });
    expect(plainLines).toHaveBeenCalledWith(null);
    expect(plainFallback).not.toHaveBeenCalled();
    expect(client.isAvailable()).toBe(true);

    expect(
      client.schedule(3, "typescript", "const b = 2;", "code", {
        onLines: secondLines,
        onFallback: vi.fn(),
      }),
    ).toBe(true);
    fake.emitMessage({
      kind: "spans",
      id: fake.sent[2]!.id,
      buffer: new Uint32Array([12]).buffer,
      length: 1,
    });
    expect(secondLines).toHaveBeenCalledWith([[{ kind: null, text: "const b = 2;" }]]);
  });

  it("posts error (not plain) from the worker handler when grammar loading fails, and recovers on retry", async () => {
    vi.resetModules();
    vi.doMock("highlight.js/lib/languages/python", () => {
      throw new Error("worker chunk offline");
    });
    try {
      const { createHighlightWorkerHandler: freshHandler } =
        await import("./highlightWorkerRuntime");
      const posted: HighlightWorkerResponse[] = [];
      const handle = freshHandler((response) => posted.push(response));
      await handle({ id: 1, language: "python", code: "return None" });
      expect(posted).toEqual([{ kind: "error", id: 1 }]);

      vi.doUnmock("highlight.js/lib/languages/python");
      posted.length = 0;
      await handle({ id: 2, language: "python", code: "return None" });
      expect(posted).toHaveLength(1);
      expect(posted[0]?.kind).toBe("spans");
    } finally {
      vi.doUnmock("highlight.js/lib/languages/python");
      vi.resetModules();
    }
  });
});

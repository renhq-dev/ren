import { marked, type Tokens } from "marked";
import { describe, expect, it } from "vitest";
import { CODE_TAB, parseMessageSegments, reconcileSegments } from "./segments";

describe("parseMessageSegments", () => {
  it("extracts standalone visual links, images, and fenced code blocks without colliding", () => {
    const input = [
      "Intro paragraph.",
      "",
      '[My Chart](file:///Users/dev/.local/state/ren/visuals/chart.html "visual")',
      "",
      "![Preview](/Users/dev/shot.png)",
      "",
      "```ts",
      '[Ignore](file:///Users/dev/.local/state/ren/visuals/example.html "visual")',
      "```",
      "",
      "Outro.",
    ].join("\n");

    const segments = parseMessageSegments(input);
    expect(segments.map((s) => s.kind)).toEqual([
      "markdown",
      "visual",
      "image",
      "code",
      "markdown",
    ]);
    if (segments[1].kind === "visual") {
      expect(segments[1].title).toBe("My Chart");
      expect(segments[1].path).toBe("/Users/dev/.local/state/ren/visuals/chart.html");
    }
    if (segments[2].kind === "image") {
      expect(segments[2].alt).toBe("Preview");
      expect(segments[2].src).toBe("/Users/dev/shot.png");
    }
    if (segments[3].kind === "code") {
      expect(segments[3].lang).toBe("ts");
      expect(segments[3].code).toContain("[Ignore](");
    }
  });

  it("decodes a visual file URL once, so a state directory with spaces resolves to its real path", () => {
    const [spaced] = parseMessageSegments(
      '[Chart](file:///Users/dev/Ren%20State/visuals/chart%20one.html "visual")',
    );
    expect(spaced).toMatchObject({
      kind: "visual",
      path: "/Users/dev/Ren State/visuals/chart one.html",
    });
    const [malformed] = parseMessageSegments(
      '[Chart](file:///Users/dev/visuals/100%25-%zz.html "visual")',
    );
    expect(malformed).toMatchObject({ kind: "visual", path: "/Users/dev/visuals/100%25-%zz.html" });
  });

  it("handles spaces before info strings, indented fences, and unclosed streaming fences safely", () => {
    const streaming = [
      "Example:",
      "```markdown",
      '[Demo](file:///Users/dev/.local/state/ren/visuals/demo.html "visual")',
    ].join("\n");
    expect(parseMessageSegments(streaming).map((s) => s.kind)).toEqual(["markdown", "code"]);

    const spacedTilde = [
      "~~~ js",
      '[Demo](file:///Users/dev/.local/state/ren/visuals/demo.html "visual")',
      "~~~",
      "After",
    ].join("\n");
    const parsedTilde = parseMessageSegments(spacedTilde);
    expect(parsedTilde.map((s) => s.kind)).toEqual(["code", "markdown"]);
    if (parsedTilde[0].kind === "code") {
      expect(parsedTilde[0].lang).toBe("js");
    }
    if (parsedTilde[1].kind === "markdown") {
      expect(parsedTilde[1].text).toBe("After");
    }

    const indented = ["  ```ts", "const x = 1;", "  ```", "Done"].join("\n");
    expect(parseMessageSegments(indented).map((s) => s.kind)).toEqual(["code", "markdown"]);
  });

  it("removes a top-level fence's own indentation from its code", () => {
    const [code] = parseMessageSegments("  ```make\n  build:\n  \tgo build\n\n  ```");
    expect(code).toMatchObject({ kind: "code", lang: "make", code: "build:\n\tgo build\n" });
  });

  it.each([
    ["a numbered step", "1. Run:\n   ```sh\n   ls\n   ```\n2. Next"],
    ["a two-digit step", "10. Run:\n    ```sh\n    ls\n    ```\n11. Next"],
    ["a bullet", "- Run:\n  ```sh\n  ls\n  ```\n- Next"],
    ["a nested item", "1. One\n   - Run:\n     ```sh\n     ls\n     ```\n2. Next"],
    [
      "a wrapped nested item",
      "1. One\n   - Two\n   wrapped\n     ```py\n     a\n     ```\n2. Next",
    ],
    ["a step whose marker is alone", "1.\n   ```sh\n   ls\n   ```\n2. Next"],
    ["a step with a tab before the closing line", "1. Run:\n   ```sh\n   ls\n   \t```\n2. Next"],
    ["a tab-indented step", "1. Run:\n\t```sh\n\tls\n\t```\n2. Next"],
    ["the marker line", "1. ```sh\n   ls\n   ```\n2. Next"],
    ["a later paragraph of a step", "1. Run:\n\n   ```sh\n   ![x](/a.png)\n   ```\n\n2. Next"],
  ])("keeps a fence inside %s in one Markdown segment, whole or streaming", (_, text) => {
    expect(parseMessageSegments(text)).toMatchObject([{ kind: "markdown", key: "md:0" }]);
    for (let end = 1; end <= text.length; end++) {
      const shown = parseMessageSegments(text.slice(0, end), []);
      expect(shown.map((segment) => segment.kind)).toEqual(["markdown"]);
    }
  });

  const stepCode = (text: string, streaming = false) => {
    const segments = parseMessageSegments(text, streaming ? [] : undefined);
    const items: { code: string | null; text: string }[] = [];
    void marked.walkTokens(
      marked.lexer(
        segments.map((segment) => (segment.kind === "markdown" ? segment.text : "")).join(""),
      ),
      (token) => {
        if (token.type !== "list_item") return;
        const item = token as Tokens.ListItem;
        const code = item.tokens.find((child): child is Tokens.Code => child.type === "code");
        items.push({
          code: code?.text.replaceAll(CODE_TAB, "\t") ?? null,
          text: item.text.split("\n")[0],
        });
      },
    );
    return { kinds: segments.map((segment) => segment.kind), items };
  };

  it.each([
    ["its closing line", "10. Run:\n    ```sh\n    ls\n```\n11. Next", "ls"],
    ["the closing line of a fence on the marker line", "1. ```sh\n   ls\n```\n2. Next", "ls"],
    ["code on a marker-line fence", "1. ```sh\nls\n   ```\n2. Next", "ls"],
    [
      "nested configuration",
      "1. Save:\n   ```yaml\nserver:\n  port: 80\n   ```\n2. Next",
      "server:\n  port: 80",
    ],
    [
      "a recipe with tabs",
      "1. Save:\n   ```make\nbuild:\n\tgo build\n   ```\n2. Next",
      "build:\n\tgo build",
    ],
    [
      "an example that holds a shorter fence",
      "1. Show:\n   ````md\n```sh\nls\n```\n   ````\n2. Next",
      "```sh\nls\n```",
    ],
    ["a diff", "- Edit:\n  ```diff\n- old\n+ new\n  ```\n- Next", "- old\n+ new"],
  ])("keeps a fence in its step when %s sits left of the step", (_, text, code) => {
    const { kinds, items } = stepCode(text);
    expect(kinds).toEqual(["markdown"]);
    expect(items.map((item) => item.code)).toEqual([code, null]);
    expect(items[1].text).toBe("Next");
  });

  it("keeps the tabs of code written at the step's own indentation", () => {
    expect(stepCode("1. Save:\n   ```make\n   build:\n   \tgo build\n   ```").items[0].code).toBe(
      "build:\n\tgo build",
    );
    expect(
      stepCode("1. Run:\n   \t```sh\n    ls\n   ```\n2. Next").items.map((item) => item.code),
    ).toEqual(["ls", null]);
  });

  it("keeps code that looks like a closing fence or the next step inside the block", () => {
    const codes = (text: string) => stepCode(text).items.map((item) => item.code);
    expect(codes("1. Run:\n    ```md\n    text\n       ```\n    more\n    ```\n2. Next")).toEqual([
      "text\n   ```\nmore",
      null,
    ]);
    expect(codes("1.\tShow:\n    ```md\n    1. Foo\n    2. Bar\n    ```\n2. Next")).toEqual([
      "1. Foo\n2. Bar",
      null,
    ]);
    expect(codes("10. Run:\n    ```py\n\tdef f():\n\t\treturn 42\n    ```\n11. Next")).toEqual([
      "def f():\n\treturn 42",
      null,
    ]);
  });

  it("ends an unclosed fence at the next step, even while that step's number is half typed", () => {
    const text = "10. Run:\n    ```sh\n    ls\n11. Next";
    expect(
      stepCode("1. Run:\n   ```sh\n   ls\n2. Next\n   ```sh\n   pwd\n   ```\n3. Last").items.map(
        (item) => item.code,
      ),
    ).toEqual(["ls", "pwd", null]);
    expect(stepCode("- Run:\n  ```sh\n  ls\n- Next\n\nEnd").items.map((item) => item.code)).toEqual(
      ["ls", null],
    );
    for (let end = text.indexOf("11."); end <= text.length; end++) {
      const { kinds, items } = stepCode(text.slice(0, end), true);
      expect(kinds).toEqual(["markdown"]);
      expect(items[0].code).toBe("ls");
    }
  });

  it("gives a fence its own segment once the list has ended", () => {
    const kinds = (text: string) => parseMessageSegments(text).map((segment) => segment.kind);
    expect(kinds("1. Run:\n```sh\nls\n```\n2. Next")).toEqual(["markdown", "code", "markdown"]);
    expect(kinds("Example:\n2. Run:\n   ```sh\n   ls\n   ```\n3. Done")).toEqual([
      "markdown",
      "code",
      "markdown",
    ]);
    expect(kinds("- One\n\nThen:\n\n  ```sh\n  ls\n  ```")).toEqual(["markdown", "code"]);
    expect(kinds("- One\n\n![x](/a.png)\n\n  ```sh\n  ls\n  ```")).toEqual([
      "markdown",
      "image",
      "code",
    ]);
  });

  it("ignores inline visual link examples inside prose", () => {
    const input = 'Use `[Title](file:///tmp/a.html "visual")` on its own line.';
    const segments = parseMessageSegments(input);
    expect(segments).toHaveLength(1);
    expect(segments[0].kind).toBe("markdown");
  });

  it("preserves visual and image segment references while trailing text streams in", () => {
    const first = parseMessageSegments(
      'Intro.\n\n[Chart](file:///Users/dev/.local/state/ren/visuals/a.html "visual")\n\n![Shot](/Users/h/a.png)\n\nNext',
    );
    const second = reconcileSegments(
      first,
      parseMessageSegments(
        'Intro.\n\n[Chart](file:///Users/dev/.local/state/ren/visuals/a.html "visual")\n\n![Shot](/Users/h/a.png)\n\nNext paragraph streaming...',
      ),
    );
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
    expect(second[2]).toBe(first[2]);
    expect(second[3]).not.toBe(first[3]);
  });

  it("shows triple-backtick inline code only as prose while it streams", () => {
    const full = "Intro\n```js``` then words";
    const shown = Array.from({ length: full.length }, (_, i) =>
      parseMessageSegments(full.slice(0, i + 1), []),
    );
    expect(shown.flat().every((seg) => seg.kind === "markdown" && seg.key === "md:0")).toBe(true);
    expect(shown.at(-1)).toEqual([{ kind: "markdown", key: "md:0", text: full }]);
  });

  it("opens a code block once its fence line ends or the stream stops", () => {
    const open = { kind: "code", key: "code:1", lang: "js", code: "" };
    expect(parseMessageSegments("Intro\n```js", []).map((s) => s.kind)).toEqual(["markdown"]);
    expect(parseMessageSegments("Intro\n```js\n", [])[1]).toEqual(open);
    expect(parseMessageSegments("Intro\n```js")[1]).toEqual(open);
  });

  it("never shows a streaming image on its own before a caption on the same line joins it", () => {
    const image = "Look\n\n![Shot](/a.png)";
    expect(parseMessageSegments(image, []).map((s) => s.kind)).toEqual(["markdown"]);
    expect(parseMessageSegments(`${image} with a caption`, [])).toEqual([
      { kind: "markdown", key: "md:0", text: `${image} with a caption` },
    ]);
    expect(parseMessageSegments(`${image}\n`, [])[1].kind).toBe("image");
    expect(parseMessageSegments(image)[1].kind).toBe("image");
  });

  it.each(["![Shot](/a.png)", "```js"])(
    "keeps showing %s when a message that already ended with it resumes",
    (lastLine) => {
      const shown = parseMessageSegments(`Look\n\n${lastLine}`);
      const resumed = reconcileSegments(shown, parseMessageSegments(`Look\n\n${lastLine} `, shown));
      expect(resumed).toBe(shown);
      const finished = reconcileSegments(
        resumed,
        parseMessageSegments(`Look\n\n${lastLine} \n`, resumed),
      );
      expect(finished[1]).toBe(shown[1]);
    },
  );

  it("keeps an image's key and passes on its new alt text when only the alt text changes", () => {
    const first = parseMessageSegments("![](/a.png)\n\nText");
    const second = reconcileSegments(first, parseMessageSegments("![Caption](/a.png)\n\nText"));
    expect(second[0]).toEqual({ ...first[0], alt: "Caption" });
    expect(second[1]).toBe(first[1]);
  });
});

describe("video segments", () => {
  it("parses standalone local, file:// and remote video lines before images", () => {
    const segments = parseMessageSegments(
      [
        "Intro.",
        "![Demo run](/Users/me/demo.mp4)",
        "![](file:///tmp/clip.webm)",
        "[Walkthrough](file:///Users/me/walk.mov)",
        "https://cdn.example.com/a.m4v",
        "![Shot](/Users/me/shot.png)",
        "Inline [clip](file:///tmp/clip.mp4) stays markdown.",
      ].join("\n"),
    );
    expect(segments.map((s) => s.kind)).toEqual([
      "markdown",
      "video",
      "video",
      "video",
      "video",
      "image",
      "markdown",
    ]);
    expect(segments[1]).toEqual({
      kind: "video",
      key: "video:1:/Users/me/demo.mp4",
      caption: "Demo run",
      src: "/local-video?path=%2FUsers%2Fme%2Fdemo.mp4",
    });
    expect(segments[2]).toMatchObject({ caption: "", src: "/local-video?path=%2Ftmp%2Fclip.webm" });
    expect(segments[3]).toMatchObject({ caption: "Walkthrough" });
    expect(segments[4]).toMatchObject({ caption: "", src: "https://cdn.example.com/a.m4v" });
  });

  it("keeps a video segment's identity while the message keeps streaming", () => {
    const first = parseMessageSegments("Look:\n![Demo](/tmp/demo.mp4)\nMore");
    const next = reconcileSegments(
      first,
      parseMessageSegments("Look:\n![Demo](/tmp/demo.mp4)\nMore text arrives"),
    );
    expect(next[1]).toBe(first[1]);
    expect(next[2]).not.toBe(first[2]);
  });

  it("holds back a trailing video line until it is shown", () => {
    const streaming = parseMessageSegments("Look:\n![Demo](/tmp/demo.mp4)", []);
    expect(streaming.map((s) => s.kind)).toEqual(["markdown"]);
  });
});

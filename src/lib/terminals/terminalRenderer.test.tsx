import { afterEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import { createTerminalShadow, watchQueryReplies } from "./terminalRenderer";
import { must } from "../../test/assert";

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("createTerminalShadow", () => {
  it("mounts an open shadow root with a full-size mount div and shares one adopted stylesheet", () => {
    const replaceSync = vi.fn();
    class FakeStyleSheet {
      replaceSync(css: string) {
        replaceSync(css);
      }
    }
    vi.stubGlobal("CSSStyleSheet", FakeStyleSheet);

    const hostA = document.createElement("div");
    const hostB = document.createElement("div");
    document.body.append(hostA, hostB);

    const rootA = hostA.attachShadow({ mode: "open" });
    const rootB = hostB.attachShadow({ mode: "open" });
    Object.defineProperty(rootA, "adoptedStyleSheets", {
      value: [],
      writable: true,
      configurable: true,
    });
    Object.defineProperty(rootB, "adoptedStyleSheets", {
      value: [],
      writable: true,
      configurable: true,
    });

    const a = createTerminalShadow(hostA, ".xterm { color: red; }");
    const b = createTerminalShadow(hostB, ".xterm { color: red; }");

    expect(a.root).toBe(rootA);
    expect(b.root).toBe(rootB);
    expect(a.mount.parentNode).toBe(rootA);
    expect(b.mount.parentNode).toBe(rootB);
    expect(replaceSync).toHaveBeenCalledTimes(1);
    expect(must(replaceSync.mock.calls[0])[0]).toContain(".xterm { color: red; }");
    expect(rootA.adoptedStyleSheets).toHaveLength(1);
    expect(rootB.adoptedStyleSheets[0]).toBe(rootA.adoptedStyleSheets[0]);
  });
});

describe("watchQueryReplies", () => {
  it("tells the emulator's answers from typed input and leaves color scheme reporting to the host", async () => {
    const term = new Terminal({ allowProposedApi: true });
    const isQueryReply = watchQueryReplies(term);
    const sent: Array<[data: string, isReply: boolean]> = [];
    term.onData((data) => sent.push([data, isQueryReply()]));
    const write = (data: string) => new Promise<void>((resolve) => term.write(data, resolve));

    await write("\x1b[c\x1b[6n\x1b[?2031$p\x1b[?2004$p");
    term.input("a");

    expect(sent).toEqual([
      ["\x1b[?1;2c", true],
      ["\x1b[1;1R", true],
      ["\x1b[?2004;2$y", true],
      ["a", false],
    ]);
    term.dispose();
  });
});

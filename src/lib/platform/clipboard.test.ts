import { afterEach, describe, expect, it, vi } from "vitest";
import { copyPendingText, copyText, readBrowserClipboard, readClipboardText } from "./clipboard";
import { must } from "../../test/assert";

const CLIPBOARD = ["clipboard_read", "clipboard_write"];

function nativeShell(
  invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>,
  commands: string[] | null = CLIPBOARD,
) {
  const spy = vi.fn(invoke);
  const shell = { platform: "macos", home: "tauri://localhost", ...(commands ? { commands } : {}) };
  vi.stubGlobal("window", { __REN_SHELL__: shell, __TAURI_INTERNALS__: { invoke: spy } });
  return spy;
}

function fakeDocument(execCommand: () => boolean) {
  const attached = new Set<object>();
  const prev = { focus: vi.fn() };
  const doc = {
    activeElement: prev as unknown,
    body: {
      appendChild: (el: object) => {
        attached.add(el);
        doc.activeElement = el;
      },
    },
    createElement: () => {
      const ta = {
        value: "",
        style: {},
        setAttribute: () => {},
        select: () => {},
        setSelectionRange: () => {},
        remove: () => {
          attached.delete(ta);
        },
      };
      return ta;
    },
    execCommand: vi.fn(execCommand),
  };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", {});
  return { doc, prev, attached };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("copyText", () => {
  it("uses the async clipboard when it is available", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await copyText("hi")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("hi");
  });

  it("falls back to a hidden textarea, then removes it and gives focus back", async () => {
    const { doc, prev, attached } = fakeDocument(() => true);
    expect(await copyText("hi")).toBe(true);
    expect(doc.execCommand).toHaveBeenCalledWith("copy");
    expect(attached.size).toBe(0);
    expect(prev.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("cleans up and gives focus back when the copy command throws", async () => {
    const { prev, attached } = fakeDocument(() => {
      throw new Error("denied");
    });
    expect(await copyText("hi")).toBe(false);
    expect(attached.size).toBe(0);
    expect(prev.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("falls back when the async clipboard refuses", async () => {
    const { doc, attached } = fakeDocument(() => false);
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn(async () => Promise.reject(new Error("blocked"))) },
    });
    expect(await copyText("hi")).toBe(false);
    expect(doc.execCommand).toHaveBeenCalledWith("copy");
    expect(attached.size).toBe(0);
  });
});

describe("copyText in a native shell", () => {
  it("writes through the native clipboard without asking the browser", async () => {
    const invoke = nativeShell(async () => null);
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await copyText("hi")).toBe(true);
    expect(invoke).toHaveBeenCalledWith("clipboard_write", { text: "hi" });
    expect(writeText).not.toHaveBeenCalled();
  });

  it("goes straight to the browser on a shell that doesn't offer the command", async () => {
    const invoke = nativeShell(async () => null, null);
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await copyText("one")).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith("one");
  });

  it("falls back to the browser when the native write fails", async () => {
    nativeShell(async () => Promise.reject(new Error("Clipboard unavailable")));
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await copyText("hi")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("hi");
  });

  it("never calls into a native bridge on the web", async () => {
    const invoke = vi.fn(async () => null);
    vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await copyText("hi")).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("copyPendingText", () => {
  class FakeClipboardItem {
    readonly items: Record<string, Promise<Blob>>;
    constructor(items: Record<string, Promise<Blob>>) {
      this.items = items;
    }
  }

  it("hands the browser a pending item inside the press, so Safari keeps the gesture while the text loads", async () => {
    let resolve!: (text: string) => void;
    const text = new Promise<string>((done) => (resolve = done));
    const written: FakeClipboardItem[] = [];
    const write = vi.fn(async (items: FakeClipboardItem[]) => {
      written.push(...items);
      await must(items[0]).items["text/plain"];
    });
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    vi.stubGlobal("navigator", { clipboard: { write, writeText: vi.fn() } });
    const copied = copyPendingText(text);
    expect(write).toHaveBeenCalledTimes(1);
    resolve("Codex");
    expect(await copied).toBe(true);
    expect(await must(await must(written[0]).items["text/plain"]).text()).toBe("Codex");
  });

  it("falls back to plain text when the browser refuses the pending item", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    vi.stubGlobal("navigator", {
      clipboard: { write: vi.fn(async () => Promise.reject(new Error("no"))), writeText },
    });
    expect(await copyPendingText(Promise.resolve("Codex"))).toBe(true);
    expect(writeText).toHaveBeenCalledWith("Codex");
  });

  it("waits for the text in a native shell and writes it natively", async () => {
    const invoke = nativeShell(async () => null);
    const write = vi.fn();
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    vi.stubGlobal("navigator", { clipboard: { write } });
    expect(await copyPendingText(Promise.resolve("Codex"))).toBe(true);
    expect(write).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("clipboard_write", { text: "Codex" });
  });

  it("rejects with the loading error, so the caller can tell a failed load from a refused copy", async () => {
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    vi.stubGlobal("navigator", {
      clipboard: {
        write: vi.fn(async (items: FakeClipboardItem[]) => must(items[0]).items["text/plain"]),
      },
    });
    await expect(copyPendingText(Promise.reject(new Error("offline")))).rejects.toThrow("offline");
  });
});

describe("readClipboardText", () => {
  it("reads the native clipboard first, even when it is empty", async () => {
    const invoke = nativeShell(async () => "");
    const readText = vi.fn(async () => "browser");
    vi.stubGlobal("navigator", { clipboard: { readText } });
    await expect(readClipboardText()).resolves.toBe("");
    expect(invoke).toHaveBeenCalledWith("clipboard_read", {});
    expect(readText).not.toHaveBeenCalled();
  });

  it("falls back to the browser on the web, on shells without the command, and on a failed read", async () => {
    vi.stubGlobal("navigator", { clipboard: { readText: async () => "ls -la" } });
    await expect(readClipboardText()).resolves.toBe("ls -la");
    const old = nativeShell(async () => "native", ["clipboard_write"]);
    await expect(readClipboardText()).resolves.toBe("ls -la");
    expect(old).not.toHaveBeenCalled();
    nativeShell(async () => Promise.reject(new Error("Clipboard unavailable")));
    await expect(readClipboardText()).resolves.toBe("ls -la");
  });
});

describe("readBrowserClipboard", () => {
  it("opens an empty field without throwing when reading is missing, refused, or throws", async () => {
    await expect(readBrowserClipboard(undefined)).resolves.toBeNull();
    await expect(readBrowserClipboard({})).resolves.toBeNull();
    await expect(
      readBrowserClipboard({ readText: () => Promise.reject(new Error("NotAllowedError")) }),
    ).resolves.toBeNull();
    await expect(
      readBrowserClipboard({
        readText: () => {
          throw new TypeError("Illegal invocation");
        },
      }),
    ).resolves.toBeNull();
  });
});

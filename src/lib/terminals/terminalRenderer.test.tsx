import { createRoot, createSignal, flush as flushSync } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import {
  bindTerminalOptions,
  createTerminalShadow,
  createWebglController,
  watchQueryReplies,
  type TerminalRenderer,
  type WebglAddonHandle,
} from "./terminalRenderer";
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

  it("keeps real xterm query replies active while hidden and disables stdin only when the stream is not ready", async () => {
    const term = new Terminal({ allowProposedApi: true });
    const isQueryReply = watchQueryReplies(term);
    const sent: Array<[data: string, isReply: boolean]> = [];
    term.onData((data) => sent.push([data, isQueryReply()]));
    const write = (data: string) => new Promise<void>((resolve) => term.write(data, resolve));

    const [active, setActive] = createSignal(true);
    const [streamReady, setStreamReady] = createSignal(true);
    const setWebglActive = vi.fn();
    const renderer = {
      term,
      fit: { fit() {} },
      isQueryReply,
      setWebglActive,
      dispose() {},
    } as unknown as TerminalRenderer;

    const dispose = createRoot((stop) => {
      bindTerminalOptions({
        renderer: () => renderer,
        hintEl: () => undefined,
        label: () => "dev",
        escapeCloses: () => false,
        acceptsStreamData: streamReady,
        active,
      });
      return stop;
    });
    try {
      flushSync();
      expect(setWebglActive).toHaveBeenLastCalledWith(true);
      setActive(false);
      flushSync();

      expect(term.options.disableStdin).toBe(false);
      expect(term.options.cursorBlink).toBe(false);
      expect(setWebglActive).toHaveBeenLastCalledWith(false);

      await write("\x1b[c\x1b[6n");
      term.input("typed-while-hidden");

      expect(sent).toEqual([
        ["\x1b[?1;2c", true],
        ["\x1b[1;1R", true],
        ["typed-while-hidden", false],
      ]);

      setStreamReady(false);
      flushSync();
      expect(term.options.disableStdin).toBe(true);
    } finally {
      dispose();
      term.dispose();
    }
  });
});

describe("createWebglController", () => {
  function setupFakeWebgl(mount: HTMLElement) {
    const screen = document.createElement("div");
    screen.className = "xterm-screen";
    mount.append(screen);
    const loseContext = vi.fn();
    const instances: Array<{
      addon: WebglAddonHandle;
      dispose: ReturnType<typeof vi.fn<() => void>>;
      offContextLoss: ReturnType<typeof vi.fn<() => void>>;
      triggerContextLoss: () => void;
      canvas: HTMLCanvasElement;
    }> = [];

    const createAddon = vi.fn(() => {
      let onLoss: (() => void) | null = null;
      const dispose = vi.fn<() => void>();
      const offContextLoss = vi.fn<() => void>();
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 480;
      vi.spyOn(canvas, "getContext").mockImplementation(((id: string) =>
        id === "webgl2"
          ? {
              getExtension: (name: string) =>
                name === "WEBGL_lose_context" ? { loseContext } : null,
            }
          : null) as unknown as typeof canvas.getContext);
      const addon: WebglAddonHandle = {
        onContextLoss: (listener) => {
          onLoss = listener;
          return { dispose: offContextLoss };
        },
        dispose,
      };
      const entry = {
        addon,
        dispose,
        offContextLoss,
        triggerContextLoss: () => onLoss?.(),
        canvas,
      };
      instances.push(entry);
      return addon;
    });

    const loadAddon = vi.fn((addon: WebglAddonHandle) => {
      const entry = instances.find((item) => item.addon === addon);
      if (entry) {
        const linkLayer = document.createElement("canvas");
        linkLayer.className = "xterm-link-layer";
        const unrelated = document.createElement("canvas");
        mount.append(unrelated);
        screen.append(linkLayer, entry.canvas);
      }
    });

    return { createAddon, loadAddon, instances, loseContext };
  }

  it("attaches once while active, detaches and releases the WebGL context when hidden, and reattaches cleanly on reveal", () => {
    const mount = document.createElement("div");
    const preExisting = document.createElement("canvas");
    mount.append(preExisting);
    const fake = setupFakeWebgl(mount);

    const controller = createWebglController({
      mount,
      createAddon: fake.createAddon,
      loadAddon: fake.loadAddon,
    });

    controller.setActive(false);
    expect(fake.createAddon).not.toHaveBeenCalled();

    controller.setActive(true);
    controller.setActive(true);
    expect(fake.createAddon).toHaveBeenCalledTimes(1);
    expect(fake.loadAddon).toHaveBeenCalledTimes(1);

    controller.setActive(false);
    controller.setActive(false);
    const first = must(fake.instances[0]);
    expect(first.offContextLoss).toHaveBeenCalledTimes(1);
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(fake.loseContext).toHaveBeenCalledTimes(1);
    expect(first.canvas.width).toBe(0);
    expect(first.canvas.height).toBe(0);

    first.triggerContextLoss();

    controller.setActive(true);
    expect(fake.createAddon).toHaveBeenCalledTimes(2);
    expect(fake.loadAddon).toHaveBeenCalledTimes(2);

    const second = must(fake.instances[1]);
    const disposeTerminal = vi.fn(() => second.dispose());
    controller.dispose(disposeTerminal);
    expect(second.offContextLoss).toHaveBeenCalledTimes(1);
    expect(disposeTerminal).toHaveBeenCalledTimes(1);
    expect(second.dispose).toHaveBeenCalledTimes(1);
    expect(fake.loseContext).toHaveBeenCalledTimes(2);
    expect(second.canvas.width).toBe(0);
    expect(second.canvas.height).toBe(0);

    controller.setActive(true);
    expect(fake.createAddon).toHaveBeenCalledTimes(2);
  });

  it("falls back to DOM cleanly when loadAddon throws and does not retry", () => {
    const mount = document.createElement("div");
    const dispose = vi.fn();
    const createAddon = vi.fn<() => WebglAddonHandle>(() => ({
      onContextLoss: () => ({ dispose: vi.fn() }),
      dispose,
    }));
    const loadAddon = vi.fn(() => {
      throw new Error("WebGL2 not supported");
    });

    const controller = createWebglController({ mount, createAddon, loadAddon });
    expect(() => controller.setActive(true)).not.toThrow();
    expect(dispose).toHaveBeenCalledTimes(1);

    controller.setActive(false);
    controller.setActive(true);
    expect(createAddon).toHaveBeenCalledTimes(1);
  });

  it("disposes and falls back permanently on context loss without affecting future calls", () => {
    const mount = document.createElement("div");
    const fake = setupFakeWebgl(mount);

    const controller = createWebglController({
      mount,
      createAddon: fake.createAddon,
      loadAddon: fake.loadAddon,
    });

    controller.setActive(true);
    const first = must(fake.instances[0]);
    first.triggerContextLoss();

    expect(first.offContextLoss).toHaveBeenCalledTimes(1);
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(fake.loseContext).toHaveBeenCalledTimes(1);

    controller.setActive(false);
    controller.setActive(true);
    expect(fake.createAddon).toHaveBeenCalledTimes(1);
  });
});

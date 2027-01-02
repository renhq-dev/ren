import { createRoot, createSignal, flush as flushSync } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import {
  bindTerminalOptions,
  createTerminalFitController,
  createTerminalShadow,
  createWebglController,
  observeDevicePixelRatio,
  watchQueryReplies,
  type TerminalRenderer,
  type WebglAddonHandle,
} from "./terminalRenderer";
import { must } from "../../test/assert";
import { stubFrames } from "../../test/domStubs";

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

  it("falls back to DOM cleanly when loadAddon throws after appending renderer canvases and leaves pre-existing canvases untouched", () => {
    const mount = document.createElement("div");
    const screen = document.createElement("div");
    screen.className = "xterm-screen";
    const preExisting = document.createElement("canvas");
    preExisting.width = 100;
    preExisting.height = 50;
    screen.append(preExisting);
    mount.append(screen);

    const loseContext = vi.fn();
    const dispose = vi.fn<() => void>();
    const onFallback = vi.fn();
    const createAddon = vi.fn<() => WebglAddonHandle>(() => ({
      onContextLoss: () => ({ dispose: vi.fn() }),
      dispose,
    }));

    let leakedWebgl: HTMLCanvasElement | null = null;
    let leakedLinkLayer: HTMLCanvasElement | null = null;
    const loadAddon = vi.fn(() => {
      const linkLayer = document.createElement("canvas");
      linkLayer.className = "xterm-link-layer";
      linkLayer.width = 716;
      linkLayer.height = 570;
      const glCanvas = document.createElement("canvas");
      glCanvas.width = 716;
      glCanvas.height = 570;
      vi.spyOn(glCanvas, "getContext").mockImplementation(((id: string) =>
        id === "webgl2"
          ? {
              getExtension: (name: string) =>
                name === "WEBGL_lose_context" ? { loseContext } : null,
            }
          : null) as unknown as typeof glCanvas.getContext);
      screen.append(linkLayer, glCanvas);
      leakedLinkLayer = linkLayer;
      leakedWebgl = glCanvas;
      throw new Error("Could not create program");
    });

    const controller = createWebglController({ mount, createAddon, loadAddon, onFallback });
    expect(() => controller.setActive(true)).not.toThrow();
    expect(controller.isAttached()).toBe(false);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(loseContext).toHaveBeenCalledTimes(1);
    expect(leakedWebgl!.width).toBe(0);
    expect(leakedWebgl!.height).toBe(0);
    expect(leakedLinkLayer!.width).toBe(0);
    expect(leakedLinkLayer!.height).toBe(0);
    expect(leakedWebgl!.isConnected).toBe(false);
    expect(leakedLinkLayer!.isConnected).toBe(false);
    expect(screen.querySelectorAll("canvas")).toHaveLength(1);
    expect(screen.firstElementChild).toBe(preExisting);
    expect(preExisting.width).toBe(100);
    expect(onFallback).not.toHaveBeenCalled();

    controller.setActive(false);
    controller.setActive(true);
    expect(createAddon).toHaveBeenCalledTimes(1);
  });

  it("disposes, notifies fallback, and stays on DOM permanently on context loss", () => {
    const mount = document.createElement("div");
    const fake = setupFakeWebgl(mount);
    const events: string[] = [];
    const onFallback = vi.fn(() => events.push("fallback"));

    const controller = createWebglController({
      mount,
      createAddon: fake.createAddon,
      loadAddon: fake.loadAddon,
      onFallback,
    });

    controller.setActive(true);
    expect(controller.isAttached()).toBe(true);
    const first = must(fake.instances[0]);
    first.dispose.mockImplementation(() => events.push("dispose"));
    first.triggerContextLoss();

    expect(controller.isAttached()).toBe(false);
    expect(first.offContextLoss).toHaveBeenCalledTimes(1);
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(fake.loseContext).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["dispose", "fallback"]);

    controller.setActive(false);
    controller.setActive(true);
    expect(fake.createAddon).toHaveBeenCalledTimes(1);
  });
});

describe("observeDevicePixelRatio", () => {
  it("tracks DPR changes across resolution media queries and resize, deduplicates, and cleans up", () => {
    let dpr = 1.1;
    const mediaListeners = new Map<string, Set<() => void>>();
    const resizeListeners = new Set<() => void>();
    const host = {
      get devicePixelRatio() {
        return dpr;
      },
      matchMedia: (query: string) => ({
        matches: true,
        addEventListener: (_type: "change", fn: () => void) => {
          let set = mediaListeners.get(query);
          if (!set) {
            set = new Set();
            mediaListeners.set(query, set);
          }
          set.add(fn);
        },
        removeEventListener: (_type: "change", fn: () => void) => {
          mediaListeners.get(query)?.delete(fn);
        },
      }),
      addEventListener: (_type: "resize", fn: () => void) => {
        resizeListeners.add(fn);
      },
      removeEventListener: (_type: "resize", fn: () => void) => {
        resizeListeners.delete(fn);
      },
    };

    const onChange = vi.fn();
    const stop = observeDevicePixelRatio(host, onChange);
    expect(mediaListeners.get("(resolution: 1.1dppx)")?.size).toBe(1);

    for (const fn of resizeListeners) fn();
    expect(onChange).not.toHaveBeenCalled();

    dpr = 1;
    for (const fn of mediaListeners.get("(resolution: 1.1dppx)") ?? []) fn();
    for (const fn of resizeListeners) fn();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(mediaListeners.get("(resolution: 1.1dppx)")?.size).toBe(0);
    expect(mediaListeners.get("(resolution: 1dppx)")?.size).toBe(1);

    dpr = 2;
    for (const fn of resizeListeners) fn();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(mediaListeners.get("(resolution: 2dppx)")?.size).toBe(1);

    stop();
    expect(mediaListeners.get("(resolution: 2dppx)")?.size).toBe(0);
    expect(resizeListeners.size).toBe(0);
  });
});

describe("createTerminalFitController.onMetricsChange", () => {
  it("invalidates cached host dimensions on metrics changes and respects rail gliding and hidden deferral", () => {
    const frames = stubFrames();
    const host = document.createElement("div");
    Object.defineProperty(host, "clientWidth", { configurable: true, value: 716 });
    Object.defineProperty(host, "clientHeight", { configurable: true, value: 570 });

    const term = { rows: 35, cols: 96 };
    const fit = vi.fn(() => {
      term.cols = 87;
    });
    const onLayout = vi.fn();
    let active = true;
    let railGliding = false;
    const renderer = {
      term,
      fit: { fit },
      isQueryReply: () => false,
      setWebglActive: () => {},
      dispose: () => {},
    } as unknown as TerminalRenderer;

    const controller = createTerminalFitController({
      getHost: () => host,
      getRenderer: () => renderer,
      isActive: () => active,
      isRailGliding: () => railGliding,
      onLayout,
    });
    controller.seed(host);

    controller.onMetricsChange();
    frames.flush();
    expect(fit).toHaveBeenCalledTimes(1);
    expect(onLayout).toHaveBeenLastCalledWith({ rows: 35, cols: 87 }, undefined);

    fit.mockClear();
    onLayout.mockClear();
    railGliding = true;
    controller.onMetricsChange();
    frames.flush();
    expect(fit).not.toHaveBeenCalled();

    railGliding = false;
    controller.onGlideSettle();
    frames.flush();
    expect(fit).toHaveBeenCalledTimes(1);
    expect(onLayout).toHaveBeenCalledTimes(1);

    fit.mockClear();
    onLayout.mockClear();
    active = false;
    controller.onMetricsChange();
    frames.flush();
    expect(fit).not.toHaveBeenCalled();

    active = true;
    expect(controller.onReveal()).toBe(true);
    frames.flush();
    expect(fit).toHaveBeenCalledTimes(1);
    expect(onLayout).toHaveBeenCalledTimes(1);

    fit.mockClear();
    onLayout.mockClear();
    controller.onMetricsChange();
    expect(controller.syncBeforeClaim()).toBe(true);
    expect(fit).toHaveBeenCalledTimes(1);
    expect(onLayout).toHaveBeenLastCalledWith({ rows: 35, cols: 87 }, { claim: true });
    frames.flush();
    expect(fit).toHaveBeenCalledTimes(1);
  });
});

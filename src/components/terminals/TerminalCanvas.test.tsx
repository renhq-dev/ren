import { flush as flushSync, createRoot, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { bindSurface, setSurface } from "../../lib/surface";
import { createKeybarState } from "../../lib/terminals/terminalKeybar";
import type * as TerminalProtocol from "../../lib/terminals/terminalProtocol";
import {
  createTerminalInputQueue,
  type TerminalStartup,
  type TerminalPaneNotice,
} from "../../lib/terminals/terminalProtocol";
import { TerminalKeybar } from "./TerminalKeybar";
import type { TerminalRenderer } from "../../lib/terminals/terminalRenderer";
import { stubFrames } from "../../test/domStubs";

const fitMock = vi.fn();
const webglActiveMock = vi.fn();
const createRendererOptsMock = vi.fn();
const layoutMock = vi.fn();
const focusMock = vi.fn();
const ownershipFocusMock = vi.fn();
const attachMock = vi.fn();
const paletteMock = vi.fn();
const observers: Array<{ callback: ResizeObserverCallback; el: Element }> = [];
let typeData: (data: string) => void;
let keyHandler: ((e: KeyboardEvent) => boolean) | null = null;
let lastCreateRendererOpts: { active?: boolean; onMetricsChange?: () => void } | undefined;
let lastTextarea: HTMLTextAreaElement | null = null;
let lastTerm: { rows: number; cols: number } | null = null;
let lastTermOptions: { disableStdin: boolean; cursorBlink?: boolean } | null = null;
let queryReplyMode = false;
let mountHostSize: { w: number; h: number } | null = null;
const [mockStatus, setMockStatus] = createRoot(() =>
  createSignal<
    | { kind: "attaching" }
    | { kind: "live" }
    | { kind: "exited" }
    | { kind: "error"; message: string }
  >({
    kind: "live",
  }),
);

vi.mock(import("../../lib/terminals/terminalRenderer"), async (original) => ({
  ...(await original()),
  bindTouchScroll: () => () => {},
  loadTerminalRenderer:
    async () => (el: HTMLElement, opts?: { active?: boolean; onMetricsChange?: () => void }) => {
      lastCreateRendererOpts = opts;
      createRendererOptsMock(opts);
      if (mountHostSize) {
        Object.defineProperty(el, "clientWidth", {
          configurable: true,
          get: () => mountHostSize!.w,
        });
        Object.defineProperty(el, "clientHeight", {
          configurable: true,
          get: () => mountHostSize!.h,
        });
      }
      const root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
      root.replaceChildren();
      const textarea = document.createElement("textarea");
      textarea.className = "xterm-helper-textarea";
      root.append(textarea);
      lastTextarea = textarea;
      const options = { disableStdin: false, cursorBlink: true };
      lastTermOptions = options;
      const term = {
        rows: 24,
        cols: 80,
        options,
        modes: { applicationCursorKeysMode: false },
        textarea,
        attachCustomKeyEventHandler(fn: (e: KeyboardEvent) => boolean) {
          keyHandler = fn;
        },
        onData(fn: (data: string) => void) {
          typeData = fn;
        },
        write(_data: string, cb?: () => void) {
          cb?.();
        },
        focus() {
          focusMock();
          textarea.dispatchEvent(new FocusEvent("focus"));
        },
        input() {},
        paste() {},
      };
      lastTerm = term;
      return {
        term,
        isQueryReply: () => queryReplyMode,
        setWebglActive: webglActiveMock,
        fit: {
          fit: fitMock,
        },
        dispose() {
          root.replaceChildren();
        },
      } as unknown as TerminalRenderer;
    },
}));

vi.mock("../../lib/terminals/terminalProtocol", async (importOriginal) => {
  const actual = await importOriginal<typeof TerminalProtocol>();
  return {
    ...actual,
    attachTerminal: () => () => {},
    createTerminalOwnership: () => ({
      attach: attachMock,
      input() {},
      focus: ownershipFocusMock,
      palette: paletteMock,
      layout: layoutMock,
    }),
    createTerminalStream: (options: Parameters<typeof actual.createTerminalStream>[0]) => {
      actual.createTerminalStream(options);
      return {
        status: mockStatus,
        live: () => mockStatus().kind === "live",
      };
    },
    encodeTerminalKey: () => "",
    toControlInput: (s: string) => s,
  };
});

describe("TerminalCanvas fit deduplication & keyboard exit", () => {
  let host: HTMLDivElement;
  let dispose: (() => void) | null = null;
  let size = { w: 700, h: 400 };
  let frames: ReturnType<typeof stubFrames>;

  beforeEach(() => {
    fitMock.mockClear();
    webglActiveMock.mockClear();
    createRendererOptsMock.mockClear();
    layoutMock.mockClear();
    focusMock.mockClear();
    ownershipFocusMock.mockClear();
    attachMock.mockClear();
    paletteMock.mockClear();
    keyHandler = null;
    lastCreateRendererOpts = undefined;
    lastTextarea = null;
    lastTerm = null;
    lastTermOptions = null;
    queryReplyMode = false;
    mountHostSize = null;
    setMockStatus({ kind: "live" });
    flushSync();
    observers.length = 0;
    size = { w: 700, h: 400 };

    vi.stubGlobal(
      "ResizeObserver",
      class {
        callback: ResizeObserverCallback;
        constructor(callback: ResizeObserverCallback) {
          this.callback = callback;
        }
        observe(el: Element) {
          observers.push({ callback: this.callback, el });
          Object.defineProperty(el, "clientWidth", { configurable: true, get: () => size.w });
          Object.defineProperty(el, "clientHeight", { configurable: true, get: () => size.h });
        }
        unobserve() {}
        disconnect() {}
      },
    );
    frames = stubFrames();

    host = document.createElement("div");
    document.body.append(host);
  });

  afterEach(() => {
    dispose?.();
    dispose = null;
    host.remove();
    vi.unstubAllGlobals();
  });

  it("buffers up to 512 inputs through create and attach, then flushes in order once on the same screen", async () => {
    const { default: TerminalCanvas } = await (
      await import("./TerminalCanvas")
    ).loadTerminalCanvas();
    const sendTerminalInput = vi.fn();
    const client = { sendTerminalInput } as unknown as RenDaemonClient;
    const input = createTerminalInputQueue();
    const [startup, setStartup] = createSignal<TerminalStartup | undefined>({
      kind: "creating",
      input,
    });
    setMockStatus({ kind: "attaching" });
    flushSync();
    dispose = render(
      () => (
        <TerminalCanvas
          open
          client={client}
          startup={startup()}
          onStartupStatus={() => setStartup(undefined)}
          terminalId="trm_1"
          label="dev"
          keybar={false}
          autofocus
        />
      ),
      host,
    );
    const textarea = lastTextarea;
    expect(attachMock).not.toHaveBeenCalled();
    typeData("first");
    setStartup({ kind: "attaching", input });
    flushSync();
    expect(attachMock).toHaveBeenCalledOnce();
    for (let i = 1; i <= 512; i++) typeData(String(i));
    expect(sendTerminalInput).not.toHaveBeenCalled();
    flushSync();
    expect(input.count()).toBe(512);
    setMockStatus({ kind: "live" });
    flushSync();
    expect(lastTextarea).toBe(textarea);
    expect(input.count()).toBe(0);
    setMockStatus({ kind: "attaching" });
    flushSync();
    typeData("ignored");
    setMockStatus({ kind: "live" });
    flushSync();
    typeData("last");
    expect(sendTerminalInput.mock.calls.map(([, msg]) => msg.data)).toEqual([
      "first",
      ...Array.from({ length: 511 }, (_, i) => String(i + 1)),
      "last",
    ]);
    expect(attachMock).toHaveBeenCalledOnce();
  });

  it("fits only once when glide-settle and ResizeObserver both fire for the same settled dimensions", async () => {
    const { default: TerminalCanvas } = await (
      await import("./TerminalCanvas")
    ).loadTerminalCanvas();
    const [railGliding, setRailGliding] = createSignal(false);

    dispose = render(
      () => (
        <TerminalCanvas
          open
          client={null}
          terminalId="t1"
          label="dev"
          keybar={false}
          autofocus={false}
          railGliding={railGliding()}
        />
      ),
      host,
    );

    const observer = observers[0];
    if (!observer) throw new Error("expected resize observer");
    observer.callback([], {} as ResizeObserver);
    frames.flush();
    expect(fitMock).toHaveBeenCalledTimes(1);
    expect(layoutMock).toHaveBeenCalledTimes(1);

    setRailGliding(true);
    flushSync();
    size = { w: 908, h: 400 };
    observer.callback([], {} as ResizeObserver);
    frames.flush();
    expect(fitMock).toHaveBeenCalledTimes(1);

    setRailGliding(false);
    flushSync();
    frames.flush();
    expect(fitMock).toHaveBeenCalledTimes(2);
    expect(layoutMock).toHaveBeenCalledTimes(2);

    observer.callback([], {} as ResizeObserver);
    frames.flush();
    expect(fitMock).toHaveBeenCalledTimes(2);
    expect(layoutMock).toHaveBeenCalledTimes(2);

    setRailGliding(true);
    flushSync();
    size = { w: 700, h: 400 };
    setRailGliding(false);
    flushSync();
    observer.callback([], {} as ResizeObserver);
    frames.flush();
    expect(fitMock).toHaveBeenCalledTimes(3);
    expect(layoutMock).toHaveBeenCalledTimes(3);
  });

  it("exits focus on Ctrl+Shift+Escape and F6 without forwarding to xterm, keeps Tab/Escape live, discloses exit via shadow aria-describedby, and respects moved focus", async () => {
    const { default: TerminalCanvas } = await (
      await import("./TerminalCanvas")
    ).loadTerminalCanvas();
    const onExitFocus = vi.fn();
    const otherButton = document.createElement("button");
    otherButton.textContent = "Close";
    host.append(otherButton);
    otherButton.focus();

    dispose = render(
      () => (
        <TerminalCanvas
          open
          client={null}
          terminalId="t1"
          label="dev"
          keybar={false}
          autofocus
          onExitFocus={onExitFocus}
        />
      ),
      host,
    );

    frames.flush();
    expect(focusMock).not.toHaveBeenCalled();

    const describedBy = lastTextarea?.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const shadowRoot = lastTextarea!.getRootNode() as ShadowRoot;
    const hint = shadowRoot.getElementById(describedBy!);
    expect(hint?.textContent).toContain("Control+Shift+Escape");
    expect(hint?.textContent).toContain("F6");
    expect(hint?.textContent).toContain("Control+backtick");

    expect(keyHandler!(new KeyboardEvent("keydown", { key: "Tab" }))).toBe(true);
    expect(keyHandler!(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true }))).toBe(true);
    expect(keyHandler!(new KeyboardEvent("keydown", { key: "Escape" }))).toBe(true);
    expect(keyHandler!(new KeyboardEvent("keydown", { code: "Backquote", ctrlKey: true }))).toBe(
      false,
    );

    const exitChord = new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
    });
    expect(keyHandler!(exitChord)).toBe(false);
    expect(exitChord.defaultPrevented).toBe(true);
    expect(onExitFocus).toHaveBeenCalledTimes(1);

    const f6 = new KeyboardEvent("keydown", { key: "F6", code: "F6", cancelable: true });
    expect(keyHandler!(f6)).toBe(false);
    expect(f6.defaultPrevented).toBe(true);
    expect(onExitFocus).toHaveBeenCalledTimes(2);

    const repeatExit = new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      ctrlKey: true,
      shiftKey: true,
      repeat: true,
      cancelable: true,
    });
    expect(keyHandler!(repeatExit)).toBe(false);
    expect(onExitFocus).toHaveBeenCalledTimes(2);

    const imeF6 = new KeyboardEvent("keydown", { key: "F6", code: "F6", cancelable: true });
    Object.defineProperty(imeF6, "keyCode", { value: 229 });
    expect(keyHandler!(imeF6)).toBe(true);
    expect(imeF6.defaultPrevented).toBe(false);
    expect(onExitFocus).toHaveBeenCalledTimes(2);

    const composingF6 = new KeyboardEvent("keydown", {
      key: "F6",
      code: "F6",
      isComposing: true,
      cancelable: true,
    });
    expect(keyHandler!(composingF6)).toBe(true);
    expect(onExitFocus).toHaveBeenCalledTimes(2);

    dispose();
    const originBtn = document.createElement("button");
    originBtn.textContent = "Switcher";
    host.append(originBtn);
    originBtn.focus();
    dispose = render(
      () => (
        <TerminalCanvas
          open
          client={null}
          terminalId="t2"
          label="dev"
          keybar={false}
          autofocus
          autofocusOrigin={originBtn}
          onExitFocus={onExitFocus}
        />
      ),
      host,
    );
    frames.flush();
    expect(focusMock).toHaveBeenCalledTimes(1);
    originBtn.remove();
    otherButton.remove();
  });

  it("latches held Enter across TerminalKeybar Paste open and insert before returning focus to xterm", () => {
    const state = createKeybarState();
    const onPaste = vi.fn();
    const onDone = vi.fn();
    dispose = render(
      () => (
        <TerminalKeybar
          state={state}
          disabled={false}
          onKey={() => {}}
          onPaste={onPaste}
          onDone={onDone}
        />
      ),
      host,
    );

    const pasteBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Paste",
    )!;
    pasteBtn.focus();
    pasteBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flushSync();

    const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(textarea).not.toBeNull();
    expect(document.activeElement).toBe(textarea);

    textarea.value = "rm -rf /tmp/demo";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    const heldEnterAfterOpen = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    textarea.dispatchEvent(heldEnterAfterOpen);
    flushSync();
    expect(heldEnterAfterOpen.defaultPrevented).toBe(true);
    expect(onPaste).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    flushSync();

    const submitEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    textarea.dispatchEvent(submitEnter);
    flushSync();
    expect(submitEnter.defaultPrevented).toBe(true);
    expect(onPaste).toHaveBeenCalledExactlyOnceWith("rm -rf /tmp/demo");
    expect(onDone).toHaveBeenCalledTimes(1);

    const leakedRepeat = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    host.dispatchEvent(leakedRepeat);
    flushSync();
    expect(leakedRepeat.defaultPrevented).toBe(true);

    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    flushSync();
    const freshEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    host.dispatchEvent(freshEnter);
    flushSync();
    expect(freshEnter.defaultPrevented).toBe(false);
  });

  it("syncs palette across blur and pooled reveal without autofocus, disconnect and reconnect", async () => {
    const unbindSurface = bindSurface(document, { location: { search: "" } }, null);
    const { default: TerminalCanvas } = await (
      await import("./TerminalCanvas")
    ).loadTerminalCanvas();
    const fakeClient = {} as RenDaemonClient;
    const [client, setClient] = createSignal<RenDaemonClient | null>(fakeClient);

    const [active, setActive] = createSignal(true);
    mountHostSize = size;
    dispose = render(
      () => (
        <TerminalCanvas
          open
          active={active()}
          client={client()}
          terminalId="t1"
          label="dev"
          keybar={false}
          autofocus={false}
        />
      ),
      host,
    );

    expect(attachMock).toHaveBeenCalledTimes(1);
    expect(paletteMock).not.toHaveBeenCalled();

    setSurface("amoled", null);
    flushSync();
    expect(paletteMock).toHaveBeenCalledTimes(1);

    setActive(false);
    flushSync();
    window.dispatchEvent(new Event("blur"));
    setSurface("slate", null);
    flushSync();
    expect(paletteMock).toHaveBeenCalledTimes(1);
    setActive(true);
    flushSync();
    frames.flush();
    expect(ownershipFocusMock).toHaveBeenCalledTimes(1);
    expect(focusMock).not.toHaveBeenCalled();
    setActive(false);
    flushSync();
    setActive(true);
    flushSync();
    expect(ownershipFocusMock).toHaveBeenCalledTimes(1);
    expect(paletteMock).toHaveBeenCalledTimes(1);

    setClient(null);
    flushSync();
    setSurface("amoled", null);
    setSurface("slate", null);
    flushSync();
    expect(paletteMock).toHaveBeenCalledTimes(1);

    setClient(fakeClient);
    flushSync();
    expect(attachMock).toHaveBeenCalledTimes(2);
    setSurface("amoled", null);
    flushSync();
    expect(paletteMock).toHaveBeenCalledTimes(2);

    dispose();
    dispose = null;
    setSurface("slate", null);
    flushSync();
    expect(paletteMock).toHaveBeenCalledTimes(2);

    unbindSurface();
  });

  it("publishes stream error and exited pane notices via onPaneNotice and clears them when disconnected or dismissed", async () => {
    const { default: TerminalCanvas } = await (
      await import("./TerminalCanvas")
    ).loadTerminalCanvas();
    const fakeClient = {} as RenDaemonClient;
    const [client, setClient] = createSignal<RenDaemonClient | null>(fakeClient);
    const published: Array<TerminalPaneNotice | null> = [];
    setMockStatus({ kind: "error", message: "Stream closed" });
    flushSync();

    dispose = render(
      () => (
        <TerminalCanvas
          open
          client={client()}
          terminalId="t1"
          label="dev"
          keybar={false}
          autofocus={false}
          onPaneNotice={(next) => published.push(next)}
        />
      ),
      host,
    );

    expect(host.querySelector("[data-floating-notice]")).toBeNull();
    expect(published.at(-1)?.kind).toBe("error");
    expect(published.at(-1)?.message).toBe("Stream closed");
    expect(typeof published.at(-1)?.retry).toBe("function");

    setClient(null);
    flushSync();
    expect(published.at(-1)).toBeNull();

    setClient(fakeClient);
    flushSync();
    setMockStatus({ kind: "exited" });
    flushSync();
    expect(published.at(-1)?.kind).toBe("exited");
    expect(published.at(-1)?.message).toBe("Process exited");

    published.at(-1)?.dismiss?.();
    flushSync();
    expect(published.at(-1)).toBeNull();
  });

  it("skips duplicate initial ResizeObserver fit when mounted at laid-out dimensions and coalesces continuous resizes to one settled fit", async () => {
    vi.useFakeTimers();
    try {
      const { default: TerminalCanvas } = await (
        await import("./TerminalCanvas")
      ).loadTerminalCanvas();
      mountHostSize = { w: 700, h: 400 };
      dispose = render(
        () => (
          <TerminalCanvas
            open
            client={null}
            terminalId="t1"
            label="dev"
            keybar={false}
            autofocus={false}
          />
        ),
        host,
      );

      const observer = observers[0];
      if (!observer) throw new Error("expected resize observer");
      observer.callback([], {} as ResizeObserver);
      frames.flush();
      expect(fitMock).not.toHaveBeenCalled();
      expect(layoutMock).not.toHaveBeenCalled();

      for (const width of [680, 660, 640, 620, 600]) {
        size = { w: width, h: 400 };
        observer.callback([], {} as ResizeObserver);
        vi.advanceTimersByTime(30);
        frames.flush();
      }
      expect(fitMock).not.toHaveBeenCalled();
      expect(layoutMock).not.toHaveBeenCalled();

      vi.advanceTimersByTime(120);
      frames.flush();
      expect(fitMock).toHaveBeenCalledTimes(1);
      expect(layoutMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("isolates inactive pooled canvases from focus, keys, notices, and mid-hidden resizes, then syncs on reveal", async () => {
    const unbindSurface = bindSurface(document, { location: { search: "" } }, null);
    try {
      const { default: TerminalCanvas } = await (
        await import("./TerminalCanvas")
      ).loadTerminalCanvas();
      const sendTerminalInput = vi.fn();
      const fakeClient = { sendTerminalInput } as unknown as RenDaemonClient;
      const [active, setActive] = createSignal(true);
      const onExitFocus = vi.fn();
      const onFocusChange = vi.fn();
      const published: Array<TerminalPaneNotice | null> = [];
      mountHostSize = { w: 700, h: 400 };

      dispose = render(
        () => (
          <TerminalCanvas
            open
            active={active()}
            client={fakeClient}
            terminalId="t1"
            label="dev"
            keybar={false}
            autofocus
            onExitFocus={onExitFocus}
            onFocusChange={onFocusChange}
            onPaneNotice={(next) => published.push(next)}
          />
        ),
        host,
      );

      const slot = host.firstElementChild as HTMLElement;
      const xtermHost = host.querySelector<HTMLElement>("[data-selectable]")!;
      expect(slot.getAttribute("aria-hidden")).toBeNull();
      expect(slot.hasAttribute("inert")).toBe(false);
      expect(xtermHost.hasAttribute("data-shadow-focus")).toBe(true);
      expect(xtermHost.hasAttribute("data-terminal-keys")).toBe(true);
      expect(lastTermOptions?.disableStdin).toBe(false);
      expect(lastTermOptions?.cursorBlink).toBe(true);
      expect(createRendererOptsMock).toHaveBeenLastCalledWith({
        active: true,
        onMetricsChange: expect.any(Function),
      });
      expect(webglActiveMock).toHaveBeenLastCalledWith(true);

      setActive(false);
      flushSync();
      expect(slot.getAttribute("aria-hidden")).toBe("true");
      expect(slot.hasAttribute("inert")).toBe(true);
      expect(xtermHost.hasAttribute("data-shadow-focus")).toBe(false);
      expect(xtermHost.hasAttribute("data-terminal-keys")).toBe(false);
      expect(lastTermOptions?.disableStdin).toBe(false);
      expect(lastTermOptions?.cursorBlink).toBe(false);
      expect(webglActiveMock).toHaveBeenLastCalledWith(false);

      expect(keyHandler!(new KeyboardEvent("keydown", { key: "F6", cancelable: true }))).toBe(
        false,
      );
      expect(onExitFocus).not.toHaveBeenCalled();

      typeData("ignored-while-hidden");
      expect(sendTerminalInput).not.toHaveBeenCalled();

      queryReplyMode = true;
      typeData("\x1b[?1;2c");
      queryReplyMode = false;
      expect(sendTerminalInput).toHaveBeenCalledExactlyOnceWith("t1", {
        type: "query_reply",
        data: "\x1b[?1;2c",
      });

      size = { w: 560, h: 400 };
      observers[0]?.callback([], {} as ResizeObserver);
      frames.flush();
      expect(fitMock).not.toHaveBeenCalled();
      expect(layoutMock).not.toHaveBeenCalled();

      setSurface("amoled", null);
      flushSync();
      expect(paletteMock).not.toHaveBeenCalled();

      const countBeforeHiddenExit = published.length;
      setMockStatus({ kind: "exited" });
      flushSync();
      expect(lastTermOptions?.disableStdin).toBe(true);
      expect(published.length).toBe(countBeforeHiddenExit);

      focusMock.mockClear();
      setActive(true);
      flushSync();
      expect(slot.getAttribute("aria-hidden")).toBeNull();
      expect(slot.hasAttribute("inert")).toBe(false);
      expect(xtermHost.hasAttribute("data-shadow-focus")).toBe(true);
      expect(paletteMock).toHaveBeenCalledTimes(1);
      expect(published.at(-1)?.kind).toBe("exited");
      expect(focusMock).toHaveBeenCalledTimes(1);
      expect(webglActiveMock).toHaveBeenLastCalledWith(true);

      frames.flush();
      expect(fitMock).toHaveBeenCalledTimes(1);
      expect(layoutMock).toHaveBeenCalledTimes(1);

      setActive(false);
      flushSync();
      setActive(true);
      flushSync();
      frames.flush();
      expect(fitMock).toHaveBeenCalledTimes(1);
      expect(layoutMock).toHaveBeenCalledTimes(1);
    } finally {
      unbindSurface();
    }
  });

  it("keeps local pooled reveals silent after a >5s dwell and folds post-fit resizes without a stale pre-fit claim", async () => {
    vi.useFakeTimers();
    frames = stubFrames();
    try {
      const { default: TerminalCanvas } = await (
        await import("./TerminalCanvas")
      ).loadTerminalCanvas();
      const fakeClient = { sendTerminalInput: vi.fn() } as unknown as RenDaemonClient;
      const [active, setActive] = createSignal(true);
      const onFocusChange = vi.fn();
      mountHostSize = { w: 700, h: 400 };

      dispose = render(
        () => (
          <TerminalCanvas
            open
            active={active()}
            client={fakeClient}
            terminalId="t1"
            label="dev"
            keybar={false}
            autofocus
            onFocusChange={onFocusChange}
          />
        ),
        host,
      );

      frames.flush();
      expect(ownershipFocusMock).toHaveBeenCalledTimes(1);
      ownershipFocusMock.mockClear();
      layoutMock.mockClear();
      fitMock.mockClear();
      focusMock.mockClear();
      onFocusChange.mockClear();

      setActive(false);
      flushSync();
      vi.advanceTimersByTime(10_000);

      setActive(true);
      flushSync();
      frames.flush();
      expect(focusMock).toHaveBeenCalledTimes(1);
      expect(onFocusChange).toHaveBeenCalledWith(true);
      expect(ownershipFocusMock).not.toHaveBeenCalled();
      expect(layoutMock).not.toHaveBeenCalled();
      expect(fitMock).not.toHaveBeenCalled();

      setActive(false);
      flushSync();
      size = { w: 500, h: 400 };
      fitMock.mockImplementationOnce(() => {
        if (lastTerm) lastTerm.cols = 62;
      });
      observers[0]?.callback([], {} as ResizeObserver);
      vi.advanceTimersByTime(10_000);

      setActive(true);
      flushSync();
      expect(ownershipFocusMock).not.toHaveBeenCalled();
      expect(layoutMock).not.toHaveBeenCalled();

      frames.flush();
      expect(fitMock).toHaveBeenCalledTimes(1);
      expect(ownershipFocusMock).not.toHaveBeenCalled();
      expect(layoutMock).toHaveBeenCalledExactlyOnceWith({ rows: 24, cols: 62 }, undefined);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reclaims immediately on genuine viewer refocus or post-blur reveal using the current fitted size", async () => {
    const { default: TerminalCanvas } = await (
      await import("./TerminalCanvas")
    ).loadTerminalCanvas();
    const fakeClient = { sendTerminalInput: vi.fn() } as unknown as RenDaemonClient;
    const [active, setActive] = createSignal(true);
    mountHostSize = { w: 700, h: 400 };

    dispose = render(
      () => (
        <TerminalCanvas
          open
          active={active()}
          client={fakeClient}
          terminalId="t1"
          label="dev"
          keybar={false}
          autofocus
        />
      ),
      host,
    );

    frames.flush();
    ownershipFocusMock.mockClear();
    layoutMock.mockClear();
    fitMock.mockClear();

    window.dispatchEvent(new Event("blur"));
    lastTextarea?.dispatchEvent(new FocusEvent("blur"));
    lastTextarea?.dispatchEvent(new FocusEvent("focus"));
    expect(ownershipFocusMock).toHaveBeenCalledTimes(1);

    ownershipFocusMock.mockClear();
    setActive(false);
    flushSync();
    window.dispatchEvent(new Event("blur"));
    setActive(true);
    flushSync();
    expect(ownershipFocusMock).toHaveBeenCalledTimes(1);

    ownershipFocusMock.mockClear();
    layoutMock.mockClear();
    fitMock.mockClear();
    setActive(false);
    flushSync();
    window.dispatchEvent(new Event("blur"));
    size = { w: 500, h: 400 };
    fitMock.mockImplementationOnce(() => {
      if (lastTerm) lastTerm.cols = 62;
    });
    observers[0]?.callback([], {} as ResizeObserver);

    setActive(true);
    flushSync();
    expect(ownershipFocusMock).not.toHaveBeenCalled();
    expect(layoutMock).not.toHaveBeenCalled();

    frames.flush();
    expect(fitMock).toHaveBeenCalledTimes(1);
    expect(ownershipFocusMock).not.toHaveBeenCalled();
    expect(layoutMock).toHaveBeenCalledExactlyOnceWith({ rows: 24, cols: 62 }, { claim: true });
  });

  it("claims size once on first active reveal after a delayed create attaches while hidden, folding into any pending fit, and keeps later local reveals silent", async () => {
    const { default: TerminalCanvas } = await (
      await import("./TerminalCanvas")
    ).loadTerminalCanvas();
    const fakeClient = { sendTerminalInput: vi.fn() } as unknown as RenDaemonClient;
    const [active, setActive] = createSignal(true);
    const [startup, setStartup] = createSignal<TerminalStartup | undefined>({
      kind: "creating",
      input: createTerminalInputQueue(),
    });
    mountHostSize = { w: 700, h: 400 };

    dispose = render(
      () => (
        <TerminalCanvas
          open
          active={active()}
          client={fakeClient}
          startup={startup()}
          terminalId="t1"
          label="dev"
          keybar={false}
          autofocus={false}
        />
      ),
      host,
    );

    expect(attachMock).not.toHaveBeenCalled();
    setActive(false);
    flushSync();

    setStartup(undefined);
    flushSync();
    expect(attachMock).toHaveBeenCalledExactlyOnceWith(
      { rows: 24, cols: 80 },
      { foreground: false },
    );
    expect(ownershipFocusMock).not.toHaveBeenCalled();
    expect(layoutMock).not.toHaveBeenCalled();

    setActive(true);
    flushSync();
    expect(ownershipFocusMock).toHaveBeenCalledTimes(1);
    expect(layoutMock).not.toHaveBeenCalled();

    ownershipFocusMock.mockClear();
    setActive(false);
    flushSync();
    setActive(true);
    flushSync();
    expect(ownershipFocusMock).not.toHaveBeenCalled();
    expect(layoutMock).not.toHaveBeenCalled();

    dispose();
    dispose = null;
    attachMock.mockClear();
    ownershipFocusMock.mockClear();
    layoutMock.mockClear();
    fitMock.mockClear();
    observers.length = 0;
    size = { w: 700, h: 400 };

    const [active2, setActive2] = createSignal(true);
    const [startup2, setStartup2] = createSignal<TerminalStartup | undefined>({
      kind: "creating",
      input: createTerminalInputQueue(),
    });

    dispose = render(
      () => (
        <TerminalCanvas
          open
          active={active2()}
          client={fakeClient}
          startup={startup2()}
          terminalId="t2"
          label="dev"
          keybar={false}
          autofocus
        />
      ),
      host,
    );

    setActive2(false);
    flushSync();
    setStartup2(undefined);
    flushSync();
    expect(attachMock).toHaveBeenCalledExactlyOnceWith(
      { rows: 24, cols: 80 },
      { foreground: false },
    );

    size = { w: 500, h: 400 };
    fitMock.mockImplementationOnce(() => {
      if (lastTerm) lastTerm.cols = 62;
    });
    observers[0]?.callback([], {} as ResizeObserver);

    setActive2(true);
    flushSync();
    expect(ownershipFocusMock).not.toHaveBeenCalled();
    expect(layoutMock).not.toHaveBeenCalled();

    frames.flush();
    expect(fitMock).toHaveBeenCalledTimes(1);
    expect(ownershipFocusMock).not.toHaveBeenCalled();
    expect(layoutMock).toHaveBeenCalledExactlyOnceWith({ rows: 24, cols: 62 }, { claim: true });

    ownershipFocusMock.mockClear();
    layoutMock.mockClear();
    fitMock.mockClear();
    setActive2(false);
    flushSync();
    setActive2(true);
    flushSync();
    frames.flush();
    expect(ownershipFocusMock).not.toHaveBeenCalled();
    expect(layoutMock).not.toHaveBeenCalled();
    expect(fitMock).not.toHaveBeenCalled();
  });

  it("refits and syncs layout at unchanged host dimensions on renderer metrics fallback and DPR changes while deferring during rail glide and hidden state", async () => {
    const originalDpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
    let dpr = 1.1;
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      get: () => dpr,
    });
    const mediaListeners = new Map<string, Set<() => void>>();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: true,
      addEventListener: (_type: string, fn: () => void) => {
        let set = mediaListeners.get(query);
        if (!set) {
          set = new Set();
          mediaListeners.set(query, set);
        }
        set.add(fn);
      },
      removeEventListener: (_type: string, fn: () => void) => {
        mediaListeners.get(query)?.delete(fn);
      },
    }));

    try {
      const { default: TerminalCanvas } = await (
        await import("./TerminalCanvas")
      ).loadTerminalCanvas();
      const fakeClient = { sendTerminalInput: vi.fn() } as unknown as RenDaemonClient;
      const [active, setActive] = createSignal(true);
      const [railGliding, setRailGliding] = createSignal(false);
      mountHostSize = { w: 716, h: 570 };
      size = { w: 716, h: 570 };

      dispose = render(
        () => (
          <TerminalCanvas
            open
            active={active()}
            client={fakeClient}
            terminalId="t1"
            label="dev"
            keybar={false}
            autofocus={false}
            railGliding={railGliding()}
          />
        ),
        host,
      );

      fitMock.mockClear();
      layoutMock.mockClear();

      fitMock.mockImplementationOnce(() => {
        if (lastTerm) lastTerm.cols = 87;
      });
      lastCreateRendererOpts?.onMetricsChange?.();
      frames.flush();
      expect(fitMock).toHaveBeenCalledTimes(1);
      expect(layoutMock).toHaveBeenLastCalledWith({ rows: 24, cols: 87 }, undefined);

      fitMock.mockClear();
      layoutMock.mockClear();
      setRailGliding(true);
      flushSync();
      dpr = 1;
      for (const fn of mediaListeners.get("(resolution: 1.1dppx)") ?? []) fn();
      frames.flush();
      expect(fitMock).not.toHaveBeenCalled();

      fitMock.mockImplementationOnce(() => {
        if (lastTerm) lastTerm.cols = 84;
      });
      setRailGliding(false);
      flushSync();
      frames.flush();
      expect(fitMock).toHaveBeenCalledTimes(1);
      expect(layoutMock).toHaveBeenLastCalledWith({ rows: 24, cols: 84 }, undefined);

      fitMock.mockClear();
      layoutMock.mockClear();
      setActive(false);
      flushSync();
      dpr = 2;
      for (const fn of mediaListeners.get("(resolution: 1dppx)") ?? []) fn();
      frames.flush();
      expect(fitMock).not.toHaveBeenCalled();

      fitMock.mockImplementationOnce(() => {
        if (lastTerm) lastTerm.cols = 92;
      });
      setActive(true);
      flushSync();
      frames.flush();
      expect(fitMock).toHaveBeenCalledTimes(1);
      expect(layoutMock).toHaveBeenLastCalledWith({ rows: 24, cols: 92 }, undefined);
    } finally {
      if (originalDpr) Object.defineProperty(window, "devicePixelRatio", originalDpr);
    }
  });
});

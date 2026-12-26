import { createEffect, createSignal, onCleanup, untrack } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { RECONNECT_NOTICE_DELAY_MS } from "../../lib/pending";
import { bindSurface, setSurface } from "../../lib/surface";
import { createKeybarState } from "../../lib/terminals/terminalKeybar";
import type * as TerminalProtocol from "../../lib/terminals/terminalProtocol";
import type { TerminalPaneNotice } from "../../lib/terminals/terminalProtocol";
import { TerminalKeybar } from "./TerminalKeybar";
import type { TerminalRenderer } from "../../lib/terminals/terminalRenderer";
import { stubFrames } from "../../test/domStubs";

const fitMock = vi.fn();
const layoutMock = vi.fn();
const focusMock = vi.fn();
const attachMock = vi.fn();
const paletteMock = vi.fn();
const observers: Array<{ callback: ResizeObserverCallback; el: Element }> = [];
let keyHandler: ((e: KeyboardEvent) => boolean) | null = null;
let lastTextarea: HTMLTextAreaElement | null = null;
const [mockStatus, setMockStatus] = createSignal<
  { kind: "live" } | { kind: "exited" } | { kind: "error"; message: string }
>({
  kind: "live",
});

vi.mock("../../lib/terminals/terminalRenderer", () => ({
  bindTouchScroll: () => () => {},
  loadTerminalRenderer: async () => (el: HTMLElement) => {
    const root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
    root.replaceChildren();
    const textarea = document.createElement("textarea");
    textarea.className = "xterm-helper-textarea";
    root.append(textarea);
    lastTextarea = textarea;
    return {
      term: {
        rows: 24,
        cols: 80,
        options: { disableStdin: false },
        modes: { applicationCursorKeysMode: false },
        textarea,
        attachCustomKeyEventHandler(fn: (e: KeyboardEvent) => boolean) {
          keyHandler = fn;
        },
        onData() {},
        write(_data: string, cb?: () => void) {
          cb?.();
        },
        focus: focusMock,
        input() {},
        paste() {},
      },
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
      focus() {},
      palette: paletteMock,
      layout: layoutMock,
    }),
    createTerminalStream: (options: {
      open: () => boolean;
      client: () => unknown;
      screen: () => unknown;
      attach: (client: unknown, screen: unknown, onStatus: (status: unknown) => void) => () => void;
    }) => {
      createEffect(() => {
        const client = options.client();
        const screen = options.screen();
        if (!client || !screen || !untrack(options.open)) return;
        onCleanup(options.attach(client, screen, () => {}));
      });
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
    layoutMock.mockClear();
    focusMock.mockClear();
    attachMock.mockClear();
    paletteMock.mockClear();
    keyHandler = null;
    lastTextarea = null;
    setMockStatus({ kind: "live" });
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
    size = { w: 908, h: 400 };
    observer.callback([], {} as ResizeObserver);
    frames.flush();
    expect(fitMock).toHaveBeenCalledTimes(1);

    setRailGliding(false);
    frames.flush();
    expect(fitMock).toHaveBeenCalledTimes(2);
    expect(layoutMock).toHaveBeenCalledTimes(2);

    observer.callback([], {} as ResizeObserver);
    frames.flush();
    expect(fitMock).toHaveBeenCalledTimes(2);
    expect(layoutMock).toHaveBeenCalledTimes(2);

    setRailGliding(true);
    size = { w: 700, h: 400 };
    setRailGliding(false);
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

    const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(textarea).not.toBeNull();
    expect(document.activeElement).toBe(textarea);

    textarea.value = "rm -rf /tmp/demo";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));

    const heldEnterAfterOpen = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    textarea.dispatchEvent(heldEnterAfterOpen);
    expect(heldEnterAfterOpen.defaultPrevented).toBe(true);
    expect(onPaste).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));

    const submitEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    textarea.dispatchEvent(submitEnter);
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
    expect(leakedRepeat.defaultPrevented).toBe(true);

    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    const freshEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    host.dispatchEvent(freshEnter);
    expect(freshEnter.defaultPrevented).toBe(false);
  });

  it("pushes live ownership.palette() while attached, unsubscribes on disconnect and cleanup, and reattaches on reconnect", async () => {
    const unbindSurface = bindSurface(document, { location: { search: "" } }, null);
    const { default: TerminalCanvas } = await (
      await import("./TerminalCanvas")
    ).loadTerminalCanvas();
    const fakeClient = {} as RenDaemonClient;
    const [client, setClient] = createSignal<RenDaemonClient | null>(fakeClient);

    dispose = render(
      () => (
        <TerminalCanvas
          open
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
    expect(paletteMock).toHaveBeenCalledTimes(1);

    setClient(null);
    setSurface("slate", null);
    expect(paletteMock).toHaveBeenCalledTimes(1);

    setClient(fakeClient);
    expect(attachMock).toHaveBeenCalledTimes(2);
    setSurface("amoled", null);
    expect(paletteMock).toHaveBeenCalledTimes(2);

    dispose();
    dispose = null;
    setSurface("slate", null);
    expect(paletteMock).toHaveBeenCalledTimes(2);

    unbindSurface();
  });

  it("hands focus via onExitFocus and exits via presence when NoticeDismiss closes a focused exited notice", async () => {
    vi.useFakeTimers();
    try {
      const { default: TerminalCanvas } = await (
        await import("./TerminalCanvas")
      ).loadTerminalCanvas();
      const onExitFocus = vi.fn();
      setMockStatus({ kind: "exited" });

      dispose = render(
        () => (
          <TerminalCanvas
            open
            client={{} as RenDaemonClient}
            terminalId="t1"
            label="dev"
            keybar={false}
            autofocus={false}
            onExitFocus={onExitFocus}
          />
        ),
        host,
      );

      const notice = host.querySelector<HTMLElement>("[data-floating-notice]")!;
      expect(notice).not.toBeNull();
      expect(notice.getAttribute("data-state")).toBe("open");

      const dismissBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Dismiss notice"]',
      )!;
      expect(dismissBtn).not.toBeNull();
      dismissBtn.focus();
      dismissBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
      await Promise.resolve();

      expect(onExitFocus).toHaveBeenCalledTimes(1);
      expect(notice.getAttribute("data-state")).toBe("closed");
      expect(notice.inert).toBe(true);

      vi.advanceTimersByTime(PRESENCE_EXIT_MS);
      expect(host.querySelector('button[aria-label="Dismiss notice"]')).toBeNull();
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("animates standalone reconnect and stream error notices with presence and publishes pane notices when hosted", async () => {
    vi.useFakeTimers();
    try {
      const { default: TerminalCanvas } = await (
        await import("./TerminalCanvas")
      ).loadTerminalCanvas();
      const fakeClient = {} as RenDaemonClient;
      const [client, setClient] = createSignal<RenDaemonClient | null>(null);

      dispose = render(
        () => (
          <TerminalCanvas
            open
            client={client()}
            terminalId="t1"
            label="dev"
            keybar={false}
            autofocus={false}
          />
        ),
        host,
      );

      expect(host.querySelector("[data-floating-notice]")).toBeNull();
      vi.advanceTimersByTime(RECONNECT_NOTICE_DELAY_MS);
      const reconnecting = host.querySelector<HTMLElement>("[data-floating-notice]")!;
      expect(reconnecting).not.toBeNull();
      expect(reconnecting.textContent).toContain("Reconnecting…");

      setClient(fakeClient);
      expect(reconnecting.getAttribute("data-state")).toBe("closed");
      expect(reconnecting.inert).toBe(true);
      vi.advanceTimersByTime(PRESENCE_EXIT_MS);
      expect(host.querySelector("[data-floating-notice]")).toBeNull();

      dispose();
      dispose = null;

      const published: Array<TerminalPaneNotice | null> = [];
      setMockStatus({ kind: "error", message: "Stream closed" });
      dispose = render(
        () => (
          <TerminalCanvas
            open
            client={fakeClient}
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

      setMockStatus({ kind: "exited" });
      expect(published.at(-1)?.kind).toBe("exited");
      expect(published.at(-1)?.message).toBe("Process exited");

      published.at(-1)?.dismiss?.();
      expect(published.at(-1)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalRenderer } from "../../lib/terminals/terminalRenderer";
import { stubFrames } from "../../test/domStubs";

const fitMock = vi.fn();
const layoutMock = vi.fn();
const observers: Array<{ callback: ResizeObserverCallback; el: Element }> = [];

vi.mock("../../lib/terminals/terminalRenderer", () => ({
  bindTouchScroll: () => () => {},
  loadTerminalRenderer: async () => () =>
    ({
      term: {
        rows: 24,
        cols: 80,
        options: { disableStdin: false },
        modes: { applicationCursorKeysMode: false },
        textarea: document.createElement("textarea"),
        attachCustomKeyEventHandler() {},
        onData() {},
        write(_data: string, cb?: () => void) {
          cb?.();
        },
        focus() {},
        input() {},
        paste() {},
      },
      fit: {
        fit: fitMock,
      },
      dispose() {},
    }) as unknown as TerminalRenderer,
}));

vi.mock("../../lib/terminals/terminalProtocol", () => ({
  attachTerminal: () => () => {},
  createTerminalOwnership: () => ({
    attach() {},
    input() {},
    focus() {},
    layout: layoutMock,
  }),
  createTerminalStream: () => ({
    status: () => ({ kind: "live" }),
    live: () => true,
  }),
  encodeTerminalKey: () => "",
  toControlInput: (s: string) => s,
}));

describe("TerminalCanvas fit deduplication", () => {
  let host: HTMLDivElement;
  let dispose: (() => void) | null = null;
  let size = { w: 700, h: 400 };
  let frames: ReturnType<typeof stubFrames>;

  beforeEach(() => {
    fitMock.mockClear();
    layoutMock.mockClear();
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
});

import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubFrames } from "../../test/domStubs";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;
let frames: ReturnType<typeof stubFrames>;

function setMetrics(
  el: HTMLElement,
  metrics: { scrollTop: number; scrollHeight: number; clientHeight: number },
) {
  Object.defineProperty(el, "scrollTop", { value: metrics.scrollTop, configurable: true });
  Object.defineProperty(el, "scrollHeight", { value: metrics.scrollHeight, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: metrics.clientHeight, configurable: true });
}

beforeEach(() => {
  frames = stubFrames();
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("SettingsScroll", () => {
  it("switches attachScrollFade to the active .view scroller at max-height: 420px and respects hidden", () => {
    let short = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal("matchMedia", (query: string) => ({
      get matches() {
        return query === "(max-height: 420px)" && short;
      },
      media: query,
      addEventListener: (_type: string, listener: () => void) => {
        if (query === "(max-height: 420px)") listeners.add(listener);
      },
      removeEventListener: (_type: string, listener: () => void) => {
        listeners.delete(listener);
      },
    }));

    const [hidden, setHidden] = createSignal(false);
    let viewEl!: HTMLDivElement;
    let scrollEl!: HTMLDivElement;
    dispose = render(
      () => (
        <div ref={(el) => (viewEl = el)} class={parts.view}>
          <SettingsScroll
            ref={(el) => (scrollEl = el)}
            hidden={hidden()}
            tabindex={0}
            role="region"
            aria-label="Shortcuts"
          >
            <div>Content</div>
          </SettingsScroll>
        </div>
      ),
      host,
    );

    setMetrics(scrollEl, { scrollTop: 40, scrollHeight: 400, clientHeight: 200 });
    setMetrics(viewEl, { scrollTop: 40, scrollHeight: 400, clientHeight: 200 });
    frames.flush();
    expect(scrollEl.getAttribute("data-scroll-fade")).toBe("y");
    expect(viewEl.getAttribute("data-scroll-fade")).toBeNull();

    short = true;
    for (const listener of listeners) listener();
    flush();
    frames.flush();
    expect(scrollEl.getAttribute("data-scroll-fade")).toBeNull();
    expect(viewEl.getAttribute("data-scroll-fade")).toBe("y");

    setHidden(true);
    flush();
    frames.flush();
    expect(viewEl.getAttribute("data-scroll-fade")).toBeNull();

    setHidden(false);
    flush();
    frames.flush();
    expect(viewEl.getAttribute("data-scroll-fade")).toBe("y");

    short = false;
    for (const listener of listeners) listener();
    flush();
    frames.flush();
    expect(viewEl.getAttribute("data-scroll-fade")).toBeNull();
    expect(scrollEl.getAttribute("data-scroll-fade")).toBe("y");
  });
});

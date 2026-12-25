import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindOverlay } from "../../lib/interaction/overlay";
import type { TimelineSearch } from "../../lib/timeline/timelineSearch";
import { stubMatchMedia } from "../../test/domStubs";
import { TimelineSearchBar } from "./TimelineSearchBar";
import { measureTopOverlaysBottom } from "./timelineSearchView";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));

function fakeSearch(): TimelineSearch {
  const [query, setQuery] = createSignal("");
  return {
    query,
    setQuery,
    state: () => ({ phase: "idle", results: null, active: null, error: null }),
    step: vi.fn(),
    retry: vi.fn(),
    reset: vi.fn(),
    resume: vi.fn(),
    suspend: vi.fn(),
    refresh: vi.fn(),
    reconcile: vi.fn(),
  } as unknown as TimelineSearch;
}

function TestTransientMenu(props: { onClose: () => void }) {
  bindOverlay({
    modal: false,
    contains: () => false,
    onClose: () => props.onClose(),
  });
  return <div data-test-menu="" />;
}

describe("TimelineSearchBar overlay persistence and focus return", () => {
  it("stays open when a transient popover opens above it and closes top-first on Escape", async () => {
    stubMatchMedia((q) => q === "(prefers-reduced-motion: reduce)");
    const [open, setOpen] = createSignal(true);
    const [menuOpen, setMenuOpen] = createSignal(false);
    const search = fakeSearch();
    dispose = render(
      () => (
        <>
          <TimelineSearchBar
            open={open()}
            motion="none"
            search={search}
            onClose={() => setOpen(false)}
            barRef={() => {}}
          />
          <Show when={menuOpen()}>
            <TestTransientMenu onClose={() => setMenuOpen(false)} />
          </Show>
        </>
      ),
      document.body,
    );

    await frame();
    const searchEl = document.querySelector("search");
    expect(searchEl).not.toBeNull();
    expect(searchEl?.getAttribute("role")).toBeNull();
    expect(searchEl?.getAttribute("aria-label")).toBe("Search this thread");
    setMenuOpen(true);
    expect(document.querySelector("search")).not.toBeNull();
    expect(document.querySelector("[data-test-menu]")).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector("[data-test-menu]")).toBeNull();
    expect(document.querySelector("search")).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector("search")).toBeNull();
  });

  it("returns focus to visible opener directly, falls back to timeline region when opener scrolled offscreen, and does not steal external focus", async () => {
    stubMatchMedia((q) => q === "(prefers-reduced-motion: reduce)");
    const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
    Object.defineProperty(HTMLElement.prototype, "offsetParent", {
      configurable: true,
      get(this: HTMLElement) {
        return this.isConnected ? this.parentElement : null;
      },
    });
    try {
      const main = document.createElement("main");
      const scroll = document.createElement("div");
      scroll.tabIndex = 0;
      scroll.setAttribute("role", "region");
      scroll.setAttribute("aria-label", "Thread messages");
      scroll.setAttribute("data-timeline-scroll", "");
      vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));

      const opener = document.createElement("button");
      opener.textContent = "Message button";
      let openerRect = new DOMRect(40, 120, 100, 32);
      vi.spyOn(opener, "getBoundingClientRect").mockImplementation(() => openerRect);

      const outside = document.createElement("button");
      outside.textContent = "Composer button";

      const barHost = document.createElement("div");
      scroll.append(opener);
      main.append(barHost, scroll, outside);
      document.body.append(main);

      const [open, setOpen] = createSignal(false);
      const search = fakeSearch();
      dispose = render(
        () => (
          <TimelineSearchBar
            open={open()}
            motion="none"
            search={search}
            onClose={() => setOpen(false)}
            barRef={() => {}}
            scrollEl={() => scroll}
            bottomInset={() => 80}
          />
        ),
        barHost,
      );

      opener.focus();
      setOpen(true);
      await frame();
      expect(document.activeElement?.tagName).toBe("INPUT");

      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(document.activeElement).toBe(opener);

      opener.focus();
      setOpen(true);
      await frame();
      openerRect = new DOMRect(40, -240, 100, 32);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(document.activeElement).toBe(scroll);

      const jumpBtn = document.createElement("button");
      jumpBtn.setAttribute("data-timeline-jump", "");
      vi.spyOn(jumpBtn, "getBoundingClientRect").mockReturnValue(new DOMRect(382, 460, 36, 36));
      main.append(jumpBtn);
      openerRect = new DOMRect(360, 470, 80, 32);
      opener.focus();
      setOpen(true);
      await frame();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(document.activeElement).toBe(scroll);

      openerRect = new DOMRect(40, 470, 100, 32);
      opener.focus();
      setOpen(true);
      await frame();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(document.activeElement).toBe(opener);
      jumpBtn.remove();

      openerRect = new DOMRect(40, 120, 100, 32);
      opener.focus();
      setOpen(true);
      await frame();
      outside.focus();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(document.activeElement).toBe(outside);
    } finally {
      if (offsetParent) Object.defineProperty(HTMLElement.prototype, "offsetParent", offsetParent);
    }
  });

  it("accounts for overlaid WorktreeSetupBanner and FloatingNotice height in measureTopOverlaysBottom", () => {
    const main = document.createElement("main");
    const scroll = document.createElement("div");
    vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 800, 600));
    const setupBanner = document.createElement("div");
    setupBanner.setAttribute("data-worktree-setup", "failed");
    vi.spyOn(setupBanner, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 48, 500, 180));
    const notice = document.createElement("div");
    notice.setAttribute("data-floating-notice", "");
    vi.spyOn(notice, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 60, 300, 44));
    main.append(setupBanner, notice, scroll);
    document.body.append(main);

    expect(measureTopOverlaysBottom(scroll)).toBe(228);
    setupBanner.setAttribute("inert", "");
    expect(measureTopOverlaysBottom(scroll)).toBe(104);
  });

  it("exposes search error reasons in accessible status text and returns focus to the input on Retry", async () => {
    stubMatchMedia((q) => q === "(prefers-reduced-motion: reduce)");
    const [query, setQuery] = createSignal("needle");
    const [state, setState] = createSignal<{
      phase: "idle" | "searching" | "loading" | "ready" | "error";
      results: null;
      active: null;
      error: string | null;
    }>({
      phase: "error",
      results: null,
      active: null,
      error: "Connection lost",
    });
    const retry = vi.fn(() => {
      setState({ phase: "searching", results: null, active: null, error: null });
    });
    const search = {
      query,
      setQuery,
      state,
      step: vi.fn(),
      retry,
      reset: vi.fn(),
      resume: vi.fn(),
      suspend: vi.fn(),
      refresh: vi.fn(),
      reconcile: vi.fn(),
    } as unknown as TimelineSearch;

    dispose = render(
      () => (
        <TimelineSearchBar
          open
          motion="none"
          search={search}
          onClose={() => {}}
          barRef={() => {}}
        />
      ),
      document.body,
    );

    const status = document.querySelector<HTMLElement>('[role="status"]')!;
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Find in thread"]')!;
    const retryBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Retry",
    )!;

    expect(status.textContent).toContain("Search failed");
    expect(status.textContent).toContain("Connection lost");
    expect(status.getAttribute("data-tooltip-overflow")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe(status.id);
    expect(retryBtn.getAttribute("aria-describedby")).toBe(status.id);

    retryBtn.focus();
    retryBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect(retry).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(input);

    const repeatEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(repeatEnter);
    expect(repeatEnter.defaultPrevented).toBe(true);
    expect(search.step).not.toHaveBeenCalled();
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
  });
});

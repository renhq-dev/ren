import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PREVIEW_FOCUS_SETTLE_MS,
  PREVIEW_HOVER_DELAY_MS,
  PREVIEW_LEAVE_DELAY_MS,
  SHARED_HOVER_CHANNEL,
} from "../../lib/interaction/linkPreview";
import { defaultHostRuntime, HostRuntimeContext } from "../../lib/hostRuntime";
import { setThreadLinkHandler } from "../../lib/threads/threadLinks";
import { LinkPreview } from "./LinkPreview";
import { stubMatchMedia } from "../../test/domStubs";

let host: HTMLDivElement;
let scrollEl: HTMLDivElement;
let linkEl: HTMLAnchorElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  stubMatchMedia((q) => q === "(any-hover: hover)");
  host = document.createElement("div");
  scrollEl = document.createElement("div");
  const scope = document.createElement("div");
  scope.dataset.selectable = "true";
  linkEl = document.createElement("a");
  linkEl.href = "https://example.com/docs";
  linkEl.textContent = "Docs";
  linkEl.getClientRects = () => [new DOMRect(80, 200, 60, 18)] as unknown as DOMRectList;
  linkEl.getBoundingClientRect = () => new DOMRect(80, 200, 60, 18);
  scope.append(linkEl);
  scrollEl.append(scope);
  host.append(scrollEl);
  document.body.append(host);
  dispose = render(() => <LinkPreview root={() => scrollEl} />, host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  SHARED_HOVER_CHANNEL.deactivate(() => {}, null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const preview = () => document.querySelector<HTMLElement>("[data-kind='external']");
const hoverLink = () =>
  linkEl.dispatchEvent(
    new PointerEvent("pointerover", { bubbles: true, clientY: 208, pointerType: "mouse" }),
  );

describe("LinkPreview", () => {
  it("adds pointer and scroll handling only while a hover device is connected", () => {
    dispose?.();
    host.append(scrollEl);
    const query = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", () => query);
    const listen = vi.spyOn(window, "addEventListener");
    const find = vi.spyOn(linkEl, "closest");
    dispose = render(() => <LinkPreview root={() => scrollEl} />, host);
    hoverLink();
    expect(find).not.toHaveBeenCalled();
    expect(listen.mock.calls.some(([event]) => event === "scroll")).toBe(false);
    query.matches = true;
    query.dispatchEvent(new Event("change"));
    hoverLink();
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    flush();
    expect(preview()?.dataset.state).toBe("open");
    query.matches = false;
    query.dispatchEvent(new Event("change"));
    flush();
    expect(preview()).toBeNull();
    find.mockClear();
    hoverLink();
    expect(find).not.toHaveBeenCalled();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    linkEl.focus();
    vi.advanceTimersByTime(PREVIEW_FOCUS_SETTLE_MS);
    flush();
    expect(preview()?.dataset.state).toBe("open");
    scrollEl.dispatchEvent(new Event("scroll"));
    flush();
    expect(preview()).toBeNull();
    expect(listen.mock.calls.filter(([event]) => event === "scroll")).toHaveLength(1);
  });

  it("gates pointerover during active scroll plus 250ms cooldown and resumes afterward", () => {
    const closestSpy = vi.spyOn(linkEl, "closest");
    const rectsSpy = vi.spyOn(linkEl, "getClientRects");

    scrollEl.dispatchEvent(new Event("scroll", { bubbles: false }));
    hoverLink();
    vi.advanceTimersByTime(249);
    scrollEl.dispatchEvent(new Event("scroll", { bubbles: false }));
    vi.advanceTimersByTime(249);
    hoverLink();
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS + 20);
    expect(preview()).toBeNull();
    expect(closestSpy).not.toHaveBeenCalled();
    expect(rectsSpy).not.toHaveBeenCalled();

    hoverLink();
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    flush();
    expect(preview()?.dataset.state).toBe("open");
    expect(closestSpy).toHaveBeenCalled();
  });

  it("dismisses an open preview on scroll or wheel and refuses to reopen until 250ms cooldown expires", () => {
    hoverLink();
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    flush();
    expect(preview()?.dataset.state).toBe("open");

    scrollEl.dispatchEvent(new Event("scroll", { bubbles: false }));
    flush();
    expect(preview()).toBeNull();

    hoverLink();
    vi.advanceTimersByTime(249);
    flush();
    expect(preview()).toBeNull();

    vi.advanceTimersByTime(1);
    hoverLink();
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    flush();
    expect(preview()?.dataset.state).toBe("open");

    window.dispatchEvent(new WheelEvent("wheel", { deltaY: 24 }));
    flush();
    expect(preview()).toBeNull();
    hoverLink();
    vi.advanceTimersByTime(249);
    flush();
    expect(preview()).toBeNull();

    vi.advanceTimersByTime(1);
    hoverLink();
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    flush();
    expect(preview()?.dataset.state).toBe("open");
  });

  it("opens on Tab focus even when scrolling into view fires inside the 250ms hover cooldown", () => {
    const origMatches = linkEl.matches.bind(linkEl);
    vi.spyOn(linkEl, "matches").mockImplementation((sel) =>
      sel === ":focus-visible" ? true : origMatches(sel),
    );

    linkEl.focus();
    linkEl.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    vi.advanceTimersByTime(Math.floor(PREVIEW_FOCUS_SETTLE_MS / 2));
    scrollEl.dispatchEvent(new Event("scroll", { bubbles: false }));
    vi.advanceTimersByTime(PREVIEW_FOCUS_SETTLE_MS);
    flush();
    expect(preview()?.dataset.state).toBe("open");
  });

  it("closes after leaving the link without bubble hover-lock, dismisses on Escape, and opens on keyboard focus without hover capability", () => {
    hoverLink();
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    flush();
    const bubble = preview()!;
    expect(bubble.dataset.state).toBe("open");

    linkEl.dispatchEvent(
      new PointerEvent("pointerout", {
        bubbles: true,
        relatedTarget: document.body,
        pointerType: "mouse",
      }),
    );
    vi.advanceTimersByTime(PREVIEW_LEAVE_DELAY_MS);
    flush();
    expect(bubble.dataset.state).toBe("closed");

    hoverLink();
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    flush();
    expect(bubble.dataset.state).toBe("open");

    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.body.dispatchEvent(esc);
    flush();
    expect(esc.defaultPrevented).toBe(true);
    expect(preview()).toBeNull();

    stubMatchMedia(() => false);
    const origMatches = linkEl.matches.bind(linkEl);
    vi.spyOn(linkEl, "matches").mockImplementation((sel) =>
      sel === ":focus-visible" ? true : origMatches(sel),
    );
    linkEl.focus();
    linkEl.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    vi.advanceTimersByTime(PREVIEW_FOCUS_SETTLE_MS);
    flush();
    expect(preview()?.dataset.state).toBe("open");
  });

  it("keeps pass-through preview open across the transit bridge and over the bubble, then closes cleanly once pointer moves away", () => {
    hoverLink();
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    flush();
    const bubble = preview()!;
    expect(bubble.dataset.state).toBe("open");
    bubble.getBoundingClientRect = () => new DOMRect(80, 168, 180, 26);

    linkEl.dispatchEvent(
      new PointerEvent("pointerout", {
        bubbles: true,
        relatedTarget: scrollEl,
        clientX: 110,
        clientY: 197,
        pointerType: "mouse",
      }),
    );
    scrollEl.dispatchEvent(
      new PointerEvent("pointerover", {
        bubbles: true,
        relatedTarget: linkEl,
        clientX: 110,
        clientY: 197,
        pointerType: "mouse",
      }),
    );
    document.body.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        clientX: 130,
        clientY: 180,
        pointerType: "mouse",
      }),
    );
    vi.advanceTimersByTime(PREVIEW_LEAVE_DELAY_MS + 200);
    flush();
    expect(bubble.dataset.state).toBe("open");

    document.body.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        clientX: 400,
        clientY: 180,
        pointerType: "mouse",
      }),
    );
    vi.advanceTimersByTime(PREVIEW_LEAVE_DELAY_MS);
    flush();
    expect(bubble.dataset.state).toBe("closed");
    vi.advanceTimersByTime(100);
    flush();
    expect(preview()).toBeNull();
  });

  it("works globally across open modal dialogs while ignoring inert subtrees, and repositions when sibling media shifts layout", () => {
    dispose?.();
    dispose = null;
    host.append(scrollEl);

    const main = document.createElement("main");
    const siblingImg = document.createElement("img");
    const bgScope = document.createElement("div");
    bgScope.dataset.selectable = "true";
    const bgLink = document.createElement("a");
    bgLink.href = "https://bg.example.com/guide";
    bgLink.textContent = "Guide";
    let bgTop = 200;
    bgLink.getClientRects = () => [new DOMRect(80, bgTop, 60, 18)] as unknown as DOMRectList;
    bgLink.getBoundingClientRect = () => new DOMRect(80, bgTop, 60, 18);
    bgScope.append(bgLink);
    main.append(siblingImg, bgScope);

    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    const modalScope = document.createElement("div");
    modalScope.dataset.selectable = "true";
    const modalLink = document.createElement("a");
    modalLink.href = "https://modal.example.com/run";
    modalLink.textContent = "Run";
    modalLink.getClientRects = () => [new DOMRect(120, 240, 60, 18)] as unknown as DOMRectList;
    modalLink.getBoundingClientRect = () => new DOMRect(120, 240, 60, 18);
    modalScope.append(modalLink);
    modal.append(modalScope);

    const previewHost = document.createElement("div");
    document.body.append(main, modal, previewHost);

    main.setAttribute("inert", "");
    dispose = render(() => <LinkPreview />, previewHost);

    expect(bgLink.isConnected).toBe(true);
    bgLink.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, clientY: 208, pointerType: "mouse" }),
    );
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    expect(preview()).toBeNull();

    modalLink.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, clientY: 248, pointerType: "mouse" }),
    );
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    flush();
    expect(preview()?.dataset.state).toBe("open");
    expect(preview()?.textContent).toContain("modal.example.com");

    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    modalLink.dispatchEvent(esc);
    flush();
    expect(esc.defaultPrevented).toBe(true);
    expect(preview()).toBeNull();

    main.removeAttribute("inert");
    const origMatches = bgLink.matches.bind(bgLink);
    vi.spyOn(bgLink, "matches").mockImplementation((sel) =>
      sel === ":focus-visible" ? true : origMatches(sel),
    );
    bgLink.focus();
    bgLink.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    vi.advanceTimersByTime(PREVIEW_FOCUS_SETTLE_MS);
    flush();
    const bubble = preview()!;
    expect(bubble.dataset.state).toBe("open");
    const topBefore = bubble.style.top;

    bgTop = 320;
    siblingImg.dispatchEvent(new Event("load", { bubbles: false }));
    vi.advanceTimersByTime(20);
    flush();
    expect(bubble.style.top).not.toBe(topBefore);
  });

  it("renders a compact HostTag inside cross-host thread link previews without creating focusable descendants and tracks primary status", () => {
    dispose?.();
    dispose = null;
    host.append(scrollEl);
    const [primaryTone, setPrimaryTone] = createSignal<"connecting" | "online">("connecting");
    const clearHandler = setThreadLinkHandler({
      resolve: (ref) => ref,
      follow: () => {},
      describe: (ref) =>
        ref === "primary-child"
          ? {
              title: "Primary child",
              detail: "Working",
              glyph: null,
              hostId: null,
              hostLabel: "Studio",
            }
          : {
              title: "Remote worker",
              detail: "Working",
              glyph: null,
              hostId: "srv_gpu",
              hostLabel: "GPU Box",
            },
    });
    try {
      dispose = render(
        () => (
          <HostRuntimeContext
            value={{
              ...defaultHostRuntime,
              multiHostActive: () => true,
              hostLabel: (id) => (id === null ? "Studio" : "GPU Box"),
              hostStatus: (id) =>
                id === null
                  ? primaryTone() === "connecting"
                    ? { tone: "connecting", label: "Connecting…" }
                    : { tone: "online", label: "Online" }
                  : { tone: "retrying", label: "Retrying in 4s" },
              hostRawTarget: (id) => (id === null ? null : "wss://gpu.tail9f82a.ts.net:6768"),
            }}
          >
            <LinkPreview root={() => scrollEl} />
          </HostRuntimeContext>
        ),
        host,
      );
      const remoteBtn = document.createElement("button");
      remoteBtn.className = "ren-thread-link";
      remoteBtn.dataset.threadId = "srv_gpu:t1";
      remoteBtn.textContent = "Remote worker";
      remoteBtn.getClientRects = () => [new DOMRect(80, 200, 120, 18)] as unknown as DOMRectList;
      remoteBtn.getBoundingClientRect = () => new DOMRect(80, 200, 120, 18);

      const primaryBtn = document.createElement("button");
      primaryBtn.className = "ren-thread-link";
      primaryBtn.dataset.threadId = "primary-child";
      primaryBtn.textContent = "Primary child";
      primaryBtn.getClientRects = () => [new DOMRect(80, 230, 120, 18)] as unknown as DOMRectList;
      primaryBtn.getBoundingClientRect = () => new DOMRect(80, 230, 120, 18);
      scrollEl.append(remoteBtn, primaryBtn);

      remoteBtn.dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true, clientY: 208, pointerType: "mouse" }),
      );
      vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
      flush();
      const remoteBubble = document.querySelector<HTMLElement>("[data-kind='thread']")!;
      expect(remoteBubble.hasAttribute("inert")).toBe(true);
      expect(remoteBubble.querySelectorAll("[tabindex]")).toHaveLength(0);
      const remoteTag = remoteBubble.querySelector<HTMLElement>("[data-host-tag]")!;
      expect(remoteTag.textContent).toBe("GPU Box");
      expect(remoteTag.dataset.tone).toBe("retrying");

      primaryBtn.dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true, clientY: 238, pointerType: "mouse" }),
      );
      flush();
      const primaryTag = document.querySelector<HTMLElement>(
        "[data-kind='thread'] [data-host-tag]",
      )!;
      expect(primaryTag.textContent).toBe("Studio");
      expect(primaryTag.dataset.tone).toBe("connecting");
      expect(document.querySelectorAll("[data-kind='thread'] [tabindex]")).toHaveLength(0);

      setPrimaryTone("online");
      flush();
      expect(primaryTag.dataset.tone).toBeUndefined();
    } finally {
      clearHandler();
    }
  });
});

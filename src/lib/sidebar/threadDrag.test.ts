import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTO_SCROLL_EDGE_PX,
  computeAutoScrollVelocity,
  MOUSE_DRAG_THRESHOLD_PX,
} from "../motion/pointerDrag";
import {
  computeFolderInsertTarget,
  createSidebarDragController,
  isSameThreadBucket,
  SPRING_LOAD_EXPAND_MS,
  TOUCH_LONG_PRESS_MS,
  TOUCH_SLOP_PX,
  type SidebarDragSnapshot,
  type ThreadDropBucket,
} from "./threadDrag";
import { must } from "../../test/assert";
import { FakeAnimatable } from "../../test/waapi";

class NodeStub extends EventTarget {
  parentElement: NodeStub | null = null;
  children: NodeStub[] = [];
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  tagName = "DIV";
  isConnected = true;
  scrollTop = 0;
  scrollHeight = 400;
  clientHeight = 400;
  rect = { left: 0, right: 240, top: 0, bottom: 400, width: 240, height: 400 };
  capturedPointer: number | null = null;
  private selectors = new Set<string>();

  constructor(tag = "DIV", selectors: string[] = []) {
    super();
    this.tagName = tag;
    for (const s of selectors) this.selectors.add(s);
  }

  append(...nodes: NodeStub[]): this {
    for (const n of nodes) {
      n.parentElement = this;
      this.children.push(n);
    }
    return this;
  }

  contains(other: NodeStub | null): boolean {
    for (let cur = other; cur; cur = cur.parentElement) if (cur === this) return true;
    return false;
  }

  matches(selector: string): boolean {
    for (const part of selector.split(",").map((s) => s.trim())) {
      if (this.selectors.has(part)) return true;
      if (part === "aside" && this.tagName === "ASIDE") return true;
      if (part === "[data-drag-kind]" && "dragKind" in this.dataset) return true;
      if (part === "[data-drag-ignore]" && "dragIgnore" in this.dataset) return true;
      if (part === "button[data-arm]" && this.tagName === "BUTTON" && "arm" in this.dataset)
        return true;
      if (part === '[data-section="folders"]' && this.dataset.section === "folders") return true;
      if (part === '[data-section="pinned"]' && this.dataset.section === "pinned") return true;
      if (part === '[data-section="inbox"]' && this.dataset.section === "inbox") return true;
      if (
        part === '[data-drop-zone="folder"][data-folder-id]' &&
        this.dataset.dropZone === "folder" &&
        "folderId" in this.dataset
      )
        return true;
      if (part === '[data-drop-zone="pinned"]' && this.dataset.dropZone === "pinned") return true;
      if (part === '[data-drop-zone="inbox"]' && this.dataset.dropZone === "inbox") return true;
      if (part === '[data-expand-section="folders"]' && this.dataset.expandSection === "folders")
        return true;
      const keyMatch = part.match(/^\[data-drag-key="(.+)"\]$/);
      if (keyMatch && this.dataset.dragKey === keyMatch[1]) return true;
    }
    return false;
  }

  closest(selector: string): NodeStub | null {
    if (this.matches(selector)) return this;
    for (let cur = this.parentElement; cur; cur = cur.parentElement) {
      if (cur.matches(selector)) return cur;
    }
    return null;
  }

  querySelectorAll(selector: string): NodeStub[] {
    const found: NodeStub[] = [];
    const visit = (node: NodeStub) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }

  querySelector(selector: string): NodeStub | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  getBoundingClientRect() {
    return this.rect;
  }

  setPointerCapture(id: number) {
    this.capturedPointer = id;
  }

  releasePointerCapture(id: number) {
    if (this.capturedPointer === id) this.capturedPointer = null;
  }
}

describe("threadDrag pure geometry and predicates", () => {
  it("computes auto-scroll velocity inside top and bottom edge bands and stops at scroll bounds", () => {
    const scrollRect = { left: 0, right: 260, top: 50, bottom: 450, height: 400 };
    expect(computeAutoScrollVelocity(100, 200, scrollRect, 100, 900, 400)).toBe(0);
    expect(
      computeAutoScrollVelocity(100, 50 + AUTO_SCROLL_EDGE_PX - 1, scrollRect, 0, 900, 400),
    ).toBe(0);
    expect(computeAutoScrollVelocity(100, 55, scrollRect, 120, 900, 400)).toBeLessThan(0);
    expect(computeAutoScrollVelocity(100, 445, scrollRect, 120, 900, 400)).toBeGreaterThan(0);
    expect(computeAutoScrollVelocity(100, 455, scrollRect, 120, 900, 400)).toBe(0);
    expect(computeAutoScrollVelocity(100, 40, scrollRect, 120, 900, 400)).toBe(0);
    expect(computeAutoScrollVelocity(100, 445, scrollRect, 500, 900, 400)).toBe(0);
    expect(computeAutoScrollVelocity(400, 55, scrollRect, 120, 900, 400)).toBe(0);
    expect(computeAutoScrollVelocity(100, 55, scrollRect, 0, 300, 400)).toBe(0);
  });

  it("computes folder insertion slots, skips no-op slots, and rejects out-of-bounds pointers", () => {
    const listRect = { left: 0, right: 240, top: 0 };
    const folders = [
      { top: 100, bottom: 132, height: 32 },
      { top: 134, bottom: 166, height: 32 },
      { top: 168, bottom: 200, height: 32 },
    ];
    expect(computeFolderInsertTarget(100, 105, listRect, folders, 0)).toBeNull();
    expect(computeFolderInsertTarget(100, 130, listRect, folders, 0)).toBeNull();
    expect(computeFolderInsertTarget(100, 160, listRect, folders, 0)).toEqual({
      kind: "folder-slot",
      insertIndex: 2,
      targetIndex: 1,
      indicatorY: 167,
    });
    expect(computeFolderInsertTarget(100, 195, listRect, folders, 0)).toEqual({
      kind: "folder-slot",
      insertIndex: 3,
      targetIndex: 2,
      indicatorY: 201,
    });
    expect(computeFolderInsertTarget(100, 105, listRect, folders, 2)).toEqual({
      kind: "folder-slot",
      insertIndex: 0,
      targetIndex: 0,
      indicatorY: 99,
    });
    expect(computeFolderInsertTarget(320, 105, listRect, folders, 2)).toBeNull();
    expect(computeFolderInsertTarget(100, 40, listRect, folders, 2)).toBeNull();
    expect(computeFolderInsertTarget(100, 215, listRect, folders, 0)).toBeNull();
    expect(computeFolderInsertTarget(100, 105, listRect, [must(folders[0])], 0)).toBeNull();
  });

  it("checks same-bucket identity for threads", () => {
    expect(isSameThreadBucket({ kind: "pinned" }, { kind: "pinned" })).toBe(true);
    expect(isSameThreadBucket({ kind: "pinned" }, { kind: "inbox" })).toBe(false);
    expect(
      isSameThreadBucket({ kind: "folder", folderId: "f1" }, { kind: "folder", folderId: "f1" }),
    ).toBe(true);
    expect(
      isSameThreadBucket({ kind: "folder", folderId: "f1" }, { kind: "folder", folderId: "f2" }),
    ).toBe(false);
  });
});

describe("createSidebarDragController state machine", () => {
  let win: EventTarget;
  let doc: EventTarget & { hidden: boolean };
  let frames: FrameRequestCallback[];
  let reducedMotion: boolean;
  let invokeMock: ReturnType<typeof vi.fn>;
  let removeAllRanges: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    frames = [];
    reducedMotion = true;
    win = new EventTarget();
    doc = Object.assign(new EventTarget(), { hidden: false });
    invokeMock = vi.fn().mockResolvedValue(undefined);
    removeAllRanges = vi.fn();
    vi.stubGlobal("Element", NodeStub);
    vi.stubGlobal("getComputedStyle", (el: NodeStub) => el.style);
    vi.stubGlobal("window", {
      addEventListener: win.addEventListener.bind(win),
      removeEventListener: win.removeEventListener.bind(win),
      dispatchEvent: win.dispatchEvent.bind(win),
      matchMedia: () => ({ matches: reducedMotion }),
      getSelection: () => ({ removeAllRanges }),
      __REN_SHELL__: { platform: "ios", home: "https://ren.local", commands: ["haptic_tap"] },
      __TAURI_INTERNALS__: { invoke: invokeMock },
    });
    vi.stubGlobal("document", doc);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      if (id > 0 && id <= frames.length) frames[id - 1] = () => {};
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const flushFrames = () => {
    const queued = frames.splice(0);
    for (const cb of queued) cb(performance.now());
  };

  const dispatchPointer = (
    target: EventTarget,
    type: string,
    x: number,
    y: number,
    extra: Record<string, unknown> = {},
  ) => {
    const ev = Object.assign(new Event(type, { cancelable: true }), {
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
      altKey: false,
      ...extra,
    });
    Object.defineProperty(ev, "target", { value: extra.eventTarget ?? target });
    target.dispatchEvent(ev);
    return ev;
  };

  function setupHarness(source: ThreadDropBucket = { kind: "inbox" }) {
    const aside = new NodeStub("ASIDE");
    const scrollEl = new NodeStub("DIV");
    scrollEl.rect = { left: 0, right: 260, top: 0, bottom: 400, width: 260, height: 400 };
    scrollEl.scrollHeight = 900;
    scrollEl.clientHeight = 400;
    const listEl = new NodeStub("DIV");
    listEl.rect = { left: 0, right: 260, top: 0, bottom: 600, width: 260, height: 600 };

    const folderGroup = new NodeStub("DIV");
    folderGroup.dataset = { dropZone: "folder", folderId: "f1", collapsed: "true" };
    folderGroup.rect = { left: 8, right: 252, top: 80, bottom: 112, width: 244, height: 32 };

    const inboxRow = new NodeStub("DIV");
    inboxRow.dataset = { dragKind: "thread", dragId: "t1", dragKey: "thread:t1" };
    inboxRow.rect = { left: 8, right: 252, top: 180, bottom: 212, width: 244, height: 32 };

    const actionBtn = new NodeStub("BUTTON");
    actionBtn.dataset = { dragIgnore: "true" };
    inboxRow.append(actionBtn);

    listEl.append(folderGroup, inboxRow);
    scrollEl.append(listEl);
    aside.append(scrollEl);

    const ghostEl = new NodeStub("DIV");
    const lead = new NodeStub("SPAN", ["[data-drag-lead]"]);
    ghostEl.append(lead);
    const ghostMotion = new FakeAnimatable();
    const leadMotion = new FakeAnimatable();
    Object.assign(ghostEl, { animate: ghostMotion.animate.bind(ghostMotion) });
    Object.assign(lead, { animate: leadMotion.animate.bind(leadMotion) });
    const floatingPinEl = new NodeStub("DIV");
    floatingPinEl.rect = { left: 120, right: 252, top: 4, bottom: 38, width: 132, height: 34 };

    const snapshots: SidebarDragSnapshot[] = [];
    const drops: unknown[] = [];
    const expanded: string[] = [];
    const onDragStart = vi.fn();

    const controller = createSidebarDragController({
      listEl: listEl as unknown as HTMLElement,
      getScrollEl: () => scrollEl as unknown as HTMLElement,
      canStart: () => true,
      resolveThreadBucket: () => source,
      resolveFolderIndex: () => 0,
      getFolderCount: () => 2,
      isPinnedSectionVisible: () => false,
      onDragStart,
      onStateChange: (snap) => {
        snapshots.push(snap);
        if (snap.phase === "dragging") {
          controller.setGhostEl(ghostEl as unknown as HTMLElement);
          if (snap.floatingPinRect) {
            controller.setFloatingPinEl(floatingPinEl as unknown as HTMLElement);
          }
        }
      },
      onDropThread: (id, target) => drops.push(["thread", id, target]),
      onReorderFolder: (id, to) => drops.push(["folder", id, to]),
      onExpandFolder: (id) => {
        expanded.push(`folder:${id}`);
        delete folderGroup.dataset.collapsed;
      },
      onExpandSection: (sec) => expanded.push(`section:${sec}`),
    });

    return {
      aside,
      scrollEl,
      listEl,
      folderGroup,
      inboxRow,
      actionBtn,
      ghostEl,
      ghostMotion,
      leadMotion,
      lead,
      floatingPinEl,
      snapshots,
      drops,
      expanded,
      onDragStart,
      controller,
    };
  }

  it("honors start guards and fine-pointer hysteresis before committing drag and dropping into a folder", () => {
    const h = setupHarness();
    dispatchPointer(h.listEl, "pointerdown", 100, 196, {
      eventTarget: h.actionBtn,
    });
    dispatchPointer(win, "pointermove", 100, 96);
    expect(h.snapshots).toEqual([]);

    dispatchPointer(h.listEl, "pointerdown", 100, 196, {
      eventTarget: h.inboxRow,
      altKey: true,
    });
    dispatchPointer(win, "pointermove", 100, 96);
    expect(h.snapshots).toEqual([]);

    dispatchPointer(h.listEl, "pointerdown", 100, 196, {
      eventTarget: h.inboxRow,
      button: 2,
    });
    dispatchPointer(win, "pointermove", 100, 96);
    expect(h.snapshots).toEqual([]);

    dispatchPointer(h.listEl, "pointerdown", 100, 196, { eventTarget: h.inboxRow });
    dispatchPointer(win, "pointermove", 100, 196 - (MOUSE_DRAG_THRESHOLD_PX - 1));
    expect(h.snapshots).toEqual([]);

    dispatchPointer(win, "pointermove", 100, 196 - MOUSE_DRAG_THRESHOLD_PX);
    expect(h.onDragStart).toHaveBeenCalledTimes(1);
    expect(h.aside.dataset.gestureLock).toBe("true");
    expect(h.listEl.capturedPointer).toBe(1);

    dispatchPointer(win, "pointermove", 100, 96);
    flushFrames();
    expect(h.snapshots.at(-1)).toMatchObject({
      phase: "dragging",
      target: { kind: "folder", folderId: "f1" },
    });

    vi.advanceTimersByTime(SPRING_LOAD_EXPAND_MS);
    expect(h.expanded).toEqual(["folder:f1"]);

    dispatchPointer(win, "pointerup", 100, 96);
    expect(h.drops).toEqual([["thread", "t1", { kind: "folder", folderId: "f1" }]]);
    expect(h.aside.dataset.gestureLock).toBeUndefined();
    expect(h.ghostMotion.animations).toHaveLength(0);
    expect(h.leadMotion.animations).toHaveLength(0);
    expect(h.snapshots.at(-1)).toEqual({ phase: "idle" });
    h.controller.dispose();
  });

  it.each([
    { from: "inbox", to: "folder", start: 0, end: 16 },
    { from: "folder", to: "inbox", start: 16, end: 0 },
    { from: "folder", to: "folder", start: 16, end: 16 },
    { from: "folder", to: "same", start: 16, end: 16 },
    { from: "folder", to: "cancel", start: 16, end: 16 },
    { from: "pinned", to: "inbox", start: 0, end: 0 },
  ] as const)("settles the lead with the ghost from $from to $to", ({ from, to, start, end }) => {
    reducedMotion = false;
    const h = setupHarness(
      from === "folder" ? { kind: from, folderId: to === "same" ? "f1" : "f2" } : { kind: from },
    );
    delete h.folderGroup.dataset.collapsed;
    const inbox = new NodeStub();
    inbox.dataset.dropZone = "inbox";
    h.listEl.append(inbox);
    h.inboxRow.style.paddingLeft = `${start}px`;
    dispatchPointer(h.listEl, "pointerdown", 100, 196, { eventTarget: h.inboxRow });
    const x = 100 + end - start;
    const y = to === "folder" || to === "same" ? 96 : 260;
    dispatchPointer(win, "pointermove", x, y);
    expect(h.snapshots.at(-1)).toMatchObject({ phase: "dragging", rect: { indent: start } });
    h.inboxRow.style.paddingLeft = `${end}px`;
    if (to === "cancel") win.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
    else dispatchPointer(win, "pointerup", x, y);
    expect(h.drops).toHaveLength(to === "cancel" || to === "same" ? 0 : 1);
    const ghost = must(h.ghostMotion.last());
    const lead = must(h.leadMotion.last());
    expect(lead.duration).toBe(ghost.duration);
    expect(lead.keyframes).toHaveLength(ghost.keyframes.length);
    expect(lead.sample("transform")).toBe(`translate3d(${start}px, 0px, 0)`);
    const translateX = (transform: unknown) =>
      parseFloat(String(transform).slice("translate3d(".length));
    for (const [index, frame] of lead.keyframes.entries()) {
      const iconX = translateX(ghost.keyframes[index]?.transform) + translateX(frame.transform);
      expect(iconX).toBeCloseTo(h.inboxRow.rect.left + end, 1);
    }
    lead.seek(lead.duration);
    expect(lead.sample("transform")).toBe(`translate3d(${end}px, 0px, 0)`);
    expect(h.lead.style.paddingRight).toBe(`${end}px`);
    ghost.finish();
    expect(h.snapshots.at(-1)).toEqual({ phase: "idle" });
    h.controller.dispose();
  });

  it.each([
    [200, 20 - MOUSE_DRAG_THRESHOLD_PX],
    [100, 20],
  ])("arms a floating pin covering the source after moving up or out to (%i, %i)", (x, y) => {
    const h = setupHarness();
    h.inboxRow.rect = { ...h.inboxRow.rect, top: 4, bottom: 36 };
    dispatchPointer(h.listEl, "pointerdown", 180, 20, { eventTarget: h.inboxRow });
    dispatchPointer(win, "pointermove", 200, 20);
    expect(h.snapshots.at(-1)).toMatchObject({ phase: "dragging", target: null });
    dispatchPointer(win, "pointermove", x, y);
    flushFrames();
    dispatchPointer(win, "pointerup", 200, 20);
    expect(h.drops).toEqual([["thread", "t1", { kind: "pinned" }]]);
    h.controller.dispose();
  });

  it("prioritizes folders over pinned over inbox and expands only the current target", () => {
    const h = setupHarness();
    const pinned = new NodeStub();
    pinned.dataset = { dropZone: "pinned", collapsed: "true" };
    h.inboxRow.dataset.dropZone = "inbox";
    h.inboxRow.dataset.collapsed = "true";
    h.listEl.append(pinned);
    dispatchPointer(h.listEl, "pointerdown", 100, 196, { eventTarget: h.inboxRow });
    dispatchPointer(win, "pointermove", 100, 96);
    expect(h.snapshots.at(-1)).toMatchObject({ target: { kind: "folder" } });
    dispatchPointer(win, "pointermove", 100, 196);
    flushFrames();
    vi.advanceTimersByTime(SPRING_LOAD_EXPAND_MS);
    expect(h.expanded).toEqual(["section:pinned"]);
    pinned.rect.height = 0;
    dispatchPointer(win, "pointermove", 100, 197);
    flushFrames();
    vi.advanceTimersByTime(SPRING_LOAD_EXPAND_MS);
    expect(h.expanded).toEqual(["section:pinned", "section:inbox"]);
    h.controller.dispose();
  });

  it("finishes immediately when the destination folder has no mounted row", () => {
    reducedMotion = false;
    const h = setupHarness();
    dispatchPointer(h.listEl, "pointerdown", 100, 196, { eventTarget: h.inboxRow });
    dispatchPointer(win, "pointermove", 100, 96);
    h.listEl.children = [h.folderGroup];
    dispatchPointer(win, "pointerup", 100, 96);
    expect(h.drops).toEqual([["thread", "t1", { kind: "folder", folderId: "f1" }]]);
    expect(h.ghostMotion.animations).toHaveLength(0);
    expect(h.snapshots.at(-1)).toEqual({ phase: "idle" });
    h.controller.dispose();
  });

  it("requires touch long-press within slop, cancels on scroll/slop, and triggers haptic + touchmove lock on lift", () => {
    const h = setupHarness();
    h.inboxRow.dataset.dropZone = "inbox";
    dispatchPointer(h.listEl, "pointerdown", 100, 196, {
      eventTarget: h.inboxRow,
      pointerType: "touch",
    });
    dispatchPointer(win, "pointermove", 100, 196 + TOUCH_SLOP_PX + 1, { pointerType: "touch" });
    vi.advanceTimersByTime(TOUCH_LONG_PRESS_MS + 50);
    expect(h.onDragStart).not.toHaveBeenCalled();

    dispatchPointer(h.listEl, "pointerdown", 100, 196, {
      eventTarget: h.inboxRow,
      pointerType: "touch",
    });
    vi.advanceTimersByTime(TOUCH_LONG_PRESS_MS);
    expect(h.onDragStart).toHaveBeenCalledTimes(1);
    expect(removeAllRanges).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("haptic_tap", { style: "selection" });
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(h.snapshots.at(-1)).toMatchObject({ target: { kind: "inbox" } });
    dispatchPointer(win, "pointermove", 100, 150, { pointerType: "touch" });
    flushFrames();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    dispatchPointer(win, "pointermove", 100, 196, { pointerType: "touch" });
    flushFrames();
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(h.aside.dataset.gestureLock).toBe("true");

    const touchMove = new Event("touchmove", { cancelable: true });
    win.dispatchEvent(touchMove);
    expect(touchMove.defaultPrevented).toBe(true);

    dispatchPointer(win, "pointermove", 180, 20, { pointerType: "touch" });
    flushFrames();
    expect(h.snapshots.at(-1)).toMatchObject({
      phase: "dragging",
      target: { kind: "pinned" },
    });
    dispatchPointer(win, "pointerup", 180, 20, { pointerType: "touch" });
    expect(h.drops).toEqual([["thread", "t1", { kind: "pinned" }]]);
    h.controller.dispose();
  });

  it("suppresses a delayed post-Escape click until the cancelled pointer releases, and updates hover on wheel scroll", () => {
    const h = setupHarness();
    const folder2 = new NodeStub("DIV");
    folder2.dataset = { dropZone: "folder", folderId: "f2", collapsed: "true" };
    folder2.rect = { left: 8, right: 252, top: 114, bottom: 146, width: 244, height: 32 };
    h.listEl.append(folder2);

    dispatchPointer(h.listEl, "pointerdown", 100, 196, { eventTarget: h.inboxRow });
    dispatchPointer(win, "pointermove", 100, 96);
    flushFrames();

    h.folderGroup.rect = { left: 8, right: 252, top: 46, bottom: 78, width: 244, height: 32 };
    folder2.rect = { left: 8, right: 252, top: 80, bottom: 112, width: 244, height: 32 };
    h.scrollEl.dispatchEvent(new Event("scroll"));
    flushFrames();
    vi.advanceTimersByTime(SPRING_LOAD_EXPAND_MS);
    expect(h.expanded).toEqual(["folder:f2"]);

    const esc = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
    win.dispatchEvent(esc);
    vi.advanceTimersByTime(500);
    const keyboardClick = Object.assign(new Event("click", { cancelable: true }), { detail: 0 });
    win.dispatchEvent(keyboardClick);
    expect(keyboardClick.defaultPrevented).toBe(false);
    dispatchPointer(win, "pointerup", 100, 96);
    const delayedClick = Object.assign(new Event("click", { cancelable: true }), { detail: 1 });
    win.dispatchEvent(delayedClick);
    expect(delayedClick.defaultPrevented).toBe(true);
    h.controller.dispose();
  });

  it("positions the empty Pin target in the top-right of paneScroll without blocking collapsed Folders and rejects folder drops over Inbox", () => {
    const h = setupHarness();
    h.scrollEl.rect = { left: 0, right: 260, top: 52, bottom: 452, width: 260, height: 400 };
    const foldersSection = new NodeStub("DIV");
    foldersSection.dataset = { section: "folders", expandSection: "folders", collapsed: "true" };
    foldersSection.rect = { left: 8, right: 252, top: 64, bottom: 90, width: 244, height: 26 };
    const inboxSection = new NodeStub("DIV");
    inboxSection.dataset = { section: "inbox", dropZone: "inbox" };
    inboxSection.rect = { left: 8, right: 252, top: 106, bottom: 260, width: 244, height: 154 };
    h.listEl.append(foldersSection, inboxSection);

    dispatchPointer(h.listEl, "pointerdown", 100, 196, { eventTarget: h.inboxRow });
    dispatchPointer(win, "pointermove", 80, 76);
    const last = h.snapshots.at(-1);
    const pinRect = last?.phase === "dragging" ? last.floatingPinRect : null;
    expect(pinRect).not.toBeNull();
    expect(pinRect!.top).toBeGreaterThanOrEqual(h.scrollEl.rect.top);
    expect(pinRect!.left).toBeGreaterThan(100);
    h.floatingPinEl.rect = {
      left: pinRect!.left,
      right: pinRect!.left + pinRect!.width,
      top: pinRect!.top,
      bottom: pinRect!.top + 30,
      width: pinRect!.width,
      height: 30,
    };
    flushFrames();
    vi.advanceTimersByTime(SPRING_LOAD_EXPAND_MS);
    expect(h.expanded).toContain("section:folders");
    dispatchPointer(win, "pointerup", 80, 76);
    expect(h.drops).toEqual([]);

    const f1Group = new NodeStub("DIV");
    f1Group.dataset = { dropZone: "folder", folderId: "f1" };
    f1Group.rect = { left: 8, right: 252, top: 92, bottom: 124, width: 244, height: 32 };
    const f1Header = new NodeStub("DIV");
    f1Header.dataset = { dragKind: "folder", dragId: "f1", dragKey: "folder:f1" };
    f1Header.rect = { left: 8, right: 252, top: 92, bottom: 124, width: 244, height: 32 };
    f1Group.append(f1Header);
    const f2Group = new NodeStub("DIV");
    f2Group.dataset = { dropZone: "folder", folderId: "f2" };
    f2Group.rect = { left: 8, right: 252, top: 126, bottom: 158, width: 244, height: 32 };
    foldersSection.dataset = { section: "folders" };
    foldersSection.rect = { left: 8, right: 252, top: 64, bottom: 158, width: 244, height: 94 };
    foldersSection.append(f1Group, f2Group);
    inboxSection.rect = { left: 8, right: 252, top: 160, bottom: 260, width: 244, height: 100 };

    dispatchPointer(h.listEl, "pointerdown", 100, 108, { eventTarget: f1Header });
    dispatchPointer(win, "pointermove", 100, 162);
    flushFrames();
    expect(h.snapshots.at(-1)).toMatchObject({
      phase: "dragging",
      target: null,
      rect: { indent: 0 },
    });
    dispatchPointer(win, "pointerup", 100, 162);
    expect(h.drops).toEqual([]);
    h.controller.dispose();
  });

  it("measures snap-back destination after settling unmounts temporary drop slots", () => {
    reducedMotion = false;
    const h = setupHarness();
    let capturedToY: number | null = null;
    const origOnState = h.snapshots;
    h.controller.dispose();

    const animatedEl = Object.assign(new NodeStub("DIV"), {
      animate(keyframes: Keyframe[]) {
        const lastTransform = String(keyframes.at(-1)?.transform ?? "");
        const match = lastTransform.match(/translate3d\([^,]+,\s*([-\d.]+)px/);
        capturedToY = match ? Number(match[1]) : null;
        return { currentTime: 0, onfinish: null, cancel() {} };
      },
    });
    const controller = createSidebarDragController({
      listEl: h.listEl as unknown as HTMLElement,
      getScrollEl: () => h.scrollEl as unknown as HTMLElement,
      canStart: () => true,
      resolveThreadBucket: () => ({ kind: "pinned" }),
      resolveFolderIndex: () => 0,
      getFolderCount: () => 2,
      isPinnedSectionVisible: () => true,
      onStateChange: (snap) => {
        origOnState.push(snap);
        if (snap.phase === "dragging") {
          controller.setGhostEl(animatedEl as unknown as HTMLElement);
        } else if (snap.phase === "settling") {
          h.inboxRow.rect = { left: 8, right: 252, top: 356, bottom: 388, width: 244, height: 32 };
        }
      },
      onDropThread: () => {},
      onReorderFolder: () => {},
    });

    h.inboxRow.rect = { left: 8, right: 252, top: 302, bottom: 334, width: 244, height: 32 };
    dispatchPointer(h.listEl, "pointerdown", 100, 318, { eventTarget: h.inboxRow });
    dispatchPointer(win, "pointermove", 100, 260);
    flushFrames();
    win.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" }));
    expect(capturedToY).toBe(356);
    controller.dispose();
  });

  it.each(["blur", "pointercancel"])("cancels a pending folder expansion on %s", (type) => {
    const h = setupHarness();
    dispatchPointer(h.listEl, "pointerdown", 100, 196, { eventTarget: h.inboxRow });
    dispatchPointer(win, "pointermove", 100, 96);
    flushFrames();
    expect(h.snapshots.at(-1)?.phase).toBe("dragging");
    dispatchPointer(win, type, 100, 96);
    dispatchPointer(win, "pointerup", 100, 96);
    vi.advanceTimersByTime(SPRING_LOAD_EXPAND_MS);
    expect([h.drops, h.expanded]).toEqual([[], []]);
    expect(h.aside.dataset.gestureLock).toBeUndefined();
    expect(h.snapshots.at(-1)).toEqual({ phase: "idle" });
    h.controller.dispose();
  });

  it("cancels cleanly on Escape and live-sync removal with zero mutation", () => {
    const h = setupHarness();
    dispatchPointer(h.listEl, "pointerdown", 100, 196, { eventTarget: h.inboxRow });
    dispatchPointer(win, "pointermove", 100, 96);
    flushFrames();

    const esc = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
    win.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(h.drops).toEqual([]);
    expect(h.aside.dataset.gestureLock).toBeUndefined();
    expect(h.snapshots.at(-1)).toEqual({ phase: "idle" });

    dispatchPointer(h.listEl, "pointerdown", 100, 196, { eventTarget: h.inboxRow });
    dispatchPointer(win, "pointermove", 100, 96);
    flushFrames();
    h.controller.cancelImmediate();
    expect(h.aside.dataset.gestureLock).toBeUndefined();
    expect(h.snapshots.at(-1)).toEqual({ phase: "idle" });
    expect(frames).toHaveLength(0);
    h.controller.dispose();
  });

  it("auto-scrolls near the edge and stops scheduling frames once leaving the edge or hitting bounds", () => {
    const h = setupHarness();
    dispatchPointer(h.listEl, "pointerdown", 100, 196, { eventTarget: h.inboxRow });
    dispatchPointer(win, "pointermove", 100, 390);
    flushFrames();
    expect(h.scrollEl.scrollTop).toBeGreaterThan(0);

    dispatchPointer(win, "pointermove", 100, 200);
    flushFrames();
    const pendingBefore = frames.length;
    expect(pendingBefore).toBe(0);
    dispatchPointer(win, "pointerup", 100, 200);
    h.controller.dispose();
  });

  it("reads layout before writing scrollTop during auto-scroll even with intervening scroll and pointermove events", () => {
    const h = setupHarness();
    const order: string[] = [];
    let scrollTop = 0;
    Object.defineProperty(h.scrollEl, "scrollTop", {
      get: () => scrollTop,
      set: (value: number) => {
        order.push("write:scrollTop");
        scrollTop = value;
      },
      configurable: true,
    });
    const origScrollRect = h.scrollEl.getBoundingClientRect.bind(h.scrollEl);
    h.scrollEl.getBoundingClientRect = () => {
      order.push("read:scrollRect");
      return origScrollRect();
    };
    const origFolderRect = h.folderGroup.getBoundingClientRect.bind(h.folderGroup);
    h.folderGroup.getBoundingClientRect = () => {
      order.push("read:hitRect");
      return origFolderRect();
    };

    dispatchPointer(h.listEl, "pointerdown", 100, 196, { eventTarget: h.inboxRow });
    dispatchPointer(win, "pointermove", 100, 390);
    order.length = 0;
    flushFrames();
    const writeIdx = order.indexOf("write:scrollTop");
    expect(writeIdx).toBeGreaterThan(-1);
    expect(order.slice(writeIdx + 1)).toEqual([]);

    h.scrollEl.dispatchEvent(new Event("scroll"));
    dispatchPointer(win, "pointermove", 100, 392);
    expect(frames).toHaveLength(1);

    order.length = 0;
    vi.advanceTimersByTime(16);
    flushFrames();
    const hitReads = order.filter((entry) => entry === "read:hitRect");
    const nextWrite = order.indexOf("write:scrollTop");
    expect(hitReads).toHaveLength(1);
    expect(nextWrite).toBeGreaterThan(order.lastIndexOf("read:hitRect"));
    expect(nextWrite).toBeGreaterThan(order.lastIndexOf("read:scrollRect"));
    expect(order.slice(nextWrite + 1)).toEqual([]);

    dispatchPointer(win, "pointerup", 100, 392);
    h.controller.dispose();
  });
});

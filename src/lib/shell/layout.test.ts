import { describe, expect, it } from "vitest";
import {
  canDockRightSidebar,
  clampRightSidebarWidth,
  clampLeftWidth,
  defaultLayoutPrefs,
  RIGHT_SIDEBAR_MAX,
  RIGHT_SIDEBAR_MIN,
  LEFT_MAX,
  LEFT_MIN,
  loadLayoutPrefs,
  MACOS_LEFT_MIN,
  maxRightSidebarWidthForViewport,
  noticeNeedsOwnRow,
  resolveTopBar,
  saveLayoutPrefs,
  type TopBarInput,
} from "./layout";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe("layout preferences", () => {
  it("clamps left and right sidebar widths within bounds", () => {
    expect(clampLeftWidth(50)).toBe(LEFT_MIN);
    expect(clampLeftWidth(999)).toBe(LEFT_MAX);
    expect(clampLeftWidth(280.4)).toBe(280);

    expect(clampRightSidebarWidth(120)).toBe(RIGHT_SIDEBAR_MIN);
    expect(clampRightSidebarWidth(999)).toBe(RIGHT_SIDEBAR_MAX);
    expect(clampRightSidebarWidth(339.6)).toBe(340);
    expect(clampRightSidebarWidth(Number.NaN)).toBe(RIGHT_SIDEBAR_MIN);
  });

  it("caps resizable right sidebar width to preserve the full thread column", () => {
    expect(maxRightSidebarWidthForViewport(920)).toBe(RIGHT_SIDEBAR_MIN);
    expect(maxRightSidebarWidthForViewport(1000)).toBe(318);
    expect(maxRightSidebarWidthForViewport(1400)).toBe(RIGHT_SIDEBAR_MAX);
  });

  it("round-trips valid preferences and clamps corrupted values", () => {
    const stored = { leftWidth: 310, leftOpen: false, detailsOpen: false, detailsWidth: 340 };
    const store = memoryStorage({ "ren.layout.v1": JSON.stringify(stored) });
    const prefs = loadLayoutPrefs(store);
    expect(prefs).toEqual({
      leftWidth: 310,
      leftOpen: false,
      rightSidebarOpen: false,
      rightSidebarWidth: 340,
    });
    saveLayoutPrefs({ ...prefs, rightSidebarOpen: true, rightSidebarWidth: 320 }, store);
    expect(JSON.parse(store.getItem("ren.layout.v1") ?? "null")).toEqual({
      ...stored,
      detailsOpen: true,
      detailsWidth: 320,
    });

    const badStore = memoryStorage({
      "ren.layout.v1": JSON.stringify({ leftWidth: 9999, detailsWidth: 10 }),
    });
    expect(loadLayoutPrefs(badStore)).toEqual({
      ...defaultLayoutPrefs(),
      leftWidth: LEFT_MAX,
      rightSidebarWidth: RIGHT_SIDEBAR_MIN,
    });
  });

  it("raises a saved left width to the shell's minimum", () => {
    const store = memoryStorage({ "ren.layout.v1": JSON.stringify({ leftWidth: LEFT_MIN }) });
    expect(loadLayoutPrefs(store).leftWidth).toBe(LEFT_MIN);
    expect(loadLayoutPrefs(store, MACOS_LEFT_MIN).leftWidth).toBe(MACOS_LEFT_MIN);
  });

  it("opens the right sidebar with default width when saved preferences leave it out", () => {
    const store = memoryStorage({
      "ren.layout.v1": JSON.stringify({ leftWidth: 300, leftOpen: false }),
    });
    expect(loadLayoutPrefs(store)).toEqual({
      leftWidth: 300,
      leftOpen: false,
      rightSidebarOpen: true,
      rightSidebarWidth: 280,
    });
  });

  it("docks the right sidebar only when the thread keeps its full column", () => {
    expect(canDockRightSidebar(919)).toBe(false);
    expect(canDockRightSidebar(920)).toBe(true);
  });

  it("docks both sidebars on an 11-inch iPad in landscape", () => {
    const besideLeftSidebar = 1180 - 260;
    expect(canDockRightSidebar(besideLeftSidebar)).toBe(true);
    expect(maxRightSidebarWidthForViewport(besideLeftSidebar)).toBe(RIGHT_SIDEBAR_MIN);
  });

  it("falls back to defaults on invalid JSON", () => {
    const store = memoryStorage({ "ren.layout.v1": "{not-json" });
    expect(loadLayoutPrefs(store)).toEqual(defaultLayoutPrefs());
  });
});

describe("resolveTopBar", () => {
  const docked: TopBarInput = {
    isMobile: false,
    leftSidebarVisible: true,
    rightSidebarSlot: true,
    hasThread: true,
    isSubagent: false,
    hasReturn: false,
  };

  const phone = { ...docked, isMobile: true, leftSidebarVisible: false, rightSidebarSlot: false };
  const bar = (start: boolean, history: boolean, title: boolean, end: boolean) => ({
    start,
    history,
    title,
    end,
  });

  it("reserves space for the wider draft control group on both sides of centered notices", () => {
    const draft = { ...docked, hasThread: false, leftSidebarVisible: false };
    expect(noticeNeedsOwnRow(resolveTopBar(draft), 682, true)).toBe(true);
    const undocked = resolveTopBar({ ...draft, rightSidebarSlot: false });
    expect(noticeNeedsOwnRow(undocked, 843, true)).toBe(true);
    expect(noticeNeedsOwnRow(undocked, 860, true)).toBe(false);
    expect(noticeNeedsOwnRow(bar(false, true, false, false), 700, true)).toBe(false);
    expect(noticeNeedsOwnRow(bar(false, true, false, true), 700, false)).toBe(false);
    expect(noticeNeedsOwnRow(bar(false, true, false, true), 700, true)).toBe(true);
    expect(noticeNeedsOwnRow(resolveTopBar(docked), 1200, true)).toBe(true);
  });

  it.each<[string, Partial<TopBarInput>, ReturnType<typeof resolveTopBar>]>([
    ["titles a top-level thread even with both panes open", {}, bar(false, true, true, false)],
    [
      "keeps the desktop bar mounted for history navigation on a draft with both panes open",
      { hasThread: false },
      bar(false, true, false, false),
    ],
    [
      "shows the left cluster and the title once the sidebar closes",
      { leftSidebarVisible: false },
      bar(true, true, true, false),
    ],
    [
      "shows the left cluster and history controls on a draft once the sidebar closes",
      { leftSidebarVisible: false, hasThread: false },
      bar(true, true, false, false),
    ],
    [
      "shows the title and end cluster while the sidebar stays open and the right sidebar is closed",
      { rightSidebarSlot: false },
      bar(false, true, true, true),
    ],
    [
      "shows history controls and the end cluster on a draft while the right sidebar is closed",
      { rightSidebarSlot: false, hasThread: false },
      bar(false, true, false, true),
    ],
    [
      "keeps Terminals and Settings reachable on a desktop draft whenever the right sidebar is closed",
      { leftSidebarVisible: false, rightSidebarSlot: false, hasThread: false },
      bar(true, true, false, true),
    ],
    [
      "keeps the title pill on a subagent with both panes open",
      { isSubagent: true, hasReturn: true },
      bar(false, true, true, false),
    ],
    [
      "titles a link-opened thread with desktop history when both panes are open",
      { hasReturn: true },
      bar(false, true, true, false),
    ],
    [
      "keeps desktop history mounted on a draft even when a return target exists without a thread",
      { hasThread: false, hasReturn: true },
      bar(false, true, false, false),
    ],
    [
      "always titles a phone thread and offers Terminals and the right sidebar beside it without history buttons",
      phone,
      bar(true, false, true, true),
    ],
    [
      "titles a phone thread beside an open sidebar without history buttons",
      { ...phone, leftSidebarVisible: true },
      bar(false, false, true, true),
    ],
    [
      "keeps the end cluster mounted on an empty phone screen",
      { ...phone, hasThread: false },
      bar(true, false, false, true),
    ],
    [
      "keeps the end cluster mounted on a phone draft beside an open sidebar",
      { ...phone, hasThread: false, leftSidebarVisible: true },
      bar(false, false, false, true),
    ],
  ])("%s", (_name, patch, expected) => {
    expect(resolveTopBar({ ...docked, ...patch })).toEqual(expected);
  });
});

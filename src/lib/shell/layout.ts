import { isRecord } from "@ren/protocol/ren/records";
import { browserStorage, readStoredJson, writeStoredJson } from "../platform/browserStorage";

export const LEFT_MIN = 200;
export const MACOS_LEFT_MIN = 216;
export const LEFT_MAX = 420;
const LEFT_DEFAULT = 260;

export const RIGHT_SIDEBAR_MIN = 238;
export const RIGHT_SIDEBAR_MAX = 420;
const RIGHT_SIDEBAR_DEFAULT = 280;

const THREAD_FULL_WIDTH = 682;

const STORAGE_KEY = "ren.layout.v1";

interface LayoutPrefs {
  leftWidth: number;
  leftOpen: boolean;
  rightSidebarOpen: boolean;
  rightSidebarWidth: number;
}

export function canDockRightSidebar(widthBesideLeftSidebar: number): boolean {
  return widthBesideLeftSidebar >= THREAD_FULL_WIDTH + RIGHT_SIDEBAR_MIN;
}

export function clampLeftWidth(value: number, min = LEFT_MIN): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(LEFT_MAX, Math.max(min, Math.round(value)));
}

export function clampRightSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return RIGHT_SIDEBAR_MIN;
  return Math.min(RIGHT_SIDEBAR_MAX, Math.max(RIGHT_SIDEBAR_MIN, Math.round(value)));
}

export function maxRightSidebarWidthForViewport(widthBesideLeftSidebar: number): number {
  return clampRightSidebarWidth(widthBesideLeftSidebar - THREAD_FULL_WIDTH);
}

export function defaultLayoutPrefs(): LayoutPrefs {
  return {
    leftWidth: LEFT_DEFAULT,
    leftOpen: true,
    rightSidebarOpen: true,
    rightSidebarWidth: RIGHT_SIDEBAR_DEFAULT,
  };
}

export function loadLayoutPrefs(
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
  leftMin = LEFT_MIN,
): LayoutPrefs {
  const defaults = defaultLayoutPrefs();
  const parsed = readStoredJson(STORAGE_KEY, storage);
  if (!isRecord(parsed)) return defaults;
  return {
    leftWidth:
      typeof parsed.leftWidth === "number"
        ? clampLeftWidth(parsed.leftWidth, leftMin)
        : defaults.leftWidth,
    leftOpen: typeof parsed.leftOpen === "boolean" ? parsed.leftOpen : defaults.leftOpen,
    rightSidebarOpen:
      typeof parsed.detailsOpen === "boolean" ? parsed.detailsOpen : defaults.rightSidebarOpen,
    rightSidebarWidth:
      typeof parsed.detailsWidth === "number"
        ? clampRightSidebarWidth(parsed.detailsWidth)
        : defaults.rightSidebarWidth,
  };
}

export function saveLayoutPrefs(
  prefs: LayoutPrefs,
  storage: Pick<Storage, "setItem"> | null = browserStorage(),
): void {
  writeStoredJson(
    STORAGE_KEY,
    {
      leftWidth: prefs.leftWidth,
      leftOpen: prefs.leftOpen,
      detailsOpen: prefs.rightSidebarOpen,
      detailsWidth: prefs.rightSidebarWidth,
    },
    storage,
  );
}

export interface TopBarInput {
  isMobile: boolean;
  leftSidebarVisible: boolean;
  rightSidebarSlot: boolean;
  hasThread: boolean;
  isSubagent: boolean;
  hasReturn: boolean;
}

export interface TopBar {
  start: boolean;
  history: boolean;
  title: boolean;
  end: boolean;
}

export function resolveTopBar(input: TopBarInput): TopBar | null {
  const start = !input.leftSidebarVisible;
  const history = !input.isMobile;
  const title = input.hasThread;
  const end = input.isMobile || !input.rightSidebarSlot;
  return input.isMobile || start || history || title || end ? { start, history, title, end } : null;
}

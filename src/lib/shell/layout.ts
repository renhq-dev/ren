import { browserStorage, readStoredJson, writeStoredJson } from "../platform/browserStorage";

export const LEFT_MIN = 200;
export const MACOS_LEFT_MIN = 216;
export const LEFT_MAX = 420;
const LEFT_DEFAULT = 260;

export const RIGHT_SIDEBAR_MIN = 238;
export const RIGHT_SIDEBAR_MAX = 420;
const RIGHT_SIDEBAR_DEFAULT = 280;

export const MOBILE_BREAKPOINT = 768;

const THREAD_FULL_WIDTH = 682;

const STORAGE_KEY = "ren.layout.v1";

interface LayoutPrefs {
  leftWidth: number;
  leftOpen: boolean;
  detailsOpen: boolean;
  detailsWidth: number;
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
    detailsOpen: true,
    detailsWidth: RIGHT_SIDEBAR_DEFAULT,
  };
}

export function loadLayoutPrefs(
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
  leftMin = LEFT_MIN,
): LayoutPrefs {
  const defaults = defaultLayoutPrefs();
  const parsed = readStoredJson(STORAGE_KEY, storage) as Partial<LayoutPrefs> | null;
  if (!parsed) return defaults;
  return {
    leftWidth:
      typeof parsed.leftWidth === "number"
        ? clampLeftWidth(parsed.leftWidth, leftMin)
        : defaults.leftWidth,
    leftOpen: typeof parsed.leftOpen === "boolean" ? parsed.leftOpen : defaults.leftOpen,
    detailsOpen:
      typeof parsed.detailsOpen === "boolean" ? parsed.detailsOpen : defaults.detailsOpen,
    detailsWidth:
      typeof parsed.detailsWidth === "number"
        ? clampRightSidebarWidth(parsed.detailsWidth)
        : defaults.detailsWidth,
  };
}

export function saveLayoutPrefs(
  prefs: LayoutPrefs,
  storage: Pick<Storage, "setItem"> | null = browserStorage(),
): void {
  writeStoredJson(STORAGE_KEY, prefs, storage);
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
  title: boolean;
  end: boolean;
}

export function resolveTopBar(input: TopBarInput): TopBar | null {
  const start = !input.leftSidebarVisible;
  const title =
    input.hasThread &&
    (!input.leftSidebarVisible || input.isMobile || input.isSubagent || input.hasReturn);
  const end = input.isMobile || !input.rightSidebarSlot;
  return input.isMobile || start || title || end || input.hasReturn ? { start, title, end } : null;
}

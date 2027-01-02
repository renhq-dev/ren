import { createEffect, createRoot, createSignal, untrack } from "solid-js";
import { focusOverlayFallback } from "./focusHandoff";
import { stripImageRetryParam } from "../platform/edgeContract";
import { isImeKeyEvent } from "./inputGuards";
export type ContextMenuAction =
  | "copy-message"
  | "fork"
  | "rewind"
  | "copy-code"
  | "open-preview"
  | "save-image"
  | "copy-path"
  | "reveal"
  | "peek-thread"
  | "open-thread"
  | "copy-thread-id";

export interface ContextMenuItem {
  action: ContextMenuAction;
  run: (byKeyboard?: boolean) => void;
  blocked?: string | null;
}

export type ContextMenuProvider = () => readonly ContextMenuItem[];

export interface ContextNode {
  readonly parentElement: ContextNode | null;
  readonly textContent: string | null;
  matches(selector: string): boolean;
  closest(selector: string): unknown;
  getAttribute(name: string): string | null;
}

type ContextTarget<N extends ContextNode = ContextNode> =
  | { kind: "thread"; el: N; threadRef: string }
  | { kind: "file"; el: N; path: string }
  | { kind: "image"; el: N; src: string }
  | { kind: "code"; el: N; code: string }
  | { kind: "provided"; el: N; items: readonly ContextMenuItem[] };

export const CONTEXT_SCOPE = "[data-context-scope]";
export const KEEPS_NATIVE_MENU =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), a[href], .xterm';
export const FILE_TARGET = "[data-file-path]";
export const THREAD_TARGET = "[data-thread-id]";
export const CODE_TARGET = "pre";
export const IMAGE_TARGET =
  'img[src][data-zoomable="true"], [data-selectable="true"] img[src]:not([data-image-state])';

export function resolveContextTarget<N extends ContextNode & { readonly parentElement: N | null }>(
  start: N | null,
  providerOf: (el: N) => ContextMenuProvider | undefined,
): ContextTarget<N> | null;
export function resolveContextTarget(
  start: ContextNode | null,
  providerOf: (el: ContextNode) => ContextMenuProvider | undefined,
): ContextTarget | null;
export function resolveContextTarget<N extends ContextNode & { readonly parentElement: N | null }>(
  start: N | null,
  providerOf: (el: N) => ContextMenuProvider | undefined,
): ContextTarget<N> | null {
  if (!start?.closest(CONTEXT_SCOPE) || start.closest(KEEPS_NATIVE_MENU)) return null;
  for (let el: N | null = start; el; el = el.parentElement) {
    if (el.matches(THREAD_TARGET)) {
      const threadRef = el.getAttribute("data-thread-id");
      if (threadRef) return { kind: "thread", el, threadRef };
    }
    if (el.matches(FILE_TARGET)) {
      const path = el.getAttribute("data-file-path");
      if (path) return { kind: "file", el, path };
    }
    if (el.matches(IMAGE_TARGET)) {
      const src = el.getAttribute("src");
      if (src) return { kind: "image", el, src: stripImageRetryParam(src) };
    }
    if (el.matches(CODE_TARGET)) {
      const code = (el.textContent ?? "").replace(/\n$/, "");
      if (code.trim()) return { kind: "code", el, code };
    }
    const items = providerOf(el)?.() ?? [];
    if (items.length > 0) return { kind: "provided", el, items };
    if (el.matches(CONTEXT_SCOPE)) return null;
  }
  return null;
}

export function hasSelectedText(text: string | null | undefined): boolean {
  return Boolean(text?.trim());
}

export function createPressSelection() {
  let pressed: string | null = null;
  return {
    press: (text: string) => {
      pressed = text;
    },
    clear: () => {
      pressed = null;
    },
    take: (current: string): string => {
      const text = pressed ?? current;
      pressed = null;
      return text;
    },
  };
}

interface NativeMenuEvent {
  shell: string | undefined;
  handled: boolean;
  selected: boolean;
  target: Pick<ContextNode, "closest"> | null;
  composedPath?: readonly EventTarget[] | undefined;
}

function hasMatches(value: EventTarget): value is EventTarget & Pick<ContextNode, "matches"> {
  return "matches" in value && typeof value.matches === "function";
}

function keepsNativeMenu(
  target: Pick<ContextNode, "closest"> | null,
  composedPath?: readonly EventTarget[],
): boolean {
  if (target?.closest(KEEPS_NATIVE_MENU)) return true;
  if (!composedPath) return false;
  for (const node of composedPath) {
    if (hasMatches(node) && node.matches(KEEPS_NATIVE_MENU)) {
      return true;
    }
  }
  return false;
}

export function suppressesNativeMenu({
  shell,
  handled,
  selected,
  target,
  composedPath,
}: NativeMenuEvent): boolean {
  if (shell !== "macos" || handled || selected) return false;
  return !keepsNativeMenu(target, composedPath);
}

interface GuardedAction {
  run: (byKeyboard?: boolean) => void;
  blocked?: string | null | undefined;
}

export function messageMenuItems(input: {
  text: string;
  copy: (text: string) => void;
  fork?: GuardedAction | undefined;
  rewind?: GuardedAction | undefined;
}): ContextMenuItem[] {
  const items: ContextMenuItem[] = [];
  const text = input.text;
  if (text.trim()) items.push({ action: "copy-message", run: () => input.copy(text) });
  if (input.fork)
    items.push({ action: "fork", run: input.fork.run, blocked: input.fork.blocked || null });
  if (input.rewind) {
    items.push({ action: "rewind", run: input.rewind.run, blocked: input.rewind.blocked || null });
  }
  return items;
}

export function codeMenuItems(code: string, copy: (text: string) => void): ContextMenuItem[] {
  return code ? [{ action: "copy-code", run: () => copy(code) }] : [];
}

export function imageMenuItems(open: () => void, save: () => void): ContextMenuItem[] {
  return [
    { action: "open-preview", run: open },
    { action: "save-image", run: save },
  ];
}

export function fileMenuItems(input: {
  path: string;
  open: () => void;
  copy: (text: string) => void;
  reveal?: ((path: string) => void) | undefined;
}): ContextMenuItem[] {
  const { path, reveal } = input;
  const items: ContextMenuItem[] = [
    { action: "open-preview", run: input.open },
    { action: "copy-path", run: () => input.copy(path) },
  ];
  if (reveal) items.push({ action: "reveal", run: () => reveal(path) });
  return items;
}

export function threadMenuItems(input: {
  peek: () => void;
  open: () => void;
  copyId: () => void;
}): ContextMenuItem[] {
  return [
    { action: "peek-thread", run: input.peek },
    { action: "open-thread", run: input.open },
    { action: "copy-thread-id", run: input.copyId },
  ];
}

export interface ContextMenuRequest {
  target: Element;
  x: number;
  y: number;
  restoreFocus: HTMLElement | null;
  byKeyboard: boolean;
}

type ContextMenuOpener = (request: ContextMenuRequest) => boolean;

const providers = new WeakMap<Element, ContextMenuProvider>();

export function provideContextMenu(el: Element, provider: ContextMenuProvider): void {
  providers.set(el, provider);
}

export function getContextMenuProvider(el: Element): ContextMenuProvider | undefined {
  return providers.get(el);
}

let opener: ContextMenuOpener | null = null;
const [pendingRequest, setPendingRequest] = createRoot(() =>
  createSignal<ContextMenuRequest | null>(null),
);

export function hasPendingContextMenu(): boolean {
  return pendingRequest() !== null;
}

export function takePendingContextMenu(): ContextMenuRequest | null {
  const current = untrack(pendingRequest);
  if (current) setPendingRequest(null);
  return current;
}

export function setContextMenuOpener(open: ContextMenuOpener): () => void {
  opener = open;
  return () => {
    if (opener === open) opener = null;
  };
}

function requestContextMenu(request: ContextMenuRequest): boolean {
  if (opener) return opener(request);
  if (!resolveContextTarget(request.target, getContextMenuProvider)) return false;
  setPendingRequest(request);
  return true;
}

function isKeyboardContextMenuTrigger(e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  return e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey);
}

function anchorPointForElement(el: Element): { x: number; y: number } {
  const rect = el.getBoundingClientRect();
  return {
    x: Math.round(rect.left + Math.min(rect.width / 2, 24)),
    y: Math.round(rect.bottom),
  };
}

export function bindContextMenus(win: Window, doc: Document): () => void {
  const selection = createPressSelection();
  let pressFocus: HTMLElement | null = null;
  let suppressNextNative = false;
  let suppressTimer: ReturnType<typeof setTimeout> | undefined;
  let dispatchingSynthetic = false;
  const currentSelection = () => win.getSelection()?.toString() ?? "";
  const focused = () => {
    const active = doc.activeElement;
    return active instanceof HTMLElement && active !== doc.body ? active : null;
  };

  const armNativeSuppression = () => {
    suppressNextNative = true;
    clearTimeout(suppressTimer);
    suppressTimer = setTimeout(() => {
      suppressNextNative = false;
      suppressTimer = undefined;
    }, 0);
  };

  const onPress = () => {
    selection.press(currentSelection());
    pressFocus = focused();
  };
  const onKey = (e: KeyboardEvent) => {
    selection.clear();
    pressFocus = null;
    if (
      !isKeyboardContextMenuTrigger(e) ||
      e.defaultPrevented ||
      isImeKeyEvent(e) ||
      e.repeat ||
      hasSelectedText(currentSelection())
    ) {
      return;
    }
    const target = focused() ?? (e.target instanceof Element ? e.target : null);
    const path = typeof e.composedPath === "function" ? e.composedPath() : undefined;
    if (!target || keepsNativeMenu(target, path)) return;
    const { x, y } = anchorPointForElement(target);
    if (requestContextMenu({ target, x, y, restoreFocus: focused(), byKeyboard: true })) {
      e.preventDefault();
      e.stopPropagation();
      armNativeSuppression();
      return;
    }
    const synthetic = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 0,
      clientY: 0,
      button: 0,
    });
    dispatchingSynthetic = true;
    let handled = false;
    try {
      handled = !target.dispatchEvent(synthetic);
    } finally {
      dispatchingSynthetic = false;
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
      armNativeSuppression();
    }
  };
  const onContextMenu = (e: MouseEvent) => {
    if (suppressNextNative && !dispatchingSynthetic) {
      suppressNextNative = false;
      clearTimeout(suppressTimer);
      suppressTimer = undefined;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (dispatchingSynthetic) return;
    const selected = hasSelectedText(selection.take(currentSelection()));
    const byKeyboard = e.clientX === 0 && e.clientY === 0;
    const restoreFocus = byKeyboard ? focused() : (pressFocus ?? focused());
    pressFocus = null;
    if (selected) return;
    const target = byKeyboard
      ? (focused() ?? (e.target instanceof Element ? e.target : null))
      : e.target instanceof Element
        ? e.target
        : null;
    if (!target) return;
    const point = byKeyboard ? anchorPointForElement(target) : { x: e.clientX, y: e.clientY };
    if (!requestContextMenu({ target, x: point.x, y: point.y, restoreFocus, byKeyboard })) return;
    e.preventDefault();
    const live = win.getSelection();
    if (live && hasSelectedText(live.toString())) live.removeAllRanges();
  };
  const onNativeMenu = (e: MouseEvent) => {
    if (dispatchingSynthetic) return;
    const path = typeof e.composedPath === "function" ? e.composedPath() : undefined;
    const first = path?.at(0);
    const target = first instanceof Element ? first : e.target instanceof Element ? e.target : null;
    const suppress = suppressesNativeMenu({
      shell: doc.documentElement.dataset.shell,
      handled: e.defaultPrevented,
      selected: hasSelectedText(currentSelection()),
      target,
      composedPath: path,
    });
    if (suppress) e.preventDefault();
  };

  win.addEventListener("pointerdown", onPress, true);
  win.addEventListener("keydown", onKey, true);
  win.addEventListener("contextmenu", onContextMenu, true);
  win.addEventListener("contextmenu", onNativeMenu);
  return () => {
    clearTimeout(suppressTimer);
    win.removeEventListener("pointerdown", onPress, true);
    win.removeEventListener("keydown", onKey, true);
    win.removeEventListener("contextmenu", onContextMenu, true);
    win.removeEventListener("contextmenu", onNativeMenu);
  };
}

export function bindContextMenuSource(input: {
  menu: () => { source: Element; byKeyboard: boolean } | null;
  menuId: string;
  pending: () => boolean;
  close: () => void;
}) {
  const { menu, menuId, pending, close } = input;
  createEffect(menu, (open) => {
    if (!open) return undefined;
    const observeParents = () => {
      watch.disconnect();
      for (let el = open.source.parentElement; el; el = el.parentElement) {
        watch.observe(el, { childList: true });
      }
    };
    const watch = new MutationObserver((records) => {
      if (pending()) return;
      if (open.source.isConnected) {
        if (
          records.some((record) =>
            [...record.removedNodes].some((node) => node.contains(open.source)),
          )
        )
          observeParents();
        return;
      }
      const owned = document.getElementById(menuId)?.contains(document.activeElement);
      close();
      if (owned && open.byKeyboard) queueMicrotask(focusOverlayFallback);
    });
    observeParents();
    return () => watch.disconnect();
  });
}

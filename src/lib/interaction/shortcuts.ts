import { isEditableTarget } from "../platform/viewport";
import { isImeKeyEvent, isModKey } from "./inputGuards";
import { isMac, MOD_KEYS, type SingleShortcutAction } from "./keyboardShortcuts";

export type ShortcutAction =
  | SingleShortcutAction
  | "escape"
  | "previousThread"
  | "nextThread"
  | "previousSubagent"
  | "nextSubagent"
  | "historyBack"
  | "historyForward";

type Chord = Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;
type ShortcutEvent = Chord &
  Pick<KeyboardEvent, "key" | "repeat" | "isComposing" | "defaultPrevented" | "target"> & {
    keyCode?: number;
    composedPath?: () => EventTarget[];
  };

const PRINTABLE_ASCII = /^[\x20-\x7e]$/;

export function isTerminalShortcut(e: Chord & { key?: string }): boolean {
  return (
    (e.code === "Backquote" || e.key === "`") && isModKey(e, false) && !e.altKey && !e.shiftKey
  );
}

export function isTerminalFocusExitShortcut(
  e: Chord & { key: string; isComposing?: boolean; keyCode?: number },
): boolean {
  if (isImeKeyEvent({ isComposing: Boolean(e.isComposing), keyCode: e.keyCode })) return false;
  if (e.metaKey || e.altKey) return false;
  if (e.key === "F6" && !e.ctrlKey && !e.shiftKey) return true;
  return (e.key === "Escape" || e.code === "Escape") && e.ctrlKey && e.shiftKey;
}

interface ShortcutContext {
  overlayOpen: boolean;
  otherModalOpen: boolean;
  modalOpen?: boolean;
  settingsTopModal?: boolean;
  subagentPeekTopModal?: boolean;
  mac?: boolean;
}

type ModScope = "normal" | "once" | "settings" | "main" | "mac" | "history";
type ModBinding = [id: keyof typeof MOD_KEYS, scope: ModScope, code: string | null];

const plain: ModBinding[] = [
  ["quickSwitcher", "once", "KeyK"],
  ["toggleSettings", "settings", "Comma"],
  ["macNewThread", "mac", "KeyN"],
  ["findInThread", "normal", "KeyF"],
  ["toggleLeftSidebar", "normal", "KeyB"],
  ["focusComposer", "main", "Slash"],
  ["stopTurn", "main", "Period"],
  ["historyBack", "history", "BracketLeft"],
  ["historyForward", "history", "BracketRight"],
];
const shifted: ModBinding[] = [
  ["newThread", "normal", "KeyO"],
  ["focusComposer", "main", null],
  ["archiveThread", "main", "KeyE"],
];

function optionKey({ code, key }: ShortcutEvent, physical: string, ...keys: string[]) {
  return code === physical || keys.includes(key.toLowerCase());
}

function resolveMod(e: ShortcutEvent, ctx: ShortcutContext, mac: boolean): ShortcutAction | null {
  const normal = !ctx.otherModalOpen;
  if (e.altKey)
    return normal && !e.shiftKey && optionKey(e, "KeyB", "b", "∫") ? "toggleRightSidebar" : null;

  const once = normal && !e.repeat;
  const main = once && !ctx.modalOpen;
  const allowed = {
    normal,
    once,
    main,
    settings: normal || ctx.settingsTopModal,
    mac: normal && mac,
    history: main && mac,
  };
  const logical = e.key.toLowerCase();
  const fallback = !PRINTABLE_ASCII.test(e.key);
  for (const [id, scope, code] of e.shiftKey ? shifted : plain) {
    if (logical !== MOD_KEYS[id].toLowerCase() && !(fallback && e.code === code)) continue;
    if (!allowed[scope]) return null;
    return id === "macNewThread" ? "newThread" : id;
  }
  return null;
}

const threads = new Map<string, ShortcutAction>([
  ["ArrowUp", "previousThread"],
  ["ArrowDown", "nextThread"],
]);
const subagents = new Map<string, ShortcutAction>([
  ["ArrowUp", "previousSubagent"],
  ["ArrowDown", "nextSubagent"],
]);
const nonMacNavigation = new Map<string, ShortcutAction>([
  ...threads,
  ["ArrowLeft", "historyBack"],
  ["ArrowRight", "historyForward"],
]);

function resolveAlt(e: ShortcutEvent, ctx: ShortcutContext, mac: boolean): ShortcutAction | null {
  if (!e.shiftKey && optionKey(e, "Space", " ", "\u00a0"))
    return ctx.otherModalOpen ? null : "toggleDictation";
  if (isEditableTarget(e.composedPath?.()[0] ?? e.target)) return null;
  const subagent = subagents.get(e.key);
  if (e.shiftKey && ctx.subagentPeekTopModal && subagent) return subagent;
  if (ctx.overlayOpen || ctx.modalOpen || ctx.otherModalOpen) return null;
  if (e.shiftKey) return optionKey(e, "KeyU", "u", "¨") ? "nextAttention" : (subagent ?? null);
  return (mac ? threads : nonMacNavigation).get(e.key) ?? null;
}

export function resolveShortcut(e: ShortcutEvent, ctx: ShortcutContext): ShortcutAction | null {
  if (e.defaultPrevented || isImeKeyEvent(e)) return null;
  if (isTerminalShortcut(e)) return e.repeat ? null : "toggleTerminals";
  const mac = ctx.mac ?? isMac();
  if (isModKey(e, mac)) return resolveMod(e, ctx, mac);
  if (e.metaKey || e.ctrlKey || e.repeat) return null;
  if (e.altKey) return resolveAlt(e, ctx, mac);
  return e.key === "Escape" && !e.shiftKey ? "escape" : null;
}

import type { Translator, ZeroParamKey } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";

export const MOD_KEYS = {
  quickSwitcher: "K",
  findInThread: "F",
  newThread: "O",
  macNewThread: "N",
  archiveThread: "E",
  toggleLeftSidebar: "B",
  toggleSettings: ",",
  focusComposer: "/",
  stopTurn: ".",
  historyBack: "[",
  historyForward: "]",
} as const;

export type ShortcutId = keyof typeof SHORTCUT_BY_ID;
export type SingleShortcutAction = Exclude<ShortcutId, "peekThread">;

type ShortcutPart = readonly string[] | "or" | "/";
type Keys = readonly ShortcutPart[];
type RowName<
  Field extends string,
  K = ZeroParamKey,
> = K extends `interaction.shortcuts.row.${infer Name}.${Field}` ? Name : never;
type ShortcutRow = ReturnType<typeof row>;
interface ShortcutKeys {
  keys: Keys;
  macKeys?: Keys | undefined;
}

type FormattedPart = { caps: string[] } | { joiner: string };

const MAC_CAPS: Record<string, string> = { mod: "⌘", alt: "⌥", shift: "⇧", ctrl: "⌃", enter: "↵" };
const OTHER_CAPS: Record<string, string> = {
  mod: "Ctrl",
  alt: "Alt",
  shift: "Shift",
  ctrl: "Ctrl",
  enter: "Enter",
};
const MAC_ORDER = ["ctrl", "alt", "shift", "mod"];
const OTHER_ORDER = ["mod", "ctrl", "alt", "shift"];

export function isMac(
  platform = typeof navigator !== "undefined" ? navigator.platform : "",
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
): boolean {
  return /^(Mac|iPhone|iPad|iPod)/i.test(platform) || /Mac OS X|iPhone|iPad|iPod/.test(userAgent);
}

function formatCombo(keys: readonly string[], mac: boolean, translator: Translator): string[] {
  const order = mac ? MAC_ORDER : OTHER_ORDER;
  const rank = (key: string) => {
    const index = order.indexOf(key);
    return index === -1 ? order.length : index;
  };
  const caps = mac ? MAC_CAPS : OTHER_CAPS;
  return keys
    .toSorted((a, b) => rank(a) - rank(b))
    .map((key) =>
      key === "click" ? translator.t("interaction.shortcuts.key.click") : (caps[key] ?? key),
    );
}

export function formatShortcut(
  row: ShortcutKeys,
  mac: boolean,
  translator: Translator = i18n(),
): FormattedPart[] {
  const parts = (mac && row.macKeys) || row.keys;
  return parts.map((part) => {
    if (typeof part === "string") {
      return {
        joiner: part === "or" ? translator.t("interaction.shortcuts.joiner.or") : part,
      };
    }
    return { caps: formatCombo(part, mac, translator) };
  });
}

function firstChord(row: ShortcutKeys, mac: boolean) {
  return formatShortcut(row, mac).find((part) => "caps" in part)?.caps ?? [];
}

export function formatShortcutLabel(row: ShortcutKeys, mac: boolean): string {
  return firstChord(row, mac).join(mac ? "" : "+");
}

export function shortcutLabelFor(id: ShortcutId, mac = isMac()): string {
  return formatShortcutLabel(SHORTCUT_BY_ID[id], mac);
}

export function shortcutKeysFor(id: ShortcutId, mac = isMac()): string[] {
  return firstChord(SHORTCUT_BY_ID[id], mac);
}

export function messageSearchHint(mac = isMac(), translator: Translator = i18n()): string {
  const keys = shortcutLabelFor("findInThread", mac);
  return keys ? translator.t("interaction.shortcuts.messageSearchHint", { keys }) : "";
}

export function shortcutRuns(parts: readonly FormattedPart[]): FormattedPart[][] {
  const runs: FormattedPart[][] = [];
  for (const part of parts) {
    const last = runs.at(-1);
    const tail = last?.at(-1);
    const slash = (entry: FormattedPart | undefined) =>
      !!entry && "joiner" in entry && entry.joiner === "/";
    if (last && (slash(part) || slash(tail))) last.push(part);
    else runs.push([part]);
  }
  return runs;
}

const ESC = ["Esc"];

function row(name: RowName<"action">, keys: Keys, macKeys?: Keys, subtitle?: ZeroParamKey) {
  return {
    keys,
    macKeys,
    get action() {
      return i18n().t(`interaction.shortcuts.row.${name}.action`);
    },
    get subtitle() {
      return subtitle && i18n().t(subtitle);
    },
  };
}

function described(name: RowName<"subtitle">, keys: Keys, macKeys?: Keys) {
  return row(name, keys, macKeys, `interaction.shortcuts.row.${name}.subtitle`);
}

function group(label: ZeroParamKey, rows: readonly ShortcutRow[]) {
  return {
    rows,
    get label() {
      return i18n().t(label);
    },
  };
}

export const SHORTCUT_BY_ID = {
  quickSwitcher: row("quickSwitcher", [["mod", MOD_KEYS.quickSwitcher]]),
  newThread: row(
    "newThread",
    [["mod", "shift", MOD_KEYS.newThread]],
    [["mod", MOD_KEYS.macNewThread], "or", ["mod", "shift", MOD_KEYS.newThread]],
  ),
  archiveThread: row("archiveThread", [["mod", "shift", MOD_KEYS.archiveThread]]),
  toggleLeftSidebar: described("toggleLeftSidebar", [["mod", MOD_KEYS.toggleLeftSidebar]]),
  toggleRightSidebar: row("toggleRightSidebar", [["alt", "mod", "B"]]),
  toggleSettings: described("toggleSettings", [["mod", MOD_KEYS.toggleSettings]]),
  toggleTerminals: row("toggleTerminals", [["ctrl", "`"]]),
  nextAttention: described("nextAttention", [["alt", "shift", "U"]]),
  peekThread: described("peekThread", [["alt", "click"]]),
  focusComposer: described("focusComposer", [["mod", MOD_KEYS.focusComposer]]),
  stopTurn: row("stopTurn", [["mod", MOD_KEYS.stopTurn]]),
  toggleDictation: row("toggleDictation", [["alt", "Space"]]),
  findInThread: row("findInThread", [["mod", MOD_KEYS.findInThread]]),
};

export const SHORTCUT_GROUPS = [
  group("interaction.shortcuts.group.global", [
    SHORTCUT_BY_ID.quickSwitcher,
    SHORTCUT_BY_ID.newThread,
    SHORTCUT_BY_ID.archiveThread,
    SHORTCUT_BY_ID.toggleLeftSidebar,
    SHORTCUT_BY_ID.toggleRightSidebar,
    SHORTCUT_BY_ID.toggleSettings,
    SHORTCUT_BY_ID.toggleTerminals,
    described("closeDrawerOrDraft", [ESC]),
  ]),
  group("interaction.shortcuts.group.navigation", [
    described("previousNextThread", [["alt", "↑"], "/", ["alt", "↓"]]),
    described("previousNextSubagent", [["alt", "shift", "↑"], "/", ["alt", "shift", "↓"]]),
    SHORTCUT_BY_ID.nextAttention,
    described(
      "backForward",
      [["alt", "←"], "/", ["alt", "→"]],
      [["mod", MOD_KEYS.historyBack], "/", ["mod", MOD_KEYS.historyForward]],
    ),
    SHORTCUT_BY_ID.peekThread,
    described("peekOrOpenThreadLink", [["click"], "/", ["mod", "click"]]),
    row("openPeekedThread", [["mod", "enter"]]),
    described("backInPeek", [ESC]),
    described("resizeSidebar", [["←"], "/", ["→"]]),
  ]),
  group("interaction.shortcuts.group.composer", [
    SHORTCUT_BY_ID.focusComposer,
    SHORTCUT_BY_ID.stopTurn,
    described("sendOrQueue", [["enter"]]),
    described("sendNow", [["mod", "enter"]]),
    described("newLine", [["shift", "enter"]]),
    SHORTCUT_BY_ID.toggleDictation,
    row("discardDictation", [ESC]),
    described("recallPrompt", [["↑"], "/", ["↓"]]),
    described("moveSuggestions", [["↑"], "/", ["↓"], "or", ["ctrl", "P"], "/", ["ctrl", "N"]]),
    described("acceptSuggestion", [["Tab"], "or", ["enter"], "/", ESC]),
    described("acceptPrediction", [["Tab"], "/", ESC]),
    described("answerOther", [["enter"]]),
  ]),
  group("interaction.shortcuts.group.timeline", [
    SHORTCUT_BY_ID.findInThread,
    described("nextPreviousMatch", [["enter"], "/", ["shift", "enter"]]),
    described("closeSearch", [ESC]),
    described("scrollTimeline", [
      ["↑"],
      ["↓"],
      ["PgUp"],
      ["PgDn"],
      ["Home"],
      ["End"],
      ["Space"],
      ["shift", "Space"],
    ]),
  ]),
  group("interaction.shortcuts.group.overlays", [
    described("quickSwitcherNav", [["↑"], ["↓"], "/", ["enter"], "/", ESC]),
    row("peekInQuickSwitcher", [["alt", "enter"]]),
    described("browseGit", [["↑"], ["↓"], "/", ["←"], ["→"], "/", ["Backspace"], "/", ESC]),
    described("openItemMenu", [["shift", "F10"], "or", ["Menu"]]),
    described("mediaViewer", [["←"], ["→"], "/", ["+"], ["−"], ["0"]]),
    described("cancelTwoStep", [ESC]),
    described("stepBackOrClose", [ESC]),
    row("switchTabs", [["←"], ["→"], ["Home"], ["End"]]),
    row("changeSegmentedChoice", [["←"], ["→"], ["↑"], ["↓"]]),
    described("leaveTerminalInput", [["ctrl", "shift", "Esc"], "or", ["F6"]]),
    described("moveTerminalRailRow", [["←"], "/", ["→"]]),
    described("renameTerminalTab", [["F2"]]),
    described("insertPastedText", [["enter"], "/", ["shift", "enter"]]),
    row("saveOrCancelFolderName", [["enter"], "/", ESC]),
  ]),
];

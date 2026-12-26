import type { PlainMessageArgs, PlainMessageKey } from "../i18n/generated/types.ts";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";

type ZeroParamKey = {
  [K in PlainMessageKey]: [PlainMessageArgs[K]] extends [never] ? K : never;
}[PlainMessageKey];

export type SingleShortcutAction =
  | "quickSwitcher"
  | "newThread"
  | "archiveThread"
  | "toggleLeftSidebar"
  | "toggleRightSidebar"
  | "toggleSettings"
  | "toggleTerminals"
  | "nextAttention"
  | "focusComposer"
  | "stopTurn"
  | "toggleDictation"
  | "findInThread";

export type ShortcutId = SingleShortcutAction | "peekThread";

type ShortcutPart = readonly string[] | "or" | "/";

export interface ShortcutRow {
  id?: ShortcutId;
  action: string;
  subtitle?: string;
  keys: readonly ShortcutPart[];
  macKeys?: readonly ShortcutPart[];
}

interface ShortcutGroup {
  label: string;
  rows: readonly ShortcutRow[];
}

interface ShortcutRowDef {
  readonly id?: ShortcutId;
  readonly actionKey: ZeroParamKey;
  readonly subtitleKey?: ZeroParamKey;
  readonly keys: readonly ShortcutPart[];
  readonly macKeys?: readonly ShortcutPart[];
}

interface ShortcutGroupDef {
  readonly labelKey: ZeroParamKey;
  readonly rows: readonly ShortcutRowDef[];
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
  row: Pick<ShortcutRow, "keys" | "macKeys">,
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

export function formatShortcutLabel(
  row: Pick<ShortcutRow, "keys" | "macKeys">,
  mac: boolean,
): string {
  const first = formatShortcut(row, mac).find((part): part is { caps: string[] } => "caps" in part);
  if (!first) return "";
  return mac ? first.caps.join("") : first.caps.join("+");
}

export function shortcutDescriptorFor(id: ShortcutId, translator?: Translator): ShortcutRow {
  return translator ? materializeRow(SHORTCUT_DEF_BY_ID[id], translator) : SHORTCUT_BY_ID[id];
}

export function shortcutLabelFor(id: ShortcutId, mac = isMac()): string {
  return formatShortcutLabel(SHORTCUT_DEF_BY_ID[id], mac);
}

export function shortcutKeysFor(id: ShortcutId, mac = isMac()): string[] {
  const first = formatShortcut(SHORTCUT_DEF_BY_ID[id], mac).find(
    (part): part is { caps: string[] } => "caps" in part,
  );
  return first ? first.caps : [];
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

const SHORTCUT_GROUP_DEFS: readonly ShortcutGroupDef[] = [
  {
    labelKey: "interaction.shortcuts.group.global",
    rows: [
      {
        id: "quickSwitcher",
        actionKey: "interaction.shortcuts.row.quickSwitcher.action",
        keys: [["mod", "K"]],
      },
      {
        id: "newThread",
        actionKey: "interaction.shortcuts.row.newThread.action",
        keys: [["mod", "shift", "O"]],
        macKeys: [["mod", "N"], "or", ["mod", "shift", "O"]],
      },
      {
        id: "archiveThread",
        actionKey: "interaction.shortcuts.row.archiveThread.action",
        keys: [["mod", "shift", "E"]],
      },
      {
        id: "toggleLeftSidebar",
        actionKey: "interaction.shortcuts.row.toggleLeftSidebar.action",
        subtitleKey: "interaction.shortcuts.row.toggleLeftSidebar.subtitle",
        keys: [["mod", "B"]],
      },
      {
        id: "toggleRightSidebar",
        actionKey: "interaction.shortcuts.row.toggleRightSidebar.action",
        keys: [["alt", "mod", "B"]],
      },
      {
        id: "toggleSettings",
        actionKey: "interaction.shortcuts.row.toggleSettings.action",
        subtitleKey: "interaction.shortcuts.row.toggleSettings.subtitle",
        keys: [["mod", ","]],
      },
      {
        id: "toggleTerminals",
        actionKey: "interaction.shortcuts.row.toggleTerminals.action",
        keys: [["ctrl", "`"]],
      },
      {
        actionKey: "interaction.shortcuts.row.closeDrawerOrDraft.action",
        subtitleKey: "interaction.shortcuts.row.closeDrawerOrDraft.subtitle",
        keys: [ESC],
      },
    ],
  },
  {
    labelKey: "interaction.shortcuts.group.navigation",
    rows: [
      {
        actionKey: "interaction.shortcuts.row.previousNextThread.action",
        subtitleKey: "interaction.shortcuts.row.previousNextThread.subtitle",
        keys: [["alt", "↑"], "/", ["alt", "↓"]],
      },
      {
        actionKey: "interaction.shortcuts.row.previousNextSubagent.action",
        subtitleKey: "interaction.shortcuts.row.previousNextSubagent.subtitle",
        keys: [["alt", "shift", "↑"], "/", ["alt", "shift", "↓"]],
      },
      {
        id: "nextAttention",
        actionKey: "interaction.shortcuts.row.nextAttention.action",
        subtitleKey: "interaction.shortcuts.row.nextAttention.subtitle",
        keys: [["alt", "shift", "U"]],
      },
      {
        actionKey: "interaction.shortcuts.row.backForward.action",
        subtitleKey: "interaction.shortcuts.row.backForward.subtitle",
        keys: [["alt", "←"], "/", ["alt", "→"]],
        macKeys: [["mod", "["], "/", ["mod", "]"]],
      },
      {
        id: "peekThread",
        actionKey: "interaction.shortcuts.row.peekThread.action",
        subtitleKey: "interaction.shortcuts.row.peekThread.subtitle",
        keys: [["alt", "click"]],
      },
      {
        actionKey: "interaction.shortcuts.row.peekOrOpenThreadLink.action",
        subtitleKey: "interaction.shortcuts.row.peekOrOpenThreadLink.subtitle",
        keys: [["click"], "/", ["mod", "click"]],
      },
      {
        actionKey: "interaction.shortcuts.row.openPeekedThread.action",
        keys: [["mod", "enter"]],
      },
      {
        actionKey: "interaction.shortcuts.row.backInPeek.action",
        subtitleKey: "interaction.shortcuts.row.backInPeek.subtitle",
        keys: [ESC],
      },
      {
        actionKey: "interaction.shortcuts.row.resizeSidebar.action",
        subtitleKey: "interaction.shortcuts.row.resizeSidebar.subtitle",
        keys: [["←"], "/", ["→"]],
      },
    ],
  },
  {
    labelKey: "interaction.shortcuts.group.composer",
    rows: [
      {
        id: "focusComposer",
        actionKey: "interaction.shortcuts.row.focusComposer.action",
        subtitleKey: "interaction.shortcuts.row.focusComposer.subtitle",
        keys: [["mod", "/"]],
      },
      {
        id: "stopTurn",
        actionKey: "interaction.shortcuts.row.stopTurn.action",
        keys: [["mod", "."]],
      },
      {
        actionKey: "interaction.shortcuts.row.sendOrQueue.action",
        subtitleKey: "interaction.shortcuts.row.sendOrQueue.subtitle",
        keys: [["enter"]],
      },
      {
        actionKey: "interaction.shortcuts.row.sendNow.action",
        subtitleKey: "interaction.shortcuts.row.sendNow.subtitle",
        keys: [["mod", "enter"]],
      },
      {
        actionKey: "interaction.shortcuts.row.newLine.action",
        subtitleKey: "interaction.shortcuts.row.newLine.subtitle",
        keys: [["shift", "enter"]],
      },
      {
        id: "toggleDictation",
        actionKey: "interaction.shortcuts.row.toggleDictation.action",
        keys: [["alt", "Space"]],
      },
      {
        actionKey: "interaction.shortcuts.row.discardDictation.action",
        keys: [ESC],
      },
      {
        actionKey: "interaction.shortcuts.row.recallPrompt.action",
        subtitleKey: "interaction.shortcuts.row.recallPrompt.subtitle",
        keys: [["↑"], "/", ["↓"]],
      },
      {
        actionKey: "interaction.shortcuts.row.moveSuggestions.action",
        subtitleKey: "interaction.shortcuts.row.moveSuggestions.subtitle",
        keys: [["↑"], "/", ["↓"], "or", ["ctrl", "P"], "/", ["ctrl", "N"]],
      },
      {
        actionKey: "interaction.shortcuts.row.acceptSuggestion.action",
        subtitleKey: "interaction.shortcuts.row.acceptSuggestion.subtitle",
        keys: [["Tab"], "or", ["enter"], "/", ESC],
      },
      {
        actionKey: "interaction.shortcuts.row.acceptPrediction.action",
        subtitleKey: "interaction.shortcuts.row.acceptPrediction.subtitle",
        keys: [["Tab"], "/", ESC],
      },
      {
        actionKey: "interaction.shortcuts.row.answerOther.action",
        subtitleKey: "interaction.shortcuts.row.answerOther.subtitle",
        keys: [["enter"]],
      },
    ],
  },
  {
    labelKey: "interaction.shortcuts.group.timeline",
    rows: [
      {
        id: "findInThread",
        actionKey: "interaction.shortcuts.row.findInThread.action",
        keys: [["mod", "F"]],
      },
      {
        actionKey: "interaction.shortcuts.row.nextPreviousMatch.action",
        subtitleKey: "interaction.shortcuts.row.nextPreviousMatch.subtitle",
        keys: [["enter"], "/", ["shift", "enter"]],
      },
      {
        actionKey: "interaction.shortcuts.row.closeSearch.action",
        subtitleKey: "interaction.shortcuts.row.closeSearch.subtitle",
        keys: [ESC],
      },
      {
        actionKey: "interaction.shortcuts.row.scrollTimeline.action",
        subtitleKey: "interaction.shortcuts.row.scrollTimeline.subtitle",
        keys: [["↑"], ["↓"], ["PgUp"], ["PgDn"], ["Home"], ["End"], ["Space"], ["shift", "Space"]],
      },
    ],
  },
  {
    labelKey: "interaction.shortcuts.group.overlays",
    rows: [
      {
        actionKey: "interaction.shortcuts.row.quickSwitcherNav.action",
        subtitleKey: "interaction.shortcuts.row.quickSwitcherNav.subtitle",
        keys: [["↑"], ["↓"], "/", ["enter"], "/", ESC],
      },
      {
        actionKey: "interaction.shortcuts.row.peekInQuickSwitcher.action",
        keys: [["alt", "enter"]],
      },
      {
        actionKey: "interaction.shortcuts.row.browseGit.action",
        subtitleKey: "interaction.shortcuts.row.browseGit.subtitle",
        keys: [["↑"], ["↓"], "/", ["←"], ["→"], "/", ["Backspace"], "/", ESC],
      },
      {
        actionKey: "interaction.shortcuts.row.openItemMenu.action",
        subtitleKey: "interaction.shortcuts.row.openItemMenu.subtitle",
        keys: [["shift", "F10"], "or", ["Menu"]],
      },
      {
        actionKey: "interaction.shortcuts.row.mediaViewer.action",
        subtitleKey: "interaction.shortcuts.row.mediaViewer.subtitle",
        keys: [["←"], ["→"], "/", ["+"], ["−"], ["0"]],
      },
      {
        actionKey: "interaction.shortcuts.row.cancelTwoStep.action",
        subtitleKey: "interaction.shortcuts.row.cancelTwoStep.subtitle",
        keys: [ESC],
      },
      {
        actionKey: "interaction.shortcuts.row.stepBackOrClose.action",
        subtitleKey: "interaction.shortcuts.row.stepBackOrClose.subtitle",
        keys: [ESC],
      },
      {
        actionKey: "interaction.shortcuts.row.switchTabs.action",
        keys: [["←"], ["→"], ["Home"], ["End"]],
      },
      {
        actionKey: "interaction.shortcuts.row.changeSegmentedChoice.action",
        keys: [["←"], ["→"], ["↑"], ["↓"]],
      },
      {
        actionKey: "interaction.shortcuts.row.leaveTerminalInput.action",
        subtitleKey: "interaction.shortcuts.row.leaveTerminalInput.subtitle",
        keys: [["ctrl", "shift", "Esc"], "or", ["F6"]],
      },
      {
        actionKey: "interaction.shortcuts.row.moveTerminalRailRow.action",
        subtitleKey: "interaction.shortcuts.row.moveTerminalRailRow.subtitle",
        keys: [["←"], "/", ["→"]],
      },
      {
        actionKey: "interaction.shortcuts.row.renameTerminalTab.action",
        subtitleKey: "interaction.shortcuts.row.renameTerminalTab.subtitle",
        keys: [["F2"]],
      },
      {
        actionKey: "interaction.shortcuts.row.insertPastedText.action",
        subtitleKey: "interaction.shortcuts.row.insertPastedText.subtitle",
        keys: [["enter"], "/", ["shift", "enter"]],
      },
      {
        actionKey: "interaction.shortcuts.row.saveOrCancelFolderName.action",
        keys: [["enter"], "/", ESC],
      },
    ],
  },
];

function materializeRow(def: ShortcutRowDef, translator: Translator): ShortcutRow {
  return {
    ...(def.id ? { id: def.id } : {}),
    action: translator.t(def.actionKey),
    ...(def.subtitleKey ? { subtitle: translator.t(def.subtitleKey) } : {}),
    keys: def.keys,
    ...(def.macKeys ? { macKeys: def.macKeys } : {}),
  };
}

function createReactiveRow(def: ShortcutRowDef): ShortcutRow {
  const row: ShortcutRow = {
    ...(def.id ? { id: def.id } : {}),
    get action() {
      return i18n().t(def.actionKey);
    },
    keys: def.keys,
    ...(def.macKeys ? { macKeys: def.macKeys } : {}),
  };
  if (def.subtitleKey) {
    const subtitleKey = def.subtitleKey;
    Object.defineProperty(row, "subtitle", {
      enumerable: true,
      get: () => i18n().t(subtitleKey),
    });
  }
  return row;
}

export function getShortcutGroups(translator: Translator = i18n()): readonly ShortcutGroup[] {
  return SHORTCUT_GROUP_DEFS.map((group) => ({
    label: translator.t(group.labelKey),
    rows: group.rows.map((row) => materializeRow(row, translator)),
  }));
}

const SHORTCUT_DEF_BY_ID: Readonly<Record<ShortcutId, ShortcutRowDef>> = Object.fromEntries(
  SHORTCUT_GROUP_DEFS.flatMap((group) => group.rows)
    .filter((entry): entry is ShortcutRowDef & { id: ShortcutId } => entry.id !== undefined)
    .map((entry) => [entry.id, entry]),
) as Record<ShortcutId, ShortcutRowDef>;

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = SHORTCUT_GROUP_DEFS.map((group) => ({
  get label() {
    return i18n().t(group.labelKey);
  },
  rows: group.rows.map(createReactiveRow),
}));

export const SHORTCUT_BY_ID: Readonly<Record<ShortcutId, ShortcutRow>> = Object.fromEntries(
  SHORTCUT_GROUPS.flatMap((group) => group.rows)
    .filter((entry): entry is ShortcutRow & { id: ShortcutId } => entry.id !== undefined)
    .map((entry) => [entry.id, entry]),
) as Record<ShortcutId, ShortcutRow>;

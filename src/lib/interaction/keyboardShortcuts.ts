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

type FormattedPart = { caps: string[] } | { joiner: "or" | "/" };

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

function formatCombo(keys: readonly string[], mac: boolean): string[] {
  const order = mac ? MAC_ORDER : OTHER_ORDER;
  const rank = (key: string) => {
    const index = order.indexOf(key);
    return index === -1 ? order.length : index;
  };
  const caps = mac ? MAC_CAPS : OTHER_CAPS;
  return [...keys]
    .slice()
    .sort((a, b) => rank(a) - rank(b))
    .map((key) => caps[key] ?? key);
}

export function formatShortcut(
  row: Pick<ShortcutRow, "keys" | "macKeys">,
  mac: boolean,
): FormattedPart[] {
  const parts = (mac && row.macKeys) || row.keys;
  return parts.map((part) =>
    typeof part === "string" ? { joiner: part } : { caps: formatCombo(part, mac) },
  );
}

export function formatShortcutLabel(
  row: Pick<ShortcutRow, "keys" | "macKeys">,
  mac: boolean,
): string {
  const first = formatShortcut(row, mac).find((part): part is { caps: string[] } => "caps" in part);
  if (!first) return "";
  return mac ? first.caps.join("") : first.caps.join("+");
}

export function shortcutDescriptorFor(id: ShortcutId): ShortcutRow {
  return SHORTCUT_BY_ID[id];
}

export function shortcutLabelFor(id: ShortcutId, mac = isMac()): string {
  return formatShortcutLabel(SHORTCUT_BY_ID[id], mac);
}

export function shortcutKeysFor(id: ShortcutId, mac = isMac()): string[] {
  const first = formatShortcut(SHORTCUT_BY_ID[id], mac).find(
    (part): part is { caps: string[] } => "caps" in part,
  );
  return first ? first.caps : [];
}

export function messageSearchHint(mac = isMac()): string {
  const keys = shortcutLabelFor("findInThread", mac);
  return keys ? `Press ${keys} in a thread to search its messages.` : "";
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

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    label: "Global & layout",
    rows: [
      { id: "quickSwitcher", action: "Quick switcher", keys: [["mod", "K"]] },
      {
        id: "newThread",
        action: "New thread",
        keys: [["mod", "shift", "O"]],
        macKeys: [["mod", "N"], "or", ["mod", "shift", "O"]],
      },
      { id: "archiveThread", action: "Archive current thread", keys: [["mod", "shift", "E"]] },
      {
        id: "toggleLeftSidebar",
        action: "Toggle left sidebar",
        subtitle: "Or the drawer on mobile",
        keys: [["mod", "B"]],
      },
      { id: "toggleRightSidebar", action: "Toggle right sidebar", keys: [["alt", "mod", "B"]] },
      {
        id: "toggleSettings",
        action: "Open or close Settings",
        subtitle: "Asks before discarding edits",
        keys: [["mod", ","]],
      },
      { id: "toggleTerminals", action: "Toggle terminals", keys: [["ctrl", "`"]] },
      {
        action: "Close the drawer or an empty draft",
        subtitle: "When nothing else takes it",
        keys: [ESC],
      },
    ],
  },
  {
    label: "Thread navigation",
    rows: [
      {
        action: "Previous or next thread",
        subtitle: "Walks the visible sidebar, outside text fields",
        keys: [["alt", "↑"], "/", ["alt", "↓"]],
      },
      {
        action: "Previous or next subagent",
        subtitle: "Walks the active subagent tree, outside text fields",
        keys: [["alt", "shift", "↑"], "/", ["alt", "shift", "↓"]],
      },
      {
        id: "nextAttention",
        action: "Next finished or needs input",
        subtitle: "Across every folder, outside text fields",
        keys: [["alt", "shift", "U"]],
      },
      {
        action: "Back or forward",
        subtitle: "Through the threads you opened; Alt arrows stay outside text fields",
        keys: [["alt", "←"], "/", ["alt", "→"]],
        macKeys: [["mod", "["], "/", ["mod", "]"]],
      },
      {
        id: "peekThread",
        action: "Peek a thread",
        subtitle: "Click a sidebar row that isn't open",
        keys: [["alt", "Click"]],
      },
      {
        action: "Peek or open a thread link",
        subtitle: "In messages; Enter peeks, modifier+Enter opens",
        keys: [["Click"], "/", ["mod", "Click"]],
      },
      { action: "Open the peeked thread", keys: [["mod", "enter"]] },
      { action: "Back in Peek", subtitle: "Closes Peek at its first thread", keys: [ESC] },
      {
        action: "Resize left or right sidebar",
        subtitle:
          "Divider focused; Shift for bigger steps, Home or End for min/max, 0 or Enter to reset",
        keys: [["←"], "/", ["→"]],
      },
    ],
  },
  {
    label: "Composer, dictation & prompts",
    rows: [
      {
        id: "focusComposer",
        action: "Focus composer",
        subtitle: "From anywhere in the thread",
        keys: [["mod", "/"]],
      },
      { id: "stopTurn", action: "Stop the running turn", keys: [["mod", "."]] },
      {
        action: "Send or queue",
        subtitle: "Hardware keyboard, composer focused",
        keys: [["enter"]],
      },
      {
        action: "Send now",
        subtitle: "Steers a running turn instead of queueing",
        keys: [["mod", "enter"]],
      },
      {
        action: "New line",
        subtitle: "Enter alone does this on a touch keyboard",
        keys: [["shift", "enter"]],
      },
      { id: "toggleDictation", action: "Start or finish dictation", keys: [["alt", "Space"]] },
      { action: "Discard dictation", keys: [ESC] },
      {
        action: "Recall a previous or later prompt",
        subtitle: "Caret on the first or last line",
        keys: [["↑"], "/", ["↓"]],
      },
      {
        action: "Move through suggestions",
        subtitle: "Mentions and skills",
        keys: [["↑"], "/", ["↓"], "or", ["ctrl", "P"], "/", ["ctrl", "N"]],
      },
      {
        action: "Accept or dismiss a suggestion",
        subtitle: "Mentions and skills",
        keys: [["Tab"], "or", ["enter"], "/", ESC],
      },
      {
        action: "Accept or dismiss a prompt prediction",
        subtitle: "When the composer is empty",
        keys: [["Tab"], "/", ESC],
      },
      {
        action: "Answer with your own text",
        subtitle: "Other field of a question",
        keys: [["enter"]],
      },
    ],
  },
  {
    label: "Timeline & search",
    rows: [
      { id: "findInThread", action: "Find in thread", keys: [["mod", "F"]] },
      {
        action: "Next or previous match",
        subtitle: "Search field focused",
        keys: [["enter"], "/", ["shift", "enter"]],
      },
      { action: "Close search", subtitle: "Returns focus", keys: [ESC] },
      {
        action: "Scroll the timeline",
        subtitle: "Scrolling up stops following new output",
        keys: [["↑"], ["↓"], ["PgUp"], ["PgDn"], ["Home"], ["End"], ["Space"], ["shift", "Space"]],
      },
    ],
  },
  {
    label: "Overlays, quick switcher & terminal",
    rows: [
      {
        action: "Move, open, or close in the quick switcher",
        subtitle: "PageUp and PageDown jump long lists; Tab moves between buttons",
        keys: [["↑"], ["↓"], "/", ["enter"], "/", ESC],
      },
      {
        action: "Peek a thread in the quick switcher",
        keys: [["alt", "enter"]],
      },
      {
        action: "Browse Git changes and commits",
        subtitle:
          "Arrows move lists; Right expands or opens, Left collapses or moves up a directory, Backspace steps back before Left in mobile trees, Esc steps back",
        keys: [["↑"], ["↓"], "/", ["←"], ["→"], "/", ["Backspace"], "/", ESC],
      },
      {
        action: "Open item menu",
        subtitle: "On a focused thread, folder, terminal tab, or timeline item",
        keys: [["shift", "F10"], "or", ["Menu"]],
      },
      {
        action: "Step, pan, or zoom in the media viewer",
        subtitle: "Arrows switch items or pan zoomed images; + / − / 0 zooms images",
        keys: [["←"], ["→"], "/", ["+"], ["−"], ["0"]],
      },
      { action: "Cancel a two-step action", subtitle: "A second press closes", keys: [ESC] },
      {
        action: "Step back or close",
        subtitle: "Search, then the page, then the overlay",
        keys: [ESC],
      },
      { action: "Switch tabs", keys: [["←"], ["→"], ["Home"], ["End"]] },
      { action: "Change a segmented choice", keys: [["←"], ["→"], ["↑"], ["↓"]] },
      {
        action: "Leave terminal input",
        subtitle: "Moves focus out of the terminal without closing",
        keys: [["ctrl", "shift", "Esc"], "or", ["F6"]],
      },
      {
        action: "Move within a terminal rail row",
        subtitle: "Steps between the terminal tab and its close button",
        keys: [["←"], "/", ["→"]],
      },
      {
        action: "Rename a terminal tab",
        subtitle: "Then Enter saves, Esc cancels",
        keys: [["F2"]],
      },
      {
        action: "Insert pasted text",
        subtitle: "Touch paste bar, with a new line",
        keys: [["enter"], "/", ["shift", "enter"]],
      },
      { action: "Save or cancel a folder name", keys: [["enter"], "/", ESC] },
    ],
  },
];

export const SHORTCUT_BY_ID: Readonly<Record<ShortcutId, ShortcutRow>> = Object.fromEntries(
  SHORTCUT_GROUPS.flatMap((group) => group.rows)
    .filter((entry): entry is ShortcutRow & { id: ShortcutId } => entry.id !== undefined)
    .map((entry) => [entry.id, entry]),
) as Record<ShortcutId, ShortcutRow>;

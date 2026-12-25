import { describe, expect, it } from "vitest";
import type { RenAgent } from "@ren/client";
import { isEditableTarget } from "../platform/viewport";
import {
  findAdjacentThreadId,
  findNextAttentionTarget,
  findNextAttentionThreadId,
  isTerminalFocusExitShortcut,
  resolveShortcut,
} from "./shortcuts";
import { buildSidebarSections, indexSidebarNodes } from "../sidebar/sidebar";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { makeThread } from "../../test/builders";

type KeyInit = Partial<Parameters<typeof resolveShortcut>[0]>;
type ResolveOpts = {
  overlayOpen?: boolean;
  otherModalOpen?: boolean;
  modalOpen?: boolean;
  settingsTopModal?: boolean;
  subagentPeekTopModal?: boolean;
  mac?: boolean;
};
const el = (tagName: string, isContentEditable = false) =>
  ({ tagName, isContentEditable }) as unknown as EventTarget;
const resolve = (
  init: KeyInit,
  overlayOpen = false,
  otherModalOpen = false,
  opts: Omit<ResolveOpts, "overlayOpen" | "otherModalOpen"> = {},
) =>
  resolveShortcut(
    {
      key: "",
      code: "",
      keyCode: 0,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      target: el("BODY"),
      ...init,
    },
    { overlayOpen, otherModalOpen, mac: true, ...opts },
  );

const CMD_K = { key: "k", code: "KeyK", metaKey: true };
const CMD_F = { key: "f", code: "KeyF", metaKey: true };
const CMD_N = { key: "n", code: "KeyN", metaKey: true };
const CMD_B = { key: "b", code: "KeyB", metaKey: true };
const CMD_OPT_B = { key: "∫", code: "KeyB", metaKey: true, altKey: true };
const CMD_SHIFT_O = { key: "O", code: "KeyO", metaKey: true, shiftKey: true };
const CMD_COMMA = { key: ",", code: "Comma", metaKey: true };
const OPT_UP = { key: "ArrowUp", code: "ArrowUp", altKey: true };
const OPT_DOWN = { key: "ArrowDown", code: "ArrowDown", altKey: true };
const OPT_LEFT = { key: "ArrowLeft", code: "ArrowLeft", altKey: true };
const OPT_RIGHT = { key: "ArrowRight", code: "ArrowRight", altKey: true };
const OPT_SHIFT_U = { key: "¨", code: "KeyU", altKey: true, shiftKey: true };
const CMD_SLASH = { key: "/", code: "Slash", metaKey: true };
const CMD_PERIOD = { key: ".", code: "Period", metaKey: true };
const CMD_LB = { key: "[", code: "BracketLeft", metaKey: true };
const CMD_RB = { key: "]", code: "BracketRight", metaKey: true };
const CMD_SHIFT_E = { key: "E", code: "KeyE", metaKey: true, shiftKey: true };
const CTRL_BQ = { key: "`", code: "Backquote", ctrlKey: true };
const OPT_SPACE = { key: "\u00a0", code: "Space", altKey: true };

describe("resolveShortcut & isEditableTarget", () => {
  it("maps core chords, dead/Option physical keys, shadow-DOM targets, and modal blocking rules", () => {
    expect([
      resolve(CMD_N),
      resolve(CMD_SHIFT_O),
      resolve(CMD_B),
      resolve(CMD_OPT_B),
      resolve(CMD_COMMA),
      resolve(OPT_UP),
      resolve(OPT_DOWN),
      resolve({ ...OPT_SHIFT_U, key: "Dead" }),
      resolve(CMD_SLASH),
      resolve(CMD_PERIOD),
      resolve(CMD_LB),
      resolve(CMD_RB),
      resolve(CTRL_BQ),
      resolve(OPT_SPACE),
    ]).toEqual([
      "newThread",
      "newThread",
      "toggleLeftSidebar",
      "toggleRightSidebar",
      "toggleSettings",
      "previousThread",
      "nextThread",
      "nextAttention",
      "focusComposer",
      "stopTurn",
      "historyBack",
      "historyForward",
      "toggleTerminals",
      "toggleDictation",
    ]);
    expect(
      resolve({ ...OPT_DOWN, target: el("DIV"), composedPath: () => [el("TEXTAREA"), el("DIV")] }),
    ).toBeNull();
    expect(resolve({ ...CMD_LB, target: el("TEXTAREA") })).toBe("historyBack");
    expect(resolve({ ...CMD_LB, metaKey: false, ctrlKey: true })).toBeNull();
    expect(resolve(CTRL_BQ, true, true)).toBe("toggleTerminals");
    expect(resolve(CMD_K, true, false)).toBe("quickSwitcher");
    expect(resolve(CMD_K, true, true)).toBeNull();
    expect(resolve(CMD_F, true, true)).toBeNull();
    expect(resolve(OPT_SPACE, true, true)).toBeNull();
    expect(resolve(OPT_UP, true)).toBeNull();
    expect(resolve(CMD_N, true, false)).toBe("newThread");
    expect(resolve(CMD_N, true, true)).toBeNull();
    expect(resolve(CMD_SHIFT_O, true, true)).toBeNull();
    expect(resolve(CMD_B, true, true)).toBeNull();
    expect(resolve(CMD_OPT_B, true, true)).toBeNull();
    expect(resolve(CMD_COMMA, true, true)).toBeNull();
    expect(resolve(CMD_COMMA, true, true, { settingsTopModal: true })).toBe("toggleSettings");
    expect(resolve({ ...OPT_UP, shiftKey: true }, true, true)).toBeNull();
    expect(resolve({ ...OPT_UP, shiftKey: true }, true, true, { subagentPeekTopModal: true })).toBe(
      "previousSubagent",
    );
    expect(
      resolve({ ...OPT_DOWN, shiftKey: true }, true, true, { subagentPeekTopModal: true }),
    ).toBe("nextSubagent");
    expect(resolve({ ...CMD_SHIFT_O, altKey: true })).toBeNull();
    expect(resolve({ ...CMD_COMMA, altKey: true })).toBeNull();
    expect(resolve({ ...OPT_SPACE, ctrlKey: true })).toBeNull();
    expect(resolve({ key: "Escape", code: "Escape", ctrlKey: true, shiftKey: true })).toBeNull();
    expect(resolve({ ...CMD_K, isComposing: true })).toBeNull();
    expect(resolve({ ...CMD_K, defaultPrevented: true })).toBeNull();
    expect(resolve({ ...CMD_K, repeat: true })).toBeNull();
    expect([
      isEditableTarget(el("TEXTAREA")),
      isEditableTarget(el("DIV", true)),
      isEditableTarget(el("BUTTON")),
    ]).toEqual([true, true, false]);
  });

  it("isolates Apple mod to Command so macOS Ctrl editing chords stay untouched, and maps Ctrl + Alt history off-Mac", () => {
    for (const chord of [
      { key: "b", code: "KeyB", ctrlKey: true },
      { key: "f", code: "KeyF", ctrlKey: true },
      { key: "k", code: "KeyK", ctrlKey: true },
      { key: ",", code: "Comma", ctrlKey: true },
      { key: "O", code: "KeyO", ctrlKey: true, shiftKey: true },
      { key: "E", code: "KeyE", ctrlKey: true, shiftKey: true },
      { key: "/", code: "Slash", ctrlKey: true },
      { key: ".", code: "Period", ctrlKey: true },
      { key: "b", code: "KeyB", metaKey: true, ctrlKey: true },
      OPT_LEFT,
      OPT_RIGHT,
    ]) {
      expect(resolve(chord, false, false, { mac: true })).toBeNull();
    }
    expect(resolve(CTRL_BQ, false, false, { mac: true })).toBe("toggleTerminals");

    const offMac = (init: KeyInit) => resolve(init, false, false, { mac: false });
    expect([
      offMac({ key: "k", code: "KeyK", ctrlKey: true }),
      offMac({ key: "f", code: "KeyF", ctrlKey: true }),
      offMac({ key: "b", code: "KeyB", ctrlKey: true }),
      offMac({ key: "b", code: "KeyB", ctrlKey: true, altKey: true }),
      offMac({ key: "O", code: "KeyO", ctrlKey: true, shiftKey: true }),
      offMac({ key: ",", code: "Comma", ctrlKey: true }),
      offMac({ key: "E", code: "KeyE", ctrlKey: true, shiftKey: true }),
      offMac({ key: "/", code: "Slash", ctrlKey: true }),
      offMac({ key: ".", code: "Period", ctrlKey: true }),
      offMac(CTRL_BQ),
      offMac(OPT_LEFT),
      offMac(OPT_RIGHT),
    ]).toEqual([
      "quickSwitcher",
      "findInThread",
      "toggleLeftSidebar",
      "toggleRightSidebar",
      "newThread",
      "toggleSettings",
      "archiveThread",
      "focusComposer",
      "stopTurn",
      "toggleTerminals",
      "historyBack",
      "historyForward",
    ]);
    expect([
      offMac({ key: "n", code: "KeyN", ctrlKey: true }),
      offMac(CMD_K),
      offMac(CMD_N),
      offMac(CMD_LB),
      offMac(CMD_RB),
      offMac({ ...OPT_LEFT, target: el("TEXTAREA") }),
      offMac({ ...OPT_RIGHT, shiftKey: true }),
      offMac({ ...OPT_LEFT, ctrlKey: true }),
    ]).toEqual(Array(8).fill(null));
  });

  it("matches Ctrl+Shift+Escape and plain F6 as terminal focus exit chords", () => {
    const check = (patch: Partial<Parameters<typeof isTerminalFocusExitShortcut>[0]>) =>
      isTerminalFocusExitShortcut({
        key: "",
        code: "",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        ...patch,
      });
    expect(check({ key: "Escape", code: "Escape", ctrlKey: true, shiftKey: true })).toBe(true);
    expect(check({ key: "F6", code: "F6" })).toBe(true);
    expect(check({ key: "Escape", code: "Escape" })).toBe(false);
    expect(check({ key: "Escape", code: "Escape", shiftKey: true })).toBe(false);
    expect(
      check({ key: "Escape", code: "Escape", ctrlKey: true, shiftKey: true, altKey: true }),
    ).toBe(false);
    expect(check({ key: "F6", code: "F6", metaKey: true })).toBe(false);
  });

  it("maps mod+shift+E to archiveThread without opening shift-variants of other mod chords", () => {
    expect([
      resolve(CMD_SHIFT_E),
      resolve({ ...CMD_SHIFT_E, key: "e" }),
      resolve({ ...CMD_SHIFT_E, metaKey: false, ctrlKey: true }, false, false, { mac: false }),
      resolve({ ...CMD_SHIFT_E, target: el("TEXTAREA") }),
      resolve(CMD_SHIFT_E, true, false),
    ]).toEqual([
      "archiveThread",
      "archiveThread",
      "archiveThread",
      "archiveThread",
      "archiveThread",
    ]);
    expect([
      resolve({ ...CMD_SHIFT_E, shiftKey: false }),
      resolve({ ...CMD_SHIFT_E, altKey: true }),
      resolve(CMD_SHIFT_E, true, false, { modalOpen: true }),
      resolve(CMD_SHIFT_E, false, true),
      resolve({ ...CMD_SHIFT_E, repeat: true }),
      resolve({ ...CMD_SHIFT_E, isComposing: true }),
      resolve({ ...CMD_SHIFT_E, defaultPrevented: true }),
      resolve({ ...CMD_SLASH, key: "?", shiftKey: true }),
      resolve({ ...CMD_PERIOD, shiftKey: true }),
      resolve({ ...CMD_LB, shiftKey: true }),
      resolve({ ...CMD_RB, shiftKey: true }),
    ]).toEqual(Array(11).fill(null));
  });

  it("allows archiveThread, focusComposer, stopTurn, and Mac history under non-modal overlays while blocking under any modal including QuickSwitcher", () => {
    const chords = [
      [CMD_SHIFT_E, "archiveThread"],
      [CMD_SLASH, "focusComposer"],
      [CMD_PERIOD, "stopTurn"],
      [CMD_LB, "historyBack"],
      [CMD_RB, "historyForward"],
    ] as const;
    for (const [chord, action] of chords) {
      expect(resolve(chord, true, false)).toBe(action);
      expect(resolve(chord, true, false, { modalOpen: true })).toBeNull();
      expect(resolve(chord, true, true)).toBeNull();
      expect(resolve({ ...chord, repeat: true }, true, false)).toBeNull();
    }
    expect(resolve(CMD_K, true, false, { modalOpen: true })).toBe("quickSwitcher");
    expect(resolve(CMD_N, true, false, { modalOpen: true })).toBe("newThread");
    expect(resolve(CMD_SHIFT_O, true, false, { modalOpen: true })).toBe("newThread");
    expect(resolve(CMD_B, true, false, { modalOpen: true })).toBe("toggleLeftSidebar");
    expect(resolve(CMD_OPT_B, true, false, { modalOpen: true })).toBe("toggleRightSidebar");
    expect(resolve(CMD_COMMA, true, false, { modalOpen: true })).toBe("toggleSettings");
    expect(resolve(CTRL_BQ, true, false, { modalOpen: true })).toBe("toggleTerminals");
    expect(resolve(OPT_UP, true, false)).toBeNull();
    expect(resolve(OPT_SHIFT_U, true, false)).toBeNull();
    expect(resolve(OPT_LEFT, true, false, { mac: false })).toBeNull();
  });

  it("supports empty e.code, Dvorak/Colemak, non-Latin layouts, and ISO Cmd+Shift+7 without physical key collisions", () => {
    expect([
      resolve({ key: "E", code: "", metaKey: true, shiftKey: true }),
      resolve({ key: "E", code: "KeyD", metaKey: true, shiftKey: true }),
      resolve({ key: ">", code: "KeyE", metaKey: true, shiftKey: true }),
      resolve({ key: "У", code: "KeyE", metaKey: true, shiftKey: true }),
      resolve({ key: "Dead", code: "KeyE", metaKey: true, shiftKey: true }),
      resolve({ key: "Unidentified", code: "KeyE", metaKey: true, shiftKey: true }),
      resolve({ key: "л", code: "KeyK", metaKey: true }),
      resolve({ key: "а", code: "KeyF", metaKey: true }),
      resolve({ key: "т", code: "KeyN", metaKey: true }),
      resolve({ key: "и", code: "KeyB", metaKey: true }),
      resolve({ key: "Щ", code: "KeyO", metaKey: true, shiftKey: true }),
      resolve({ key: "б", code: "Comma", metaKey: true }),
      resolve({ key: "ю", code: "Period", metaKey: true }),
      resolve({ key: "х", code: "BracketLeft", metaKey: true }),
      resolve({ key: "ъ", code: "BracketRight", metaKey: true }),
    ]).toEqual([
      "archiveThread",
      "archiveThread",
      null,
      "archiveThread",
      "archiveThread",
      "archiveThread",
      "quickSwitcher",
      "findInThread",
      "newThread",
      "toggleLeftSidebar",
      "newThread",
      "toggleSettings",
      "stopTurn",
      "historyBack",
      "historyForward",
    ]);

    expect([
      resolve({ key: "/", code: "Digit7", metaKey: true, shiftKey: true }),
      resolve({ key: "/", code: "", metaKey: true }),
      resolve({ key: "/", code: "", metaKey: true, shiftKey: true }),
      resolve({ key: "め", code: "Slash", metaKey: true }),
      resolve({ key: "z", code: "Slash", metaKey: true }),
      resolve({ key: "?", code: "Slash", metaKey: true, shiftKey: true }),
      resolve({ key: "/", code: "Digit7", metaKey: true, altKey: true }),
    ]).toEqual([
      "focusComposer",
      "focusComposer",
      "focusComposer",
      "focusComposer",
      null,
      null,
      null,
    ]);

    expect([
      resolve({ key: "`", code: "", ctrlKey: true }),
      resolve({ key: "b", code: "", metaKey: true, altKey: true }),
      resolve({ key: "∫", code: "", metaKey: true, altKey: true }),
      resolve({ key: "U", code: "", altKey: true, shiftKey: true }),
      resolve({ key: "¨", code: "", altKey: true, shiftKey: true }),
      resolve({ key: " ", code: "", altKey: true }),
      resolve({ key: "\u00a0", code: "", altKey: true }),
    ]).toEqual([
      "toggleTerminals",
      "toggleRightSidebar",
      "toggleRightSidebar",
      "nextAttention",
      "nextAttention",
      "toggleDictation",
      "toggleDictation",
    ]);
  });
});

describe("sidebar keyboard navigation", () => {
  const childOf = (p: string) => ({ labels: { "ren.parent-agent-id": p } });
  const build = (unreadIds: string[] = [], extra: RenAgent[] = []) => {
    const map = new Map(extra.map((a) => [a.id, a]));
    const agents = [
      makeThread("inbox-1"),
      makeThread("inbox-2"),
      makeThread("inbox-2-child", childOf("inbox-2")),
      makeThread("inbox-2-grandchild", childOf("inbox-2-child")),
      makeThread("pin"),
      makeThread("shut-1"),
      makeThread("shut-2"),
      makeThread("open-1"),
    ].map((a) => map.get(a.id) ?? a);
    const sections = buildSidebarSections(agents, [], {
      ...DEFAULT_SIDEBAR_STATE,
      sortMode: "name",
      folders: [
        { id: "shut", name: "Shut" },
        { id: "open", name: "Open" },
      ],
      agentFolders: { "shut-1": "shut", "shut-2": "shut", "open-1": "open" },
      pinnedIds: ["pin"],
      unreadIds,
    });
    return { sections, nodeById: indexSidebarNodes(sections) };
  };

  it("walks visible order across sections, handles collapsed/subagent rows, and cycles attention including collapsed folders", () => {
    const s = build();
    const walk = (collapsed: Record<string, boolean>) => {
      const ids: string[] = [];
      let id: string | null = null;
      while ((id = findAdjacentThreadId(s.sections, collapsed, {}, id, s.nodeById, "next")))
        ids.push(id);
      return ids;
    };
    expect(walk({ shut: true })).toEqual(["pin", "open-1", "inbox-1", "inbox-2"]);
    expect(
      findAdjacentThreadId(
        s.sections,
        { shut: true },
        {},
        "inbox-2-grandchild",
        s.nodeById,
        "previous",
      ),
    ).toBe("inbox-1");
    expect(findAdjacentThreadId(s.sections, { shut: true }, {}, "shut-1", s.nodeById, "next")).toBe(
      "open-1",
    );
    expect(
      findAdjacentThreadId({ pinned: [], inbox: [], folders: [] }, {}, {}, null, new Map(), "next"),
    ).toBeNull();

    const attn = build(["pin", "inbox-2", "shut-2"]);
    expect([
      findNextAttentionThreadId(attn.sections, null, attn.nodeById),
      findNextAttentionThreadId(attn.sections, "pin", attn.nodeById),
      findNextAttentionThreadId(attn.sections, "inbox-2", attn.nodeById),
    ]).toEqual(["pin", "shut-2", "pin"]);
    const perm = build(
      [],
      [
        makeThread("inbox-1", { status: "error" }),
        makeThread("inbox-2-child", {
          ...childOf("inbox-2"),
          requiresAttention: true,
          attentionReason: "permission",
        }),
      ],
    );
    expect(findNextAttentionThreadId(perm.sections, "pin", perm.nodeById)).toBe("inbox-2-child");
    expect(findNextAttentionTarget(perm.sections, "pin", perm.nodeById)).toEqual({
      rootId: "inbox-2",
      ownerId: "inbox-2-child",
      reason: "needs_input",
    });
    expect(findNextAttentionTarget(perm.sections, "inbox-2", perm.nodeById)).toEqual({
      rootId: "inbox-2",
      ownerId: "inbox-2-child",
      reason: "needs_input",
    });
    expect(findNextAttentionTarget(attn.sections, null, attn.nodeById)).toEqual({
      rootId: "pin",
      ownerId: "pin",
      reason: "finished",
    });

    const multi = build(
      ["pin"],
      [
        makeThread("inbox-2-child", {
          ...childOf("inbox-2"),
          requiresAttention: true,
          attentionReason: "permission",
        }),
        makeThread("inbox-2-grandchild", {
          ...childOf("inbox-2-child"),
          requiresAttention: true,
          attentionReason: "permission",
        }),
      ],
    );
    expect(findNextAttentionTarget(multi.sections, "pin", multi.nodeById)).toEqual({
      rootId: "inbox-2",
      ownerId: "inbox-2-child",
      reason: "needs_input",
    });
    expect(findNextAttentionTarget(multi.sections, "inbox-2-child", multi.nodeById)).toEqual({
      rootId: "inbox-2",
      ownerId: "inbox-2-grandchild",
      reason: "needs_input",
    });
    expect(findNextAttentionTarget(multi.sections, "inbox-2-grandchild", multi.nodeById)).toEqual({
      rootId: "pin",
      ownerId: "pin",
      reason: "finished",
    });

    const rootOwned = build(
      [],
      [
        makeThread("inbox-2", {
          requiresAttention: true,
          attentionReason: "permission",
        }),
      ],
    );
    expect(findNextAttentionTarget(rootOwned.sections, "pin", rootOwned.nodeById)).toEqual({
      rootId: "inbox-2",
      ownerId: "inbox-2",
      reason: "needs_input",
    });
  });

  it("skips collapsed sections but steps from where a hidden thread really is", () => {
    const s = build();
    const step = (
      collapsed: Parameters<typeof findAdjacentThreadId>[2],
      id: string | null,
      direction: "previous" | "next",
    ) => findAdjacentThreadId(s.sections, {}, collapsed, id, s.nodeById, direction);
    expect(step({ pinned: true }, null, "next")).toBe("shut-1");
    expect([
      step({ folders: true }, "pin", "next"),
      step({ folders: true }, "inbox-1", "previous"),
    ]).toEqual(["inbox-1", "pin"]);
    expect([
      step({ folders: true }, "shut-2", "next"),
      step({ folders: true }, "shut-2", "previous"),
    ]).toEqual(["inbox-1", "pin"]);
    expect(step({ inbox: true }, "open-1", "next")).toBeNull();
    expect(step({ pinned: true, folders: true, inbox: true }, "pin", "next")).toBeNull();
  });

  it("guards F6 terminal focus exit against IME composition and keyCode 229", () => {
    expect(
      isTerminalFocusExitShortcut({
        key: "F6",
        code: "F6",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(true);
    expect(
      isTerminalFocusExitShortcut({
        key: "F6",
        code: "F6",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: true,
      }),
    ).toBe(false);
    expect(
      isTerminalFocusExitShortcut({
        key: "F6",
        code: "F6",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        keyCode: 229,
      }),
    ).toBe(false);
  });
});

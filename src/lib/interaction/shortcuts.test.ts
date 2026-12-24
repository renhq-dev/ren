import { describe, expect, it } from "vitest";
import type { RenAgent } from "@ren/client";
import {
  findAdjacentThreadId,
  findNextAttentionThreadId,
  isEditableTarget,
  resolveShortcut,
} from "./shortcuts";
import { buildSidebarSections, indexSidebarNodes } from "../sidebar/sidebar";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { makeThread } from "../../test/builders";

type KeyInit = Partial<Parameters<typeof resolveShortcut>[0]>;
const el = (tagName: string, isContentEditable = false) =>
  ({ tagName, isContentEditable }) as unknown as EventTarget;
const resolve = (init: KeyInit, overlayOpen = false, otherModalOpen = false) =>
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
    { overlayOpen, otherModalOpen },
  );

const CMD_K = { key: "k", code: "KeyK", metaKey: true };
const CMD_F = { key: "f", code: "KeyF", metaKey: true };
const CMD_N = { key: "n", code: "KeyN", metaKey: true };
const CMD_B = { key: "b", code: "KeyB", metaKey: true };
const CMD_COMMA = { key: ",", code: "Comma", metaKey: true };
const OPT_UP = { key: "ArrowUp", code: "ArrowUp", altKey: true };
const OPT_DOWN = { key: "ArrowDown", code: "ArrowDown", altKey: true };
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
      resolve(CMD_B),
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
      "toggleLeftSidebar",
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
    expect(resolve(CMD_N, true)).toBe("newThread");
    expect(resolve({ ...CMD_K, isComposing: true })).toBeNull();
    expect(resolve({ ...CMD_K, defaultPrevented: true })).toBeNull();
    expect(resolve({ ...CMD_K, repeat: true })).toBeNull();
    expect([
      isEditableTarget(el("TEXTAREA")),
      isEditableTarget(el("DIV", true)),
      isEditableTarget(el("BUTTON")),
    ]).toEqual([true, true, false]);
  });

  it("maps mod+shift+E to archiveThread without opening shift-variants of other mod chords", () => {
    expect([
      resolve(CMD_SHIFT_E),
      resolve({ ...CMD_SHIFT_E, key: "e" }),
      resolve({ ...CMD_SHIFT_E, metaKey: false, ctrlKey: true }),
      resolve({ ...CMD_SHIFT_E, target: el("TEXTAREA") }),
    ]).toEqual(["archiveThread", "archiveThread", "archiveThread", "archiveThread"]);
    expect([
      resolve({ ...CMD_SHIFT_E, shiftKey: false }),
      resolve({ ...CMD_SHIFT_E, altKey: true }),
      resolve(CMD_SHIFT_E, true, false),
      resolve(CMD_SHIFT_E, false, true),
      resolve({ ...CMD_SHIFT_E, repeat: true }),
      resolve({ ...CMD_SHIFT_E, isComposing: true }),
      resolve({ ...CMD_SHIFT_E, defaultPrevented: true }),
      resolve({ ...CMD_SLASH, shiftKey: true }),
      resolve({ ...CMD_PERIOD, shiftKey: true }),
      resolve({ ...CMD_LB, shiftKey: true }),
      resolve({ ...CMD_RB, shiftKey: true }),
    ]).toEqual(Array(11).fill(null));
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
    expect(findNextAttentionThreadId(perm.sections, "pin", perm.nodeById)).toBe("inbox-2");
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
});

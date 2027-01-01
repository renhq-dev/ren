import { describe, expect, it } from "vitest";
import type { Thread } from "../daemon/domain";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { makeThread } from "../../test/builders";
import { buildSidebarSections, indexSidebarNodes } from "./sidebar";
import {
  findAdjacentThreadId,
  findNextAttentionTarget,
  findNextAttentionThreadId,
} from "./sidebarNavigation";

describe("sidebar keyboard navigation", () => {
  const childOf = (p: string) => ({ labels: { "ren.parent-agent-id": p } });
  const build = (unreadIds: string[] = [], extra: Thread[] = []) => {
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
});

import type { Thread } from "../daemon/domain";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { expect, it } from "vitest";
import { must } from "../../test/assert";
import { makeThread } from "../../test/builders";
import { runSeeded } from "../../test/prng";
import { parseHostKey } from "../daemon/hostRef";
import { buildSidebarSections, getSidebarAncestorIds, indexSidebarNodes } from "./sidebar";

function child(id: string, parent: string) {
  const { rawId, hostId } = parseHostKey(parent);
  return makeThread(id, {
    labels: { "ren.parent-agent-id": rawId, "ren.parent-server-id": hostId ?? "home" },
  });
}

function checkIndex(threads: Thread[], sections: ReturnType<typeof buildSidebarSections>) {
  const index = indexSidebarNodes(sections);
  const ids = threads.map(({ id }) => id).sort();
  expect([...index.keys()].sort()).toEqual(ids);
  const nodes = [
    ...sections.inbox,
    ...sections.pinned,
    ...(sections.held ?? []),
    ...sections.folders.flatMap((group) => group.nodes),
  ];
  for (const node of nodes) {
    nodes.push(...node.children);
    expect(nodes.length).toBeLessThanOrEqual(ids.length);
  }
  expect(nodes.map((node) => node.thread.id).sort()).toEqual(ids);
  return index;
}

it("keeps entire families indexed while held, promoted and reattached across hosts", () =>
  runSeeded("sidebarOutage", 0x4b10, (rng) => {
    for (let i = 0; i < 20; i++) {
      const missing = rng.pick(["east.box", "west.box"]);
      const parent = makeThread(`${missing}:probe-parent`);
      const root = child("probe-root", parent.id);
      const family = [root];
      const ancestors = new Map<string, string[]>([[root.id, []]]);
      const count = 3 + rng.int(8);
      for (let j = 0; j < count; j++) {
        const owner = rng.pick(family);
        const prefix = j === 0 ? "lab:" : rng.pick(["", "lab:", "mini:"]);
        const member = child(`${prefix}probe-${j}`, owner.id);
        family.splice(rng.int(family.length + 1), 0, member);
        ancestors.set(member.id, [owner.id, ...must(ancestors.get(owner.id))]);
      }
      const nested = rng.pick(family.filter((thread) => thread !== root));
      const state = {
        ...DEFAULT_SIDEBAR_STATE,
        pinnedIds: [root.id],
        folders: [{ id: "work", name: "Work" }],
        agentFolders: { [nested.id]: "work" },
      };
      for (const phase of ["held", "selected", "prompt", "restored"] as const) {
        const restored = phase === "restored";
        const target = rng.bool(0.75) ? nested : root;
        const threads = restored
          ? [...family, parent]
          : family.map((thread) =>
              phase === "prompt" && thread === target
                ? makeThread(thread.id, {
                    ...thread,
                    requiresAttention: true,
                    attentionReason: "permission",
                  })
                : thread,
            );
        const sections = buildSidebarSections(threads, [], state, {
          primaryHostId: "home",
          selectedThreadId: phase === "selected" ? target.id : null,
          isParentHostUnavailable: (id) => !restored && id === missing,
        });
        const index = checkIndex(threads, sections);
        expect(sections.held?.map((n) => n.thread.id)).toEqual(phase === "held" ? [root.id] : []);
        expect(sections.inbox.map((n) => n.thread.id)).toEqual(
          phase === "held" ? [] : [restored ? parent.id : root.id],
        );
        expect(index.get(root.id)?.parentId).toBe(parent.id);
        expect(index.get(root.id)?.effectiveStatus).toBe(
          phase === "prompt" ? "needs_input" : "idle",
        );
        for (const [id, chain] of ancestors) {
          expect(getSidebarAncestorIds(index, id)).toEqual(
            restored ? [...chain, parent.id] : chain,
          );
        }
      }
    }
  }));

it("breaks parent cycles and defers explicit host edges until primary identity resolves", () =>
  runSeeded("sidebarCycles", 0x4b11, (rng) => {
    for (let i = 0; i < 28; i++) {
      const ids = Array.from(
        { length: 1 + rng.int(7) },
        (_, j) => rng.pick(["", "gpu:", "box.local:"]) + "probe-cycle-" + j,
      );
      const cycle = ids.map((id, j) => child(id, must(ids.at(j - 1))));
      const root = makeThread("probe-primary");
      const branch = child("gpu:probe-child", root.id);
      const threads = [...cycle, child("probe-tail", rng.pick(ids)), root, branch];
      if (rng.bool()) threads.reverse();
      for (const primaryHostId of [null, "home"]) {
        const sections = buildSidebarSections(threads, [], DEFAULT_SIDEBAR_STATE, {
          primaryHostId,
          isParentHostUnavailable: () => true,
        });
        const index = checkIndex(threads, sections);
        expect(sections.held).toEqual([]);
        for (const { id } of threads) {
          const parent = id === branch.id && primaryHostId ? root.id : null;
          expect(index.get(id)?.parentId).toBe(parent);
          expect(getSidebarAncestorIds(index, id)).toEqual(parent ? [parent] : []);
        }
      }
    }
  }));

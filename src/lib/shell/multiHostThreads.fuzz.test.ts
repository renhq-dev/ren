import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { createRoot, createSignal, flush, untrack } from "solid-js";
import { expect, it } from "vitest";
import { must } from "../../test/assert";
import { makeThread } from "../../test/builders";
import { runSeeded } from "../../test/prng";
import type { FileDraft } from "../composer/fileAttachments";
import type { ForkContextAttachment } from "../daemon/daemon";
import { asHostId, toHostKey, type HostId } from "../daemon/hostRef";
import { buildNewThreadCatalog } from "../locations/locationCatalog";
import { buildSidebarSections, indexSidebarNodes } from "../sidebar/sidebar";
import { createDraftFork } from "../threads/draftFork";
import { buildSubagentTree } from "../threads/subagentTree";
import {
  describeWakePill,
  resolveSubscriptionRows,
  resolveWakeTargets,
} from "../threads/subscriptions";
import { buildQuickSwitcherItems, searchQuickSwitcher } from "./quickSwitcher";

it("finds held descendants by query and suggests only visible roots through peer outages", () =>
  runSeeded("heldSearch", 0x4b12, (rng) => {
    for (let i = 0; i < 24; i++) {
      const host = rng.pick(["lab", "gpu.box"]);
      const parent = makeThread(`${host}:probe-parent`);
      const branch = makeThread("probe-branch", {
        labels: { "ren.parent-agent-id": "probe-parent", "ren.parent-server-id": host },
      });
      const children = Array.from({ length: 1 + rng.int(8) }, (_, j) =>
        makeThread(`${rng.pick(["", "mini:"])}probe-child-${j}`, {
          labels: { "ren.parent-agent-id": branch.id, "ren.parent-server-id": "home" },
        }),
      );
      for (const phase of ["held", "selected", "online"] as const) {
        const online = phase === "online";
        const threads = [branch, ...children, ...(online ? [parent] : [])];
        const sections = buildSidebarSections(threads, [], DEFAULT_SIDEBAR_STATE, {
          primaryHostId: "home",
          selectedThreadId: phase === "selected" ? rng.pick(children).id : null,
          isParentHostUnavailable: (id) => !online && id === host,
        });
        const items = buildQuickSwitcherItems({
          sections,
          threadFolders: {},
          catalog: buildNewThreadCatalog([], [], []),
          terminals: [],
          hasRightSidebarContent: false,
          hasGit: false,
          mac: false,
        });
        const search = (query: string) =>
          searchQuickSwitcher(items, query).flatMap(({ items }) =>
            items.flatMap((item) => (item.kind === "thread" ? [item.threadId] : [])),
          );
        expect(search("probe").sort()).toEqual(threads.map((thread) => thread.id).sort());
        expect(search("")).toEqual(phase === "held" ? [] : [online ? parent.id : branch.id]);
      }
    }
  }));

it("keeps wake targets, quiet children and tree labels scoped across colliding raw IDs", () =>
  runSeeded("subscriptionTree", 0x4b31, (rng) => {
    const servers = ["home", "lab", "gpu.box"];
    const hostLabelFor = (id: string | null) => `host(${id ?? "home"})`;
    for (let i = 0; i < 32; i++) {
      const source = rng.pick(servers);
      const root = toHostKey(source, "root", "home");
      const members = servers.flatMap((server) =>
        ["worker", "sibling"].map((raw) => {
          const id = toHostKey(server, raw, "home");
          const explicit = source !== server || rng.bool();
          const subscribed = rng.bool();
          const watching = rng.bool();
          const parent = raw === "sibling" && rng.bool() ? "worker" : "root";
          const thread = makeThread(id, {
            title: `member-${server}-${raw}`,
            labels: {
              "ren.parent-agent-id": parent,
              "ren.parent-server-id": parent === "root" ? source : server,
            },
            subscribedTo: watching
              ? [{ agentId: "root", title: null, ...(explicit && { serverId: source }) }]
              : [],
          });
          return { id, server, raw, explicit, subscribed, watching, parent, thread };
        }),
      );
      const subscribedTo = members
        .filter((m) => m.subscribed)
        .map((m) => ({
          agentId: m.raw,
          title: null,
          ...(m.explicit && { serverId: m.server }),
        }));
      if (subscribedTo.length) subscribedTo.push(rng.pick(subscribedTo));
      const threads = [makeThread(root, { subscribedTo }), ...members.map((m) => m.thread)];
      const nodeById = indexSidebarNodes(
        buildSidebarSections(threads, [], DEFAULT_SIDEBAR_STATE, {
          primaryHostId: "home",
        }),
      );
      for (const primary of [null, "home"]) {
        const watchers = members.filter((m) => m.watching && (!m.explicit || primary));
        const targets = resolveWakeTargets(root, threads, primary);
        expect(targets.map((t) => t.threadId).sort()).toEqual(watchers.map((m) => m.id).sort());
        const pill = describeWakePill(targets, root, hostLabelFor);
        expect(pill === null).toBe(watchers.length === 0);
        for (const server of servers) {
          expect(pill?.tooltip.includes(hostLabelFor(server)) ?? false).toBe(
            watchers.length === 1 && server !== source && watchers[0]?.server === server,
          );
        }
        const rows = resolveSubscriptionRows(
          must(nodeById.get(root)),
          (id) => nodeById.get(id),
          primary,
        );
        const subscribed = members.filter((m) => m.subscribed && (!m.explicit || primary));
        expect(rows.peers.map((n) => n.thread.id)).toEqual(
          subscribed.filter((m) => m.parent !== "root").map((m) => m.id),
        );
        const quiet = members
          .filter((m) => m.parent === "root" && !subscribed.includes(m))
          .map((m) => m.id);
        expect([...rows.quietSubagentIds].sort()).toEqual(quiet.sort());
        const tree = buildSubagentTree({
          nodeById,
          threadId: root,
          hostLabelFor,
          quietSubagentIds: rows.quietSubagentIds,
        });
        expect(tree.activeEntries).toHaveLength(threads.length);
        for (const member of members) {
          expect(
            tree.activeEntries.find((e) => e.kind === "thread" && e.node.thread.id === member.id),
          ).toMatchObject({
            depth: member.parent === "root" ? 1 : 2,
            quiet: quiet.includes(member.id),
            hostLabel: member.server === source ? null : hostLabelFor(member.server),
          });
        }
      }
    }
  }));

function transcript(text: string): ForkContextAttachment {
  return {
    type: "text",
    contextKind: "chat_history",
    mimeType: "text/plain",
    text,
    forkSource: { agentId: "original", title: "Source", turnNumber: 2, totalTurns: 5 },
  };
}

it("accepts only the newest fork response through portable switches, errors and retries", () =>
  runSeeded("draftFork", 0x4b32, async (rng) => {
    const hosts = [null, asHostId("lab"), asHostId("mini")];
    const primaryHostId = () => asHostId("home");
    const [activeHostId, select] = createSignal<HostId | null>(null);
    const [files, setFiles] = createSignal<Omit<FileDraft, "error">>({
      images: [],
      attachments: [],
    });
    const [error, setError] = createSignal<string | null>(null);
    const requests: PromiseWithResolvers<ForkContextAttachment>[] = [];
    const { fork, dispose } = createRoot((dispose) => ({
      dispose,
      fork: createDraftFork({
        files,
        setFiles,
        activeHostId,
        primaryHostId,
        setError,
        buildForkContext: (id, options) => {
          const ref = fork.forkSourceRef();
          expect(id).toBe(ref?.threadId);
          expect(options).toEqual({
            boundaryMessageId: "turn2",
            portable: untrack(activeHostId) !== ref?.hostId,
          });
          const pending = Promise.withResolvers<ForkContextAttachment>();
          requests.push(pending);
          return pending.promise;
        },
      }),
    }));
    try {
      for (let i = 0; i < 25; i++) {
        const hostId = rng.pick(hosts);
        const ref = {
          hostId,
          threadId: toHostKey(hostId, "original"),
          boundary: { boundaryMessageId: "turn2" },
        };
        select(hostId);
        fork.startFork("Source", ref, transcript("initial"));
        flush();
        for (let j = 2 + rng.int(5); j > 0; j--) {
          const next = rng.pick(hosts.filter((id) => id !== untrack(activeHostId)));
          select(next);
          setFiles((prev) => ({ ...prev, attachments: [] }));
          flush();
          fork.refreshForkForHost(next);
          flush();
          expect(fork.forkContext()).toMatchObject({
            refreshing: true,
            portable: next !== hostId,
            text: null,
          });
        }
        let latest = must(requests.pop());
        const stale = async () => {
          const old = rng.pick(requests);
          requests.splice(requests.indexOf(old), 1);
          if (rng.bool()) old.resolve(transcript("stale"));
          else old.reject(new Error("stale"));
          await Promise.resolve();
          flush();
        };
        if (rng.bool()) await stale();
        expect(fork.forkPending()).toBe(true);
        expect(fork.forkContext()?.refreshing).toBe(true);
        expect(untrack(error)).toBeNull();
        for (let attempts = rng.int(3); attempts > 0; attempts--) {
          latest.reject(new Error("retryable"));
          await Promise.resolve();
          flush();
          expect(fork.forkContext()).toMatchObject({ refreshing: false, error: "retryable" });
          expect(fork.forkBlockedReason()).toBeTruthy();
          expect(fork.forkBlockedReason()).not.toBe("retryable");
          expect(untrack(error)).toBe("retryable");
          fork.retryForkContext();
          flush();
          expect(untrack(error)).toBeNull();
          latest = must(requests.pop());
        }
        latest.resolve(transcript("current"));
        await Promise.resolve();
        flush();
        while (requests.length) await stale();
        const portable = untrack(activeHostId) !== hostId;
        expect(fork.forkContext()).toMatchObject({
          text: "current",
          portable,
          refreshing: false,
          error: null,
        });
        expect(fork.forkPending()).toBe(false);
        expect(untrack(files).attachments).toMatchObject([
          {
            forkSource: { agentId: portable ? `${hostId ?? "home"}:original` : "original" },
          },
        ]);
        expect(untrack(error)).toBeNull();
      }
    } finally {
      dispose();
    }
  }));

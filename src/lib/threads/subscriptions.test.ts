import { asHostKey } from "../daemon/hostRef";
import { describe, expect, it } from "vitest";
import type { RenAgent } from "@ren/client";
import type { SidebarNode } from "../sidebar/sidebar";
import {
  describeWakePill,
  resolveSubscriptionRows,
  resolveWakeTargets,
  type SubscribingThread,
} from "./subscriptions";

const SELF = "srv_self";

const thread = (
  id: string,
  title: string,
  subscribedTo?: RenAgent["subscribedTo"],
): SubscribingThread => ({
  id,
  title,
  ...(subscribedTo ? { subscribedTo } : {}),
});

const node = (agent: SubscribingThread, children: SidebarNode[] = []): SidebarNode => ({
  thread: agent as RenAgent,
  location: null,
  parentId: null,
  contextLabel: null,
  ownStatus: "idle",
  effectiveStatus: "idle",
  latestActivityAt: "2026-12-21T08:00:00.000Z",
  children,
});

describe("subscriptions", () => {
  it("finds every thread a message would wake, across hosts", () => {
    const threads = [
      thread("target", "QA sweep"),
      thread("parent", "Release captain", [{ agentId: "target", title: "QA sweep" }]),
      thread("gpu:watcher", "GPU watcher", [{ agentId: "target", title: null, serverId: SELF }]),
      thread("gpu:other", "Other", [{ agentId: "target", title: null }]),
      thread("unreported", "Unreported"),
      thread("quiet", "Quiet", []),
    ];

    expect(resolveWakeTargets(`${SELF}:target`, threads, null)).toEqual([]);
    expect(resolveWakeTargets("target", threads, null)).toEqual([
      { threadId: "parent", name: "Release captain" },
    ]);
    expect(resolveWakeTargets("target", threads, SELF)).toEqual([
      { threadId: asHostKey("gpu:watcher"), name: "GPU watcher" },
      { threadId: asHostKey("parent"), name: "Release captain" },
    ]);
    expect(
      resolveWakeTargets(
        "gpu:target",
        [thread("gpu:lead", "Lead", [{ agentId: "target", title: null }])],
        SELF,
      ),
    ).toEqual([{ threadId: "gpu:lead", name: "Lead" }]);
    expect(resolveWakeTargets("parent", threads, SELF)).toEqual([]);
  });

  it("words the pill for one or many threads", () => {
    const one = [{ threadId: asHostKey("parent"), name: "Release captain" }];
    const two = [...one, { threadId: asHostKey("gpu:watcher"), name: "GPU watcher" }];

    expect(describeWakePill([])).toBeNull();
    expect(describeWakePill(one)).toEqual({
      label: "Wakes Release captain",
      tooltip: "When this finishes, Release captain gets the reply and starts a new turn",
    });
    expect(describeWakePill(two)).toMatchObject({
      label: "Wakes 2 threads",
      tooltip: "When this finishes, 2 threads get the reply and start a new turn",
    });
  });

  it("names only cross-host destinations in the tooltip and keeps the pill compact", () => {
    const local = { threadId: asHostKey("parent"), name: "Release" };
    const remote = { threadId: asHostKey("mini:peer"), name: "Review" };
    const labelFor = (id: string | null) => id ?? "MBP";
    const single = describeWakePill([local], "mini:worker", labelFor);
    expect(single?.label).toBe(describeWakePill([local])?.label);
    expect(single?.tooltip).toContain("Release on MBP");
    const both = [local, remote];
    const multiple = describeWakePill(both, "worker", labelFor);
    expect(multiple?.label).toBe(describeWakePill(both)?.label);
    expect(multiple?.tooltip).toContain("Review on mini");
    expect(multiple?.tooltip).toContain("Release");
    expect(multiple?.tooltip).not.toContain("MBP");
    expect(describeWakePill([remote], "mini:worker", labelFor)).toEqual(describeWakePill([remote]));
  });

  it("lists followed peers apart from subagents and flags subagents that won't report back", () => {
    const lint = node(thread("lint", "Lint"));
    const qa = node(thread("qa", "QA"));
    const peer = node(thread("gpu:captain", "Captain"));
    const known = new Map([lint, qa, peer].map((n) => [n.thread.id, n]));
    const parent = node(
      thread("lead", "Lead", [
        { agentId: "qa", title: "QA" },
        { agentId: "captain", title: null, serverId: "gpu" },
        { agentId: "gone", title: "Gone" },
      ]),
      [lint, qa],
    );

    const rows = resolveSubscriptionRows(parent, (id) => known.get(id), SELF);
    expect(rows.peers.map((n) => n.thread.id)).toEqual(["gpu:captain"]);
    expect([...rows.quietSubagentIds]).toEqual(["lint"]);

    const unreported = resolveSubscriptionRows(
      node(thread("lead", "Lead"), [lint, qa]),
      (id) => known.get(id),
      SELF,
    );
    expect(unreported.peers).toEqual([]);
    expect(unreported.quietSubagentIds.size).toBe(0);
  });
});

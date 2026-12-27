import { describe, expect, it, vi } from "vitest";
import type { AgentTimelineItem } from "../../agent/agent-sdk-types.js";
import { createHostResolver, type HostOperations } from "../../agent/host-operations/index.js";

interface FakeTimelineRow {
  seqStart: number;
  seqEnd: number;
  timestamp: string;
  item: AgentTimelineItem;
}

function createFakeRemoteResolver(rows: readonly FakeTimelineRow[]) {
  const minSeq = rows.at(0)?.seqStart ?? 0;
  const maxSeq = rows.at(-1)?.seqEnd ?? 0;

  const fakeClient = {
    async fetchAgent(agentId: string) {
      return {
        agent: {
          id: agentId,
          currentModeId: "default",
        },
      };
    },
    async fetchAgentTimeline(
      _agentId: string,
      options: {
        direction?: "tail" | "after" | "before";
        cursor?: { epoch: string; seq: number };
        limit?: number;
      },
    ) {
      const direction = options.direction ?? "tail";
      const limit = options.limit && options.limit > 0 ? options.limit : rows.length;
      let matched: FakeTimelineRow[] = [];
      let hasOlder = false;
      let hasNewer = false;

      if (direction === "tail") {
        matched = rows.slice(-limit);
        hasOlder = rows.length > matched.length;
      } else if (direction === "after") {
        const after = options.cursor?.seq ?? 0;
        const candidates = rows.filter((row) => row.seqEnd > after);
        matched = candidates.slice(0, limit);
        hasOlder = rows.some((row) => row.seqStart <= after);
        hasNewer = candidates.length > matched.length;
      } else {
        const before = options.cursor?.seq ?? maxSeq + 1;
        const candidates = rows.filter((row) => row.seqStart < before);
        matched = candidates.slice(-limit);
        hasOlder = candidates.length > matched.length;
        hasNewer = rows.some((row) => row.seqEnd >= before);
      }

      const startSeq = matched.at(0)?.seqStart ?? null;
      const endSeq = matched.at(-1)?.seqEnd ?? null;

      return {
        epoch: "epoch-1",
        window: { minSeq, maxSeq, nextSeq: maxSeq + 1 },
        entries: matched,
        startCursor: startSeq !== null ? { epoch: "epoch-1", seq: startSeq } : null,
        endCursor: endSeq !== null ? { epoch: "epoch-1", seq: endSeq } : null,
        hasOlder,
        hasNewer,
      };
    },
  };

  const resolver = createHostResolver({
    serverId: "srv_local",
    local: {} as HostOperations,
    hosts: () => ({
      directory: async () => ({ self: { serverId: "srv_local", label: "local" }, hosts: [] }),
      async use<T>(_serverId: string, fn: (client: never) => Promise<T>): Promise<T> {
        return fn(fakeClient as never);
      },
    }),
    caller: () => null,
    callerPolicy: { assertMutableLabels: () => {} },
  });

  return { resolver, fetchTimeline: vi.spyOn(fakeClient, "fetchAgentTimeline") };
}

function parseResult(response: { structuredContent?: unknown }) {
  return response.structuredContent as {
    content: string;
    firstSeq: number | null;
    lastSeq: number | null;
    hasOlder: boolean;
    hasNewer: boolean;
  };
}

describe("remote get_agent_activity pagination", () => {
  it("returns the latest renderable activity when tail limit=1 lands on trailing notifications", async () => {
    const rows: FakeTimelineRow[] = [
      {
        seqStart: 1,
        seqEnd: 1,
        timestamp: "2026-12-24T00:00:00.000Z",
        item: { type: "user_message", text: "Latest real prompt" },
      },
      {
        seqStart: 2,
        seqEnd: 2,
        timestamp: "2026-12-24T00:00:01.000Z",
        item: { type: "notification", level: "info", message: "trailing status" },
      },
    ];
    const { resolver } = createFakeRemoteResolver(rows);
    const res = await resolver.use("srv_remote", (host) =>
      host.getActivity({ agentId: "ag-1", limit: 1 }, {}),
    );
    const data = parseResult(res);
    expect(data.firstSeq).toBe(1);
    expect(data.lastSeq).toBe(1);
    expect(data.content).toContain("[seq 1] [User] Latest real prompt");
  });

  it("pages forward between exclusive bounds and stops on the page crossing beforeSeq", async () => {
    const rows = Array.from({ length: 110 }, (_, index): FakeTimelineRow => {
      const seq = index + 1;
      return {
        seqStart: seq,
        seqEnd: seq === 1 ? 2 : seq,
        timestamp: "2026-12-24T00:00:00.000Z",
        item:
          seq === 1 || (seq >= 51 && seq <= 53)
            ? { type: "user_message", text: `message-${seq}` }
            : { type: "notification", level: "info", message: "ping" },
      };
    });
    const { resolver, fetchTimeline } = createFakeRemoteResolver(rows);
    const res = await resolver.use("srv_remote", (host) =>
      host.getActivity({ agentId: "ag-1", afterSeq: 1, beforeSeq: 53, limit: 3 }, {}),
    );
    expect(parseResult(res)).toMatchObject({
      firstSeq: 51,
      lastSeq: 52,
      hasOlder: true,
      hasNewer: true,
    });
    expect(fetchTimeline.mock.calls.map(([, options]) => options)).toEqual([
      { direction: "tail", limit: 1 },
      { direction: "after", cursor: { epoch: "epoch-1", seq: 1 }, limit: 50 },
      { direction: "after", cursor: { epoch: "epoch-1", seq: 50 }, limit: 50 },
    ]);
  });

  it.each(["after", "before"] as const)("stops when the %s cursor stalls", async (direction) => {
    const { resolver, fetchTimeline } = createFakeRemoteResolver([]);
    const cursor = { epoch: "epoch-1", seq: 5 };
    fetchTimeline.mockResolvedValue({
      epoch: cursor.epoch,
      window: { minSeq: 1, maxSeq: 10, nextSeq: 11 },
      entries: [],
      startCursor: cursor,
      endCursor: cursor,
      hasOlder: true,
      hasNewer: true,
    });
    const bounds = direction === "after" ? { afterSeq: 5 } : { beforeSeq: 5 };
    const res = await resolver.use("srv_remote", (host) =>
      host.getActivity({ agentId: "ag-1", ...bounds, limit: 1 }, {}),
    );
    expect(fetchTimeline).toHaveBeenCalledTimes(2);
    expect(fetchTimeline).toHaveBeenLastCalledWith("ag-1", { direction, cursor, limit: 50 });
    expect(parseResult(res)).toMatchObject({
      firstSeq: direction === "before" ? 5 : null,
      lastSeq: direction === "after" ? 5 : null,
    });
  });

  it("advances past long runs of non-renderable notifications in both directions without stalling", async () => {
    const rows: FakeTimelineRow[] = [
      {
        seqStart: 1,
        seqEnd: 1,
        timestamp: "2026-12-24T00:00:00.000Z",
        item: { type: "user_message", text: "Start message" },
      },
    ];
    for (let seq = 2; seq <= 601; seq += 1) {
      rows.push({
        seqStart: seq,
        seqEnd: seq,
        timestamp: "2026-12-24T00:00:01.000Z",
        item: { type: "notification", level: "info", message: `ping-${seq}` },
      });
    }
    rows.push({
      seqStart: 602,
      seqEnd: 602,
      timestamp: "2026-12-24T00:00:02.000Z",
      item: { type: "assistant_message", text: "End message" },
    });

    const { resolver } = createFakeRemoteResolver(rows);

    const fwd1 = parseResult(
      await resolver.use("srv_remote", (host) =>
        host.getActivity({ agentId: "ag-1", afterSeq: 1, limit: 1 }, {}),
      ),
    );
    expect(fwd1.hasNewer).toBe(true);
    expect(fwd1.lastSeq).not.toBeNull();
    expect(fwd1.lastSeq!).toBeGreaterThan(1);

    const fwd2 = parseResult(
      await resolver.use("srv_remote", (host) =>
        host.getActivity({ agentId: "ag-1", afterSeq: fwd1.lastSeq!, limit: 1 }, {}),
      ),
    );
    expect(fwd2.firstSeq).toBe(602);
    expect(fwd2.lastSeq).toBe(602);
    expect(fwd2.content).toContain("[seq 602] End message");

    const bwd1 = parseResult(
      await resolver.use("srv_remote", (host) =>
        host.getActivity({ agentId: "ag-1", beforeSeq: 602, limit: 1 }, {}),
      ),
    );
    expect(bwd1.hasOlder).toBe(true);
    expect(bwd1.firstSeq).not.toBeNull();
    expect(bwd1.firstSeq!).toBeLessThan(602);

    const bwd2 = parseResult(
      await resolver.use("srv_remote", (host) =>
        host.getActivity({ agentId: "ag-1", beforeSeq: bwd1.firstSeq!, limit: 1 }, {}),
      ),
    );
    expect(bwd2.firstSeq).toBe(1);
    expect(bwd2.lastSeq).toBe(1);
    expect(bwd2.content).toContain("[seq 1] [User] Start message");
  });
});

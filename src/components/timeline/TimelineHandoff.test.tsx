import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import type { RenAgent } from "@ren/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOptimisticStore } from "../../lib/composer/optimistic";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { toTimelineItem } from "../../lib/timeline/timeline";
import { Timeline } from "./Timeline";
import { stubMatchMedia } from "../../test/domStubs";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  vi.stubGlobal("CSS", { escape: (value: string) => value, supports: () => false });
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const client = {
  agents: {
    ref: () => ({
      timeline: {
        subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
        refetch: () =>
          Promise.resolve({
            epoch: "e1",
            entries: [
              {
                seqStart: 1,
                seqEnd: 1,
                timestamp: "2026-12-19T10:00:00.000Z",
                item: {
                  type: "user_message",
                  text: "Reply with one short sentence.",
                  messageId: "u1",
                  clientMessageId: "c1",
                },
              },
            ],
            window: { maxSeq: 1 },
            startCursor: { epoch: "e1", seq: 1 },
            hasOlder: false,
            agent: { status: "running" },
          }),
      },
    }),
  },
} as unknown as RenDaemonClient;

describe("Timeline new-thread handoff", () => {
  it("keeps the status row's quiet entrance and DOM node after the create finishes instead of replaying its fade", async () => {
    const optimistic = createOptimisticStore();
    optimistic.startSend({
      id: "c1",
      threadId: "t1",
      startWorking: true,
      item: toTimelineItem(
        {
          type: "user_message",
          text: "Reply with one short sentence.",
          clientMessageId: "c1",
        },
        "user:c1",
      ),
    });
    const [creating, setCreating] = createSignal(true);
    const [status, setStatus] = createSignal<RenAgent["status"]>("initializing");
    dispose = render(
      () => (
        <Timeline
          client={client}
          threadId="t1"
          thread={{ status: status() } as RenAgent}
          creating={creating()}
          creatingStatus={creating() ? { kind: "creating_worktree" } : null}
          optimistic={optimistic}
          connState="connected"
          bottomInset={0}
          searchOpen={false}
          onCloseSearch={() => {}}
          isMobile={false}
          refresh={null}
          historyDiverged={false}
          onDismissHistoryDiverged={() => {}}
          onRewind={() => Promise.resolve()}
          onFork={() => Promise.resolve()}
        />
      ),
      host,
    );
    const row = await vi.waitFor(() => {
      const found = host.querySelector<HTMLElement>("[data-working-status]");
      expect(found?.textContent).toContain("Creating worktree…");
      return found!;
    });
    expect(row.hasAttribute("data-arrive")).toBe(false);

    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    setCreating(false);
    setStatus("running");
    await vi.advanceTimersByTimeAsync(4000);
    expect(row.textContent).toContain("Starting…");
    expect(host.querySelector("[data-working-status]")).toBe(row);
    expect(row.hasAttribute("data-arrive")).toBe(false);
  });

  it("keeps the quiet entrance when create finishes without a pre-seeded optimistic message", async () => {
    const [creating, setCreating] = createSignal(true);
    const [status, setStatus] = createSignal<RenAgent["status"]>("initializing");
    dispose = render(
      () => (
        <Timeline
          client={client}
          threadId="t2"
          thread={{ status: status() } as RenAgent}
          creating={creating()}
          creatingStatus={creating() ? { kind: "creating_worktree" } : null}
          connState="connected"
          bottomInset={0}
          searchOpen={false}
          onCloseSearch={() => {}}
          isMobile={false}
          refresh={null}
          historyDiverged={false}
          onDismissHistoryDiverged={() => {}}
          onRewind={() => Promise.resolve()}
          onFork={() => Promise.resolve()}
        />
      ),
      host,
    );
    await vi.waitFor(() => {
      const found = host.querySelector<HTMLElement>("[data-working-status]");
      expect(found?.textContent).toContain("Creating worktree…");
      expect(found?.hasAttribute("data-arrive")).toBe(false);
    });

    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    setCreating(false);
    setStatus("running");
    await vi.advanceTimersByTimeAsync(4000);
    const found = host.querySelector<HTMLElement>("[data-working-status]");
    expect(found?.textContent).toContain("Starting…");
    expect(found?.hasAttribute("data-arrive")).toBe(false);
  });

  it("holds the status row continuously across creating→load handoff even when the thread is already idle before fetchTail settles", async () => {
    const tail = Promise.withResolvers<unknown>();
    const slowClient = {
      agents: {
        ref: () => ({
          timeline: {
            subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
            refetch: () => tail.promise,
          },
        }),
      },
    } as unknown as RenDaemonClient;
    const optimistic = createOptimisticStore();
    optimistic.startSend({
      id: "c3",
      threadId: "t3",
      startWorking: false,
      item: toTimelineItem(
        { type: "user_message", text: "Fast reply prompt", clientMessageId: "c3" },
        "user:c3",
      ),
    });
    const [creating, setCreating] = createSignal(true);
    const [status, setStatus] = createSignal<RenAgent["status"]>("initializing");
    dispose = render(
      () => (
        <Timeline
          client={slowClient}
          threadId="t3"
          thread={{ status: status() } as RenAgent}
          creating={creating()}
          creatingStatus={creating() ? { kind: "creating_worktree" } : null}
          optimistic={optimistic}
          connState="connected"
          bottomInset={0}
          searchOpen={false}
          onCloseSearch={() => {}}
          isMobile={false}
          refresh={null}
          historyDiverged={false}
          onDismissHistoryDiverged={() => {}}
          onRewind={() => Promise.resolve()}
          onFork={() => Promise.resolve()}
        />
      ),
      host,
    );
    const row = await vi.waitFor(() => {
      const found = host.querySelector<HTMLElement>("[data-working-status]");
      expect(found?.textContent).toContain("Creating worktree…");
      return found!;
    });

    setCreating(false);
    setStatus("idle");
    await Promise.resolve();
    await Promise.resolve();
    expect(host.querySelector("[data-working-status]")).toBe(row);

    tail.resolve({
      epoch: "e1",
      entries: [
        {
          seqStart: 1,
          seqEnd: 1,
          timestamp: "2026-12-19T10:00:00.000Z",
          item: {
            type: "user_message",
            text: "Fast reply prompt",
            messageId: "u3",
            clientMessageId: "c3",
          },
        },
        {
          seqStart: 2,
          seqEnd: 2,
          timestamp: "2026-12-19T10:00:01.000Z",
          item: { type: "assistant_message", text: "Done." },
        },
      ],
      window: { maxSeq: 2 },
      startCursor: { epoch: "e1", seq: 1 },
      hasOlder: false,
      agent: { status: "idle" },
    });
    await vi.waitFor(() => expect(host.textContent).toContain("Done."));
    expect(host.querySelector("[data-working-status]")).toBeNull();
  });

  it("reserves Rewind and Fork slots from pending thread capabilities before the real thread lands in threads", async () => {
    const tail = Promise.withResolvers<unknown>();
    const slowClient = {
      agents: {
        ref: () => ({
          timeline: {
            subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
            refetch: () => tail.promise,
          },
        }),
      },
    } as unknown as RenDaemonClient;
    const optimistic = createOptimisticStore();
    optimistic.startSend({
      id: "c4",
      threadId: "t4",
      startWorking: true,
      item: toTimelineItem(
        { type: "user_message", text: "Hello", messageId: "c4", clientMessageId: "c4" },
        "user:c4",
        "2026-12-24T00:00:00.000Z",
      ),
    });
    const pendingThread = {
      id: "t4",
      status: "initializing",
      capabilities: { supportsRewindConversation: true },
    } as unknown as RenAgent;
    const realThread = {
      id: "t4",
      status: "idle",
      capabilities: { supportsRewindConversation: true },
    } as unknown as RenAgent;
    const [creating, setCreating] = createSignal(true);
    const [threads, setThreads] = createSignal<RenAgent[]>([]);
    dispose = render(
      () => (
        <Timeline
          client={slowClient}
          threadId="t4"
          thread={creating() ? pendingThread : realThread}
          threads={threads()}
          creating={creating()}
          creatingStatus={creating() ? { kind: "creating_worktree" } : null}
          optimistic={optimistic}
          connState="connected"
          bottomInset={0}
          searchOpen={false}
          onCloseSearch={() => {}}
          isMobile={false}
          refresh={null}
          historyDiverged={false}
          onDismissHistoryDiverged={() => {}}
          onRewind={() => Promise.resolve()}
          onFork={() => Promise.resolve()}
        />
      ),
      host,
    );
    const footer = () => host.querySelector<HTMLElement>("[data-user-message] > :last-child")!;
    const reserves = () =>
      [...footer().children].filter((el) => el.getAttribute("aria-hidden") === "true");
    expect([...footer().children]).toHaveLength(4);
    expect(reserves()).toHaveLength(2);

    setThreads([realThread]);
    setCreating(false);
    tail.resolve({
      epoch: "e1",
      entries: [
        {
          seqStart: 1,
          seqEnd: 1,
          timestamp: "2026-12-24T00:00:00.000Z",
          item: { type: "user_message", text: "Hello", messageId: "u4", clientMessageId: "c4" },
        },
      ],
      window: { maxSeq: 1 },
      startCursor: { epoch: "e1", seq: 1 },
      hasOlder: false,
      agent: { status: "idle" },
    });
    await vi.waitFor(() =>
      expect(footer().querySelector('button[aria-label="Rewind to here"]')).not.toBeNull(),
    );
    expect([...footer().children]).toHaveLength(4);
    expect(reserves()).toHaveLength(0);
  });
});

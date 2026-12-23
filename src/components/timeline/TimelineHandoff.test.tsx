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
          creatingStatus={creating() ? "Creating worktree…" : null}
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
      const found = host.querySelector<HTMLElement>("[data-steps-group]");
      expect(found?.textContent).toContain("Creating worktree…");
      return found!;
    });
    expect(row.hasAttribute("data-arrive")).toBe(false);

    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    setCreating(false);
    setStatus("running");
    await vi.advanceTimersByTimeAsync(4000);
    expect(row.textContent).toContain("Working…");
    expect(host.querySelector("[data-steps-group]")).toBe(row);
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
          creatingStatus={creating() ? "Creating worktree…" : null}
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
      const found = host.querySelector<HTMLElement>("[data-steps-group]");
      expect(found?.textContent).toContain("Creating worktree…");
      expect(found?.hasAttribute("data-arrive")).toBe(false);
    });

    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    setCreating(false);
    setStatus("running");
    await vi.advanceTimersByTimeAsync(4000);
    const found = host.querySelector<HTMLElement>("[data-steps-group]");
    expect(found?.textContent).toContain("Working…");
    expect(found?.hasAttribute("data-arrive")).toBe(false);
  });
});

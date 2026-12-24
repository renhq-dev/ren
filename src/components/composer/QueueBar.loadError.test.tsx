import type { RenAgentQueueItem } from "@ren/client";
import { ErrorBoundary } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueueIntents } from "../../lib/composer/queueRows";
import { stubMatchMedia } from "../../test/domStubs";
import { QueueBar, type QueueBarProps } from "./QueueBar";

vi.mock("../timeline/PrWatchRows", () => {
  throw new Error("chunk failed");
});

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const queueOf = (items: () => RenAgentQueueItem[]): QueueBarProps["queue"] => ({
  items,
  animateIn: () => false,
  intents: createQueueIntents(),
  isPending: () => false,
  actionFor: () => null,
  sendNow: async () => {},
  editItem: async () => {},
  withdraw: async () => {},
});

describe("QueueBar lazy QueuedPrWake failure", () => {
  it("keeps the queued row intact when QueuedPrWake fails to load", async () => {
    const queued: RenAgentQueueItem = {
      id: "pr-watch:pw_a:1",
      seq: 1,
      enqueuedAt: "2026-12-14T00:00:00.000Z",
      text: "PR watch pw_a",
      sender: { kind: "user" },
      held: false,
      state: "queued",
    };

    dispose = render(
      () => (
        <ErrorBoundary fallback={<div data-outer-crash="" />}>
          <div data-composer-shell="">
            <QueueBar
              client={null}
              clientEpoch={1}
              threadId="t1"
              threads={[]}
              connState="connected"
              queue={queueOf(() => [queued])}
            />
            <span data-sibling="">Composer stays mounted</span>
          </div>
        </ErrorBoundary>
      ),
      document.body,
    );

    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.body.querySelector("[data-outer-crash]")).toBeNull();
    expect(document.body.querySelector("[data-sibling]")?.textContent).toBe(
      "Composer stays mounted",
    );
    expect(document.body.querySelector('[data-flip-key="pr-watch:pw_a:1"]')).not.toBeNull();
  });
});

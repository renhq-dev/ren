import { Errored } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toTimelineItem } from "../../lib/timeline/timeline";
import { TimelineRow } from "./TimelineRow";

vi.mock("./PrWatchRows", () => ({
  default() {
    throw new Error("render failed");
  },
}));

vi.mock("./WorkflowRow", () => ({
  default() {
    throw new Error("render failed");
  },
}));

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  host?.remove();
});

describe("TimelineRow plugin failure", () => {
  it("contains a plugin render failure without crashing surrounding timeline rows", async () => {
    host = document.createElement("div");
    document.body.append(host);

    const wakeItem = toTimelineItem(
      {
        type: "user_message",
        text: "PR watch pw_a:\n- acme/app#12: check lint failed",
        messageId: "pr-watch:pw_a:1",
      },
      "wake-1",
    );
    const siblingItem = toTimelineItem(
      {
        type: "user_message",
        text: "Still intact",
        messageId: "u1",
      },
      "user-1",
    );

    dispose = render(
      () => (
        <Errored fallback={<div data-outer-crash="" />}>
          <div data-timeline-root="">
            <TimelineRow item={wakeItem} />
            <TimelineRow
              threadId="a"
              item={{
                type: "user_message",
                key: "wake-2",
                text: "",
                messageId: "workflow:r:terminal",
              }}
            />
            <TimelineRow item={siblingItem} />
          </div>
        </Errored>
      ),
      host,
    );

    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(host.querySelector("[data-outer-crash]")).toBeNull();
    expect(host.querySelector("[data-timeline-root]")?.textContent).toContain("Still intact");
    expect(host.querySelector('[data-timeline-key="wake-1"]')).toBeNull();
    expect(host.querySelector('[data-timeline-key="wake-2"]')).toBeNull();
  });
});

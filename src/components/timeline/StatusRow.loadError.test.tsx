import { flush as flushSync, createSignal, Errored } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WaitingActivity } from "../../lib/threads/activeWork";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import { stubMatchMedia } from "../../test/domStubs";
import { TurnStatusRow } from "./StatusRow";

vi.mock("./WaitingMenu", () => ({
  default() {
    throw new Error("render failed");
  },
}));

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.unstubAllGlobals();
});

describe("TurnStatusRow WaitingMenu failure", () => {
  it("contains a WaitingMenu render failure, resets expanded state, and lets single-thread clicks peek", async () => {
    const activity = {
      subagents: () => [],
      waitingPeers: () => [],
      harnessSubagents: () => [],
      bgItems: () => [],
      stopError: () => null,
    } as unknown as ThreadActivityStore;

    const [waiting, setWaiting] = createSignal<WaitingActivity>({
      label: "Waiting on 2 items",
      parts: ["2 items"],
      startedAtMs: null,
      target: { kind: "menu" },
      targets: { threadIds: ["t1", "t2"], harnessSubagentIds: [], bgItemIds: [] },
    });
    const peek = vi.fn();

    dispose = render(
      () => (
        <Errored fallback={<div data-outer-crash="" />}>
          <div data-status-shell="">
            <TurnStatusRow
              label="Working"
              startedAtMs={Date.now() - 5_000}
              waiting={waiting()}
              waitingActions={{
                activity,
                threadId: "p",
                peek,
                openSubagent: () => {},
              }}
            />
          </div>
        </Errored>
      ),
      host,
    );

    const trigger = host.querySelector<HTMLButtonElement>("button")!;
    expect(trigger).not.toBeNull();
    trigger.click();
    flushSync();

    await vi.waitFor(() => {
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
    });

    expect(host.querySelector("[data-outer-crash]")).toBeNull();
    expect(host.querySelector("[data-working-status]")).not.toBeNull();
    expect(host.textContent).toContain("Waiting on 2 items");

    setWaiting({
      label: "Waiting on worker",
      parts: ["worker"],
      startedAtMs: null,
      target: { kind: "thread", threadId: "t1", name: "worker" },
      targets: { threadIds: ["t1"], harnessSubagentIds: [], bgItemIds: [] },
    });
    flushSync();

    trigger.click();
    flushSync();
    expect(peek).toHaveBeenCalledWith("t1", true);
  });
});

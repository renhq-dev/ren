import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { attachOverlay } from "../../lib/interaction/overlay";
import { SwarmContext, createSwarmStore } from "../../lib/swarm/swarmStore";
import { fakePluginClient } from "../../test/fakePluginClient";
import { stubMatchMedia } from "../../test/domStubs";
import SwarmSection from "./SwarmSection";

let dispose: () => void;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function mount() {
  stubMatchMedia();
  const peer = fakePluginClient();
  const [thread, setThread] = createSignal("mac:owner");
  const [frozen, setFrozen] = createSignal(false);
  let store!: ReturnType<typeof createSwarmStore>;
  dispose = render(() => {
    store = createSwarmStore({
      hosts: () => [{ serverId: "mac", client: peer.client }],
      primaryHostId: () => "home",
    });
    return (
      <SwarmContext value={store}>
        <SwarmSection frozen={frozen()} resetKey={thread()} thread={thread()} />
      </SwarmContext>
    );
  }, document.body);
  flush();
  const push = (status = "active", activity = "working") => {
    peer.push({
      runs: [
        {
          id: "r",
          originAgentId: "owner",
          name: "check",
          startedAt: new Date().toISOString(),
          status,
          claims: [],
          signedOffCount: 0,
          peers: ["a", "b"].map((agentId) => ({
            agentId,
            name: agentId,
            provider: "codex",
            model: "gpt-5.4",
            status: "active",
            activity,
            unreadCount: 2,
          })),
        },
      ],
    });
    flush();
  };
  push();
  return { setThread, setFrozen, peer, store, push };
}

it("keeps the board opener focused through remote activity updates and opens the correct run", () => {
  const { push, setFrozen, store } = mount();
  const action = document.querySelector<HTMLButtonElement>("section button")!;
  action.focus();
  setFrozen(true);
  flush();
  const label = action.getAttribute("aria-label");
  push("active", "needs_input");
  expect(document.activeElement).toBe(action);
  expect(action.getAttribute("aria-label")).not.toBe(label);
  action.click();
  flush();
  expect(store.target()).toMatchObject({ hostId: "mac", runId: "r", trigger: action });
});

it("disarms inline Stop on Escape and only sends a confirmed stop to the owning host", () => {
  const { peer, store } = mount();
  const stop = document.querySelector<HTMLButtonElement>("[data-arm]")!;
  stop.click();
  flush();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  flush();
  stop.click();
  flush();
  expect(peer.invoke).not.toHaveBeenCalled();
  stop.click();
  flush();
  expect(peer.invoke).toHaveBeenCalledWith("ren-swarm", "stop", { runId: "r" });
  expect(store.target()).toBeNull();
});

it("keeps only a board link on a peer, clears unrelated threads and retires coordinator cards", () => {
  const { setThread, store, push } = mount();
  setThread("mac:b");
  flush();
  const buttons = document.querySelectorAll("button");
  expect(buttons).toHaveLength(1);
  expect(buttons[0]?.dataset.hostId).toBe("mac");
  buttons[0]?.click();
  flush();
  expect(store.target()).toMatchObject({ hostId: "mac", runId: "r" });
  setThread("owner");
  flush();
  expect(document.querySelector("section")).toBeNull();
  setThread("mac:owner");
  flush();
  expect(document.querySelector("section")).toBeTruthy();
  push("finished");
  expect(document.querySelector("section")).toBeNull();
});

it("returns to the sidebar opener when the board replaces a popover", () => {
  const { setThread, store } = mount();
  const opener = document.createElement("button");
  document.body.append(opener);
  const remove = attachOverlay({
    modal: false,
    contains: (target) => Boolean(target.closest("section")),
    opener: () => opener,
    onClose: () => {},
  });
  try {
    for (const thread of ["mac:owner", "mac:b"]) {
      setThread(thread);
      flush();
      const action = document.querySelector<HTMLButtonElement>("section button")!;
      action.click();
      flush();
      expect(store.target()?.trigger).toBe(opener);
    }
  } finally {
    remove();
  }
  const docked = document.querySelector<HTMLButtonElement>("section button")!;
  docked.click();
  flush();
  expect(store.target()?.trigger).toBe(docked);
});

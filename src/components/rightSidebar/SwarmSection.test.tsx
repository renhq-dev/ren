import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { SwarmContext, createSwarmStore } from "../../lib/swarm/swarmStore";
import { makeThread } from "../../test/builders";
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
  const peek = vi.fn();
  const [thread, setThread] = createSignal("mac:owner");
  const [frozen, setFrozen] = createSignal(false);
  const [threads, setThreads] = createSignal([
    makeThread("b", { requiresAttention: true, attentionReason: "permission" }),
  ]);
  let store!: ReturnType<typeof createSwarmStore>;
  dispose = render(() => {
    store = createSwarmStore(
      { hosts: () => [{ serverId: "mac", client: peer.client }], primaryHostId: () => "home" },
      threads,
    );
    return (
      <SwarmContext value={store}>
        <SwarmSection frozen={frozen()} resetKey={thread()} thread={thread()} onPeek={peek} />
      </SwarmContext>
    );
  }, document.body);
  flush();
  const push = (status = "active") => {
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
            unreadCount: 2,
          })),
        },
      ],
    });
    flush();
  };
  push();
  return { setThread, setThreads, setFrozen, peek, store, push };
}

it("keeps the focused peer in place through live attention changes and sorts on release", () => {
  const { setThreads, setFrozen, peek } = mount();
  const rows = () => Array.from(document.querySelectorAll<HTMLButtonElement>("[data-peer-state]"));
  const [a, b] = rows();
  a!.focus();
  setFrozen(true);
  flush();
  setThreads([makeThread("mac:b", { requiresAttention: true, attentionReason: "permission" })]);
  flush();
  expect(rows()[0]).toBe(a);
  expect(document.activeElement).toBe(a);
  b!.click();
  expect(peek).toHaveBeenCalledWith("mac:b", true, b);
  setFrozen(false);
  flush();
  expect(rows()[0]).toBe(b);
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

import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { wakeMessageId } from "@ren/protocol/ren/swarm";
import { createSwarmStore } from "../../lib/swarm/swarmStore";
import { makeToolItem } from "../../test/builders";
import { stubMatchMedia } from "../../test/domStubs";
import { fakePluginClient } from "../../test/fakePluginClient";
import { TimelineRow } from "./TimelineRow";

let dispose: () => void;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("opens the remote board from a launch and routes terminal highlights to that worktree", async () => {
  stubMatchMedia();
  const peer = fakePluginClient();
  const [connected, setConnected] = createSignal(true);
  const launch = makeToolItem("launch", {
    name: "mcp__ren__start_swarm",
    status: "completed",
    detail: {
      type: "unknown",
      input: null,
      output: { structuredContent: { runId: "r", name: "test-run" } },
    },
  });
  const wake = {
    type: "user_message" as const,
    key: "wake",
    messageId: wakeMessageId("r"),
    text: "raw terminal wake",
  };
  let store!: ReturnType<typeof createSwarmStore>;
  dispose = render(() => {
    store = createSwarmStore({
      hosts: () => [{ serverId: "mac", client: peer.client }],
      primaryHostId: () => "home",
    });
    return (
      <HostRuntimeContext
        value={{ ...defaultHostRuntime, hostConnected: (id) => !id || connected() }}
      >
        <PluginFeaturesContext value={{ ...defaultPluginFeatures, swarms: store }}>
          <TimelineRow item={launch} threadId="mac:owner" hostId="mac" />
          <TimelineRow item={wake} threadId="mac:owner" hostId="mac" />
        </PluginFeaturesContext>
      </HostRuntimeContext>
    );
  }, document.body);
  flush();
  const push = (status: string) => {
    peer.push({
      runs: [
        {
          id: "r",
          originAgentId: "owner",
          name: "test-run",
          worktree: "/remote/tree",
          branch: "test/branch",
          status,
          peers: [],
          signedOffCount: 0,
          commitCount: 1,
          recentCommits: [{ sha: "abcdef012345", shortSha: "abcdef0", subject: "Fix stream" }],
        },
      ],
    });
    flush();
  };
  push("active");
  const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
  await vi.waitFor(() => {
    flush();
    expect(button("[data-swarm-id] > button")).toBeTruthy();
  });
  button("[data-swarm-id] > button").click();
  flush();
  expect(store.target()).toMatchObject({ hostId: "mac", runId: "r" });
  store.close();
  push("finished");
  expect(document.body.textContent).not.toContain(wake.text);
  const toggle = button("button[aria-expanded]");
  toggle.click();
  flush();
  const commit = button("button:has(code)");
  expect(commit.dataset.hostId).toBe("mac");
  commit.click();
  flush();
  expect(store.gitTarget()).toMatchObject({
    hostId: "mac",
    run: { worktree: "/remote/tree" },
    tab: "commits",
    sha: "abcdef012345",
  });
  store.setGitTarget(null);
  const actions = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-timeline-key="wake"] button'),
  );
  setConnected(false);
  flush();
  for (const blocked of [commit, actions.at(-2)!]) {
    blocked.focus();
    expect(document.activeElement).toBe(blocked);
    expect(blocked.getAttribute("aria-disabled")).toBe("true");
    expect(blocked.dataset.tooltip).toBeTruthy();
    blocked.click();
  }
  flush();
  expect(store.gitTarget()).toBeNull();
  actions.at(-1)?.click();
  flush();
  expect(store.target()).toMatchObject({ hostId: "mac", runId: "r" });
});

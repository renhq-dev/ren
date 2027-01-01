import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { DaemonConnState, RenDaemonClient } from "../../lib/daemon/daemon";
import { t } from "../../lib/i18n/runtime";
import { createSwarmStore } from "../../lib/swarm/swarmStore";
import { stubMatchMedia } from "../../test/domStubs";
import { fakeDaemon, fakeHostPool, fakePeer } from "../../test/fakeDaemon";
import { fakePluginClient } from "../../test/fakePluginClient";
import { SwarmOverlay } from "./SwarmOverlay";

let dispose: () => void;
afterEach(() => {
  dispose?.();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function mount(mobile = false, paths?: string[]) {
  stubMatchMedia(() => false);
  const peek = vi.fn();
  const [connState, setConnState] = createSignal<DaemonConnState>("connected");
  const [peerConnected, setPeerConnected] = createSignal(true);
  const [epoch, setEpoch] = createSignal(1);
  const home = fakePluginClient();
  const peer = fakePluginClient(async (_, method, input) => {
    if (method !== "get-messages") return {};
    const id = (input as { cursor: number }).cursor + 1;
    return {
      messages: [
        {
          id,
          sender: "zinc",
          kind: id === 1 ? "commit" : id === 2 ? (paths ? "claim" : "chat") : "done",
          paths,
          body: paths ? "x".repeat(id === 3 ? 8192 : 512) : "update " + id,
          createdAt: new Date().toISOString(),
          attachments: [],
        },
      ],
      nextCursor: id === 1 ? 1 : null,
    };
  });
  const withDiff = (client: typeof peer.client): RenDaemonClient =>
    Object.assign(Object.create(client), {
      observeDiff: () => ({
        subscribe: () => () => {},
        release: () => Promise.resolve(),
      }),
    });
  const peerChannel = fakePeer("mac", withDiff(peer.client), {
    connected: peerConnected,
  });
  const daemon = fakeDaemon({
    connState,
    getClient: () => withDiff(home.client),
    epochForHost: () => epoch(),
    hostPool: fakeHostPool({
      hosts: () => [
        {
          registrationId: "reg_mac",
          serverId: "mac",
          label: "Mac",
          source: { id: "manual", key: "mac" },
          metadata: {},
          targetDescription: "mac",
          enabled: true,
          status: peerConnected() ? "online" : "offline",
          error: null,
          nextRetryAt: null,
          lastOnlineAt: null,
          hasCredentials: true,
        },
      ],
      connectedChannels: () => (peerConnected() ? [peerChannel] : []),
    }),
  });
  const update = (finished = false) => {
    peer.push({
      runs: [
        {
          id: "r",
          originAgentId: "owner",
          name: "migration",
          goal: paths ? "g".repeat(32768) : "verify",
          status: finished ? "finished" : "active",
          worktree: "/repo",
          branch: "feature",
          baseCommit: "abc",
          startedAt: new Date().toISOString(),
          peers: [
            {
              agentId: "p",
              name: "zinc",
              status: finished ? "signed_off" : "active",
              activity: finished ? undefined : "needs_input",
              provider: "codex",
              model: "gpt-5.4",
            },
          ],
          claims: finished ? [] : [{ peer: "zinc", path: "src/file.ts" }],
          signedOffCount: finished ? 1 : 0,
          messageCount: finished ? 3 : 2,
          commitCount: 0,
        },
      ],
    });
    flush();
  };
  let store!: ReturnType<typeof createSwarmStore>;
  dispose = render(() => {
    store = createSwarmStore({
      hosts: () => [
        { serverId: "mac", client: peer.client },
        { serverId: "home", client: home.client },
      ],
      primaryHostId: () => "home",
    });
    return (
      <PluginFeaturesContext value={{ ...defaultPluginFeatures, swarms: store }}>
        <SwarmOverlay
          env={{ daemon, catalog: () => [], mobile: () => mobile, peek, onContentClick: () => {} }}
        />
      </PluginFeaturesContext>
    );
  }, document.body);
  flush();
  update();
  store.open("mac:owner", "r");
  flush();
  await vi.waitFor(() => {
    flush();
    expect(document.querySelectorAll("ol li")).toHaveLength(1);
  });
  return {
    peek,
    peer,
    update,
    store,
    home,
    setConnState,
    setPeerConnected: (connected: boolean) => {
      setPeerConnected(connected);
      setEpoch((n) => n + 1);
    },
  };
}

it("keeps long goals, claim paths and sign-offs readable outside tooltips", async () => {
  const paths = Array.from({ length: 128 }, (_, i) => `src/file-${i}.ts`);
  const { update } = await mount(false, paths);
  const goal = document.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  expect(goal.textContent).toHaveLength(32768);
  expect(goal.dataset.tooltip).toBeUndefined();
  goal.click();
  flush();
  expect(goal.getAttribute("aria-expanded")).toBe("true");
  const claim = document.querySelector("ol li")!;
  expect(claim.textContent).toContain(paths[0]);
  expect(claim.textContent).not.toContain(paths.at(-1));
  expect(claim.textContent).toContain("x".repeat(512));
  claim.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
  flush();
  expect(claim.textContent).toContain(paths.at(-1));
  update(true);
  await vi.waitFor(() =>
    expect(document.querySelector("ol li:last-child")?.textContent).toContain("x".repeat(8192)),
  );
  for (const target of document.querySelectorAll<HTMLElement>("ol [data-tooltip]")) {
    expect(target.dataset.tooltip!.length).toBeLessThanOrEqual(180);
  }
});

it("preserves host-scoped peer targets while paging and receiving terminal updates", async () => {
  const { peek, peer, update } = await mount();
  const row = document.querySelector<HTMLButtonElement>("[data-peer-state]")!;
  expect(row.dataset.peerState).toBe("needs_input");
  const time = document.querySelector<HTMLTimeElement>("ol time")!;
  time.focus();
  expect(time.tabIndex).toBe(0);
  expect(time.dataset.tooltip).toBeTruthy();
  const links = document.querySelectorAll<HTMLButtonElement>('button[aria-label*="@zinc"]');
  expect(links).toHaveLength(2);
  for (const trigger of [row, ...links]) {
    trigger.click();
    expect(peek).toHaveBeenLastCalledWith("mac:p", true, trigger);
  }
  expect(row.dataset.hostId).toBe("mac");
  expect(peer.invoke.mock.calls.map((call) => call[2])).toMatchObject([
    { cursor: 0 },
    { cursor: 1 },
  ]);
  update(true);
  await vi.waitFor(() => {
    flush();
    expect(document.querySelectorAll("ol li")).toHaveLength(2);
  });
  const signed = document.querySelector<HTMLButtonElement>("ol li:last-child button")!;
  signed.click();
  expect(peek).toHaveBeenLastCalledWith("mac:p", true, signed);
  expect(document.querySelector("[data-peer-state]")).toBe(row);
  expect(document.querySelector("form")).toBeNull();
  expect(document.querySelector("[data-arm]")).toBeNull();
});

it("retains drafts across phone tabs and a failed post, and requires confirmation to stop", async () => {
  const { peer } = await mount(true);
  const input = document.querySelector("input")!;
  input.value = "verify on mobile";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
  const tabs = document.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  tabs[1]!.click();
  flush();
  expect(input.closest("[hidden]")).toBeTruthy();
  tabs[0]!.click();
  flush();
  peer.invoke.mockRejectedValueOnce(new Error("offline"));
  const send = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  send.click();
  await vi.waitFor(() => {
    flush();
    expect(document.querySelector('[role="dialog"] [role="status"]')?.textContent).toContain(
      "offline",
    );
    expect(send.disabled).toBe(false);
  });
  expect(input.value).toBe("verify on mobile");
  send.click();
  await vi.waitFor(() => {
    flush();
    expect(input.value).toBe("");
  });
  expect(peer.invoke).toHaveBeenLastCalledWith("ren-swarm", "post-note", {
    runId: "r",
    body: "verify on mobile",
  });
  const stop = document.querySelector<HTMLButtonElement>("[data-arm]")!;
  expect(stop.getAttribute("aria-label")).toContain("migration");
  stop.click();
  flush();
  expect(stop.dataset.tooltip).toBeUndefined();
  expect(peer.invoke.mock.calls.some((call) => call[1] === "stop")).toBe(false);
  stop.click();
  flush();
  expect(peer.invoke).toHaveBeenLastCalledWith("ren-swarm", "stop", { runId: "r" });
});

it("resets messages, draft and peer links on a host switch with the same run ID", async () => {
  const { home, store, peek } = await mount();
  const input = document.querySelector("input")!;
  input.value = "remote only";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
  home.push({ runs: [{ ...store.lookup("mac", "r"), messageCount: 0, worktree: "/local" }] });
  flush();
  store.open("owner", "r");
  flush();
  expect(document.querySelector("input")?.value).toBe("");
  expect(document.querySelector("ol li")).toBeNull();
  const row = document.querySelector<HTMLButtonElement>("[data-peer-state]")!;
  expect(row.dataset.hostId).toBe("");
  row.click();
  expect(peek).toHaveBeenCalledWith("p", true, row);
});

it("explains plugin-only disconnection while suppressing the local notice on host or daemon transport loss", async () => {
  const { peer, setPeerConnected, setConnState } = await mount();
  peer.close();
  flush();
  expect(document.querySelector('[role="dialog"] [role="status"]')?.textContent).toContain(
    t("timeline.swarm.unavailable"),
  );

  setPeerConnected(false);
  flush();
  const blocked = document.querySelectorAll<HTMLButtonElement>(
    'button[aria-disabled="true"][data-tooltip]',
  );
  expect(blocked).toHaveLength(4);
  for (const control of blocked) {
    expect(control.disabled).toBe(false);
    expect(control.dataset.tooltip).toBe(t("timeline.workflow.offline"));
    control.click();
  }
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(document.querySelector('[role="dialog"] [role="status"]')).toBeNull();

  setPeerConnected(true);
  flush();
  expect(document.querySelector('[role="dialog"] [role="status"]')?.textContent).toContain(
    t("timeline.swarm.unavailable"),
  );

  setConnState("reconnecting");
  flush();
  expect(document.querySelector('[role="dialog"] [role="status"]')).toBeNull();
});

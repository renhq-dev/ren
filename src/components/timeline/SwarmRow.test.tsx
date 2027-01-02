import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { asHostId } from "../../lib/daemon/hostRef";
import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { wakeMessageId } from "@ren/protocol/ren/swarm";
import { t } from "../../lib/i18n/runtime";
import { formatElapsedSeconds, formatFullTimestamp } from "../../lib/timeFormat";
import { preloadTimelineRows } from "../../lib/shell/timelinePreload";
import * as clipboard from "../../lib/platform/clipboard";
import { createSwarmStore } from "../../lib/swarm/swarmStore";
import { makeToolItem } from "../../test/builders";
import { stubMatchMedia } from "../../test/domStubs";
import { fakePluginClient } from "../../test/fakePluginClient";
import { TimelineRow } from "./TimelineRow";

beforeAll(async () => {
  await preloadTimelineRows(
    [{ key: "preload", type: "user_message", text: "", messageId: wakeMessageId("r") }],
    "local",
    null,
  );
});

let dispose: () => void;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(["mac:owner", "owner"])("routes board and Git from %s", async (thread) => {
  const originServerId = thread === "owner" ? "home" : undefined;
  stubMatchMedia();
  const peer = fakePluginClient(async (_plugin, method) => {
    if (method === "get-goal") return { goal: "Fix stream", worktreeAvailable: true };
    return {};
  });
  const [connected, setConnected] = createSignal(true);
  const launch = makeToolItem("launch", {
    name: "mcp__ren__start_swarm",
    status: "completed",
    detail: {
      type: "unknown",
      input: null,
      output: { structuredContent: { runId: "r", name: "test-run", serverId: "mac" } },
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
          <TimelineRow item={launch} threadId={thread} hostId={originServerId ? null : "mac"} />
          <TimelineRow item={wake} threadId={thread} hostId={originServerId ? null : "mac"} />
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
          originServerId,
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
  await vi.waitFor(() =>
    expect(document.querySelector("[data-launch-receipt]")?.getAttribute("data-host-id")).toBe(
      "mac",
    ),
  );
  push("active");
  const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
  await vi.waitFor(() => {
    flush();
    expect(button("[data-swarm-id] > button")).toBeTruthy();
  });
  const launchBlock = document.querySelector<HTMLElement>("[data-swarm-id]")!;
  expect(launchBlock.hasAttribute("data-launch-receipt")).toBe(true);
  expect(button("[data-swarm-id] > button").querySelectorAll("svg")).toHaveLength(2);
  button("[data-swarm-id] > button").click();
  flush();
  expect(store.target()).toMatchObject({ hostId: "mac", runId: "r" });
  store.close();
  push("finished");
  expect(document.body.textContent).not.toContain(wake.text);
  const wakeBlock = document.querySelector<HTMLElement>('[data-timeline-key="wake"]')!;
  expect(wakeBlock.textContent).toContain("finished");
  const copySpy = vi.spyOn(clipboard, "copyText").mockResolvedValueOnce(true);
  const toggle = button("button[aria-expanded]");
  toggle.click();
  flush();
  expect(wakeBlock.querySelector('[data-selectable="true"]')).not.toBeNull();
  const branchBtn = wakeBlock.querySelector<HTMLButtonElement>(
    'button[aria-label*="test/branch"]',
  )!;
  expect(branchBtn.dataset.copied).toBeUndefined();
  branchBtn.click();
  flush();
  await vi.waitFor(() => expect(branchBtn.dataset.copied).toBe("true"));
  expect(copySpy).toHaveBeenCalledWith("test/branch");
  const commit = button("button:has(code)");
  expect(commit.dataset.hostId).toBe("mac");
  commit.click();
  flush();
  await vi.waitFor(() => {
    flush();
    expect(store.gitTarget()).toMatchObject({
      hostId: "mac",
      run: { worktree: "/remote/tree" },
      tab: "commits",
      sha: "abcdef012345",
    });
  });
  store.setGitTarget(null);
  const actions = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-timeline-key="wake"] button'),
  );
  expect(actions.at(-2)?.querySelector("svg")).toBeNull();
  expect(actions.at(-1)?.querySelector("svg")).toBeNull();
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
  store.close();

  setConnected(true);
  peer.push({
    type: "upsert",
    run: {
      id: "r",
      originAgentId: "owner",
      originServerId,
      name: "test-run",
      worktree: "/remote/tree",
      worktreeAvailable: false,
      branch: "test/branch",
      status: "finished",
      peers: [],
      signedOffCount: 0,
      commitCount: 1,
      recentCommits: [{ sha: "abcdef012345", shortSha: "abcdef0", subject: "Fix stream" }],
    },
  });
  flush();
  for (const blocked of [commit, actions.at(-2)!]) {
    expect(blocked.getAttribute("aria-disabled")).toBe("true");
    expect(blocked.dataset.tooltip).toBe(t("timeline.swarm.worktreeUnavailable"));
    blocked.click();
  }
  flush();
  expect(store.gitTarget()).toBeNull();
  actions.at(-1)?.click();
  flush();
  expect(store.target()).toMatchObject({ hostId: "mac", runId: "r" });
  store.close();

  peer.push({
    type: "upsert",
    run: {
      id: "r",
      originAgentId: "owner",
      originServerId,
      name: "test-run",
      worktree: "/remote/tree",
      worktreeAvailable: true,
      branch: "test/branch",
      status: "finished",
      peers: [],
      signedOffCount: 0,
      commitCount: 1,
      recentCommits: [{ sha: "abcdef012345", shortSha: "abcdef0", subject: "Fix stream" }],
    },
  });
  flush();
  expect(commit.getAttribute("aria-disabled")).toBeNull();
  commit.click();
  flush();
  await vi.waitFor(() => {
    flush();
    expect(store.gitTarget()).toMatchObject({
      hostId: "mac",
      run: { worktree: "/remote/tree", worktreeAvailable: true },
      tab: "commits",
      sha: "abcdef012345",
    });
  });

  peer.push({ runs: [] });
  flush();
  expect(button("[data-swarm-id] > button").disabled).toBe(true);
  expect(button("[data-swarm-id] > button").querySelectorAll("svg")).toHaveLength(1);
});

it("checks owning host availability before opening Git from recap actions and keeps Git closed on pending, false, or error", async () => {
  stubMatchMedia();
  type GoalResponse = { goal: string; worktreeAvailable: boolean };
  const pendingChecks: Array<{
    resolve: (value: GoalResponse) => void;
    reject: (error: Error) => void;
  }> = [];
  const peer = fakePluginClient(async (_plugin, method) => {
    if (method === "get-goal") {
      return new Promise<GoalResponse>((resolve, reject) => {
        pendingChecks.push({ resolve, reject });
      });
    }
    return {};
  });
  const wake = {
    type: "user_message" as const,
    key: "wake",
    messageId: wakeMessageId("r"),
    text: "raw terminal wake",
  };
  let store!: ReturnType<typeof createSwarmStore>;
  const mount = async () => {
    dispose?.();
    document.body.replaceChildren();
    dispose = render(() => {
      store = createSwarmStore({
        hosts: () => [{ serverId: "mac", client: peer.client }],
        primaryHostId: () => "home",
      });
      return (
        <HostRuntimeContext value={{ ...defaultHostRuntime, hostConnected: () => true }}>
          <PluginFeaturesContext value={{ ...defaultPluginFeatures, swarms: store }}>
            <TimelineRow item={wake} threadId="mac:owner" hostId="mac" />
          </PluginFeaturesContext>
        </HostRuntimeContext>
      );
    }, document.body);
    flush();
    peer.push({
      runs: [
        {
          id: "r",
          originAgentId: "owner",
          name: "test-run",
          worktree: "/remote/tree",
          worktreeAvailable: true,
          branch: "test/branch",
          status: "finished",
          peers: [],
          signedOffCount: 0,
          commitCount: 1,
          recentCommits: [{ sha: "abcdef012345", shortSha: "abcdef0", subject: "Fix stream" }],
        },
      ],
    });
    flush();
    const toggle = await vi.waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>("button[aria-expanded]");
      expect(btn).not.toBeNull();
      return btn!;
    });
    toggle.click();
    flush();
    const commit = document.querySelector<HTMLButtonElement>("button:has(code)")!;
    const git = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-timeline-key="wake"] button'),
    ).at(-2)!;
    return { commit, git };
  };

  const first = await mount();
  first.commit.click();
  flush();
  expect(store.gitTarget()).toBeNull();
  expect(peer.invoke).toHaveBeenCalledWith("ren-swarm", "get-goal", { runId: "r" });
  expect(first.commit.getAttribute("aria-disabled")).toBe("true");
  expect(first.commit.dataset.tooltip).toBe(t("timeline.swarm.checkingWorktree"));
  expect(first.git.getAttribute("aria-disabled")).toBe("true");
  first.git.click();
  flush();
  expect(pendingChecks).toHaveLength(1);
  expect(store.gitTarget()).toBeNull();

  pendingChecks.shift()!.resolve({ goal: "Fix stream", worktreeAvailable: false });
  await vi.waitFor(() => {
    flush();
    expect(first.commit.dataset.tooltip).toBe(t("timeline.swarm.worktreeUnavailable"));
  });
  expect(store.gitTarget()).toBeNull();
  expect(first.git.getAttribute("aria-disabled")).toBe("true");
  expect(first.git.dataset.tooltip).toBe(t("timeline.swarm.worktreeUnavailable"));
  first.git.click();
  flush();
  expect(store.gitTarget()).toBeNull();

  const second = await mount();
  second.git.click();
  flush();
  expect(store.gitTarget()).toBeNull();
  expect(pendingChecks).toHaveLength(1);
  pendingChecks.shift()!.resolve({ goal: "Fix stream", worktreeAvailable: false });
  await vi.waitFor(() => {
    flush();
    expect(second.git.dataset.tooltip).toBe(t("timeline.swarm.worktreeUnavailable"));
  });
  expect(store.gitTarget()).toBeNull();
  second.commit.click();
  flush();
  expect(store.gitTarget()).toBeNull();

  const third = await mount();
  third.commit.click();
  flush();
  expect(store.gitTarget()).toBeNull();
  pendingChecks.shift()!.reject(new Error("Host unreachable"));
  await vi.waitFor(() => {
    flush();
    expect(third.commit.getAttribute("aria-disabled")).toBeNull();
  });
  expect(store.gitTarget()).toBeNull();

  third.commit.click();
  flush();
  expect(store.gitTarget()).toBeNull();
  pendingChecks.shift()!.resolve({ goal: "Fix stream", worktreeAvailable: true });
  await vi.waitFor(() => {
    flush();
    expect(store.gitTarget()).toMatchObject({
      hostId: "mac",
      run: { worktree: "/remote/tree", worktreeAvailable: true },
      tab: "commits",
      sha: "abcdef012345",
    });
  });
});

it("keeps a cross-host wake card pending until the peer snapshot arrives and tags the execution host", async () => {
  stubMatchMedia();
  const home = fakePluginClient();
  const peer = fakePluginClient();
  const wake = {
    type: "user_message" as const,
    key: "wake",
    messageId: wakeMessageId("r"),
    text: "raw terminal wake",
  };
  dispose = render(() => {
    const store = createSwarmStore({
      hosts: () => [
        { serverId: "home", client: home.client },
        { serverId: "mac", client: peer.client },
      ],
      primaryHostId: () => "home",
    });
    return (
      <HostRuntimeContext
        value={{
          ...defaultHostRuntime,
          primaryHostId: () => asHostId("home"),
          hostLabel: (id) => (id === "mac" ? "Mac Studio" : "Home"),
        }}
      >
        <PluginFeaturesContext value={{ ...defaultPluginFeatures, swarms: store }}>
          <TimelineRow item={wake} threadId="owner" hostId={null} />
        </PluginFeaturesContext>
      </HostRuntimeContext>
    );
  }, document.body);
  flush();
  home.push({ runs: [] });
  flush();

  expect(document.querySelector('[data-timeline-key="wake"] [aria-busy="true"]')).not.toBeNull();
  expect(document.body.textContent).not.toContain(t("timeline.swarm.unavailable"));

  peer.push({
    runs: [
      {
        id: "r",
        originAgentId: "owner",
        originServerId: "home",
        name: "remote-swarm",
        worktree: "/remote/tree",
        branch: "feat/remote",
        status: "finished",
        peers: [],
        signedOffCount: 0,
        commitCount: 1,
        recentCommits: [],
      },
    ],
  });
  flush();

  const wakeBlock = document.querySelector<HTMLElement>('[data-timeline-key="wake"]');
  expect(wakeBlock?.dataset.hostId).toBe("mac");
  expect(wakeBlock?.textContent).toContain("remote-swarm");
  expect(wakeBlock?.querySelector("[data-host-tag]")?.textContent).toBe("Mac Studio");
});

it("renders arrival timestamp and startedAt-to-finishedAt duration in a right-aligned below-card footer", () => {
  stubMatchMedia();
  const home = fakePluginClient();
  const startedAt = new Date(Date.now() - 494_000).toISOString();
  const finishedAt = new Date().toISOString();
  const wake = {
    type: "user_message" as const,
    key: "wake-timed",
    messageId: wakeMessageId("r"),
    text: "raw terminal wake",
    timestamp: finishedAt,
  };
  dispose = render(() => {
    const store = createSwarmStore({
      hosts: () => [{ serverId: "home", client: home.client }],
      primaryHostId: () => "home",
    });
    return (
      <HostRuntimeContext value={{ ...defaultHostRuntime, primaryHostId: () => asHostId("home") }}>
        <PluginFeaturesContext value={{ ...defaultPluginFeatures, swarms: store }}>
          <TimelineRow item={wake} threadId="owner" hostId={null} />
        </PluginFeaturesContext>
      </HostRuntimeContext>
    );
  }, document.body);
  flush();
  home.push({
    runs: [
      {
        id: "r",
        originAgentId: "owner",
        name: "timed-swarm",
        worktree: "/tree",
        branch: "feat/timed",
        status: "finished",
        startedAt,
        finishedAt,
        peers: [],
        signedOffCount: 0,
        commitCount: 1,
        recentCommits: [],
      },
    ],
  });
  flush();

  const wakeBlock = document.querySelector<HTMLElement>('[data-timeline-key="wake-timed"]')!;
  expect(wakeBlock.querySelector("[class*='threadMessageCard'] time")).toBeNull();
  const footer = wakeBlock.querySelector<HTMLElement>("[class*='footer']")!;
  expect(footer.className).toContain("right");
  const timeEl = footer.querySelector("time")!;
  expect(timeEl.dateTime).toBe(finishedAt);
  expect(timeEl.dataset.tooltip).toBe(formatFullTimestamp(finishedAt));
  expect(timeEl.textContent).toBe(
    t("timeline.footer.metaPair", {
      relative: t("format.relative.justNow"),
      duration: formatElapsedSeconds(494_000),
    }),
  );
});

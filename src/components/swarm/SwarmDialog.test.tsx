import type { SwarmRun } from "@ren/protocol/ren/swarm";
import { asHostId } from "../../lib/daemon/hostRef";
import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import { render } from "@solidjs/web";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { DaemonConnState, RenDaemonClient } from "../../lib/daemon/daemon";
import type { DiffCompare } from "../../lib/daemon/domain";
import { t } from "../../lib/i18n/runtime";
import { createSwarmGit } from "../../lib/swarm/swarmGit";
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

async function mount(
  mobile = false,
  paths?: string[],
  options?: {
    worktreeAvailable?: boolean;
    goalWorktreeAvailable?: boolean;
    getGoal?: () => Promise<{ goal: string; worktreeAvailable?: boolean }>;
    inlineGoal?: string;
    peers?: Record<string, unknown>[];
    finished?: boolean;
  },
) {
  stubMatchMedia(() => false);
  const peek = vi.fn();
  const observeDiff = vi.fn(() => ({
    subscribe: () => () => {},
    release: () => Promise.resolve(),
  }));
  const [connState, setConnState] = createSignal<DaemonConnState>("connected");
  const [peerConnected, setPeerConnected] = createSignal(true);
  const [epoch, setEpoch] = createSignal(1);
  const home = fakePluginClient(async (_, method) => {
    if (method === "get-goal") return { goal: "local goal", worktreeAvailable: true };
    return {};
  });
  const peer = fakePluginClient(async (_, method, input) => {
    if (method === "get-goal") {
      if (options?.getGoal) return options.getGoal();
      return {
        goal: paths ? "g".repeat(32768) : "verify",
        worktreeAvailable: options?.goalWorktreeAvailable ?? options?.worktreeAvailable ?? true,
      };
    }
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
    Object.assign(Object.create(client), { observeDiff });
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
  const update = (finished = options?.finished ?? false) => {
    peer.push({
      runs: [
        {
          id: "r",
          originAgentId: "owner",
          name: "migration",
          ...(options?.inlineGoal !== undefined ? { goal: options.inlineGoal } : {}),
          status: finished ? "finished" : "active",
          worktree: "/repo",
          ...(options?.worktreeAvailable !== undefined
            ? { worktreeAvailable: options.worktreeAvailable }
            : {}),
          branch: "feature",
          baseCommit: "abc",
          startedAt: new Date().toISOString(),
          peers: options?.peers ?? [
            {
              agentId: "p",
              name: "zinc",
              status: finished ? "signed_off" : "active",
              activity: finished ? undefined : "needs_input",
              unreadCount: 0,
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
  store.open(asHostId("mac"), "r");
  flush();
  await vi.waitFor(() => {
    flush();
    expect(document.querySelectorAll("ol li")).toHaveLength(options?.finished ? 2 : 1);
  });
  return {
    peek,
    peer,
    observeDiff,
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

it("loads long goals on demand and keeps claim paths and sign-offs readable outside tooltips", async () => {
  const paths = Array.from({ length: 128 }, (_, i) => `src/file-${i}.ts`);
  const { peer, update } = await mount(false, paths);
  expect(peer.invoke).toHaveBeenCalledWith("ren-swarm", "get-goal", { runId: "r" });
  const goal = await vi.waitFor(() => {
    flush();
    const el = document.querySelector<HTMLButtonElement>("button[aria-expanded]");
    expect(el?.textContent).toHaveLength(32768);
    return el!;
  });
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
  expect(
    peer.invoke.mock.calls.filter((call) => call[1] === "get-messages").map((call) => call[2]),
  ).toMatchObject([{ cursor: 0 }, { cursor: 1 }]);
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
  store.open(null, "r");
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

it("surfaces stalled, idle and lagging peers with unread and silence cues without cluttering healthy peers", async () => {
  const nowMs = Date.now();
  const ago = (minutes: number) => new Date(nowMs - minutes * 60_000).toISOString();
  await mount(false, undefined, {
    peers: [
      {
        agentId: "p-stalled",
        name: "yew",
        status: "active",
        activity: "working",
        stalledSince: ago(25),
        lastActivityAt: ago(35),
        lastReadAt: ago(35),
        unreadCount: 67,
        provider: "codex",
        model: "gpt-5.4",
      },
      {
        agentId: "p-idle",
        name: "elm",
        status: "active",
        activity: "idle",
        idleNudgedAt: ago(2),
        lastActivityAt: ago(4),
        lastReadAt: ago(4),
        unreadCount: 2,
        provider: "codex",
        model: "gpt-5.4",
      },
      {
        agentId: "p-lagging",
        name: "oak",
        status: "active",
        activity: "working",
        lastActivityAt: ago(3),
        lastReadAt: ago(3),
        unreadCount: 5,
        provider: "codex",
        model: "gpt-5.4",
      },
      {
        agentId: "p-healthy",
        name: "fir",
        status: "active",
        activity: "working",
        lastActivityAt: new Date(nowMs - 20_000).toISOString(),
        lastReadAt: new Date(nowMs - 20_000).toISOString(),
        unreadCount: 1,
        provider: "codex",
        model: "gpt-5.4",
      },
    ],
  });

  const rows = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-peer-state]"));
  expect(rows).toHaveLength(4);

  expect(rows[0]?.dataset.peerState).toBe("stalled");
  expect(rows[0]?.textContent).toContain(t("timeline.swarm.stalled"));
  expect(rows[0]?.textContent).toContain("67 unread");
  expect(rows[0]?.textContent).toContain("35m");

  expect(rows[1]?.dataset.peerState).toBe("idle");
  expect(rows[1]?.dataset.peerEscalated).toBe("true");
  expect(rows[1]?.textContent).toContain("idle");
  expect(rows[1]?.textContent).toContain("2 unread");
  expect(rows[1]?.textContent).toContain("4m");

  expect(rows[2]?.dataset.peerState).toBe("working");
  expect(rows[2]?.textContent).toContain("5 unread");
  expect(rows[2]?.textContent).toContain("3m");

  expect(rows[3]?.dataset.peerState).toBe("working");
  expect(rows[3]?.textContent).not.toContain("unread");
});

it("avoids diff observation and disables Git actions when a finished swarm worktree is gone", async () => {
  const { observeDiff, store } = await mount(false, undefined, {
    finished: true,
    goalWorktreeAvailable: false,
  });

  await vi.waitFor(() => {
    flush();
    const disabledGit = document.querySelectorAll<HTMLButtonElement>(
      `button[aria-disabled="true"][data-tooltip="${t("timeline.swarm.worktreeUnavailable")}"]`,
    );
    expect(disabledGit).toHaveLength(2);
  });
  expect(observeDiff).not.toHaveBeenCalled();

  const buttons = document.querySelectorAll<HTMLButtonElement>(
    `button[aria-disabled="true"][data-tooltip="${t("timeline.swarm.worktreeUnavailable")}"]`,
  );
  for (const button of buttons) button.click();
  flush();
  expect(store.gitTarget()).toBeNull();
});

it("displays legacy inline goals without calling get-goal", async () => {
  const { peer } = await mount(false, undefined, { inlineGoal: "legacy goal text" });
  const goal = document.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  expect(goal.textContent).toBe("legacy goal text");
  expect(peer.invoke.mock.calls.some((call) => call[1] === "get-goal")).toBe(false);
});

it("blocks Git actions and diff observation while checking a finished worktree until get-goal resolves", async () => {
  let resolveGoal!: (value: { goal: string; worktreeAvailable: boolean }) => void;
  const deferred = new Promise<{ goal: string; worktreeAvailable: boolean }>((resolve) => {
    resolveGoal = resolve;
  });
  const { observeDiff, store } = await mount(false, undefined, {
    finished: true,
    worktreeAvailable: true,
    getGoal: () => deferred,
  });

  const checkingButtons = document.querySelectorAll<HTMLButtonElement>(
    `button[aria-disabled="true"][data-tooltip="${t("timeline.swarm.checkingWorktree")}"]`,
  );
  expect(checkingButtons).toHaveLength(2);
  expect(observeDiff).not.toHaveBeenCalled();
  for (const button of checkingButtons) button.click();
  flush();
  expect(store.gitTarget()).toBeNull();

  resolveGoal({ goal: "checked goal", worktreeAvailable: false });
  await vi.waitFor(() => {
    flush();
    const unavailableButtons = document.querySelectorAll<HTMLButtonElement>(
      `button[aria-disabled="true"][data-tooltip="${t("timeline.swarm.worktreeUnavailable")}"]`,
    );
    expect(unavailableButtons).toHaveLength(2);
  });
  expect(observeDiff).not.toHaveBeenCalled();
  const unavailableButtons = document.querySelectorAll<HTMLButtonElement>(
    `button[aria-disabled="true"][data-tooltip="${t("timeline.swarm.worktreeUnavailable")}"]`,
  );
  for (const button of unavailableButtons) button.click();
  flush();
  expect(store.gitTarget()).toBeNull();
});

it("keeps finished worktree Git actions unavailable on get-goal failure and recovers on retry", async () => {
  let attempt = 0;
  const { observeDiff, store } = await mount(false, undefined, {
    finished: true,
    worktreeAvailable: true,
    getGoal: async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("rpc failed");
      return { goal: "recovered goal", worktreeAvailable: true };
    },
  });

  await vi.waitFor(() => {
    flush();
    const errorButtons = document.querySelectorAll<HTMLButtonElement>(
      `button[aria-disabled="true"][data-tooltip="${t("timeline.swarm.worktreeUnavailable")}"]`,
    );
    expect(errorButtons).toHaveLength(2);
  });
  expect(observeDiff).not.toHaveBeenCalled();
  const failedButtons = document.querySelectorAll<HTMLButtonElement>(
    `button[aria-disabled="true"][data-tooltip="${t("timeline.swarm.worktreeUnavailable")}"]`,
  );
  for (const button of failedButtons) button.click();
  flush();
  expect(store.gitTarget()).toBeNull();

  const alert = document.querySelector<HTMLElement>('[role="alert"]');
  expect(alert?.textContent).toContain(t("timeline.swarm.worktreeCheckFailed"));
  const retry = alert?.querySelector<HTMLButtonElement>("button");
  expect(retry?.textContent).toBe(t("timeline.state.retry"));
  retry?.click();
  flush();

  await vi.waitFor(() => {
    flush();
    expect(observeDiff).toHaveBeenCalledWith(expect.objectContaining({ includeBodies: false }));
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
  const goal = document.querySelector<HTMLButtonElement>("button[aria-expanded]");
  expect(goal?.textContent).toBe("recovered goal");
  const changes = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent?.includes(t("rightSidebar.git.changes")),
  );
  changes?.click();
  flush();
  expect(store.gitTarget()).toMatchObject({ hostId: "mac", tab: "changes" });
});

it("avoids re-fetching goal on activity-only upserts and revalidates when worktree availability changes", async () => {
  const { peer } = await mount(false, undefined, { worktreeAvailable: true });
  const goalCalls = () => peer.invoke.mock.calls.filter((call) => call[1] === "get-goal").length;
  await vi.waitFor(() => expect(goalCalls()).toBe(1));

  const pushUpsert = (overrides: Record<string, unknown>) => {
    peer.push({
      type: "upsert",
      run: {
        id: "r",
        originAgentId: "owner",
        name: "migration",
        status: "active",
        worktree: "/repo",
        worktreeAvailable: true,
        branch: "feature",
        baseCommit: "abc",
        startedAt: new Date().toISOString(),
        peers: [
          {
            agentId: "p",
            name: "zinc",
            status: "active",
            activity: "working",
            unreadCount: 0,
            provider: "codex",
            model: "gpt-5.4",
          },
        ],
        claims: [],
        signedOffCount: 0,
        messageCount: 2,
        commitCount: 0,
        ...overrides,
      },
    });
    flush();
  };

  pushUpsert({
    peers: [
      {
        agentId: "p",
        name: "zinc",
        status: "active",
        activity: "waiting",
        unreadCount: 1,
        provider: "codex",
        model: "gpt-5.4",
      },
    ],
  });
  pushUpsert({
    peers: [
      {
        agentId: "p",
        name: "zinc",
        status: "active",
        activity: "working",
        unreadCount: 2,
        provider: "codex",
        model: "gpt-5.4",
      },
    ],
  });
  pushUpsert({ commitCount: 1 });
  expect(goalCalls()).toBe(1);

  pushUpsert({ status: "finished", worktreeAvailable: false });
  await vi.waitFor(() => expect(goalCalls()).toBe(2));

  pushUpsert({ status: "finished", worktreeAvailable: true });
  await vi.waitFor(() => expect(goalCalls()).toBe(3));
});

it("gates createSwarmGit diff bodies to the active diff mode on the changes tab only", () => {
  const compares: DiffCompare[] = [];
  const client = {
    observeDiff: vi.fn((compare: DiffCompare) => {
      compares.push(compare);
      return {
        subscriptionId: `sub-${compares.length}`,
        ready: new Promise<never>(() => {}),
        closed: new Promise<void>(() => {}),
        subscribe: () => () => {},
        release: vi.fn().mockResolvedValue(undefined),
      };
    }),
    git: {
      listCheckoutCommits: vi.fn().mockResolvedValue({ commits: [], baseRef: "base-sha" }),
      getCommitFileDiff: vi.fn().mockResolvedValue(null),
    },
  };
  const run: SwarmRun = {
    id: "r1",
    originAgentId: "a",
    name: "swarm",
    status: "active",
    workspaceId: "ws-1",
    worktree: "/repo/swarm",
    worktreeAvailable: true,
    branch: "feat/swarm",
    baseCommit: "base-sha",
    startedAt: "2026-01-01T00:00:00Z",
    peers: [],
    claims: [],
    recentCommits: [],
    signedOffCount: 0,
    messageCount: 0,
    commitCount: 1,
  };
  const trigger = document.createElement("button");
  const { swarmGit, stop } = createRoot((stop) => ({
    swarmGit: createSwarmGit(
      {
        connState: () => "connected",
        getClientForHost: () => client,
        epochForHost: () => 1,
      },
      null,
      () => run,
    ),
    stop,
  }));
  try {
    flush();
    expect(compares).toHaveLength(0);

    swarmGit.open("commits", trigger);
    flush();
    expect(compares).toHaveLength(2);
    expect(compares.every((compare) => compare.includeBodies === false)).toBe(true);
    expect(swarmGit.diff.branch.includeBodies?.()).toBe(false);
    expect(swarmGit.diff.uncommitted.includeBodies?.()).toBe(false);
    expect(swarmGit.returnFocus()).toBe(trigger);

    swarmGit.setView({ tab: "changes", path: null, sha: null });
    flush();
    expect(compares).toHaveLength(3);
    expect(compares.at(-1)).toMatchObject({ base: { rev: "base-sha" } });
    expect(compares.at(-1)).not.toHaveProperty("includeBodies");
    expect(swarmGit.diff.branch.includeBodies?.()).toBe(true);
    expect(swarmGit.diff.uncommitted.includeBodies?.()).toBe(false);

    swarmGit.setView({ tab: "commits", path: null, sha: null });
    flush();
    expect(compares).toHaveLength(4);
    expect(compares.at(-1)).toMatchObject({
      base: { rev: "base-sha" },
      includeBodies: false,
    });
  } finally {
    stop();
  }
});

it("resolves peer model labels from the execution host catalog and tags cross-host boards", async () => {
  stubMatchMedia(() => false);
  const peer = fakePluginClient(async (_plugin, method) => {
    if (method === "get-goal") return { goal: "Ship cross-host", worktreeAvailable: true };
    if (method === "get-messages") return { messages: [], nextCursor: null };
    return {};
  });
  const observeDiff = vi.fn(() => ({
    subscribe: () => () => {},
    release: () => Promise.resolve(),
  }));
  const peerClient: RenDaemonClient = Object.assign(Object.create(peer.client), { observeDiff });
  const peerChannel = fakePeer("mac", peerClient);
  const daemon = fakeDaemon({
    connState: () => "connected",
    getClient: () => peerClient,
    hostPool: fakeHostPool({
      hosts: () => [
        {
          registrationId: "reg_mac",
          serverId: "mac",
          label: "Mac Studio",
          source: { id: "manual", key: "mac" },
          metadata: {},
          targetDescription: "mac",
          enabled: true,
          status: "online",
          error: null,
          nextRetryAt: null,
          lastOnlineAt: null,
          hasCredentials: true,
        },
      ],
      connectedChannels: () => [peerChannel],
    }),
  });
  const macCatalog: HarnessCatalogEntry[] = [
    {
      harnessId: "codex",
      label: "Codex",
      permissions: [],
      models: [{ id: "custom-peer-model", label: "Mac Custom Model", reasoningOptions: [] }],
    },
  ];
  let store!: ReturnType<typeof createSwarmStore>;
  dispose = render(() => {
    store = createSwarmStore({
      hosts: () => [{ serverId: "mac", client: peer.client }],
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
          <SwarmOverlay
            env={{
              daemon,
              catalog: (host) => (host === "mac" ? macCatalog : []),
              mobile: () => false,
              peek: vi.fn(),
              onContentClick: () => {},
            }}
          />
        </PluginFeaturesContext>
      </HostRuntimeContext>
    );
  }, document.body);
  flush();
  peer.push({
    runs: [
      {
        id: "r-cross",
        originAgentId: "owner",
        originServerId: "home",
        name: "cross-host-board",
        status: "active",
        worktree: "/repo",
        workspaceId: "ws-1",
        branch: "feat/cross",
        baseCommit: "abc",
        startedAt: new Date().toISOString(),
        peers: [
          {
            agentId: "p-mac",
            name: "opal",
            provider: "codex",
            model: "custom-peer-model",
            status: "active",
            activity: "working",
            lastReadId: 0,
            lastReadAt: new Date().toISOString(),
            unreadCount: 0,
            commitCount: 0,
          },
        ],
        claims: [],
        signedOffCount: 0,
        messageCount: 0,
        commitCount: 0,
        recentCommits: [],
      },
    ],
  });
  flush();
  store.open(asHostId("mac"), "r-cross");
  flush();
  await vi.waitFor(() => {
    flush();
    const peerRow = document.querySelector<HTMLElement>("[data-peer-state]");
    expect(peerRow?.textContent).toContain("Mac Custom Model");
  });
  expect(document.querySelector('[role="dialog"] [data-host-tag]')?.textContent).toBe("Mac Studio");
});

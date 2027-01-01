import { fakeRoutedClient } from "../../test/fakeDaemon";
import { asHostKey } from "../../lib/daemon/hostRef";
import { fakePluginClient } from "../../test/fakePluginClient";
import { createSwarmStore, SwarmContext } from "../../lib/swarm/swarmStore";
import { createWorkflowStore } from "../../lib/workflows/workflowStore";
import { WorkflowContext } from "../../lib/workflows/workflowContext";
import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import type { RenAgent, RenAgentBackgroundWorkItem } from "@ren/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { resolveWaitingActivity } from "../../lib/threads/activeWork";
import type { HarnessSubagentInfo } from "../../lib/daemon/daemon";
import { PrWatchContext } from "../../lib/prWatch/prWatchContext";
import { prWatchWorkItemId, type PrWatchRow } from "../../lib/prWatch/prWatchDetails";
import type { PrWatchStore } from "../../lib/prWatch/prWatchStore";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import { Timeline } from "./Timeline";
import { stubMatchMedia } from "../../test/domStubs";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;
beforeEach(() => {
  stubMatchMedia();
  vi.stubGlobal("CSS", { escape: (v: string) => v, supports: () => false });
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function makeClient(
  entries: readonly Record<string, unknown>[] = [
    {
      seqStart: 1,
      seqEnd: 1,
      timestamp: "2026-12-19T10:00:00.000Z",
      item: { type: "user_message", text: "Fan out", messageId: "u1" },
    },
  ],
  status: RenAgent["status"] = "idle",
) {
  return fakeRoutedClient({
    agents: {
      ref: () => ({
        timeline: {
          subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
          refetch: () =>
            Promise.resolve({
              epoch: "e1",
              entries,
              window: { maxSeq: entries.length },
              startCursor: entries.length > 0 ? { epoch: "e1", seq: 1 } : null,
              hasOlder: false,
              agent: { status },
            }),
        },
      }),
    },
  });
}
const client = makeClient();
const child = (id: string, title: string): SidebarNode => ({
  thread: {
    id,
    title,
    provider: "codex",
    model: "gpt-6.3-astra",
    createdAt: `2026-12-19T09:0${id.length}:00.000Z`,
  } as RenAgent,
  location: null,
  parentId: asHostKey("p"),
  contextLabel: null,
  ownStatus: "working",
  effectiveStatus: "working",
  latestActivityAt: "2026-12-19T09:00:00.000Z",
  children: [],
});
const task = (id: string, description: string, canStop = true): RenAgentBackgroundWorkItem => ({
  id,
  kind: "shell",
  description,
  startedAt: "2026-12-19T09:00:00.000Z",
  canStop,
});

function mount(initial: {
  threadId?: string;
  children?: SidebarNode[];
  peers?: SidebarNode[];
  harness?: HarnessSubagentInfo[];
  bg?: RenAgentBackgroundWorkItem[];
  prRows?: PrWatchRow[];
  threadStatus?: RenAgent["status"];
  entries?: readonly Record<string, unknown>[];
  turnStartedAt?: string;
}) {
  const threadId = initial.threadId ?? "p";
  const [children, setChildren] = createSignal(initial.children ?? []);
  const harnessValue = initial.harness ?? [];
  const harness = () => harnessValue;
  const [bg, setBg] = createSignal(initial.bg ?? []);
  const [stopError, setStopError] = createSignal<string | null>(null);
  const peek = vi.fn();
  const openSubagent = vi.fn();
  const threadStatus = initial.threadStatus ?? "idle";
  const peers = () =>
    [
      ...new Map([...children(), ...(initial.peers ?? [])].map((n) => [n.thread.id, n])).values(),
    ].map((n) => ({ threadId: n.thread.id, name: n.thread.title ?? "", node: n }));
  const activity: ThreadActivityStore = {
    subagents: children,
    waitingPeers: peers,
    subscriptions: () => ({ peers: [], quietSubagentIds: new Set() }),
    harnessSubagents: harness,
    runningHarnessSubagents: harness,
    bgItems: bg,
    bgKnown: () => true,
    stoppingIds: () => ({}),
    stopWork: vi.fn(() => Promise.resolve()),
    stopError,
    clearStopError: () => setStopError(null),
  };
  const node = (): SidebarNode => ({
    ...child("p", "parent"),
    parentId: null,
    ownStatus: threadStatus === "running" ? "working" : "waiting",
    effectiveStatus: threadStatus === "running" ? "working" : "waiting",
    children: children(),
  });
  const prStore = {
    pending: () => false,
    available: () => true,
    watchedPrs: (threadId: string) => (threadId === "p" ? (initial.prRows ?? []) : []),
    stop: vi.fn(),
  } as unknown as PrWatchStore;
  const activeClient = initial.entries ? makeClient(initial.entries, threadStatus) : client;
  const swarmClient = fakePluginClient();
  const workflowClient = fakePluginClient();
  const plugins = (source: typeof swarmClient) => ({
    hosts: () => [{ serverId: "mac", client: source.client }],
    primaryHostId: () => "home",
  });
  let swarm!: ReturnType<typeof createSwarmStore>;
  const reveal = vi.fn();
  dispose = render(() => {
    swarm = createSwarmStore(plugins(swarmClient));
    const store = createWorkflowStore(plugins(workflowClient));
    return (
      <SwarmContext value={swarm}>
        <WorkflowContext value={{ store: () => store, reveal, target: () => null, clear: vi.fn() }}>
          <PrWatchContext value={() => prStore}>
            <Timeline
              client={activeClient}
              threadId={threadId}
              thread={
                {
                  status: threadStatus,
                  ...(initial.turnStartedAt
                    ? { activeTurn: { startedAt: initial.turnStartedAt } }
                    : {}),
                } as RenAgent
              }
              waitingActivity={resolveWaitingActivity(node(), harness(), bg(), peers())}
              waitingActions={{ activity, threadId, peek, openSubagent }}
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
          </PrWatchContext>
        </WorkflowContext>
      </SwarmContext>
    );
  }, host);
  return {
    peek,
    openSubagent,
    setChildren,
    setBg,
    setStopError,
    swarm,
    swarmClient,
    workflowClient,
    reveal,
    stop: activity.stopWork,
  };
}
const rowButton = () => host.querySelector<HTMLButtonElement>("[data-working-status] button");
const menu = () => document.querySelector<HTMLElement>("[data-waiting-menu]");

describe("Timeline waiting row", () => {
  it("peeks single ren subagent, opens single harness subagent, and leaves bare wait non-interactive", async () => {
    const pointerClick = (el: HTMLElement) =>
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    const p = mount({ children: [child("c1", "new thread qa")] });
    const b1 = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    pointerClick(b1);
    expect([p.peek.mock.calls, menu()]).toEqual([[["c1"]], null]);
    b1.click();
    expect(p.peek).toHaveBeenLastCalledWith("c1", true);
    dispose!();

    const h = mount({
      harness: [
        {
          id: "s1",
          provider: "claude",
          model: null,
          title: "Audit",
          subtitle: null,
          status: "running",
          cwd: null,
          createdAt: "",
        },
      ],
    });
    const b2 = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    pointerClick(b2);
    expect(h.openSubagent).toHaveBeenCalledWith("s1", b2);
    b2.click();
    expect(h.openSubagent).toHaveBeenLastCalledWith("s1", b2, true);
    dispose!();

    mount({});
    await vi.waitFor(() =>
      expect(host.querySelector("[data-working-status]")?.textContent).toContain("Waiting…"),
    );
    expect(rowButton()).toBeNull();
  });

  const monitor = (kind: string) => ({
    ...task("daemon:" + kind + ":r", "Cache"),
    kind: "monitor",
  });
  const swarmSnapshot = (activity = "working") => ({
    runs: [
      {
        id: "r",
        originAgentId: "p",
        name: "Cache",
        status: "active",
        startedAt: monitor("swarm").startedAt,
        peers: [{ agentId: "one", status: "active", activity }],
      },
    ],
  });

  it("upgrades the loading menu and returns to its trigger for both ways of opening a swarm", async () => {
    const { swarm, swarmClient } = mount({ threadId: "mac:p", bg: [monitor("swarm")] });
    const pill = await vi.waitFor(() => must(rowButton() ?? undefined, "waiting trigger"));
    pill.click();
    await vi.waitFor(() => expect(menu()?.querySelector("[data-arm]")).toBeTruthy());
    expect(swarm.target()).toBeNull();
    swarmClient.push(swarmSnapshot());
    flush();
    const jump = must(
      menu()?.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]') ?? undefined,
      "board",
    );
    jump.click();
    await vi.waitFor(() => expect(menu()).toBeNull());
    expect(swarm.target()).toMatchObject({
      hostId: "mac",
      runId: "r",
      byKeyboard: true,
      trigger: pill,
    });
    swarm.close();
    flush();
    expect(pill.getAttribute("aria-haspopup")).toBe("dialog");
    expect(pill.hasAttribute("aria-expanded")).toBe(false);
    pill.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flush();
    expect(swarm.target()).toMatchObject({
      hostId: "mac",
      runId: "r",
      byKeyboard: false,
      trigger: pill,
    });
    expect(menu()).toBeNull();
  });

  it("reveals only a loaded workflow and preserves menu intent across hydration", async () => {
    const { workflowClient, reveal } = mount({ threadId: "mac:p", bg: [monitor("workflow")] });
    const pill = await vi.waitFor(() => must(rowButton() ?? undefined, "waiting trigger"));
    pill.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    workflowClient.push({
      runs: [
        {
          id: "r",
          originAgentId: "p",
          name: "Cache",
          status: "running",
          calls: [],
          phases: [],
          startedAt: monitor("workflow").startedAt,
        },
      ],
    });
    flush();
    expect(pill.hasAttribute("aria-haspopup")).toBe(false);
    pill.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    await vi.waitFor(() => expect(menu()).not.toBeNull());
    expect(reveal).not.toHaveBeenCalled();
    pill.click();
    await vi.waitFor(() => expect(menu()).toBeNull());
    pill.click();
    expect(reveal).toHaveBeenCalledExactlyOnceWith("mac:p", "r");
    expect(menu()).toBeNull();
  });

  it("updates swarm peers without losing focus and keeps offline Stop separate from navigation", async () => {
    const item = monitor("swarm");
    const { swarmClient, swarm, stop } = mount({
      threadId: "mac:p",
      bg: [item, task("shell", "Test")],
    });
    const pill = await vi.waitFor(() => must(rowButton() ?? undefined, "waiting trigger"));
    swarmClient.push(swarmSnapshot());
    flush();
    pill.click();
    const jump = await vi.waitFor(() =>
      must(
        menu()?.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]') ?? undefined,
        "swarm jump",
      ),
    );
    jump.focus();
    const detail = jump.getAttribute("aria-description");
    swarmClient.push(swarmSnapshot("needs_input"));
    flush();
    expect(document.activeElement).toBe(jump);
    expect(jump.getAttribute("aria-description")).not.toBe(detail);
    jump.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    const button = must(
      menu()?.querySelector<HTMLButtonElement>("[data-arm]") ?? undefined,
      "swarm stop",
    );
    expect(document.activeElement).toBe(button);
    button.click();
    flush();
    expect(stop).not.toHaveBeenCalled();
    button.click();
    flush();
    expect(stop).toHaveBeenCalledExactlyOnceWith("mac:p", item);
    swarmClient.close();
    flush();
    expect(button.getAttribute("aria-disabled")).toBe("true");
    button.click();
    button.click();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(swarm.target()).toBeNull();
  });

  it("keeps open WaitingMenu rows and role stable across live updates and supports dialog role when opened with read-only tasks", async () => {
    const qa = child("c1", "qa");
    const docs = child("c22", "docs");
    const t = mount({ children: [qa, docs], bg: [task("b1", "evals")] });
    const btn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    btn.click();
    await vi.waitFor(() => expect(menu()?.getAttribute("role")).toBe("menu"));
    const qaRow = [...menu()!.querySelectorAll<HTMLElement>("button")].find(
      (el) => el.dataset.threadId === "c1",
    )!;
    t.setChildren([qa]);
    await Promise.resolve();
    const rowsAfter = [...menu()!.querySelectorAll<HTMLElement>("[data-thread-id]")];
    expect(rowsAfter.map((el) => el.dataset.threadId)).toEqual(["c1", "c22"]);
    expect(rowsAfter[0]).toBe(qaRow);
    expect(must(rowsAfter[1], "settled docs row").dataset.settled).toBe("true");

    t.setStopError("Couldn't stop task.");
    await Promise.resolve();
    expect(menu()?.getAttribute("role")).toBe("menu");
    menu()!.querySelector<HTMLButtonElement>("[role='alert'] button")!.click();
    await Promise.resolve();
    expect(menu()?.getAttribute("role")).toBe("menu");

    t.setChildren([]);
    t.setBg([]);
    await Promise.resolve();
    expect(menu()).not.toBeNull();
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    await vi.waitFor(() => expect(menu()).toBeNull());
    dispose!();

    mount({ bg: [task("b1", "watch", false), task("b2", "logs", false)] });
    const roBtn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    roBtn.click();
    await vi.waitFor(() => expect(menu()?.getAttribute("role")).toBe("dialog"));
    expect(menu()?.querySelectorAll("[role='menuitem']")).toHaveLength(0);
  });

  it("peeks the one thread it waits on and lists several beside subagents", async () => {
    const one = mount({ peers: [child("peer", "Release captain")] });
    const button = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    expect(button.textContent).toContain("Waiting on Release captain…");
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect([one.peek.mock.calls, menu()]).toEqual([[["peer"]], null]);
    dispose!();

    mount({
      children: [child("c1", "qa")],
      peers: [child("c1", "qa"), child("peer", "Release captain")],
    });
    const many = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    many.click();
    await vi.waitFor(() =>
      expect(
        [...(menu()?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? [])].map(
          (el) => el.dataset.threadId,
        ),
      ).toEqual(["c1", "peer"]),
    );
  });

  it("names a watched PR in a still tail and lists its card in the waiting dialog", async () => {
    const pr: PrWatchRow = {
      key: "acme/app#482",
      watchId: "pw_a",
      pr: "https://github.com/acme/app/pull/482",
      url: "https://github.com/acme/app/pull/482",
      repo: "acme/app",
      number: 482,
      title: "Fix waiting rows",
      glyph: "open",
      word: "In review",
      danger: false,
      rank: 6,
      summary: [],
    };
    const watch: RenAgentBackgroundWorkItem = {
      id: prWatchWorkItemId(pr),
      kind: "monitor",
      description: "Watch PR",
      startedAt: "2026-12-19T09:00:00.000Z",
      canStop: true,
    };
    mount({ bg: [watch], prRows: [pr] });
    const btn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    expect(btn.textContent).toContain("Watching #482…");
    btn.click();
    await vi.waitFor(() => expect(menu()?.getAttribute("role")).toBe("dialog"));
    await vi.waitFor(() =>
      expect(menu()!.querySelector<HTMLAnchorElement>("[data-pr-watch-row] a")?.href).toBe(pr.url),
    );
    expect(menu()!.textContent).not.toContain("Watch PR");
  });

  it("shows formatted model on waiting harness subagent rows and falls back to working when null", async () => {
    mount({
      harness: [
        {
          id: "s1",
          provider: "claude",
          model: "claude-haiku-4-5",
          title: "Audit lanes",
          subtitle: "Explore, High",
          status: "running",
          cwd: null,
          createdAt: "2026-12-19T09:00:00.000Z",
        },
        {
          id: "s2",
          provider: "claude",
          model: null,
          title: "Fallback scan",
          subtitle: null,
          status: "running",
          cwd: null,
          createdAt: "2026-12-19T09:00:01.000Z",
        },
      ],
    });
    const btn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    btn.click();
    await vi.waitFor(() => expect(menu()?.querySelectorAll("[data-subagent-row]")).toHaveLength(2));
    const subagentRows = [...menu()!.querySelectorAll<HTMLElement>("[data-subagent-row]")];
    const withModel = must(subagentRows[0], "withModel");
    const withoutModel = must(subagentRows[1], "withoutModel");
    expect(withModel.textContent).toContain("claude-haiku-4-5");
    expect(withModel.textContent).not.toContain("working");
    expect(withModel.dataset.tooltip).toBe("Explore, High");
    expect(withModel.dataset.tooltipDetail).toBeUndefined();
    const withTitle = withModel.querySelector<HTMLElement>('[data-tooltip="Audit lanes"]')!;
    expect(withTitle.dataset.tooltipDetail).toBe("Explore, High");
    expect(withTitle.dataset.tooltipOverflow).toBe("true");
    const withModelLabel = withModel.querySelector<HTMLElement>(
      '[data-tooltip="claude-haiku-4-5"]',
    )!;
    expect(withModelLabel.dataset.tooltipOverflow).toBe("true");
    expect(withoutModel.textContent).toContain("working");
    expect(withoutModel.dataset.tooltip).toBeUndefined();
    const withoutTitle = withoutModel.querySelector<HTMLElement>('[data-tooltip="Fallback scan"]')!;
    expect(withoutTitle.dataset.tooltipOverflow).toBe("true");
  });

  it("closes the waiting menu when its trigger is pressed again", async () => {
    mount({ children: [child("c1", "qa"), child("c22", "docs")] });
    const btn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    btn.click();
    await vi.waitFor(() => expect(btn.getAttribute("aria-expanded")).toBe("true"));
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    await vi.waitFor(() => expect(btn.getAttribute("aria-expanded")).toBe("false"));
  });

  it("keeps an earlier running step truthful across interim prose and lists both subagent and running command with individual ages in WaitingMenu", async () => {
    vi.useFakeTimers({
      now: Date.parse("2026-12-19T10:02:16.000Z"),
      toFake: ["Date", "setInterval", "clearInterval"],
    });
    try {
      const sub = child("c1", "v0224 review");
      sub.thread.activeTurn = { startedAt: "2026-12-19T10:00:28.000Z" } as RenAgent["activeTurn"];
      mount({
        threadStatus: "running",
        children: [sub],
        entries: [
          {
            seqStart: 1,
            seqEnd: 1,
            timestamp: "2026-12-19T06:00:00.000Z",
            item: { type: "user_message", text: "Sync daemon", messageId: "u1" },
          },
          {
            seqStart: 2,
            seqEnd: 2,
            timestamp: "2026-12-19T10:00:01.000Z",
            item: {
              type: "tool_call",
              callId: "r1",
              name: "Read",
              status: "completed",
              detail: { type: "read", filePath: "/w/src/App.tsx" },
            },
          },
          {
            seqStart: 3,
            seqEnd: 3,
            timestamp: "2026-12-19T10:00:02.000Z",
            item: {
              type: "tool_call",
              callId: "cmd1",
              name: "Bash",
              status: "running",
              detail: {
                type: "shell",
                command: "cd /w && timeout -k 5s 1500 pnpm run test:daemon --all",
              },
            },
          },
          {
            seqStart: 4,
            seqEnd: 4,
            timestamp: "2026-12-19T10:00:05.000Z",
            item: {
              type: "assistant_message",
              text: "Running both in parallel now.",
              messageId: "a1",
            },
          },
        ],
      });
      const btn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
      expect(btn.textContent).toContain("Waiting on v0224 review and 1 command…");
      expect(btn.textContent).not.toContain("Running pnpm");
      expect(btn.querySelector("[class*='timer']")).toBeNull();
      const earlierGroup = host.querySelector<HTMLElement>("[data-steps-group]")!;
      expect(earlierGroup.textContent).toContain("Read App.tsx");
      expect(earlierGroup.textContent).toContain(", 1 running");

      btn.click();
      await vi.waitFor(() =>
        expect(menu()?.querySelectorAll("[data-waiting-command]")).toHaveLength(1),
      );
      const subRow = menu()!.querySelector<HTMLElement>("[data-thread-id='c1']")!;
      expect(subRow.textContent).toContain("v0224 review");
      expect(subRow.querySelector("[data-waiting-age]")?.textContent).toBe("1m 48s");
      const cmdRow = menu()!.querySelector<HTMLElement>("[data-waiting-command]")!;
      expect(cmdRow.textContent).toContain("pnpm run test:daemon --all");
      expect(cmdRow.textContent).toContain("2m 14s");
      expect(cmdRow.querySelector("[class*='commandLabel']")?.getAttribute("translate")).toBe("no");
    } finally {
      vi.useRealTimers();
    }
  });

  it("propagates data-host-id onto the portaled WaitingMenu for both local and remote threads", async () => {
    mount({ children: [child("c1", "qa"), child("c2", "docs")] });
    const localBtn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    localBtn.click();
    await vi.waitFor(() => expect(menu()).not.toBeNull());
    expect(menu()!.getAttribute("data-host-id")).toBe("");
    dispose!();

    mount({ threadId: "srv_gpu:p", children: [child("c1", "qa"), child("c2", "docs")] });
    const remoteBtn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    remoteBtn.click();
    await vi.waitFor(() => expect(menu()).not.toBeNull());
    expect(menu()!.getAttribute("data-host-id")).toBe("srv_gpu");
  });

  it("keeps WaitingMenu roving tabIndex intact across mid-open stopError and passes anchor returnFocusEl on ThreadRow peek", async () => {
    const mounted = mount({
      children: [child("c1", "qa"), child("c2", "docs")],
      bg: [task("bg1", "build", true)],
    });

    const btn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    btn.click();
    await vi.waitFor(() => expect(menu()).not.toBeNull());
    expect(menu()!.getAttribute("role")).toBe("menu");
    await Promise.resolve();
    const items = () => [...menu()!.querySelectorAll<HTMLButtonElement>("button[data-thread-id]")];
    expect(items().map((el) => el.tabIndex)).toEqual([0, -1]);

    mounted.setStopError("Couldn't stop");
    await Promise.resolve();
    expect(menu()!.getAttribute("role")).toBe("menu");
    expect(items().map((el) => el.tabIndex)).toEqual([0, -1]);

    mounted.setStopError(null);
    await Promise.resolve();
    expect(menu()!.getAttribute("role")).toBe("menu");
    expect(items().map((el) => el.tabIndex)).toEqual([0, -1]);

    must(items()[0], "first item").dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }),
    );
    expect(mounted.peek).toHaveBeenCalledWith("c1", true, btn);
  });

  it("uses role=dialog for WaitingMenu when a non-stoppable task or running command is shown", async () => {
    mount({
      children: [child("c1", "qa")],
      bg: [task("bg-fixed", "monitor", false)],
    });
    const btn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    expect(btn.getAttribute("aria-haspopup")).toBe("dialog");
    btn.click();
    await vi.waitFor(() => expect(menu()).not.toBeNull());
    expect(menu()!.getAttribute("role")).toBe("dialog");
  });

  it("keeps TurnStatusRow and open WaitingMenu mounted when an idle parent drops to zero waiting work until dismissed", async () => {
    const [children, setChildren] = createSignal<SidebarNode[]>([
      child("c1", "worker one"),
      child("c2", "worker two"),
    ]);
    const [bg, setBg] = createSignal<RenAgentBackgroundWorkItem[]>([task("b1", "build")]);
    const peers = () =>
      children().map((n) => ({ threadId: n.thread.id, name: n.thread.title ?? "", node: n }));
    const activity: ThreadActivityStore = {
      subagents: children,
      waitingPeers: peers,
      subscriptions: () => ({ peers: [], quietSubagentIds: new Set() }),
      harnessSubagents: () => [],
      runningHarnessSubagents: () => [],
      bgItems: bg,
      bgKnown: () => true,
      stoppingIds: () => ({}),
      stopWork: vi.fn(async () => {}),
      stopError: () => null,
      clearStopError: () => {},
    };
    const parentNode = (): SidebarNode => {
      const active = children().length > 0 || bg().length > 0;
      return {
        ...child("p", "parent"),
        parentId: null,
        ownStatus: active ? "waiting" : "idle",
        effectiveStatus: active ? "waiting" : "idle",
        children: children(),
      };
    };

    dispose = render(
      () => (
        <Timeline
          client={client}
          threadId="p"
          thread={{ status: "idle" } as RenAgent}
          waitingActivity={resolveWaitingActivity(parentNode(), [], bg(), peers())}
          waitingActions={{ activity, threadId: "p", peek: vi.fn(), openSubagent: vi.fn() }}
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

    const btn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    btn.click();
    await vi.waitFor(() => expect(menu()).not.toBeNull());

    setChildren([]);
    setBg([]);
    await Promise.resolve();
    expect(menu()).not.toBeNull();
    expect(menu()!.querySelectorAll('[data-thread-id][data-settled="true"]')).toHaveLength(2);

    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    await vi.waitFor(() => expect(menu()).toBeNull());
    await vi.waitFor(() => expect(rowButton()).toBeNull());
  });
});

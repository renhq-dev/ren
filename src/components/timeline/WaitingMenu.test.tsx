import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import { t } from "../../lib/i18n/runtime";
import { asHostKey } from "../../lib/daemon/hostRef";
import * as tooltip from "../../lib/interaction/tooltip";
import { TooltipHost } from "../shell/TooltipHost";
import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import type { Thread, ThreadBackgroundWorkItem } from "../../lib/daemon/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import {
  resolveWaitingActivity,
  type RunningTurnCommand,
  type WaitingTargets,
} from "../../lib/threads/activeWork";
import type { HarnessSubagentInfo } from "../../lib/daemon/daemon";
import type { WorkflowRun } from "@ren/protocol/ren/workflows";
import { createWorkflowStore } from "../../lib/workflows/workflowStore";
import { fakePluginClient } from "../../test/fakePluginClient";
import { prWatchWorkItemId, type PrWatchRow } from "../../lib/prWatch/prWatchDetails";
import type { PrWatchStore } from "../../lib/prWatch/prWatchStore";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import { stubMatchMedia } from "../../test/domStubs";
import { TurnStatusRow } from "./StatusRow";
import WaitingMenu from "./WaitingMenu";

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const makeChild = (
  id: string,
  title: string,
  status: SidebarNode["effectiveStatus"] = "working",
): SidebarNode => ({
  thread: {
    id,
    title,
    provider: "codex",
    model: "gpt-6.3-astra",
    createdAt: "2026-12-19T09:00:00.000Z",
    activeTurn: status === "working" ? { startedAt: "2026-12-19T09:00:00.000Z" } : undefined,
  } as Thread,
  location: null,
  parentId: asHostKey("p"),
  contextLabel: null,
  ownStatus: status,
  effectiveStatus: status,
  latestActivityAt: "2026-12-19T09:00:00.000Z",
  children: [],
});

const makeTask = (id: string, description: string, canStop = true): ThreadBackgroundWorkItem => ({
  id,
  kind: "shell",
  description,
  startedAt: "2026-12-19T09:00:00.000Z",
  canStop,
});

const makePr = (number: number, title: string, rank: number, word = "In review"): PrWatchRow => ({
  key: `acme/app#${number}`,
  watchId: `pw_${number}`,
  pr: `https://github.com/acme/app/pull/${number}`,
  url: `https://github.com/acme/app/pull/${number}`,
  repo: "acme/app",
  number,
  title,
  glyph: "open",
  word,
  danger: false,
  rank,
  summary: [],
});

describe("WaitingMenu stability", () => {
  it("freezes row order, holds finished rows in place without shifting targets, and locks popupRole while open", async () => {
    const anchor = document.createElement("button");
    host.append(anchor);
    const [open, setOpen] = createSignal(true);
    const [subagents, setSubagents] = createSignal<SidebarNode[]>([
      makeChild("c1", "First worker"),
      makeChild("srv_gpu:c2", "Second worker"),
    ]);
    const initialHarness: HarnessSubagentInfo = {
      id: "h1",
      harnessId: "claude",
      model: null,
      title: "Code scan",
      subtitle: null,
      status: "running",
      cwd: null,
      createdAt: "2026-12-19T09:00:00.000Z",
    };
    const [harness, setHarness] = createSignal<HarnessSubagentInfo[]>([initialHarness]);
    const pr1 = makePr(101, "Alpha PR", 5, "In review");
    const pr2 = makePr(102, "Beta PR", 6, "Checks running");
    const [prRows, setPrRows] = createSignal<PrWatchRow[]>([pr1, pr2]);
    const [bgItems, setBgItems] = createSignal<ThreadBackgroundWorkItem[]>([
      makeTask("bg1", "Build bundle"),
      {
        id: prWatchWorkItemId(pr1),
        kind: "monitor",
        description: "Watch #101",
        startedAt: "2026-12-19T09:00:00.000Z",
        canStop: true,
      },
      {
        id: prWatchWorkItemId(pr2),
        kind: "monitor",
        description: "Watch #102",
        startedAt: "2026-12-19T09:00:00.000Z",
        canStop: true,
      },
    ]);
    const initialCommands: RunningTurnCommand[] = [
      {
        key: "cmd1",
        command: "pnpm test",
        rawCommand: "cd /repo && timeout 30 pnpm test",
        startedAtMs: 1_000,
      },
      { key: "cmd2", command: "a".repeat(121), rawCommand: "do not show", startedAtMs: 1_000 },
    ];
    const [targets, setTargets] = createSignal<WaitingTargets>({
      threadIds: ["c1", "srv_gpu:c2"],
      harnessSubagentIds: ["h1"],
      bgItemIds: ["bg1", prWatchWorkItemId(pr1), prWatchWorkItemId(pr2)],
      commands: initialCommands,
    });
    const [stopError, setStopError] = createSignal<string | null>(null);
    const peek = vi.fn();
    const openSubagent = vi.fn();
    const stopWork = vi.fn(async () => {});
    const stopPr = vi.fn(async () => {});

    const activity: ThreadActivityStore = {
      subagents,
      waitingPeers: () => [],
      subscriptions: () => ({ peers: [], quietSubagentIds: new Set() }),
      harnessSubagents: harness,
      runningHarnessSubagents: harness,
      bgItems,
      bgKnown: () => true,
      stoppingIds: () => ({}),
      stopWork,
      stopError,
      clearStopError: () => setStopError(null),
    };
    const [offline, setOffline] = createSignal(false);
    const prStore = {
      available: () => true,
      watchedPrs: (threadId: string) => (threadId === "p" ? prRows() : []),
      stop: stopPr,
    } as unknown as PrWatchStore;

    dispose = render(
      () => (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            hostLabel: (id) => (id === "srv_gpu" ? "GPU Box" : null),
            hostConnected: () => !offline(),
          }}
        >
          <PluginFeaturesContext value={{ ...defaultPluginFeatures, prWatch: () => prStore }}>
            <WaitingMenu
              open={open()}
              anchor={() => anchor}
              targets={targets()}
              activity={activity}
              threadId="p"
              onPeek={peek}
              onOpenSubagent={openSubagent}
              onClose={() => setOpen(false)}
            />
          </PluginFeaturesContext>
        </HostRuntimeContext>
      ),
      host,
    );

    const menu = () => document.querySelector<HTMLElement>("[data-waiting-menu]")!;
    await vi.waitFor(() => expect(menu().querySelectorAll("[data-pr-watch-row]")).toHaveLength(2));
    expect(
      [...menu().querySelectorAll<HTMLElement>("[data-thread-id]")].map(
        (el) => el.dataset.threadId,
      ),
    ).toEqual(["c1", "srv_gpu:c2"]);
    expect(
      [...menu().querySelectorAll<HTMLElement>("[data-pr-watch-row]")].map(
        (el) => el.dataset.prWatchRow,
      ),
    ).toEqual(["acme/app#101", "acme/app#102"]);

    expect([...menu().querySelectorAll("[data-host-tag]")].map((tag) => tag.textContent)).toEqual([
      "GPU Box",
    ]);
    const commands = menu().querySelectorAll("[data-waiting-command]");
    expect(commands[0]!.querySelector<HTMLElement>("[data-tooltip]")?.dataset.tooltip).toBe(
      initialCommands[0]!.command,
    );
    expect(commands[1]!.querySelector("[data-tooltip]")).toBeNull();
    setOffline(true);
    flushSync();
    const blocked = [...menu().querySelectorAll<HTMLButtonElement>("[data-arm]")];
    expect(blocked).toHaveLength(3);
    for (const button of blocked) {
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.dataset.tooltip).toBe(t("errors.common.notConnected"));
      button.click();
      button.click();
    }
    expect(stopPr).not.toHaveBeenCalled();
    expect(stopWork).not.toHaveBeenCalled();
    setOffline(false);
    flushSync();
    const updatedPr2 = makePr(102, "Beta PR", 0, "Checks failed");
    setSubagents([
      makeChild("c0", "New prepended worker"),
      makeChild("c1", "First worker", "idle"),
      makeChild("srv_gpu:c2", "Second worker"),
    ]);
    setHarness([{ ...initialHarness, status: "completed" }]);
    setPrRows([updatedPr2]);
    setBgItems([
      {
        id: prWatchWorkItemId(updatedPr2),
        kind: "monitor",
        description: "Watch #102",
        startedAt: "2026-12-19T09:00:00.000Z",
        canStop: true,
      },
    ]);
    setTargets({
      threadIds: ["c0", "srv_gpu:c2"],
      harnessSubagentIds: [],
      bgItemIds: [prWatchWorkItemId(updatedPr2)],
      commands: [],
    });
    setStopError("Couldn't stop task.");
    flushSync();

    const threadRows = [...menu().querySelectorAll<HTMLElement>("[data-thread-id]")];
    expect(threadRows.map((el) => el.dataset.threadId)).toEqual(["c1", "srv_gpu:c2"]);
    expect(must(threadRows[0], "slot 1").dataset.settled).toBe("true");
    expect(must(threadRows[0], "slot 1").textContent).toContain("finished");
    expect(must(threadRows[1], "slot 2").dataset.settled).toBeUndefined();

    const prRowEls = [...menu().querySelectorAll<HTMLElement>("[data-pr-watch-row]")];
    expect(prRowEls.map((el) => el.dataset.prWatchRow)).toEqual(["acme/app#101", "acme/app#102"]);
    expect(must(prRowEls[0], "pr slot 1").textContent).toContain("Completed");
    expect(
      must(prRowEls[0], "pr slot 1").querySelector<HTMLButtonElement>("button[data-arm]")?.disabled,
    ).toBe(true);
    expect(must(prRowEls[1], "pr slot 2").textContent).toContain("Checks failed");

    expect(menu().querySelector('button[data-arm*="bg1"]')).toBeNull();
    expect(menu().textContent).toContain("Build bundle");
    expect(stopWork).not.toHaveBeenCalled();

    const settledCmd = menu().querySelector<HTMLElement>("[data-waiting-command]")!;
    expect(settledCmd.dataset.settled).toBe("true");
    expect(settledCmd.textContent).toContain("finished");

    const stopAlert = menu().querySelector<HTMLElement>('[role="alert"]')!;
    expect(
      settledCmd.compareDocumentPosition(stopAlert) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    must(threadRows[1], "slot 2").dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }),
    );
    flushSync();
    expect(peek).toHaveBeenCalledExactlyOnceWith("srv_gpu:c2", anchor);
  });

  it("keeps popupRole locked to menu on mid-open stopError, keeps TurnStatusRow open when items drop to 0, and honors menu press when items drop 2->1", async () => {
    const [children, setChildren] = createSignal<SidebarNode[]>([
      makeChild("c1", "Alpha"),
      makeChild("c2", "Beta"),
    ]);
    const [bg, setBg] = createSignal<ThreadBackgroundWorkItem[]>([makeTask("b1", "build")]);
    const [stopError, setStopError] = createSignal<string | null>(null);
    const peek = vi.fn();
    const openSubagent = vi.fn();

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
      stopError,
      clearStopError: () => setStopError(null),
    };
    const parentNode = (): SidebarNode => ({
      ...makeChild("p", "parent", "waiting"),
      parentId: null,
      children: children(),
    });

    dispose = render(
      () => (
        <TurnStatusRow
          label="Waiting…"
          resetKey="p"
          waiting={resolveWaitingActivity(parentNode(), [], bg(), peers())}
          waitingActions={{ activity, threadId: "p", peek, openSubagent }}
        />
      ),
      host,
    );

    const pill = () => host.querySelector<HTMLButtonElement>("button")!;
    const menu = () => document.querySelector<HTMLElement>("[data-waiting-menu]");

    pill().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    setBg([]);
    setChildren([makeChild("c2", "Beta")]);
    pill().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));

    await vi.waitFor(() => expect(menu()).not.toBeNull());
    expect(peek).not.toHaveBeenCalled();
    expect(menu()!.getAttribute("role")).toBe("menu");
    expect(pill().dataset.tooltip).toBeUndefined();

    setStopError("Couldn't stop task.");
    await Promise.resolve();
    expect(menu()!.getAttribute("role")).toBe("menu");

    setChildren([]);
    await Promise.resolve();
    expect(menu()).not.toBeNull();
    expect(menu()!.querySelector<HTMLElement>('[data-thread-id="c2"]')?.dataset.settled).toBe(
      "true",
    );

    pill().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    pill().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    await vi.waitFor(() => expect(menu()).toBeNull());
    const name = "Beta ".repeat(100).trim();
    setChildren([makeChild("c2", name)]);
    flushSync();
    expect(pill().getAttribute("aria-label")).toContain(name);
    expect(pill().dataset.tooltip).toBe(t("timeline.card.peek"));
    expect(pill().dataset.tooltipDetail).toBeUndefined();
  });

  it("honors Space keydown menu intent when items drop 2->1 before keyup", async () => {
    const [children, setChildren] = createSignal<SidebarNode[]>([
      makeChild("c1", "Alpha"),
      makeChild("c2", "Beta"),
    ]);
    const peek = vi.fn();
    const peers = () =>
      children().map((n) => ({ threadId: n.thread.id, name: n.thread.title ?? "", node: n }));
    const activity: ThreadActivityStore = {
      subagents: children,
      waitingPeers: peers,
      subscriptions: () => ({ peers: [], quietSubagentIds: new Set() }),
      harnessSubagents: () => [],
      runningHarnessSubagents: () => [],
      bgItems: () => [],
      bgKnown: () => true,
      stoppingIds: () => ({}),
      stopWork: vi.fn(async () => {}),
      stopError: () => null,
      clearStopError: () => {},
    };
    const parentNode = (): SidebarNode => ({
      ...makeChild("p", "parent", "waiting"),
      parentId: null,
      children: children(),
    });

    dispose = render(
      () => (
        <TurnStatusRow
          label="Waiting…"
          resetKey="p"
          todos={[{ text: "Finish", completed: false }]}
          waiting={resolveWaitingActivity(parentNode(), [], [], peers())}
          waitingActions={{ activity, threadId: "p", peek, openSubagent: vi.fn() }}
        />
      ),
      host,
    );

    const pill = () => host.querySelector<HTMLButtonElement>("button")!;
    const menu = () => document.querySelector<HTMLElement>("[data-waiting-menu]");

    const checklist = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    expect(pill().contains(checklist)).toBe(false);
    checklist.click();
    flushSync();
    expect(checklist.getAttribute("aria-expanded")).toBe("true");
    expect(menu()).toBeNull();
    checklist.click();
    pill().focus();
    pill().dispatchEvent(
      new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }),
    );
    setChildren([makeChild("c2", "Beta")]);
    pill().dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true, cancelable: true }));
    pill().click();

    await vi.waitFor(() => expect(menu()).not.toBeNull());
    expect(peek).not.toHaveBeenCalled();
    expect(checklist.isConnected).toBe(true);
    expect(checklist.getAttribute("aria-expanded")).toBe("false");
  });

  async function openTasks(tasks: ThreadBackgroundWorkItem[]) {
    const [open, setOpen] = createSignal(true);
    const [bgItems, setBgItems] = createSignal(tasks);
    const [offline, setOffline] = createSignal(false);
    const [targets, setTargets] = createSignal<WaitingTargets>({
      threadIds: [],
      harnessSubagentIds: [],
      bgItemIds: tasks.map((task) => task.id),
      commands: [],
    });
    const activity: ThreadActivityStore = {
      subagents: () => [],
      waitingPeers: () => [],
      subscriptions: () => ({ peers: [], quietSubagentIds: new Set() }),
      harnessSubagents: () => [],
      runningHarnessSubagents: () => [],
      bgItems,
      bgKnown: () => true,
      stoppingIds: () => ({}),
      stopWork: vi.fn<ThreadActivityStore["stopWork"]>(async (_thread, _item, stopRun) => {
        await stopRun?.();
      }),
      stopError: () => null,
      clearStopError: () => {},
    };
    const anchor = document.createElement("button");
    host.append(anchor);

    const local = fakePluginClient();
    const peer = fakePluginClient();
    const setRuns = (runs: WorkflowRun[]) => local.push({ runs });
    const setRemoteRuns = (runs: WorkflowRun[]) => peer.push({ runs });
    const reveal = vi.fn();
    dispose = render(() => {
      const store = createWorkflowStore({
        hosts: () => [
          { serverId: "home", client: local.client },
          { serverId: "peer", client: peer.client },
        ],
        primaryHostId: () => "home",
      });
      return (
        <HostRuntimeContext value={{ ...defaultHostRuntime, hostConnected: () => !offline() }}>
          <PluginFeaturesContext
            value={{
              ...defaultPluginFeatures,
              workflows: { store: () => store, reveal, target: () => null, clear: vi.fn() },
            }}
          >
            <TooltipHost />
            <WaitingMenu
              open={open()}
              byKeyboard
              anchor={() => anchor}
              onClose={() => setOpen(false)}
              threadId="p"
              targets={targets()}
              activity={activity}
              onPeek={vi.fn()}
              onOpenSubagent={vi.fn()}
            />
          </PluginFeaturesContext>
        </HostRuntimeContext>
      );
    }, host);

    const menu = () => document.querySelector<HTMLElement>("[data-waiting-menu]");
    await vi.waitFor(() => expect(menu()).not.toBeNull());
    return {
      menu,
      setOffline,
      setBgItems,
      setTargets,
      setRuns,
      setRemoteRuns,
      peer,
      reveal,
      stop: activity.stopWork,
    };
  }

  const workflowTask = { ...makeTask("daemon:workflow:a", "build"), kind: "monitor" };
  const run: WorkflowRun = {
    id: "a",
    originAgentId: "p",
    name: "build",
    title: "Fix the cache",
    description: "",
    startedAt: workflowTask.startedAt,
    status: "running",
    phases: [],
    calls: [],
    totalCalls: 0,
    completedCalls: 0,
    cachedCallCount: 0,
  };

  it("targets the execution host for a remote workflow monitor and blocks Stop on disconnect", async () => {
    const { menu, setRemoteRuns, peer } = await openTasks([workflowTask]);
    setRemoteRuns([{ ...run, originServerId: "home" }]);
    flushSync();
    const stop = must(menu()?.querySelector<HTMLButtonElement>("[data-arm]") ?? undefined);
    expect(stop.closest("[data-host-id]")?.getAttribute("data-host-id")).toBe("peer");
    stop.click();
    flushSync();
    stop.click();
    flushSync();
    expect(peer.invoke).toHaveBeenCalledWith("ren-workflows", "stop", { runId: "a" });
    peer.close();
    flushSync();
    expect(stop.getAttribute("aria-disabled")).toBe("true");
    expect(menu()?.textContent).toContain(t("timeline.workflow.offline"));
  });

  it("reports primary disconnection as not connected on waiting workflow rows", async () => {
    const { menu, setRuns, setOffline } = await openTasks([workflowTask]);
    setRuns([run]);
    setOffline(true);
    flushSync();
    const stop = must(menu()?.querySelector<HTMLButtonElement>("[data-arm]") ?? undefined);
    expect(stop.getAttribute("aria-disabled")).toBe("true");
    expect(stop.dataset.tooltip).toBe(t("errors.common.notConnected"));
    expect(menu()?.textContent).toContain(t("errors.common.notConnected"));
  });

  it("keeps blocked workflow Stop reachable by arrow key without confirming", async () => {
    const { menu, setRuns, setOffline, stop } = await openTasks([workflowTask]);
    setRuns([run]);
    setOffline(true);
    flushSync();
    const jump = menu()!.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    const button = menu()!.querySelector<HTMLButtonElement>("[data-arm]")!;
    jump.focus();
    jump.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    button.click();
    button.click();
    expect(stop).not.toHaveBeenCalled();
  });

  it("shows a clipped second workflow on its first hover without moving keyboard focus", async () => {
    vi.useFakeTimers();
    stubMatchMedia((query) => query === "(any-hover: hover)");
    const { menu, setRuns } = await openTasks([
      workflowTask,
      { ...workflowTask, id: "daemon:workflow:b" },
    ]);
    const second = { ...run, id: "b", title: "Refresh the list" };
    setRuns([run, second]);
    flushSync();
    const [first, next] = menu()!.querySelectorAll<HTMLButtonElement>(
      'button[role="menuitem"]:not([data-arm])',
    );
    first!.focus();
    vi.spyOn(tooltip, "isElementOverflowing").mockImplementation(
      (el) => el.textContent === second.title,
    );
    next!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    await vi.advanceTimersByTimeAsync(tooltip.TOOLTIP_HOVER_DELAY_MS + 50);
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(second.title);
    expect(document.activeElement).toBe(first);
  });

  it("shows a clipped workflow tooltip when keyboard focus recovers after an earlier workflow finishes", async () => {
    vi.useFakeTimers();
    const secondTask = { ...workflowTask, id: "daemon:workflow:b" };
    const { menu, setRuns, setBgItems } = await openTasks([workflowTask, secondTask]);
    const second = { ...run, id: "b", title: "Refresh the list" };
    setRuns([run, second]);
    flushSync();
    const [first, next] = menu()!.querySelectorAll<HTMLButtonElement>(
      'button[role="menuitem"]:not([data-arm])',
    );
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    first!.focus();
    vi.spyOn(tooltip, "isElementOverflowing").mockImplementation(
      (el) => el.textContent === second.title,
    );
    setBgItems([secondTask]);
    flushSync();
    expect(document.activeElement).toBe(next);
    await vi.advanceTimersByTimeAsync(tooltip.TOOLTIP_FOCUS_DELAY_MS + 50);
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(second.title);
  });

  it("closes on the first Escape after focusing a fully visible workflow", async () => {
    vi.useFakeTimers();
    const { menu, setRuns } = await openTasks([workflowTask]);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    setRuns([run]);
    flushSync();
    const jump = menu()!.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    jump.focus();
    await vi.advanceTimersByTimeAsync(tooltip.TOOLTIP_FOCUS_DELAY_MS + 50);
    expect(document.activeElement).toBe(jump);
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    jump.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => expect(menu()).toBeNull());
  });

  it("upgrades workflow monitors in place, keeps focus through progress and separates stop from reveal", async () => {
    const second = { ...workflowTask, id: "daemon:workflow:b" };
    const { menu, setRuns, setBgItems, reveal, stop } = await openTasks([workflowTask, second]);
    const actions = () => [...menu()!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    expect(actions()).toHaveLength(2);
    const worker = {
      id: "c",
      callIndex: 0,
      startedAt: run.startedAt,
      status: "running" as const,
      profileId: "neon",
      provider: "codex",
    };
    const other = {
      ...run,
      id: "b",
      title: "Refresh the list",
      name: "review",
      phase: "Review",
      calls: [{ ...worker, profileId: "astra" }],
    };
    setRuns([other, run]);
    flushSync();
    const [jump, stopButton, next] = actions();
    expect(actions()).toHaveLength(4);
    expect(jump?.getAttribute("aria-label")).toBe(run.title);
    jump!.focus();
    expect(menu()!.textContent).toContain("review (astra)");
    setRuns([other, { ...run, phase: "Review", calls: [worker] }]);
    flushSync();
    expect(document.activeElement).toBe(jump);
    expect(menu()!.textContent).toContain("build › Review (neon)");
    jump!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(stopButton);
    stopButton!.click();
    flushSync();
    expect(stop).not.toHaveBeenCalled();
    stopButton!.click();
    flushSync();
    expect(stop).toHaveBeenCalledExactlyOnceWith("p", workflowTask);
    expect(reveal).not.toHaveBeenCalled();
    setBgItems([second]);
    flushSync();
    expect(menu()!.textContent).toContain(run.title);
    expect(actions()).toHaveLength(2);
    expect(document.activeElement).toBe(next);
    next!.click();
    flushSync();
    expect(reveal).toHaveBeenCalledExactlyOnceWith("p", "b");
    await vi.waitFor(() => expect(menu()).toBeNull());
  });

  it("recovers keyboard focus inside WaitingMenu when a focused stop button finishes, and keeps Tab dismissal working at zero enabled actions", async () => {
    const task1: ThreadBackgroundWorkItem = {
      id: "bg1",
      kind: "terminal",
      description: "Build task 1",
      canStop: true,
      startedAt: new Date(Date.now() - 5000).toISOString(),
    };
    const task2: ThreadBackgroundWorkItem = {
      id: "bg2",
      kind: "terminal",
      description: "Build task 2",
      canStop: true,
      startedAt: new Date(Date.now() - 3000).toISOString(),
    };
    const { menu, setBgItems, setTargets } = await openTasks([task1, task2]);
    const stop1 = menu()!.querySelector<HTMLButtonElement>('button[data-arm*="bg1"]')!;
    const stop2 = menu()!.querySelector<HTMLButtonElement>('button[data-arm*="bg2"]')!;
    stop1.focus();
    expect(document.activeElement).toBe(stop1);

    setBgItems([task2]);
    setTargets({ threadIds: [], harnessSubagentIds: [], bgItemIds: ["bg2"], commands: [] });
    flushSync();
    expect(stop1.isConnected).toBe(false);
    expect(document.activeElement).toBe(stop2);

    setBgItems([]);
    setTargets({ threadIds: [], harnessSubagentIds: [], bgItemIds: [], commands: [] });
    flushSync();
    expect(stop2.isConnected).toBe(false);
    expect(menu()!.querySelector("button")).toBeNull();
    expect(menu()!.contains(document.activeElement)).toBe(true);

    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => expect(menu()).toBeNull());
  });
});

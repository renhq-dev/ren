import { ShellContext, type ShellRuntime } from "../../lib/shell/shellContext";
import { createBootBarrier } from "../../lib/bootBarrier";
import * as scheduleCronLazy from "../../lib/settings/scheduleCronLazy";
import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import type { HarnessSubagentInfo } from "../../lib/daemon/daemon";
import type { Thread, ThreadBackgroundWorkItem } from "../../lib/daemon/domain";
import { t } from "../../lib/i18n/runtime";
import { PEER_RECONNECT_NOTICE_DELAY_MS, SLOW_LOADING_DELAY_MS } from "../../lib/pending";
import { emptyInstructions, type AppliedOpen } from "@ren/protocol/ren/instructions";
import { flush, createRoot, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import {
  asHostId,
  asHostKey,
  type HostId,
  type HostInfo,
  type HostKey,
} from "../../lib/daemon/hostRef";
import { readTooltipContent } from "../../lib/interaction/tooltip";
import type { ChangesLine, DraftTarget, RightSidebarView } from "../../lib/git/locationGitStore";
import type { PrWatchRow } from "../../lib/prWatch/prWatchDetails";
import type { PrWatchStore } from "../../lib/prWatch/prWatchStore";
import {
  createInstructionsStore,
  type InstructionsStore,
} from "../../lib/settings/instructionsStore";
import type { ThreadLocationInfo } from "../../lib/locations/location";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { DraftSidebarInfo, DraftWorktreeBase } from "../../lib/locations/newThreadSidebar";
import {
  describeWorktreeSetup,
  type WorktreeSetupSnapshot,
  type WorktreeSetupStore,
} from "../../lib/locations/worktreeSetup";
import type { RightSidebarState } from "../../lib/threads/rightSidebarState";
import { buildSubagentTree } from "../../lib/threads/subagentTree";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import { isDisabled } from "../../lib/interaction/inputGuards";
import { ACTIVITY_ROW_SELECTOR, BackgroundRows, HarnessSubagentRow } from "./ActivityRows";
import { RightSidebar } from "./RightSidebar";
import { createStageSwitch, type StageSwitch } from "../../lib/timeline/stageSwitch";
import { invokedSubagentsForStage } from "../../lib/threads/invokedSubagentContext";
import { createSwarmStore, type SwarmStore } from "../../lib/swarm/swarmStore";
import { createWorkflowStore, type WorkflowStore } from "../../lib/workflows/workflowStore";
import { fakePluginClient } from "../../test/fakePluginClient";
import { RightSidebarContent, RightSidebarPanel } from "./RightSidebarPanel";

const thread = {
  id: "t1",
  title: "Parent",
  status: "idle",
  provider: "claude",
  model: "claude-fable-5-2",
} as unknown as Thread;

const baseLoc: ThreadLocationInfo = {
  kind: "worktree",
  isGit: true,
  repoHost: "github",
  repoLabel: "ren",
  repoSlug: "acme/ren",
  repoUrl: "https://github.com/acme/ren",
  pathLabel: "brawny-tiger",
  rawCwd: "/Users/dev/.ren-daemon/worktrees/a1b2/brawny-tiger",
  rootPath: "/Users/dev/code/ren",
  branch: "main",
  aheadCount: 0,
  behindCount: 0,
  isDirty: null,
  diffStat: null,
};

const sub = (status: HarnessSubagentInfo["status"]): HarnessSubagentInfo => ({
  id: status,
  harnessId: "claude",
  model: null,
  title: `Subagent ${status}`,
  subtitle: null,
  status,
  cwd: null,
  createdAt: "2026-12-14T04:00:00.000Z",
});

const baseActivity = {
  subagents: () => [],
  harnessSubagents: () =>
    (["running", "completed", "failed"] as const).map((status) => sub(status)),
  runningHarnessSubagents: () => [sub("running")],
  subagentTree: () => ({
    hasTree: true,
    activeEntries: [
      {
        kind: "harness" as const,
        key: "harness:t1:running",
        depth: 0,
        parentThreadId: thread.id,
        subagent: sub("running"),
      },
    ],
    completedEntries: [],
  }),
  subscriptions: () => ({ peers: [], quietSubagentIds: new Set<string>() }),
  bgItems: () => [],
  bgKnown: () => true,
  stoppingIds: () => ({}),
  stopWork: async () => {},
  stopError: () => null,
  clearStopError: () => {},
} as unknown as ThreadActivityStore;

const sidebarActions = { onOpenSubagent: () => {}, onOpenGit: () => {}, onOpenFiles: () => {} };

let host: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the subagent title and subtitle on a single keyboard target", () => {
  const agent = { ...sub("running"), subtitle: "Inspect release" };
  dispose = render(() => <HarnessSubagentRow subagent={agent} onOpen={() => {}} />, host);
  const row = host.querySelector("button")!;
  row.focus();
  expect(readTooltipContent(document.activeElement!)).toMatchObject({
    text: agent.subtitle,
    overflowText: agent.title,
  });
  expect(row.querySelector(`[data-tooltip="${agent.title}"]`)).toBeNull();
});

it("does not revisit the row style when a subagent snapshot is refreshed", () => {
  const [agent, update] = createSignal(sub("running"));
  dispose = render(
    () => <HarnessSubagentRow depth={1} subagent={agent()} onOpen={() => {}} />,
    host,
  );
  const button = must(host.querySelector("button") ?? undefined, "row button");
  const style = vi.spyOn(button, "style", "get");
  update((prev) => ({ ...prev, title: "Updated" }));
  flush();
  expect(button.textContent).toContain("Updated");
  expect(style).not.toHaveBeenCalled();
});

function mount(
  opts: {
    thread?: () => Thread | null;
    selectedThreadId?: () => string | null;
    loc?: Partial<ThreadLocationInfo> | (() => Partial<ThreadLocationInfo>);
    changes?: () => ChangesLine;
    baseRef?: string | null;
    remote?: boolean;
    disconnect?: () => "primary" | "peer" | null;
    hostInfo?: HostInfo;
    hostStatus?: typeof defaultHostRuntime.hostStatus;
    primaryHostId?: () => HostId | null;
    hostLabel?: (id: HostId | null) => string | null;
    activity?: Partial<ThreadActivityStore>;
    worktreeSetup?: WorktreeSetupStore;
    instructions?: InstructionsStore;
    swarms?: SwarmStore | null;
    workflows?: WorkflowStore | null;
    error?: () => string | null;
    sameWorktreeThreads?: readonly SidebarNode[] | (() => readonly SidebarNode[]);
    worktreeBase?: DraftWorktreeBase | null;
    draftTarget?: DraftTarget | null;
    docked?: boolean;
    freezeOrder?: boolean | (() => boolean);
    freezeResetKey?: () => string | number | undefined;
    prWatch?: PrWatchStore | null;
    onSelectThread?: (id: string, handOff?: boolean) => void;
    onPeekThread?: (id: string) => void;
    onAct?: (action: string) => void;
    onOpenHeartbeat?: Parameters<typeof RightSidebar>[0]["actions"]["onOpenHeartbeat"];
    onOpenSetup?: (returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  } = {},
) {
  dispose?.();
  const view: RightSidebarView = {
    location: () => ({ ...baseLoc, ...(typeof opts.loc === "function" ? opts.loc() : opts.loc) }),
    isGit: () => true,
    changes: opts.changes ?? (() => ({ kind: "clean" })),
    baseRef: () => (opts.baseRef === undefined ? "origin/main" : opts.baseRef),
    error: opts.error ?? (() => null),
    retry: () => opts.onAct?.("retry"),
  };
  const activity = { ...baseActivity, ...opts.activity };
  const current = opts.thread ?? (() => thread);
  const sidebar = () => (
    <HostRuntimeContext
      value={{
        ...defaultHostRuntime,
        primaryHostId: opts.primaryHostId ?? defaultHostRuntime.primaryHostId,
        hostStatus: opts.hostStatus ?? defaultHostRuntime.hostStatus,
        hostConnected: (id) =>
          opts.disconnect?.() !== "primary" && (!id || opts.disconnect?.() !== "peer"),
        hostLabel: opts.hostLabel ?? ((id) => (id === "srv_gpu" ? "GPU Box" : null)),
      }}
    >
      <RightSidebar
        class=""
        thread={current()}
        selectedThreadId={opts.selectedThreadId?.()}
        remote={opts.remote ?? false}
        host={opts.hostInfo ?? null}
        view={view}
        activity={activity}
        worktreeSetup={opts.worktreeSetup}
        docked={opts.docked}
        freezeOrder={typeof opts.freezeOrder === "function" ? opts.freezeOrder() : opts.freezeOrder}
        freezeResetKey={opts.freezeResetKey?.()}
        sameWorktreeThreads={
          typeof opts.sameWorktreeThreads === "function"
            ? opts.sameWorktreeThreads()
            : (opts.sameWorktreeThreads ?? [])
        }
        worktreeBase={opts.worktreeBase ?? null}
        draftTarget={opts.draftTarget ?? null}
        actions={{
          onOpenSubagent: (id) => opts.onAct?.(id),
          onSelectThread: opts.onSelectThread,
          onPeekThread: opts.onPeekThread,
          onOpenGit: (tab) => opts.onAct?.(tab),
          onOpenFiles: (path) => opts.onAct?.(path),
          onOpenHeartbeat: opts.onOpenHeartbeat,
          onOpenSetup: opts.onOpenSetup,
        }}
      />
    </HostRuntimeContext>
  );
  dispose = render(
    () => (
      <PluginFeaturesContext
        value={{
          ...defaultPluginFeatures,
          instructions: opts.instructions ?? null,
          prWatch: () => opts.prWatch ?? null,
          swarms: opts.swarms ?? null,
          workflows: opts.workflows
            ? {
                store: () => opts.workflows ?? null,
                reveal: () => {},
                target: () => null,
                clear: () => {},
              }
            : defaultPluginFeatures.workflows,
        }}
      >
        {sidebar()}
      </PluginFeaturesContext>
    ),
    host,
  );
  return host;
}

const section = (label: string) => host.querySelector(`section[aria-label="${label}"]`);

describe("RightSidebar", () => {
  it("keeps both subagent sections on the presented host during a held switch and passes the docked row as the keyboard return target", async () => {
    const [selectedId, select] = createSignal("srv_a:t1");
    const [ready, setReady] = createSignal(false);
    let stage: StageSwitch;
    const onOpenSubagent = vi.fn();
    const scope = (id: () => string) => {
      const harnessId = () => (id() === "srv_a:t1" ? "claude" : "codex");
      return {
        catalog: () => [
          {
            harnessId: harnessId(),
            label: harnessId(),
            permissions: [],
            models: [{ id: "custom", label: harnessId() + " model", reasoningOptions: [] }],
          },
        ],
        alternateAccounts: () => [{ id: "shared", label: "Shared", parentHarnessId: harnessId() }],
      };
    };
    function Scene() {
      stage = createStageSwitch({
        selectedId,
        newThreadOpen: () => false,
        isPending: () => false,
        sentThreadId: () => null,
        hasBooted: () => true,
        reachable: () => true,
        settled: () => false,
      });
      const presentedId = () => stage.presented().threadId!;
      const actions = { ...sidebarActions, onOpenSubagent };
      const app = {
        presentedId,
        peek: { threadId: () => null },
        harnessSubagents: { forThread: () => [] },
        threadScope: scope(selectedId),
        presentedScope: scope(presentedId),
        openSubagent: actions.onOpenSubagent,
      };
      const invoked = invokedSubagentsForStage(app);
      const entry = (status: HarnessSubagentInfo["status"], parentThreadId = presentedId()) => ({
        kind: "harness" as const,
        key: parentThreadId + status,
        depth: 1,
        parentThreadId,
        subagent: { ...sub(status), harnessId: "shared", model: "custom" },
      });
      const activity = {
        ...baseActivity,
        subagentTree: () => ({
          rootId: presentedId(),
          rootTitle: "Parent",
          hasTree: true,
          activeCount: 2,
          needsInput: false,
          activeEntries: [entry("running"), entry("running", "srv_c:other")],
          completedEntries: [entry("completed")],
        }),
      };
      return (
        <PluginFeaturesContext value={{ ...defaultPluginFeatures, invokedSubagents: invoked }}>
          <ShellContext
            value={
              {
                layout: { refs: { rightAside: () => {} }, rightSidebarGliding: () => false },
                workspace: {
                  presentedReadyThread: () => (ready() ? { ...thread, id: presentedId() } : null),
                  rightSidebar: {
                    host: () => null,
                    remote: () => true,
                    draft: () => null,
                    draftTarget: () => null,
                    view: {
                      location: () => baseLoc,
                      isGit: () => true,
                      baseRef: () => null,
                      changes: () => ({ kind: "clean" }),
                      error: () => null,
                      retry: () => {},
                    },
                    activity,
                  },
                  stage,
                  sameWorktreeThreads: () => [],
                  draftPresented: () => false,
                },
                rightSidebarActions: actions,
                onContentClick: () => {},
              } as unknown as ShellRuntime
            }
          >
            <RightSidebarPanel />
          </ShellContext>
        </PluginFeaturesContext>
      );
    }
    dispose = render(() => <Scene />, host);
    const aside = host.querySelector("aside")!;
    aside.focus();
    setReady(true);
    flush();
    await vi.waitUntil(() => section("Subagents"));
    expect(aside.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(aside);
    const rows = () => [...host.querySelectorAll<HTMLButtonElement>("[data-subagent-row]")];
    const labels = () => rows().map((row) => row.textContent);
    const first = labels();
    expect(first).toEqual([
      "Subagent runningclaude model",
      "Subagent runningcustom",
      "Subagent completedclaude model",
    ]);
    select("srv_b:t2");
    flush();
    expect(stage!.holding()).toBe(true);
    expect(labels()).toEqual(first);
    stage!.gate.commit("srv_b:t2");
    flush();
    expect(labels()).toEqual([
      "Subagent runningcodex model",
      "Subagent runningcustom",
      "Subagent completedcodex model",
    ]);
    const completed = must(rows()[2], "completed row");
    completed.focus();
    completed.click();
    expect(onOpenSubagent).toHaveBeenCalledWith("completed", completed, true, "srv_b:t2");
  });

  it("guards Stop immediately and freezes the retained background clock after peer grace", () => {
    vi.useFakeTimers();
    try {
      const [disconnect, setDisconnect] = createSignal<"primary" | "peer" | null>(null);
      const stopWork = vi.fn();
      const item = {
        id: "run",
        kind: "monitor",
        description: "Compile",
        startedAt: new Date().toISOString(),
        canStop: true,
      };
      mount({
        thread: () => ({ ...thread, id: "peer:t1" }),
        remote: true,
        disconnect,
        activity: { bgItems: () => [item], stopWork },
      });
      const background = section("Background")!;
      const stop = background.querySelector("button")!;
      setDisconnect("peer");
      flush();
      expect(stop.getAttribute("aria-disabled")).toBe("true");
      expect(stop.dataset.tooltip).toBe(t("timeline.workflow.offline"));
      stop.click();
      stop.click();
      expect(stopWork).not.toHaveBeenCalled();
      vi.advanceTimersByTime(PEER_RECONNECT_NOTICE_DELAY_MS - 1);
      flush();
      expect(background.textContent).toContain("1s");
      vi.advanceTimersByTime(1);
      flush();
      const frozen = background.textContent;
      vi.advanceTimersByTime(5000);
      flush();
      expect(background.textContent).toBe(frozen);
      setDisconnect("primary");
      flush();
      expect(stop.dataset.tooltip).toBe(t("errors.common.notConnected"));
      setDisconnect(null);
      flush();
      expect(background.textContent).not.toBe(frozen);
      expect(stop.getAttribute("aria-disabled")).not.toBe("true");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps Git navigation without Retry until a genuine Git failure", () => {
    const [error, setError] = createSignal<string | null>(null);
    const onAct = vi.fn();
    mount({ error, changes: () => ({ kind: error() ? "error" : "offline" }), onAct });
    const git = section("Git")!;
    const retry = () =>
      [...git.querySelectorAll("button")].find(
        (b) => b.textContent === t("rightSidebar.actions.retry"),
      );
    expect(retry()).toBeUndefined();
    setError("Git failed");
    flush();
    expect(git.textContent).toContain("Git failed");
    retry()!.click();
    expect(onAct).toHaveBeenCalledWith("retry");
  });

  it("exposes exact task times by keyboard and separates clipped labels from commands", () => {
    const item = {
      id: "bg",
      kind: "shell",
      description: "Build",
      command: "pnpm build",
      startedAt: "2026-12-14T04:00:00.000Z",
      canStop: false,
    };
    mount({ activity: { bgItems: () => [item] } });
    const area = section("Background")!;
    const age = area.querySelector<HTMLElement>("[data-tooltip-detail]")!;
    age.focus();
    expect(document.activeElement).toBe(age);
    expect(age.tabIndex).toBe(0);
    for (const text of [item.command, item.description])
      expect(
        area.querySelector(`[data-tooltip="${text}"][data-tooltip-overflow="true"]`),
      ).toBeTruthy();
  });

  it("opens a live heartbeat independently of Stop and retires both actions in a frozen list", () => {
    const startedAt = new Date(Date.now() - 42 * 60_000).toISOString();
    const item = {
      id: "heartbeat:h1",
      kind: "heartbeat",
      description: "Watch CI",
      startedAt,
      canStop: true,
    };
    const provider = { ...item, id: "provider:heartbeat:h1", description: "Wait", canStop: false };
    const [bgItems, setItems] = createSignal<ThreadBackgroundWorkItem[]>([item, provider]);
    const onOpenHeartbeat = vi.fn();
    const stopWork = vi.fn();
    mount({ freezeOrder: true, activity: { bgItems, stopWork }, onOpenHeartbeat });
    const background = section("Background")!;
    const buttons = () => [...background.querySelectorAll("button")];
    expect(buttons()).toHaveLength(2);
    const [cardBtn, stopBtn] = buttons();
    const card = must(cardBtn, "heartbeat card button");
    const stop = must(stopBtn, "stop button");
    expect(stop.nextElementSibling?.tagName.toLowerCase()).toBe("svg");
    expect(background.textContent).toContain("Heartbeat42m");
    card.focus();
    expect(card.dataset.tooltipNoWarm).toBe("true");
    expect(card.dataset.tooltipDetail).toBeTruthy();
    setItems([{ ...item, startedAt: "" }, provider]);
    flush();
    expect(readTooltipContent(card)).toBeNull();
    card.click();
    expect(onOpenHeartbeat).toHaveBeenCalledWith(
      { threadId: thread.id, scheduleId: "h1", title: "Watch CI" },
      card,
      true,
    );
    setItems([
      {
        ...item,
        schedule: {
          cadence: { type: "every", everyMs: 3600000 },
          nextRunAt: new Date(Date.now() + 60000).toISOString(),
        },
      },
      provider,
    ]);
    flush();
    expect(buttons()[0]).toBe(card);
    expect(background.textContent).toContain("Every hour");
    setItems([
      {
        ...item,
        schedule: {
          cadence: { type: "every", everyMs: 3600000 },
          nextRunAt: new Date(Date.now() - 60000).toISOString(),
        },
      },
      provider,
    ]);
    flush();
    expect(buttons()[0]).toBe(card);
    expect(background.textContent).toContain("Due now");
    stop.click();
    flush();
    expect(stopWork).not.toHaveBeenCalled();
    expect(stop.nextElementSibling?.tagName.toLowerCase()).toBe("svg");
    setItems([provider]);
    flush();
    expect(background.textContent).toContain("Completed");
    expect(buttons()).toHaveLength(0);
    expect(onOpenHeartbeat).toHaveBeenCalledTimes(1);
    expect(stopWork).not.toHaveBeenCalled();
  });

  it("keeps Changes single-line with no spinner, shows diff counts or zero-line text, and preserves scope/file detail in tooltips", () => {
    const [line, setLine] = createSignal<ChangesLine>({ kind: "clean" });
    mount({ changes: line });
    const changesRow = () =>
      [...section("Git")!.querySelectorAll("button")].find((btn) =>
        btn.textContent?.includes("Changes"),
      )!;
    const overflowTooltips = () =>
      [...changesRow().querySelectorAll("[data-tooltip-overflow]")].map((el) =>
        el.getAttribute("data-tooltip"),
      );

    expect(changesRow().textContent).toBe("Changes");
    expect(changesRow().children).toHaveLength(2);
    expect(changesRow().getAttribute("data-tooltip")).toBe(
      "Uncommitted and branch changes vs origin/main",
    );
    expect(changesRow().getAttribute("data-tooltip-detail")).toBeNull();
    expect(overflowTooltips()).toEqual([]);

    for (const quiet of [{ kind: "loading" }, { kind: "pending" }, { kind: "error" }] as const) {
      setLine(quiet);
      flush();
      expect(changesRow().children).toHaveLength(2);
      expect(changesRow().textContent).toBe("Changes");
      expect(changesRow().querySelector('[aria-label="Loading changes"]')).toBeNull();
      expect(changesRow().getAttribute("data-tooltip-detail")).toBeNull();
    }

    setLine({ kind: "files", files: 1, additions: 0, deletions: 0 });
    flush();
    expect(changesRow().children).toHaveLength(2);
    expect(changesRow().textContent).toBe("Changes1 file");
    expect(changesRow().getAttribute("data-tooltip-detail")).toBeNull();
    expect(overflowTooltips()).toEqual(["1 file"]);

    setLine({ kind: "files", files: 1_024, additions: 12_480, deletions: 3_910 });
    flush();
    expect(changesRow().children).toHaveLength(2);
    expect(changesRow().textContent).toBe("Changes+12,480−3,91012,480 additions, 3,910 deletions");
    expect(changesRow().getAttribute("data-tooltip")).toBe(
      "Uncommitted and branch changes vs origin/main",
    );
    expect(changesRow().getAttribute("data-tooltip-detail")).toBe("1,024 files");
    expect(overflowTooltips()).toEqual([]);

    setLine({ kind: "files", files: 2, additions: 5, deletions: 0 });
    flush();
    expect(changesRow().children).toHaveLength(2);
    expect(changesRow().textContent).toBe("Changes+55 additions");
    expect(changesRow().getAttribute("data-tooltip-detail")).toBe("2 files");

    setLine({ kind: "files", files: 2, additions: 0, deletions: 4 });
    flush();
    expect(changesRow().children).toHaveLength(2);
    expect(changesRow().textContent).toBe("Changes−44 deletions");
    expect(changesRow().getAttribute("data-tooltip-detail")).toBe("2 files");

    setLine({ kind: "summary", text: "18 vs main", additions: 312, deletions: 48 });
    flush();
    expect(changesRow().children).toHaveLength(2);
    expect(changesRow().textContent).toBe("Changes+312−48312 additions, 48 deletions");
    expect(changesRow().getAttribute("data-tooltip")).toBe(
      "Uncommitted and branch changes vs origin/main",
    );
    expect(changesRow().getAttribute("data-tooltip-detail")).toBe("18 vs main");
    expect(overflowTooltips()).toEqual([]);

    setLine({ kind: "summary", text: "2 uncommitted", additions: 0, deletions: 0 });
    flush();
    expect(changesRow().children).toHaveLength(2);
    expect(changesRow().textContent).toBe("Changes2 uncommitted");
    expect(changesRow().getAttribute("data-tooltip-detail")).toBeNull();
    expect(overflowTooltips()).toEqual(["2 uncommitted"]);

    setLine({
      kind: "summary",
      text: "5 uncommitted",
      secondary: "18 vs main",
      additions: 312,
      deletions: 48,
    });
    flush();
    expect(changesRow().children).toHaveLength(2);
    expect(changesRow().textContent).toBe("Changes+312−48312 additions, 48 deletions");
    expect(changesRow().getAttribute("data-tooltip")).toBe(
      "Uncommitted and branch changes vs origin/main",
    );
    expect(changesRow().getAttribute("data-tooltip-detail")).toBe("5 uncommitted, 18 vs main");
    expect(overflowTooltips()).toEqual([]);

    setLine({
      kind: "summary",
      text: "2 uncommitted",
      secondary: "18 vs main",
      additions: 0,
      deletions: 0,
    });
    flush();
    expect(changesRow().children).toHaveLength(2);
    expect(changesRow().textContent).toBe("Changes2 uncommitted");
    expect(changesRow().getAttribute("data-tooltip")).toBe(
      "Uncommitted and branch changes vs origin/main",
    );
    expect(changesRow().getAttribute("data-tooltip-detail")).toBe("2 uncommitted, 18 vs main");
    expect(overflowTooltips()).toEqual(["2 uncommitted"]);

    mount({
      baseRef: null,
      changes: () => ({ kind: "files", files: 18, additions: 2_603, deletions: 412 }),
    });
    expect(changesRow().getAttribute("data-tooltip")).toBe("Changes since the last commit");
    expect(changesRow().getAttribute("data-tooltip-detail")).toBe("18 files");
    expect(changesRow().textContent).toBe("Changes+2,603−4122,603 additions, 412 deletions");
  });

  it("splits ahead and behind between Commits and Branch, keeps behind focusable with its own tooltip, and keeps Copy branch single-purpose", async () => {
    const behind = () =>
      [...section("Git")!.querySelectorAll<HTMLElement>("[data-tooltip]")].find((el) =>
        el.textContent?.includes("behind"),
      );
    const copyBranch = () =>
      section("Git")!.querySelector<HTMLButtonElement>(
        'button[aria-label="Copy branch main"], button[aria-label="Copied branch"]',
      )!;
    const commits = () =>
      [...section("Git")!.querySelectorAll("button")].find((el) =>
        el.textContent?.startsWith("Commits"),
      )!;
    mount({
      loc: { aheadCount: 2, behindCount: 5, isDirty: true },
      baseRef: "refs/remotes/origin/main",
    });
    expect(commits().textContent).toBe("Commits2 ahead");
    expect([
      behind()!.textContent,
      behind()!.getAttribute("tabindex"),
      behind()!.dataset.tooltip,
      behind()!.dataset.tooltipDetail,
      behind()!.dataset.tooltipTone,
    ]).toEqual([
      "5 behind, 5 commits behind main",
      "0",
      "5 commits behind main",
      undefined,
      undefined,
    ]);
    expect([
      copyBranch().dataset.tooltip,
      copyBranch().dataset.tooltipDetail,
      copyBranch().dataset.tooltipTone,
      copyBranch().getAttribute("aria-description"),
    ]).toEqual(["Copy branch", undefined, undefined, null]);
    expect(section("Location")!.textContent).not.toContain("Worktree");
    expect(
      section("Location")!.querySelector('[role="img"][aria-label="Worktree"]'),
    ).not.toBeNull();
    expect(section("Location")!.querySelector('[data-selectable="true"]')?.textContent).toBe(
      "brawny-tiger",
    );
    expect(section("Git")!.querySelector('[data-selectable="true"]')?.textContent).toBe("main");

    mount({ loc: { kind: "main", aheadCount: 0, behindCount: 1, isDirty: true }, baseRef: null });
    expect(commits().textContent).toBe("Commits");
    expect([
      behind()!.getAttribute("tabindex"),
      behind()!.dataset.tooltip,
      behind()!.dataset.tooltipDetail,
      behind()!.dataset.tooltipTone,
    ]).toEqual(["0", "1 commit behind", "Uncommitted changes block auto-update", "warn"]);
    expect([
      copyBranch().dataset.tooltip,
      copyBranch().dataset.tooltipDetail,
      copyBranch().dataset.tooltipTone,
      copyBranch().getAttribute("aria-description"),
    ]).toEqual(["Copy branch", undefined, undefined, null]);

    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      copyBranch().click();
      await vi.waitFor(() => expect(copyBranch().dataset.copied).toBe("true"));
      expect([
        copyBranch().dataset.tooltip,
        copyBranch().dataset.tooltipDetail,
        copyBranch().dataset.tooltipTone,
      ]).toEqual(["Copied", undefined, undefined]);
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }

    mount({ loc: { behindCount: 0, repoUrl: null } });
    expect(behind()).toBeUndefined();
    expect(section("Location")!.querySelector('[data-selectable="true"]')?.textContent).toBe("ren");
    expect([
      copyBranch().dataset.tooltip,
      copyBranch().dataset.tooltipDetail,
      copyBranch().dataset.tooltipTone,
    ]).toEqual(["Copy branch", undefined, undefined]);
  });

  it("leaves context usage to the composer", () => {
    mount({
      thread: () => ({
        ...thread,
        lastUsage: { contextWindowMaxTokens: 200_000, contextWindowUsedTokens: 186_000 },
      }),
    });
    expect(section("Git")).not.toBeNull();
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    expect(section("Context")).toBeNull();
  });

  it("shows only running harness subagents and hides the section when none run", () => {
    mount();
    expect([...section("Subagents")!.querySelectorAll("button")]).toHaveLength(1);
    mount({
      activity: {
        subagentTree: () => ({
          rootId: thread.id,
          rootTitle: "Parent",
          hasTree: false,
          activeCount: 0,
          needsInput: false,
          activeEntries: [],
          completedEntries: [],
        }),
      },
    });
    expect(section("Subagents")).toBeNull();
  });

  it("marks only the subagents that send no updates and explains it in the row tooltip", () => {
    const node = (id: string): SidebarNode => ({
      thread: { ...thread, id, title: id },
      location: null,
      parentId: asHostKey(thread.id),
      contextLabel: null,
      ownStatus: "finished",
      effectiveStatus: "finished",
      latestActivityAt: "2026-12-14T04:00:00.000Z",
      children: [],
    });
    mount({
      activity: {
        subscriptions: () => ({
          peers: [node("peer"), node("srv_gpu:other")],
          quietSubagentIds: new Set<HostKey>(),
        }),
        subagentTree: () => ({
          rootId: thread.id,
          rootTitle: "Parent",
          hasTree: true,
          activeCount: 2,
          needsInput: false,
          activeEntries: [
            {
              kind: "thread",
              key: "thread:bench runner",
              depth: 0,
              node: node("bench runner"),
              isCurrent: false,
              isRoot: false,
              quiet: true,
              hostLabel: null,
            },
            {
              kind: "thread",
              key: "thread:cache review",
              depth: 0,
              node: node("cache review"),
              isCurrent: false,
              isRoot: false,
              quiet: false,
              hostLabel: null,
            },
          ],
          completedEntries: [],
        }),
      },
    });
    const treeButtons = section("Subagents")!.querySelectorAll("button");
    expect(
      [...section("Subscribed to")!.querySelectorAll("[data-host-tag]")].map(
        (tag) => tag.textContent,
      ),
    ).toEqual(["GPU Box"]);
    const quiet = must(treeButtons[0], "quiet subagent button");
    const subscribed = must(treeButtons[1], "subscribed subagent button");
    expect(quiet.querySelector('[role="img"][aria-label="No updates"]')).not.toBeNull();
    expect(readTooltipContent(quiet)).toMatchObject({
      text: "bench runner",
      detail: expect.any(String),
      overflowOnly: false,
    });
    expect(subscribed.querySelector('[aria-label="No updates"]')).toBeNull();
    expect(readTooltipContent(subscribed)).toMatchObject({
      text: "cache review",
      detail: null,
      overflowOnly: true,
    });
  });

  it("makes distinct location and project paths reachable without echoing the checkout type", () => {
    mount({ loc: { kind: "main", rawCwd: baseLoc.rootPath!, repoUrl: null } });
    const location = section("Location")!;
    const values = [...location.querySelectorAll<HTMLElement>("[data-selectable]")];
    expect(values).toHaveLength(2);
    for (const value of values) {
      value.focus();
      expect(document.activeElement).toBe(value);
      expect(value.tabIndex).toBe(0);
      expect(value.dataset.tooltip).toBeTruthy();
    }
    expect(
      location
        .querySelector('[role="img"][aria-label="Main checkout"]')
        ?.hasAttribute("data-tooltip"),
    ).toBe(false);
  });

  it("never offers Reveal in Finder for remote threads, with or without a host row", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    mount();
    expect(section("Location")!.querySelector('[aria-label="Reveal in Finder"]')).not.toBeNull();
    mount({ remote: true });
    expect(host.querySelector("[data-host-row]")).toBeNull();
    expect(section("Location")!.querySelector('[aria-label="Reveal in Finder"]')).toBeNull();
    expect(section("Location")!.querySelector('[aria-label="Copy path"]')).not.toBeNull();
    expect(host.firstElementChild?.getAttribute("data-host-id")).toBeNull();
    mount({ remote: true, thread: () => ({ ...thread, id: "srv_gpu:t1" }) });
    expect(host.firstElementChild?.getAttribute("data-host-id")).toBe("srv_gpu");
    mount({
      hostInfo: {
        hostId: asHostId("srv_gpu"),
        label: "GPU Box",
        isPrimary: false,
        status: "online",
        enabled: true,
        nextRetryAt: null,
      },
    });
    expect(host.querySelector("[data-host-row]")?.textContent).toBe("GPU Box");
    expect(section("Location")!.querySelector('[aria-label="Reveal in Finder"]')).toBeNull();
    expect(host.firstElementChild?.getAttribute("data-host-id")).toBe("srv_gpu");
    mount({
      hostInfo: {
        hostId: asHostId("srv_local"),
        label: "This Mac",
        isPrimary: true,
        status: "online",
        enabled: true,
        nextRetryAt: null,
      },
    });
    expect(host.firstElementChild?.getAttribute("data-host-id")).toBe("");
    mount();
    expect(host.firstElementChild?.getAttribute("data-host-id")).toBe("");
  });

  it("copies the absolute path and posts reveal requests to /api/open-local", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const cases: readonly [Partial<ThreadLocationInfo>, string][] = [
        [{}, baseLoc.rawCwd],
        [{ kind: "main", rawCwd: "/Users/dev/code/project" }, "/Users/dev/code/project"],
        [{ kind: "directory", isGit: false, rawCwd: "/Users/dev/code/dir" }, "/Users/dev/code/dir"],
      ];
      for (const [loc, expectedPath] of cases) {
        writeText.mockClear();
        fetchMock.mockClear();
        mount({ loc });
        section("Location")!
          .querySelector<HTMLButtonElement>('[aria-label="Reveal in Finder"]')!
          .click();
        section("Location")!.querySelector<HTMLButtonElement>('[aria-label="Copy path"]')!.click();
        await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(expectedPath));
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe("/api/open-local");
        expect(JSON.parse(init.body as string)).toEqual({ path: expectedPath, reveal: true });
      }
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("opens Files at the location's directory and keeps disabled Files/Changes/Commits with worktreeBase until a real branch lands", () => {
    const acts: string[] = [];
    const onAct = (action: string) => acts.push(action);
    const files = () =>
      [...section("Location")!.querySelectorAll("button")].find((el) => el.textContent === "Files");
    mount({ onAct });
    files()!.click();
    mount({
      onAct,
      loc: {
        kind: "directory",
        isGit: false,
        repoUrl: null,
        rawCwd: "/srv/data",
        rootPath: "/srv/data",
      },
    });
    files()!.click();
    mount({ onAct, remote: true, loc: { rawCwd: "/home/ml/ren" } });
    files()!.click();
    expect(acts).toEqual([baseLoc.rawCwd, "/srv/data", "/home/ml/ren"]);

    mount({ loc: { rawCwd: "" } });
    expect(files()).toBeUndefined();

    const draftActs: string[] = [];
    const [loc, setLoc] = createSignal<Partial<ThreadLocationInfo>>({ rawCwd: "", branch: null });
    mount({
      thread: () => null,
      worktreeBase: { kind: "pr", label: "Pull request", value: "#42" },
      loc,
      onAct: (action) => draftActs.push(action),
    });
    expect(isDisabled(files()!)).toBe(true);
    expect(files()!.matches(ACTIVITY_ROW_SELECTOR)).toBe(false);
    expect(section("Git")!.querySelector('[role="img"][aria-label="Pull request"]')).not.toBeNull();
    expect(section("Git")!.textContent).toContain("#42");
    expect(section("Git")!.textContent).toContain("Changes");
    expect(section("Git")!.textContent).toContain("Commits");
    for (const btn of section("Git")!.querySelectorAll("button")) {
      expect(isDisabled(btn)).toBe(true);
      expect(btn.matches(ACTIVITY_ROW_SELECTOR)).toBe(false);
    }
    files()!.click();
    for (const btn of section("Git")!.querySelectorAll("button")) btn.click();
    expect(draftActs).toEqual([]);

    setLoc({ rawCwd: "/Users/dev/wt/pr-42", branch: "feat/pr-42" });
    flush();
    expect(isDisabled(files()!)).toBe(false);
    expect(section("Git")!.querySelector('[role="img"][aria-label="Branch"]')).not.toBeNull();
    expect(section("Git")!.textContent).toContain("feat/pr-42");
    files()!.click();
    for (const btn of section("Git")!.querySelectorAll("button")) btn.click();
    expect(draftActs).toEqual(["/Users/dev/wt/pr-42", "changes", "commits"]);

    const baseIconSvg = (worktreeBase: DraftWorktreeBase) => {
      mount({
        thread: () => null,
        worktreeBase,
        loc: { rawCwd: "", branch: null },
      });
      return section("Git")!.querySelector('[role="img"] svg')!.innerHTML;
    };
    const prSvg = baseIconSvg({ kind: "pr", label: "Pull request", value: "#42" });
    const branchSvg = baseIconSvg({ kind: "branch", label: "Branch", value: "main" });
    expect(prSvg).not.toBe(branchSvg);
    expect(baseIconSvg({ kind: "pr", label: "Branch", value: "#42" })).toBe(prSvg);
    expect(baseIconSvg({ kind: "branch", label: "Pull request", value: "main" })).toBe(branchSvg);
  });

  it("preserves the PR worktreeBase icon and disabled rows across RightSidebarContent Draft -> Creating -> Ready", async () => {
    const [currentThread, setCurrentThread] = createSignal<Thread | null>(null);
    const [newThreadOpen, setNewThreadOpen] = createSignal(true);
    const draftLoc: ThreadLocationInfo = {
      ...baseLoc,
      rawCwd: "",
      branch: null,
      pathLabel: "New worktree",
    };
    const [loc, setLoc] = createSignal<ThreadLocationInfo>(draftLoc);
    const draft: DraftSidebarInfo = {
      location: draftLoc,
      locationRecord: null,
      projectId: "p1",
      projectLabel: "ren",
      worktreeBase: { kind: "pr", label: "Pull request", value: "#42" },
    };
    const rightSidebar: RightSidebarState = {
      host: () => null,
      remote: () => false,
      draft: () => (currentThread() ? null : draft),
      draftTarget: () =>
        currentThread() ? null : { harnessId: "claude", model: "claude-fable-5-2" },
      view: {
        location: loc,
        isGit: () => true,
        baseRef: () => "origin/main",
        changes: () => ({ kind: "clean" }),
        error: () => null,
        retry: () => {},
      },
      activity: baseActivity,
      worktreeSetup: undefined,
    };
    dispose = render(
      () => (
        <RightSidebarContent
          class=""
          thread={currentThread()}
          rightSidebar={rightSidebar}
          held={false}
          showEmpty={newThreadOpen()}
          sameWorktreeThreads={[]}
          actions={sidebarActions}
        />
      ),
      host,
    );

    const gitIcon = () => section("Git")!.querySelector<HTMLElement>('[role="img"]')!;
    await vi.waitUntil(() => section("Git"));
    const draftSvg = gitIcon().querySelector("svg")!.innerHTML;
    expect(gitIcon().getAttribute("aria-label")).toBe("Pull request");
    expect(section("Git")!.textContent).toContain("#42");

    setNewThreadOpen(false);
    flush();
    expect(gitIcon().getAttribute("aria-label")).toBe("Pull request");
    expect(gitIcon().querySelector("svg")!.innerHTML).toBe(draftSvg);
    expect(section("Git")!.textContent).toContain("#42");

    setLoc({ ...baseLoc, rawCwd: "/Users/dev/wt/pr-42", branch: "feat/pr-42" });
    setCurrentThread(thread);
    flush();
    expect(gitIcon().getAttribute("aria-label")).toBe("Branch");
    expect(gitIcon().querySelector("svg")!.innerHTML).not.toBe(draftSvg);
    expect(section("Git")!.textContent).toContain("feat/pr-42");
  });

  it("holds sibling targets until initial activity settles, retaining them on refresh and bounding stalled waits", async () => {
    vi.useFakeTimers();
    try {
      const [known, setKnown] = createSignal(false);
      const [current, setCurrent] = createSignal({
        ...thread,
        backgroundWork: { count: 1, runningCount: 0, heartbeatCount: 1 },
      });
      const sibling = { thread: { ...thread, id: "t2" }, children: [] } as unknown as SidebarNode;
      mount({
        thread: current,
        activity: { bgKnown: known },
        sameWorktreeThreads: [sibling],
      });
      expect(section("Location")).not.toBeNull();
      expect(section("Same worktree")).toBeNull();
      setKnown(true);
      flush();
      const target = must(section("Same worktree")?.querySelector("button"));
      setKnown(false);
      flush();
      expect(section("Same worktree")?.querySelector("button")).toBe(target);
      setCurrent((value) => ({ ...value, id: "other" }));
      flush();
      expect(section("Same worktree")).toBeNull();
      await vi.advanceTimersByTimeAsync(SLOW_LOADING_DELAY_MS);
      flush();
      expect(section("Same worktree")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows Same worktree siblings when thread is null during draft and creating", () => {
    const sibling: SidebarNode = {
      thread: { ...thread, id: "t2", title: "Sibling thread" },
      location: null,
      parentId: null,
      contextLabel: null,
      ownStatus: "idle",
      effectiveStatus: "idle",
      latestActivityAt: "2026-12-14T04:00:00.000Z",
      children: [],
    };
    mount({ thread: () => null, sameWorktreeThreads: [sibling] });
    expect(section("Same worktree")!.textContent).toContain("Sibling thread");
  });

  it("keeps instruction apply state scoped per thread, pre-shows draftTarget, and skips remote threads and drafts", async () => {
    const stamp = "2026-12-19T10:00:00.000Z";
    const file = {
      ...emptyInstructions(),
      harnesses: { claude: { text: "Prefer small commits.", updatedAt: stamp } },
      families: {
        opus: { text: "Think in steps.", updatedAt: stamp },
        fable: { text: "Write plainly.", updatedAt: stamp },
      },
    };
    const pending = new Map<string, (open: AppliedOpen | null) => void>();
    const open = vi.fn();
    const store = createInstructionsStore({
      api: {
        load: async () => file,
        save: async () => file,
        applied: (id) => new Promise((resolve) => pending.set(id, resolve)),
      },
      open,
    });
    await store.forceRefresh();
    const [current, setCurrent] = createSignal<Thread | null>(null);
    mount({
      thread: current,
      draftTarget: { harnessId: "claude", model: "claude-fable-5-2" },
      instructions: store,
    });
    const rows = () => [...(section("Instructions")?.querySelectorAll("button") ?? [])];
    const hasReloadNote = () =>
      rows().some((r) => r.dataset.tooltip === t("rightSidebar.instructions.afterReloadTooltip"));

    expect(rows()).toHaveLength(2);
    expect(hasReloadNote()).toBe(false);
    expect(section("Instructions")!.textContent).not.toContain("Applies after reload");
    const firstRow = must(rows()[0], "first instruction row");
    expect(readTooltipContent(firstRow)).toBeNull();
    firstRow.click();
    expect(open).toHaveBeenCalledWith(
      { scope: "harness", key: "claude", edit: true },
      firstRow,
      true,
    );

    setCurrent({ ...thread, id: "a" });
    void store.loadApplied("a");
    expect(rows()).toHaveLength(2);
    expect(hasReloadNote()).toBe(false);
    pending.get("a")!({ provider: "claude", at: "2026-01-01T00:00:00.000Z" });
    await vi.waitFor(() => expect(hasReloadNote()).toBe(true));

    const secondRow = must(rows()[1], "second instruction row");
    expect(readTooltipContent(secondRow)?.detail).toBeNull();
    secondRow.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(open).toHaveBeenCalledWith(
      { scope: "family", key: "fable", edit: true },
      secondRow,
      false,
    );

    setCurrent({ ...thread, id: "b" });
    await vi.waitFor(() => expect(hasReloadNote()).toBe(false));
    setCurrent({ ...thread, id: "a" });
    flush();
    expect(hasReloadNote()).toBe(true);
    void store.loadApplied("a");
    pending.get("a")!({ provider: "claude", at: "2026-12-21T00:00:00.000Z" });
    await vi.waitFor(() => expect(hasReloadNote()).toBe(false));

    expect(readTooltipContent(firstRow)).toMatchObject({
      text: t("rightSidebar.instructions.liveTooltip"),
      detail: null,
    });
    mount({ remote: true, instructions: store });
    await Promise.resolve();
    expect(section("Instructions")).toBeNull();

    mount({
      thread: () => null,
      draftTarget: { harnessId: "claude", model: "claude-fable-5-2" },
      remote: true,
      instructions: store,
    });
    expect(section("Instructions")).toBeNull();
  });

  it("omits root on root threads, switches/peeks Subagents rows, and shows Started by on child threads", () => {
    const onSelectThread = vi.fn();
    const onPeekThread = vi.fn();
    const rootNode: SidebarNode = {
      thread: { ...thread, id: "root", title: "Root task" },
      location: null,
      parentId: null,
      contextLabel: null,
      ownStatus: "idle",
      effectiveStatus: "working",
      latestActivityAt: "2026-12-14T04:00:00.000Z",
      children: [],
    };
    const childNode: SidebarNode = {
      thread: { ...thread, id: "child", title: "Child task" },
      location: null,
      parentId: asHostKey("root"),
      contextLabel: null,
      ownStatus: "working",
      effectiveStatus: "working",
      latestActivityAt: "2026-12-14T04:01:00.000Z",
      children: [],
    };
    mount({
      onSelectThread,
      onPeekThread,
      activity: {
        subagentTree: () => ({
          rootId: "root",
          rootTitle: "Root task",
          hasTree: true,
          activeCount: 1,
          needsInput: false,
          completedEntries: [],
          activeEntries: [
            {
              kind: "thread",
              key: "thread:root",
              node: rootNode,
              depth: 0,
              isCurrent: true,
              isRoot: true,
              quiet: false,
              hostLabel: null,
            },
            {
              kind: "thread",
              key: "thread:child",
              node: childNode,
              depth: 1,
              isCurrent: false,
              isRoot: false,
              quiet: false,
              hostLabel: null,
            },
          ],
        }),
      },
    });

    expect(section("Started by")).toBeNull();
    const subagentButtons = [...section("Subagents")!.querySelectorAll("button")];
    expect(subagentButtons).toHaveLength(1);
    const childBtn = must(subagentButtons[0], "childBtn");
    expect(childBtn.getAttribute("data-thread-id")).toBeNull();

    childBtn.click();
    expect(onSelectThread).toHaveBeenLastCalledWith("child", false);
    expect(onPeekThread).not.toHaveBeenCalled();

    childBtn.focus();
    childBtn.click();
    expect(onSelectThread).toHaveBeenLastCalledWith("child", true);

    childBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
    expect(onPeekThread).toHaveBeenCalledWith("child");

    mount({
      thread: () => childNode.thread,
      onSelectThread,
      onPeekThread,
      activity: {
        subagentTree: () => ({
          rootId: "root",
          rootTitle: "Root task",
          hasTree: true,
          activeCount: 1,
          needsInput: false,
          completedEntries: [],
          activeEntries: [
            {
              kind: "thread",
              key: "thread:root",
              node: rootNode,
              depth: 0,
              isCurrent: false,
              isRoot: true,
              quiet: false,
              hostLabel: null,
            },
            {
              kind: "thread",
              key: "thread:child",
              node: childNode,
              depth: 1,
              isCurrent: true,
              isRoot: false,
              quiet: false,
              hostLabel: null,
            },
          ],
        }),
      },
    });

    const startedByButtons = [...section("Started by")!.querySelectorAll("button")];
    expect(startedByButtons).toHaveLength(1);
    const rootReturnBtn = must(startedByButtons[0], "rootReturnBtn");
    rootReturnBtn.click();
    expect(onSelectThread).toHaveBeenLastCalledWith("root", false);

    const activeChildBtn = must(
      section("Subagents")!.querySelector("button") ?? undefined,
      "activeChildBtn",
    );
    expect(activeChildBtn.getAttribute("aria-current")).toBe("page");
    expect(activeChildBtn.textContent).toBe("Child task");
    expect(section("Subagents")!.textContent).toContain("1 working");
  });

  it("shows root-to-parent lineage in Started by for nested grandchildren and keeps waiting subagents out of the working header count", () => {
    const onSelectThread = vi.fn();
    const rootNode: SidebarNode = {
      thread: { ...thread, id: "root", title: "Root captain" },
      location: null,
      parentId: null,
      contextLabel: null,
      ownStatus: "idle",
      effectiveStatus: "waiting",
      latestActivityAt: "2026-12-14T04:00:00.000Z",
      children: [],
    };
    const midNode: SidebarNode = {
      thread: { ...thread, id: "mid", title: "Mid worker" },
      location: null,
      parentId: asHostKey("root"),
      contextLabel: null,
      ownStatus: "waiting",
      effectiveStatus: "waiting",
      latestActivityAt: "2026-12-14T04:01:00.000Z",
      children: [],
    };
    const leafNode: SidebarNode = {
      thread: { ...thread, id: "leaf", title: "Leaf probe" },
      location: null,
      parentId: asHostKey("mid"),
      contextLabel: null,
      ownStatus: "waiting",
      effectiveStatus: "waiting",
      latestActivityAt: "2026-12-14T04:02:00.000Z",
      children: [],
    };

    mount({
      thread: () => leafNode.thread,
      docked: true,
      onSelectThread,
      activity: {
        subagentTree: () => ({
          rootId: "root",
          rootTitle: "Root captain",
          hasTree: true,
          activeCount: 2,
          needsInput: false,
          activeEntries: [
            {
              kind: "thread",
              key: "thread:root",
              node: rootNode,
              depth: 0,
              isCurrent: false,
              isRoot: true,
              quiet: false,
              hostLabel: null,
            },
            {
              kind: "thread",
              key: "thread:mid",
              node: midNode,
              depth: 1,
              isCurrent: false,
              isRoot: false,
              quiet: false,
              hostLabel: null,
            },
            {
              kind: "thread",
              key: "thread:leaf",
              node: leafNode,
              depth: 2,
              isCurrent: true,
              isRoot: false,
              quiet: false,
              hostLabel: null,
            },
          ],
          completedEntries: [
            {
              kind: "harness",
              key: "harness:root:done-root",
              parentThreadId: "root",
              subagent: { ...sub("completed"), id: "done-root", title: "Subagent done-root" },
              depth: 1,
            },
          ],
        }),
      },
    });

    const startedByButtons = [...section("Started by")!.querySelectorAll("button")];
    expect(startedByButtons.map((btn) => btn.dataset.tooltip)).toEqual([
      "Root captain",
      "Mid worker",
    ]);
    must(startedByButtons[1], "directParentBtn").click();
    expect(onSelectThread).toHaveBeenLastCalledWith("mid", false);
    must(startedByButtons[0], "rootAncestorBtn").click();
    expect(onSelectThread).toHaveBeenLastCalledWith("root", false);

    const subagentButtons = [...section("Subagents")!.querySelectorAll("button")];
    expect(subagentButtons.map((btn) => btn.dataset.tooltip)).toEqual(["Leaf probe"]);
    expect(subagentButtons[0]?.getAttribute("aria-current")).toBe("page");
    expect(section("Subagents")!.textContent).not.toContain("working");
    expect(section("Subagents")!.textContent).not.toContain("Subagent done-root");
  });

  it("pins a single completion under focus, then collapses two and resets on thread change", () => {
    const [done, setDone] = createSignal(["completed"]);
    const [running, setRunning] = createSignal<string[]>([]);
    const onSelectThread = vi.fn();
    const onPeekThread = vi.fn();
    const onAct = vi.fn();
    const [current, setCurrent] = createSignal<Thread | null>(thread);
    const rootNode: SidebarNode = {
      thread,
      location: null,
      parentId: null,
      contextLabel: null,
      ownStatus: "idle",
      effectiveStatus: "idle",
      latestActivityAt: "2026-12-14T04:00:00.000Z",
      children: [],
    };

    mount({
      thread: current,
      docked: true,
      onSelectThread,
      onPeekThread,
      onAct,
      activity: {
        runningHarnessSubagents: () => [],
        subagentTree: () => ({
          rootId: thread.id,
          rootTitle: "Parent",
          hasTree: true,
          activeCount: 0,
          needsInput: false,
          activeEntries: [
            {
              kind: "thread",
              key: `thread:${thread.id}`,
              node: rootNode,
              depth: 0,
              isCurrent: true,
              isRoot: true,
              quiet: false,
              hostLabel: null,
            },
            ...running().map((id) => ({
              kind: "harness" as const,
              key: "harness:t1:" + id,
              parentThreadId: thread.id,
              subagent: { ...sub("running"), id },
              depth: 1,
            })),
          ],
          completedEntries: done().map((id) => ({
            kind: "harness" as const,
            key: "harness:t1:" + id,
            parentThreadId: thread.id,
            subagent: { ...sub("completed"), id, title: `Subagent ${id}` },
            depth: 1,
          })),
        }),
      },
    });

    const toggle = () =>
      [...section("Subagents")!.querySelectorAll("button")].find((btn) =>
        btn.hasAttribute("aria-expanded"),
      )!;
    const findRow = (label: string) =>
      [...section("Subagents")!.querySelectorAll("button")].find((btn) =>
        btn.textContent?.includes(label),
      );

    expect(section("Started by")).toBeNull();
    expect(section("Subagents")!.textContent).toContain("Completed");
    expect(toggle()).toBeUndefined();
    const single = findRow("Subagent completed")!;
    single.focus();
    flush();
    setDone(["completed", "canceled"]);
    flush();
    expect(document.activeElement).toBe(single);
    expect(toggle()).toBeUndefined();
    single.blur();
    flush();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(toggle().getAttribute("aria-controls")).toBeNull();
    expect(toggle().textContent).toContain("Subagents");
    expect(toggle().textContent).toContain("2 completed");
    expect(toggle().querySelector("[data-disclosure-chevron]")).not.toBeNull();
    expect(findRow("Subagent completed")).toBeUndefined();

    toggle().click();
    flush();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    const controlledId = toggle().getAttribute("aria-controls");
    expect(controlledId).toBeTruthy();
    const controlledList = controlledId ? document.getElementById(controlledId) : null;
    expect(controlledList).not.toBeNull();
    const harnessBtn = findRow("Subagent completed")!;
    expect(controlledList?.contains(harnessBtn)).toBe(true);
    expect(harnessBtn).toBe(single);

    const expandedToggle = toggle();
    setRunning(["a"]);
    flush();
    expect(toggle()).toBe(expandedToggle);
    expect(findRow("Subagent completed")).toBe(harnessBtn);
    const badge = [...section("Subagents")!.querySelectorAll("span")].find(
      (el) => el.textContent?.includes("1") && !el.children.length,
    )!;
    setRunning(["a", "b"]);
    flush();
    expect(badge.isConnected).toBe(true);
    expect(badge.textContent).toContain("2");
    setRunning([]);
    flush();
    expect(toggle()).toBe(expandedToggle);
    expect(findRow("Subagent completed")).toBe(harnessBtn);
    setDone(["completed"]);
    flush();
    expect(findRow("Subagent completed")).toBe(harnessBtn);
    setDone(["completed", "canceled"]);
    flush();
    toggle().click();
    flush();
    expect(findRow("Subagent completed")).toBe(single);
    single.click();
    expect(onAct).toHaveBeenCalledWith("completed");
    expect(onSelectThread).not.toHaveBeenCalled();

    setCurrent({ ...thread, id: "t2", title: "Other" });
    flush();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("freezes section order in popover mode across live updates while refreshing status text in place", async () => {
    const makeNode = (
      id: string,
      title: string,
      status: SidebarNode["effectiveStatus"],
    ): SidebarNode => ({
      thread: { ...thread, id, title },
      location: null,
      parentId: null,
      contextLabel: null,
      ownStatus: status,
      effectiveStatus: status,
      latestActivityAt: "2026-12-14T04:00:00.000Z",
      children: [],
    });
    const makePr = (number: number, word: string): PrWatchRow => ({
      key: `acme/ren#${number}`,
      watchId: "pw_1",
      pr: `https://github.com/acme/ren/pull/${number}`,
      url: `https://github.com/acme/ren/pull/${number}`,
      repo: "acme/ren",
      number,
      title: `PR ${number}`,
      glyph: "open",
      word,
      danger: false,
      rank: 4,
      summary: [],
    });

    const [siblings, setSiblings] = createSignal<readonly SidebarNode[]>([
      makeNode("sib-a", "Alpha", "idle"),
      makeNode("sib-b", "Beta", "idle"),
    ]);
    const [bgItems, setBgItems] = createSignal<ThreadBackgroundWorkItem[]>([
      {
        id: "bg-1",
        kind: "shell",
        description: "Build",
        command: "pnpm build",
        startedAt: "2026-12-14T04:00:00.000Z",
        canStop: true,
      },
      {
        id: "bg-2",
        kind: "shell",
        description: "Test",
        command: "pnpm test",
        startedAt: "2026-12-14T04:01:00.000Z",
        canStop: true,
      },
    ]);
    const [prRows, setPrRows] = createSignal<readonly PrWatchRow[]>([]);
    const [loaded, setLoaded] = createSignal(false);
    const [current, setCurrent] = createSignal(thread);
    const [freezeReset, setFreezeReset] = createSignal(1);
    const prWatchStore = {
      hostState: () => (loaded() ? { loaded: true } : null),
      available: () => true,
      watchedPrs: () => prRows(),
      stop: vi.fn(async () => {}),
    } as unknown as PrWatchStore;

    mount({
      freezeOrder: true,
      freezeResetKey: freezeReset,
      sameWorktreeThreads: siblings,
      prWatch: prWatchStore,
      thread: current,
      activity: { bgItems },
    });

    const siblingLabels = () =>
      [...section("Same worktree")!.querySelectorAll("button")].map((b) => b.textContent);
    const bgLabels = () =>
      [...section("Background")!.querySelectorAll("[data-pr-watch-row]")].map((el) =>
        el.getAttribute("data-pr-watch-row"),
      );
    expect(bgLabels()).toEqual([]);
    setBgItems((prev) => [must(prev[1], "second bg item")]);
    flush(() => {
      setPrRows([makePr(4, "Checks running"), makePr(9, "In review")]);
      setLoaded(true);
    });
    await vi.waitFor(() => expect(bgLabels()).toEqual(["acme/ren#4", "acme/ren#9"]));
    expect(siblingLabels()).toEqual(["Alpha", "Beta"]);

    setSiblings([makeNode("sib-b", "Beta", "working"), makeNode("sib-a", "Alpha", "idle")]);
    setPrRows([makePr(9, "Ready"), makePr(4, "test failed")]);
    flush();

    expect(siblingLabels()).toEqual(["Alpha", "Betaworking"]);
    expect(section("Background")!.textContent).toContain("Build");
    expect(section("Background")!.textContent).toContain("Test");
    expect(bgLabels()).toEqual(["acme/ren#4", "acme/ren#9"]);
    expect(section("Background")!.textContent).toContain("test failed");
    expect(section("Background")!.textContent).toContain("Ready");

    setSiblings([makeNode("sib-b", "Beta", "failed"), makeNode("sib-a", "Alpha", "needs_input")]);
    flush();
    expect(siblingLabels()).toEqual(["Alphaneeds input", "Betafailed"]);
    setFreezeReset(2);
    flush();
    expect(siblingLabels()).toEqual(["Betafailed", "Alphaneeds input"]);
    expect(bgLabels()).toEqual(["acme/ren#9", "acme/ren#4"]);
    flush(() => {
      setCurrent({ ...thread, id: "another" });
      setSiblings([]);
      setPrRows([]);
      setBgItems([]);
    });
    expect(section("Same worktree")).toBeNull();
    expect(section("Background")).toBeNull();
  });

  it("pauses Same worktree and Subagents reorders while docked panel is hovered or focused, updating status in place and applying on leave", () => {
    const makeNode = (
      id: string,
      title: string,
      status: SidebarNode["effectiveStatus"],
    ): SidebarNode => ({
      thread: { ...thread, id, title },
      location: null,
      parentId: null,
      contextLabel: null,
      ownStatus: status,
      effectiveStatus: status,
      latestActivityAt: "2026-12-14T04:00:00.000Z",
      children: [],
    });
    const rootNode = makeNode(thread.id, "Parent", "idle");
    const [siblings, setSiblings] = createSignal<readonly SidebarNode[]>([
      makeNode("sib-a", "Alpha", "idle"),
      makeNode("sib-b", "Beta", "idle"),
    ]);
    const [subStatus, setSubStatus] = createSignal<"running" | "completed">("running");

    mount({
      docked: true,
      sameWorktreeThreads: siblings,
      activity: {
        runningHarnessSubagents: () => [],
        subagentTree: () => {
          const h1 = {
            ...sub(subStatus()),
            id: "h1",
            title: "Worker 1",
          };
          const h2 = {
            ...sub("running"),
            id: "h2",
            title: "Worker 2",
          };
          const activeHarness =
            subStatus() === "running"
              ? [
                  {
                    kind: "harness" as const,
                    key: "harness:t1:h1",
                    parentThreadId: "t1",
                    subagent: h1,
                    depth: 1,
                  },
                  {
                    kind: "harness" as const,
                    key: "harness:t1:h2",
                    parentThreadId: "t1",
                    subagent: h2,
                    depth: 1,
                  },
                ]
              : [
                  {
                    kind: "harness" as const,
                    key: "harness:t1:h2",
                    parentThreadId: "t1",
                    subagent: h2,
                    depth: 1,
                  },
                ];
          const completedHarness =
            subStatus() === "completed"
              ? [
                  {
                    kind: "harness" as const,
                    key: "harness:t1:h1",
                    parentThreadId: "t1",
                    subagent: h1,
                    depth: 1,
                  },
                ]
              : [];
          return {
            rootId: thread.id,
            rootTitle: "Parent",
            hasTree: true,
            activeCount: subStatus() === "running" ? 2 : 1,
            needsInput: false,
            activeEntries: [
              {
                kind: "thread",
                key: `thread:${thread.id}`,
                node: rootNode,
                depth: 0,
                isCurrent: true,
                isRoot: true,
                quiet: false,
                hostLabel: null,
              },
              ...activeHarness,
            ],
            completedEntries: completedHarness,
          };
        },
      },
    });

    const rootEl = host.firstElementChild as HTMLElement;
    const siblingLabels = () =>
      [...section("Same worktree")!.querySelectorAll("button")].map((b) => b.textContent);
    const activeSubagentLabels = () =>
      [...section("Subagents")!.querySelectorAll<HTMLButtonElement>("[data-subagent-row]")].map(
        (b) => b.textContent,
      );

    expect(siblingLabels()).toEqual(["Alpha", "Beta"]);
    expect(activeSubagentLabels()).toEqual(["Worker 1working", "Worker 2working"]);

    rootEl.dispatchEvent(new Event("pointerenter"));
    flush();
    setSiblings([makeNode("sib-b", "Beta", "working"), makeNode("sib-a", "Alpha", "idle")]);
    setSubStatus("completed");
    flush();

    expect(siblingLabels()).toEqual(["Alpha", "Betaworking"]);
    expect(activeSubagentLabels()).toEqual(["Worker 1", "Worker 2working"]);
    expect(section("Subagents")!.textContent).not.toContain("Completed");

    const alphaBtn = section("Same worktree")!.querySelector<HTMLButtonElement>("button")!;
    alphaBtn.focus();
    rootEl.dispatchEvent(new Event("pointerleave"));
    flush();

    expect(siblingLabels()).toEqual(["Alpha", "Betaworking"]);
    expect(activeSubagentLabels()).toEqual(["Worker 1", "Worker 2working"]);

    alphaBtn.blur();
    flush();
    expect(siblingLabels()).toEqual(["Betaworking", "Alpha"]);
    expect(activeSubagentLabels()).toEqual(["Worker 2working", "Worker 1"]);
    expect(section("Subagents")!.textContent).toContain("Completed");
  });

  it("holds first-subagent section visibility, keeps removed Same worktree siblings disabled with focus intact, and hides Stop on ended background tasks", async () => {
    const makeNode = (
      id: string,
      title: string,
      status: SidebarNode["effectiveStatus"],
    ): SidebarNode => ({
      thread: { ...thread, id, title },
      location: null,
      parentId: null,
      contextLabel: null,
      ownStatus: status,
      effectiveStatus: status,
      latestActivityAt: "2026-12-14T04:00:00.000Z",
      children: [],
    });
    const rootNode = makeNode(thread.id, "Parent", "idle");
    const makePr = (number: number): PrWatchRow => ({
      key: `acme/ren#${number}`,
      watchId: "pw_1",
      pr: `https://github.com/acme/ren/pull/${number}`,
      url: `https://github.com/acme/ren/pull/${number}`,
      repo: "acme/ren",
      number,
      title: `PR ${number}`,
      glyph: "open",
      word: "Checks running",
      danger: false,
      rank: 4,
      summary: [],
    });

    const [hasChild, setHasChild] = createSignal(false);
    const [siblings, setSiblings] = createSignal<readonly SidebarNode[]>([
      makeNode("sib-a", "Alpha", "idle"),
      makeNode("sib-b", "Beta", "idle"),
    ]);
    const [bgItems, setBgItems] = createSignal<ThreadBackgroundWorkItem[]>([
      {
        id: "bg-1",
        kind: "shell",
        description: "Build",
        command: "pnpm build",
        startedAt: "2026-12-14T04:00:00.000Z",
        canStop: true,
      },
    ]);
    const [prRows, setPrRows] = createSignal<readonly PrWatchRow[]>([makePr(4)]);
    const [freezeReset, setFreezeReset] = createSignal(1);
    const stopWork = vi.fn(async () => {});
    const stopPr = vi.fn(async () => {});
    const prWatchStore = {
      hostState: () => ({ loaded: true }),
      available: () => true,
      watchedPrs: () => prRows(),
      stop: stopPr,
    } as unknown as PrWatchStore;

    mount({
      freezeOrder: true,
      freezeResetKey: freezeReset,
      sameWorktreeThreads: siblings,
      prWatch: prWatchStore,
      activity: {
        runningHarnessSubagents: () => [],
        bgItems,
        stopWork,
        subagentTree: () => ({
          rootId: thread.id,
          rootTitle: "Parent",
          hasTree: hasChild(),
          activeCount: hasChild() ? 1 : 0,
          needsInput: false,
          activeEntries: [
            {
              kind: "thread",
              key: `thread:${thread.id}`,
              node: rootNode,
              depth: 0,
              isCurrent: true,
              isRoot: true,
              quiet: false,
              hostLabel: null,
            },
            ...(hasChild()
              ? [
                  {
                    kind: "harness" as const,
                    key: "harness:t1:h1",
                    parentThreadId: thread.id,
                    subagent: { ...sub("running"), id: "h1", title: "First child" },
                    depth: 1,
                  },
                ]
              : []),
          ],
          completedEntries: [],
        }),
      },
    });

    await vi.waitFor(() =>
      expect(
        section("Background")!.querySelector('[data-pr-watch-row="acme/ren#4"]'),
      ).not.toBeNull(),
    );
    expect(section("Subagents")).toBeNull();

    const alphaBtn = section("Same worktree")!.querySelector<HTMLButtonElement>("button")!;
    alphaBtn.focus();
    expect(document.activeElement).toBe(alphaBtn);

    setHasChild(true);
    setSiblings([makeNode("sib-b", "Beta", "idle")]);
    setBgItems([]);
    setPrRows([]);
    flush();

    expect(section("Subagents")).toBeNull();

    const siblingButtons = [
      ...section("Same worktree")!.querySelectorAll<HTMLButtonElement>("button"),
    ];
    expect(siblingButtons.map((b) => b.textContent)).toEqual(["Alpha", "Beta"]);
    expect(siblingButtons[0]).toBe(alphaBtn);
    expect(document.activeElement).toBe(alphaBtn);
    expect(isDisabled(alphaBtn)).toBe(true);
    expect(alphaBtn.getAttribute("data-thread-id")).toBeNull();

    expect(section("Background")!.querySelector('button[aria-label="Stop Build"]')).toBeNull();
    expect(section("Background")!.textContent).toContain("pnpm build");
    expect(stopWork).not.toHaveBeenCalled();

    const prRow = section("Background")!.querySelector<HTMLElement>(
      '[data-pr-watch-row="acme/ren#4"]',
    )!;
    expect(prRow.textContent).toContain("Completed");
    const prStop = prRow.querySelector<HTMLButtonElement>("button")!;
    expect(isDisabled(prStop)).toBe(true);
    prStop.click();
    prStop.click();
    expect(stopPr).not.toHaveBeenCalled();

    setFreezeReset(2);
    flush();
    expect(section("Subagents")).not.toBeNull();
    expect(section("Subagents")!.textContent).toContain("First child");
    expect(
      [...section("Same worktree")!.querySelectorAll<HTMLButtonElement>("button")].map(
        (b) => b.textContent,
      ),
    ).toEqual(["Beta"]);
  });

  it("renders the empty draft hint when showEmpty is enabled, swaps cleanly to draft details, and omits empty state when showEmpty is false", async () => {
    const [draft, setDraft] = createSignal<DraftSidebarInfo | null>(null);
    const [showEmpty, setShowEmpty] = createSignal(true);
    const rightSidebar: RightSidebarState = {
      host: () => null,
      remote: () => false,
      draft,
      draftTarget: () => null,
      view: {
        location: () => draft()?.location ?? null,
        isGit: () => Boolean(draft()?.location.isGit),
        baseRef: () => "origin/main",
        changes: () => ({ kind: "clean" }),
        error: () => null,
        retry: () => {},
      },
      activity: baseActivity,
      worktreeSetup: undefined,
    };
    dispose = render(
      () => (
        <RightSidebarContent
          class=""
          thread={null}
          rightSidebar={rightSidebar}
          held={false}
          docked
          showEmpty={showEmpty()}
          sameWorktreeThreads={[]}
          actions={sidebarActions}
        />
      ),
      host,
    );

    const status = host.querySelector('[role="status"]');
    expect(status?.textContent).toBe("Choose a location to see its details");
    expect(section("Location")).toBeNull();

    setShowEmpty(false);
    flush();
    expect(host.querySelector('[role="status"]')).toBeNull();

    setShowEmpty(true);
    flush();
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      "Choose a location to see its details",
    );

    setDraft({
      location: baseLoc,
      locationRecord: null,
      projectId: "p1",
      projectLabel: "ren",
      worktreeBase: null,
    });
    flush();
    expect(host.querySelector('[role="status"]')).toBeNull();
    await vi.waitUntil(() => section("Location"));
    expect(section("Git")).not.toBeNull();
  });

  it("renders Location worktree setup across running, completed, failed, blocked, and folded states with keyboard focus handoff", async () => {
    const [snapshot, setSnapshot] = createSignal<WorktreeSetupSnapshot | null>(null);
    const [folded, setFolded] = createSignal(false);
    const [starting, setStarting] = createSignal(false);
    const [rerunError, setRerunError] = createSignal<string | null>(null);
    const rerun = vi.fn(async () => {
      setStarting(true);
    });
    const onOpenSetup = vi.fn();
    const command = "pnpm install --frozen-lockfile";
    const [blockedCommands, setBlockedCommands] = createSignal([command]);
    const setup: WorktreeSetupStore = {
      worktreeId: () => "wt-1",
      state: () =>
        describeWorktreeSetup(snapshot(), {
          reran: false,
          blockedCommands: blockedCommands(),
        }),
      folded,
      blockedConfig: () => ({ kind: "ready", commands: blockedCommands() }),
      refreshBlockedConfig: () => {},
      starting,
      rerunError,
      dismiss: () => setFolded(true),
      rerun,
    };
    mount({ docked: true, worktreeSetup: setup, onOpenSetup });

    const locSection = () => section("Location")!;
    expect(locSection().querySelector("[data-worktree-setup-row]")).toBeNull();
    expect(locSection().querySelector("[data-worktree-setup-card]")).toBeNull();

    setSnapshot({
      status: "running",
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "feat/x",
        log: "",
        commands: [
          {
            index: 0,
            command: "pnpm install",
            cwd: "/w",
            status: "running",
            exitCode: null,
            log: "",
          },
        ],
      },
      error: null,
    });
    flush();
    const runningRow = await vi.waitFor(() => {
      const el = locSection().querySelector<HTMLButtonElement>(
        '[data-worktree-setup-row="running"]',
      );
      expect(el).not.toBeNull();
      return el!;
    });
    expect(runningRow.textContent).toContain("Setting up…");
    expect(runningRow.textContent).toContain("pnpm install");
    runningRow.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(onOpenSetup).toHaveBeenCalledWith(runningRow, false);
    runningRow.click();
    expect(onOpenSetup).toHaveBeenCalledWith(runningRow, true);
    expect(runningRow.querySelector("[data-tooltip]")).toBeTruthy();
    for (const command of ["x".repeat(181), "install\nbuild"]) {
      setSnapshot(
        (current) =>
          current && {
            ...current,
            detail: {
              ...current.detail,
              commands: current.detail.commands.map((item) => ({ ...item, command })),
            },
          },
      );
      flush();
      expect(runningRow.textContent).toContain(command);
      expect(runningRow.querySelector("[data-tooltip]")).toBeNull();
    }

    setSnapshot({
      status: "completed",
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "feat/x",
        log: "",
        commands: [
          {
            index: 0,
            command: "pnpm install",
            cwd: "/w",
            status: "completed",
            exitCode: 0,
            log: "done",
          },
        ],
      },
      error: null,
    });
    flush();
    const completedRow = locSection().querySelector<HTMLButtonElement>(
      '[data-worktree-setup-row="completed"]',
    )!;
    expect(completedRow).not.toBeNull();
    expect(completedRow.textContent).toContain("Setup");
    expect(completedRow.textContent).toContain("Finished");

    setSnapshot({
      status: "failed",
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "feat/x",
        log: "",
        commands: [
          {
            index: 0,
            command: "pnpm run build:daemon",
            cwd: "/w",
            status: "failed",
            exitCode: 1,
            log: "TS error",
          },
        ],
      },
      error: null,
    });
    flush();
    const failedCard = locSection().querySelector<HTMLElement>(
      '[data-worktree-setup-card="failed"]',
    )!;
    expect(failedCard).not.toBeNull();
    expect(failedCard.textContent).toContain("Setup failed");
    expect(failedCard.textContent).toContain("Exit 1");
    expect(failedCard.textContent).toContain("pnpm run build:daemon");
    const failedButtons = [...failedCard.querySelectorAll("button")].map((b) =>
      b.textContent?.trim(),
    );
    expect(failedButtons).toContain("View log");
    expect(failedButtons).not.toContain("Rerun setup");
    expect(failedButtons).not.toContain("Run setup");

    const dismissFailed = failedCard.querySelector<HTMLButtonElement>(
      'button[aria-label="Dismiss setup status"]',
    )!;
    dismissFailed.focus();
    dismissFailed.click();
    flush();
    await Promise.resolve();
    const foldedFailedRow = locSection().querySelector<HTMLButtonElement>(
      '[data-worktree-setup-row="failed"]',
    )!;
    expect(foldedFailedRow).not.toBeNull();
    expect(foldedFailedRow.textContent).toContain("Setup");
    expect(foldedFailedRow.textContent).toContain("Failed");
    expect(document.activeElement).toBe(foldedFailedRow);
    foldedFailedRow.blur();

    setFolded(false);
    setSnapshot({
      status: "blocked",
      blockedSource: {
        kind: "change_request",
        forge: "github",
        number: 42,
        headRepository: "contributor/ren",
      },
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "pr-42",
        log: "",
        commands: [],
      },
      error: null,
    });
    flush();
    const blockedCard = locSection().querySelector<HTMLElement>(
      '[data-worktree-setup-card="blocked"]',
    )!;
    expect(blockedCard).not.toBeNull();
    expect(blockedCard.textContent).toContain("Setup didn't run");
    expect(blockedCard.textContent).toContain("#42");
    expect(
      blockedCard.querySelector<HTMLElement>('[data-tooltip="contributor/ren #42"]')?.tabIndex,
    ).toBe(0);
    expect(blockedCard.querySelector("code")?.textContent).toBe(command);

    const runBtn = [...blockedCard.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Run setup",
    )!;
    runBtn.click();
    flush();
    expect(rerun).toHaveBeenCalledTimes(1);
    setRerunError("Couldn't start setup.");
    flush();
    expect(blockedCard.textContent).toContain("Couldn't start setup.");

    setBlockedCommands([]);
    setSnapshot((prev) => ({ status: "blocked", detail: prev!.detail, error: null }));
    flush();
    expect(blockedCard.textContent).toContain(t("thread.worktreeSetup.commandsSource"));
    expect(blockedCard.querySelector("code")).toBeNull();
  });

  it("defers expanding a 32px setup row into a taller card while pointer or focus stabilizes the docked sidebar", async () => {
    const [snapshot, setSnapshot] = createSignal<WorktreeSetupSnapshot | null>({
      status: "running",
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "feat/x",
        log: "",
        commands: [
          {
            index: 0,
            command: "pnpm install",
            cwd: "/w",
            status: "running",
            exitCode: null,
            log: "",
          },
        ],
      },
      error: null,
    });
    const [folded, setFolded] = createSignal(false);
    const setup: WorktreeSetupStore = {
      worktreeId: () => "wt-1",
      state: () => describeWorktreeSetup(snapshot(), { reran: false }),
      folded,
      blockedConfig: () => ({ kind: "idle" }),
      refreshBlockedConfig: () => {},
      starting: () => false,
      rerunError: () => null,
      dismiss: () => setFolded(true),
      rerun: async () => {},
    };
    mount({ docked: true, worktreeSetup: setup });
    await vi.waitFor(() =>
      expect(
        section("Location")!.querySelector('[data-worktree-setup-row="running"]'),
      ).not.toBeNull(),
    );

    const root = host.firstElementChild as HTMLElement;
    root.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
    flush();

    setSnapshot({
      status: "failed",
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "feat/x",
        log: "",
        commands: [
          {
            index: 0,
            command: "pnpm install",
            cwd: "/w",
            status: "failed",
            exitCode: 1,
            log: "err",
          },
        ],
      },
      error: null,
    });
    flush();
    expect(section("Location")!.querySelector('[data-worktree-setup-card="failed"]')).toBeNull();
    expect(section("Location")!.querySelector('[data-worktree-setup-row="failed"]')).not.toBeNull();

    root.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" }));
    flush();
    expect(
      section("Location")!.querySelector('[data-worktree-setup-card="failed"]'),
    ).not.toBeNull();

    root.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
    flush();
    section("Location")!
      .querySelector<HTMLButtonElement>('button[aria-label="Dismiss setup status"]')!
      .click();
    flush();
    expect(section("Location")!.querySelector('[data-worktree-setup-card="failed"]')).toBeNull();
    expect(section("Location")!.querySelector('[data-worktree-setup-row="failed"]')).not.toBeNull();
  });

  it("hands keyboard focus to a surviving Location button when a focused setup row unmounts on empty completion", async () => {
    const [snapshot, setSnapshot] = createSignal<WorktreeSetupSnapshot | null>({
      status: "running",
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "feat/x",
        log: "",
        commands: [
          {
            index: 0,
            command: "pnpm install",
            cwd: "/w",
            status: "running",
            exitCode: null,
            log: "",
          },
        ],
      },
      error: null,
    });
    const setup: WorktreeSetupStore = {
      worktreeId: () => "wt-1",
      state: () => describeWorktreeSetup(snapshot(), { reran: false }),
      folded: () => false,
      blockedConfig: () => ({ kind: "idle" }),
      refreshBlockedConfig: () => {},
      starting: () => false,
      rerunError: () => null,
      dismiss: () => {},
      rerun: async () => {},
    };
    mount({ docked: true, worktreeSetup: setup });
    await vi.waitFor(() =>
      expect(
        section("Location")!.querySelector('[data-worktree-setup-row="running"]'),
      ).not.toBeNull(),
    );

    const locSection = () => section("Location")!;
    const runningRow = await vi.waitFor(() => {
      const el = locSection().querySelector<HTMLButtonElement>(
        '[data-worktree-setup-row="running"]',
      );
      expect(el).not.toBeNull();
      return el!;
    });
    runningRow.focus();
    flush();
    expect(document.activeElement).toBe(runningRow);

    setSnapshot({
      status: "completed",
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "feat/x",
        log: "",
        commands: [],
      },
      error: null,
    });
    flush();
    await Promise.resolve();

    expect(locSection().querySelector("[data-worktree-setup-row]")).toBeNull();
    expect(locSection().querySelector("[data-worktree-setup-card]")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(locSection().contains(document.activeElement)).toBe(true);
  });

  it("highlights a same-tree target immediately while held, snaps leaving/entering rows, and keeps presented selection for unrelated targets", () => {
    let queued: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      queued.push(cb);
      return queued.length;
    });
    const flushFrame = () => {
      const batchCbs = queued;
      queued = [];
      for (const cb of batchCbs) cb(performance.now());
    };
    try {
      const [selectedThreadId, setSelectedThreadId] = createSignal<string | null>("t1");
      const rootNode: SidebarNode = {
        thread: { ...thread, id: "t1", title: "Captain" },
        location: null,
        parentId: null,
        contextLabel: null,
        ownStatus: "idle",
        effectiveStatus: "waiting",
        latestActivityAt: "2026-12-14T04:00:00.000Z",
        children: [],
      };
      const childNode: SidebarNode = {
        thread: { ...thread, id: "t2", title: "Focus build" },
        location: null,
        parentId: asHostKey("t1"),
        contextLabel: null,
        ownStatus: "working",
        effectiveStatus: "working",
        latestActivityAt: "2026-12-14T04:01:00.000Z",
        children: [],
      };
      mount({
        selectedThreadId,
        activity: {
          subagentTree: () => ({
            rootId: "t1",
            rootTitle: "Captain",
            hasTree: true,
            activeCount: 1,
            needsInput: false,
            activeEntries: [
              {
                kind: "thread",
                key: "thread:t1",
                node: rootNode,
                depth: 0,
                isCurrent: true,
                isRoot: true,
                quiet: false,
                hostLabel: null,
              },
              {
                kind: "thread",
                key: "thread:t2",
                node: childNode,
                depth: 1,
                isCurrent: false,
                isRoot: false,
                quiet: false,
                hostLabel: null,
              },
            ],
            completedEntries: [],
          }),
        },
      });

      const treeButtons = () => [...section("Subagents")!.querySelectorAll("button")];
      const currentLabels = () =>
        treeButtons()
          .filter((btn) => btn.getAttribute("aria-current") === "page")
          .map((btn) => btn.dataset.tooltip);
      const snappedLabels = () =>
        treeButtons()
          .filter((btn) => btn.hasAttribute("data-selection-snap"))
          .map((btn) => btn.dataset.tooltip);

      const focusButton = must(treeButtons()[0], "focusButton");
      expect(section("Started by")).toBeNull();
      expect(currentLabels()).toEqual([]);
      expect(snappedLabels()).toEqual([]);

      queued = [];
      setSelectedThreadId("t2");
      flush();
      expect(focusButton.isConnected).toBe(true);
      expect(section("Started by")).toBeNull();
      expect(currentLabels()).toEqual(["Focus build"]);
      expect(snappedLabels()).toEqual(["Focus build"]);

      flushFrame();
      flush();
      expect(snappedLabels()).toEqual(["Focus build"]);
      flushFrame();
      flush();
      expect(snappedLabels()).toEqual([]);

      setSelectedThreadId("unrelated");
      flush();
      expect(focusButton.isConnected).toBe(true);
      expect(section("Started by")).toBeNull();
      expect(currentLabels()).toEqual([]);
      expect(snappedLabels()).toEqual(["Focus build"]);
    } finally {
      rafSpy.mockRestore();
    }
  });

  it("keeps a primary child HostTag calm and neutral when viewed from a remote thread during reconnects", () => {
    const [primaryTone, setPrimaryTone] = createSignal<"connecting" | "online">("connecting");
    const remoteParent: Thread = { ...thread, id: "srv_gpu:parent", title: "Remote parent" };
    const primaryChild: SidebarNode = {
      thread: { ...thread, id: "t-primary-child", title: "Primary child" },
      parentId: asHostKey(remoteParent.id),
      children: [],
      ownStatus: "idle",
      effectiveStatus: "idle",
      contextLabel: null,
      location: null,
      latestActivityAt: "2026-12-20T00:00:00Z",
    };
    const root: SidebarNode = {
      ...primaryChild,
      thread: remoteParent,
      parentId: null,
      children: [primaryChild],
    };
    const tree = buildSubagentTree({
      nodeById: new Map([
        [remoteParent.id, root],
        [primaryChild.thread.id, primaryChild],
      ]),
      threadId: remoteParent.id,
      hostLabelFor: (id) => (id === null ? "Studio" : "GPU Box"),
    });
    mount({
      thread: () => remoteParent,
      remote: true,
      hostStatus: (id) =>
        id === null && primaryTone() === "connecting"
          ? { tone: "connecting", label: "Connecting…" }
          : { tone: "online", label: "Online" },
      activity: {
        subagents: () => [primaryChild],
        subagentTree: () => tree,
      },
    });
    flush();

    const tag = section("Subagents")!.querySelector<HTMLElement>("[data-host-tag]")!;
    expect(tag.textContent).toBe("Studio");
    expect(tag.dataset.tone).toBeUndefined();

    setPrimaryTone("online");
    flush();
    expect(tag.dataset.tone).toBeUndefined();
  });

  it("settles the schedule-cron boot gate and falls back to formatBgWorkDetail if scheduleCron fails to load", async () => {
    const getSpy = vi.spyOn(scheduleCronLazy, "getDescribeRepeats").mockReturnValue(null);
    const loadSpy = vi
      .spyOn(scheduleCronLazy, "loadDescribeRepeats")
      .mockRejectedValueOnce(new Error("chunk failed"));
    const barrier = createBootBarrier();
    const item: ThreadBackgroundWorkItem = {
      id: "heartbeat:h-fail",
      kind: "heartbeat",
      description: "Watch CI",
      startedAt: new Date(Date.now() - 60_000).toISOString(),
      canStop: true,
      schedule: {
        cadence: { type: "every", everyMs: 3_600_000 },
        nextRunAt: new Date(Date.now() + 60_000).toISOString(),
      },
    };
    const activity = {
      stoppingIds: () => ({}),
      stopWork: async () => {},
      stopError: () => null,
      clearStopError: () => {},
    };
    dispose = render(
      () => (
        <ShellContext value={{ bootBarrier: barrier } as unknown as ShellRuntime}>
          <BackgroundRows
            items={[item]}
            activity={activity}
            threadId={thread.id}
            onOpenHeartbeat={() => {}}
          />
        </ShellContext>
      ),
      host,
    );
    expect(barrier.pending()).toContain("schedule-cron");
    await vi.waitFor(() => expect(barrier.settled()).toBe(true));
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Heartbeat");

    getSpy.mockRestore();
    loadSpy.mockRestore();
  });

  it.each([false, true])(
    "bounds Background suppression to the initial wait and replaces monitors without stale Completed rows when freezeOrder=%s",
    async (freezeOrder) => {
      vi.useFakeTimers();
      const homeWf = fakePluginClient();
      const stalledPeerWf = fakePluginClient();
      const joiningPeerWf = fakePluginClient();
      const homeSw = fakePluginClient();
      const stalledPeerSw = fakePluginClient();
      const joiningPeerSw = fakePluginClient();
      const [wfHosts, setWfHosts] = createSignal([
        { serverId: "home", client: homeWf.client },
        { serverId: "srv_stalled", client: stalledPeerWf.client },
      ]);
      const [swHosts, setSwHosts] = createSignal([
        { serverId: "home", client: homeSw.client },
        { serverId: "srv_stalled", client: stalledPeerSw.client },
      ]);
      const shellTask: ThreadBackgroundWorkItem = {
        id: "shell-keep",
        kind: "shell",
        description: "Watch logs",
        startedAt: "2026-12-14T04:00:00.000Z",
        canStop: true,
      };
      const remoteMonitors: ThreadBackgroundWorkItem[] = [
        {
          id: "daemon:workflow:wf-remote",
          kind: "monitor",
          description: "Remote build",
          startedAt: "2026-12-14T04:00:00.000Z",
          canStop: true,
        },
        {
          id: "daemon:swarm:sw-remote",
          kind: "monitor",
          description: "Remote swarm",
          startedAt: "2026-12-14T04:00:00.000Z",
          canStop: true,
        },
      ];
      const [bgItems, setBgItems] = createSignal<ThreadBackgroundWorkItem[]>([
        shellTask,
        ...remoteMonitors,
      ]);
      const { wfStore, swStore, stopStores } = createRoot((stop) => ({
        wfStore: createWorkflowStore({
          hosts: wfHosts,
          primaryHostId: () => "home",
        }),
        swStore: createSwarmStore({
          hosts: swHosts,
          primaryHostId: () => "home",
        }),
        stopStores: stop,
      }));
      try {
        flush();
        homeWf.push({ runs: [] });
        homeSw.push({ runs: [] });
        flush();
        mount({
          freezeOrder,
          primaryHostId: () => asHostId("home"),
          hostLabel: (id) => (id === "srv_gpu" ? "GPU Box" : "Home"),
          swarms: swStore,
          workflows: wfStore,
          activity: { bgItems },
        });
        const unmount = dispose;
        dispose = () => {
          unmount?.();
          stopStores();
        };
        flush();

        expect(section("Workflows")).toBeNull();
        expect(section("Swarm")).toBeNull();
        expect(section("Background")).toBeNull();

        vi.advanceTimersByTime(SLOW_LOADING_DELAY_MS - 1);
        flush();
        expect(section("Background")).toBeNull();

        vi.advanceTimersByTime(1);
        flush();
        expect(section("Background")?.textContent).toContain("Watch logs");
        expect(section("Background")?.textContent).toContain("Remote build");
        expect(section("Background")?.textContent).toContain("Remote swarm");
        expect(
          section("Background")?.querySelector('button[aria-label="Stop Remote build"]'),
        ).not.toBeNull();
        expect(
          section("Background")?.querySelector('button[aria-label="Stop Remote swarm"]'),
        ).not.toBeNull();

        setWfHosts([
          { serverId: "home", client: homeWf.client },
          { serverId: "srv_stalled", client: stalledPeerWf.client },
          { serverId: "srv_gpu", client: joiningPeerWf.client },
        ]);
        setSwHosts([
          { serverId: "home", client: homeSw.client },
          { serverId: "srv_stalled", client: stalledPeerSw.client },
          { serverId: "srv_gpu", client: joiningPeerSw.client },
        ]);
        flush();
        expect(wfStore.pending("srv_gpu")).toBe(true);
        expect(swStore.pending("srv_gpu")).toBe(true);
        expect(section("Background")?.textContent).toContain("Remote build");
        expect(section("Background")?.textContent).toContain("Remote swarm");

        joiningPeerWf.push({
          runs: [
            {
              id: "wf-remote",
              originAgentId: thread.id,
              originServerId: "home",
              name: "build",
              title: "Remote build",
              description: "",
              status: "running",
              startedAt: "2026-12-14T04:00:00.000Z",
              completedCalls: 0,
              totalCalls: 1,
              cachedCallCount: 0,
              phases: [{ title: "Build", status: "running" }],
              calls: [],
            },
          ],
        });
        flush();

        await vi.waitFor(() => expect(section("Workflows")).not.toBeNull());
        expect(host.querySelectorAll('[data-workflow-id="wf-remote"]')).toHaveLength(1);
        expect(section("Workflows")?.querySelector("[data-host-tag]")?.textContent).toBe("GPU Box");
        expect(section("Background")?.textContent).toContain("Watch logs");
        expect(section("Background")?.textContent).not.toContain("Remote build");
        expect(section("Background")?.textContent).not.toContain(
          t("rightSidebar.subagents.completed"),
        );
        expect(section("Background")?.textContent).toContain("Remote swarm");

        joiningPeerSw.push({
          runs: [
            {
              id: "sw-remote",
              originAgentId: thread.id,
              originServerId: "home",
              name: "Remote swarm",
              status: "active",
              startedAt: "2026-12-14T04:00:00.000Z",
              claims: [],
              signedOffCount: 0,
              peers: [
                {
                  agentId: "p1",
                  name: "opal",
                  provider: "codex",
                  model: "gpt-5.4",
                  status: "active",
                  activity: "working",
                  unreadCount: 0,
                },
              ],
            },
          ],
        });
        flush();

        await vi.waitFor(() => expect(section("Swarm")).not.toBeNull());
        expect(host.querySelectorAll('[data-swarm-id="sw-remote"]')).toHaveLength(1);
        expect(section("Swarm")?.querySelector("[data-host-tag]")?.textContent).toBe("GPU Box");
        expect(section("Background")?.textContent).toContain("Watch logs");
        expect(section("Background")?.textContent).not.toContain("Remote build");
        expect(section("Background")?.textContent).not.toContain("Remote swarm");
        expect(section("Background")?.textContent).not.toContain(
          t("rightSidebar.subagents.completed"),
        );

        setBgItems(remoteMonitors);
        flush();
        expect(Boolean(section("Background")?.textContent?.includes("Watch logs"))).toBe(
          freezeOrder,
        );
        expect(
          Boolean(
            section("Background")?.textContent?.includes(t("rightSidebar.subagents.completed")),
          ),
        ).toBe(freezeOrder);
        expect(
          section("Background")?.querySelector('button[aria-label="Stop Watch logs"]') ?? null,
        ).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    },
  );
});

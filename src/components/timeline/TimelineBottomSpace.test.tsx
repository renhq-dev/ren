import { fakeRoutedClient } from "../../test/fakeDaemon";
import { asHostKey } from "../../lib/daemon/hostRef";
import type { RenAgent } from "@ren/client";
import { createRoot, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isDisabled } from "../../lib/interaction/inputGuards";
import { resolveWaitingActivity, type WaitingActivity } from "../../lib/threads/activeWork";
import { createOptimisticStore } from "../../lib/composer/optimistic";
import type { DaemonConnState, RoutedRenDaemonClient } from "../../lib/daemon/daemon";
import { RECONNECT_NOTICE_DELAY_MS } from "../../lib/pending";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import { REPLY_HANDOFF_MS } from "../../lib/timeline/statusRow";
import { getThreadStatusKind } from "../../lib/daemon/threads";
import { toTimelineItem } from "../../lib/timeline/timeline";
import { Timeline, type TimelineHandle } from "./Timeline";
import {
  createTimelineBlockStart,
  createTopOverlayInset,
} from "../../lib/timeline/timelineEffects";
import { groupTimelineBlocks } from "../../lib/timeline/turns";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  vi.stubGlobal("CSS", { escape: (value: string) => value, supports: () => false });
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function makeClient(items: (threadId: string) => readonly Record<string, unknown>[]) {
  let listener: ((event: Record<string, unknown>) => void) | null = null;
  let seq = 0;
  const client = fakeRoutedClient({
    agents: {
      ref: (threadId: string) => ({
        timeline: {
          subscribe: (cb: (event: Record<string, unknown>) => void) => {
            listener = cb;
            return Object.assign(
              () => {
                if (listener === cb) listener = null;
              },
              { ready: Promise.resolve() },
            );
          },
          refetch: () => {
            const list = items(threadId);
            seq = list.length;
            const entries = list.map((item, idx) => ({
              seqStart: idx + 1,
              seqEnd: idx + 1,
              timestamp: "2026-12-18T10:00:00.000Z",
              item,
            }));
            return Promise.resolve({
              epoch: "e1",
              entries,
              window: { maxSeq: entries.length },
              startCursor: entries.length > 0 ? { epoch: "e1", seq: 1 } : null,
              hasOlder: false,
              agent: { status: "idle" },
            });
          },
        },
      }),
    },
  });
  const push = (item: Record<string, unknown>) => {
    seq += 1;
    listener?.({
      type: "agent_stream",
      epoch: "e1",
      seq,
      timestamp: "2026-12-18T10:00:00.000Z",
      event: { type: "timeline", item },
    });
  };
  return Object.assign(client, { push });
}

function mount(opts: {
  client: RoutedRenDaemonClient;
  threadId: string;
  status?: () => RenAgent["status"];
  waiting?: () => WaitingActivity | null;
  bottomInset?: () => number;
  embedded?: boolean;
  optimistic?: ReturnType<typeof createOptimisticStore>;
  onReadyChange?: (id: string | null) => void;
  connState?: () => DaemonConnState;
  hostOffline?: () => string | null;
  onOpenHosts?: (opener: HTMLElement) => void;
  onFork?: () => Promise<void>;
  searchOpen?: () => boolean;
  handleRef?: (handle: TimelineHandle | null) => void;
}) {
  dispose = render(
    () => (
      <Timeline
        embedded={opts.embedded}
        client={opts.client}
        threadId={opts.threadId}
        thread={{ status: opts.status?.() ?? "idle" } as RenAgent}
        waitingActivity={opts.waiting?.() ?? null}
        optimistic={opts.optimistic}
        onReadyChange={opts.onReadyChange}
        connState={opts.connState?.() ?? "connected"}
        hostOffline={opts.hostOffline?.() ?? null}
        onOpenHosts={opts.onOpenHosts ?? (() => {})}
        bottomInset={opts.bottomInset?.() ?? 108}
        searchOpen={opts.searchOpen?.() ?? false}
        handleRef={opts.handleRef}
        onCloseSearch={() => {}}
        isMobile={false}
        refresh={null}
        historyDiverged={false}
        onDismissHistoryDiverged={() => {}}
        onRewind={() => Promise.resolve()}
        onFork={opts.onFork ?? (() => Promise.resolve())}
      />
    ),
    host,
  );
}

describe("Timeline bottom space and node stability", () => {
  it("coalesces overlay churn and resyncs after the timeline returns onstage", async () => {
    const frames = stubFrames();
    let resize!: () => void;
    vi.stubGlobal(
      "ResizeObserver",
      class extends ResizeObserver {
        constructor(callback: ResizeObserverCallback) {
          super(callback);
          resize = () => callback([], this);
        }
      },
    );
    const main = document.createElement("main");
    const wrap = document.createElement("div");
    const scroll = document.createElement("div");
    const notice = document.createElement("div");
    notice.dataset.floatingNotice = "";
    wrap.append(scroll);
    main.append(wrap, notice);
    host.append(main);
    const read = vi.spyOn(scroll, "getBoundingClientRect");
    const measureBottom = vi.fn(() => 80);
    const [bottomInset, setBottomInset] = createSignal(10);
    createRoot((stop) => {
      dispose = stop;
      createTopOverlayInset({
        scrollEl: () => scroll,
        overlayLayerEl: () => undefined,
        bottomInset,
        measureBottom,
      });
    });
    expect(measureBottom).toHaveBeenCalledTimes(1);
    notice.append("one");
    await Promise.resolve();
    notice.append("two");
    await Promise.resolve();
    resize();
    setBottomInset(40);
    expect([read.mock.calls.length, frames.pending()]).toEqual([1, 1]);
    frames.flush();
    expect(measureBottom).toHaveBeenCalledTimes(2);
    wrap.dataset.offstage = "";
    await Promise.resolve();
    frames.flush();
    scroll.setAttribute("inert", "");
    delete wrap.dataset.offstage;
    await Promise.resolve();
    resize();
    frames.flush();
    expect(read).toHaveBeenCalledTimes(2);
    scroll.removeAttribute("inert");
    await Promise.resolve();
    frames.flush();
    expect(measureBottom).toHaveBeenCalledTimes(3);
    wrap.remove();
    await Promise.resolve();
    frames.flush();
    expect(read).toHaveBeenCalledTimes(3);
    main.append(wrap);
    await Promise.resolve();
    frames.flush();
    expect(measureBottom).toHaveBeenCalledTimes(4);
    resize();
    dispose?.();
    dispose = null;
    expect(frames.pending()).toBe(0);
  });

  it("mounts a fresh tail immediately and keeps live rows through prepends, search and a cached return", async () => {
    const frames = stubFrames();
    const [thread, select] = createSignal("heavy-tail");
    const [searchOpen, setSearchOpen] = createSignal(false);
    const client = makeClient((id) =>
      Array.from({ length: id === "light-tail" ? 1 : 40 }, (_, i) => ({
        type: "user_message",
        text: id + i,
        messageId: id + i,
      })),
    );
    mount({
      client,
      get threadId() {
        return thread();
      },
      searchOpen,
    });
    const rows = () => host.querySelectorAll("[data-user-message]");
    await vi.waitFor(() => expect(host.textContent).toContain("heavy-tail39"));
    const last = rows()[rows().length - 1];
    const initial = rows().length;
    expect(initial).toBeLessThan(40);
    client.push({ type: "user_message", text: "just sent", messageId: "live-1" });
    frames.flush();
    expect(rows().length).toBeGreaterThan(initial + 1);
    expect(rows().length).toBeLessThan(41);
    expect(last?.isConnected).toBe(true);
    expect(host.textContent).toContain("just sent");
    setSearchOpen(true);
    await Promise.resolve();
    expect(rows()).toHaveLength(41);
    expect(last?.isConnected).toBe(true);
    setSearchOpen(false);
    select("light-tail");
    await vi.waitFor(() => expect(host.textContent).toContain("light-tail0"));
    frames.flush();
    select("heavy-tail");
    expect(host.textContent).toContain("heavy-tail39");
    expect(rows().length).toBeLessThan(40);
    select("light-tail");
    await Promise.resolve();
    frames.flush();
    expect(rows()).toHaveLength(1);
    expect(host.textContent).toContain("light-tail0");
  });

  it("pins prepend frames, preserves a reader's offset, and flushes on scroll", async () => {
    const frames = stubFrames();
    const blocks = groupTimelineBlocks(
      Array.from({ length: 40 }, (_, i) =>
        toTimelineItem({ type: "user_message", text: String(i) }, String(i)),
      ),
    );
    let pinned = true;
    const stick = vi.fn();
    const holdOffset = vi.fn((update: () => void) => update());
    const [threadId, select] = createSignal("a");
    const start = createRoot((stop) => {
      dispose = stop;
      return createTimelineBlockStart({
        blocks: () => blocks,
        renderedThreadId: () => "a",
        threadId,
        searchOpen: () => false,
        loadingOlder: () => false,
        scrollEl: () => host,
        view: { isStuck: () => pinned, stick, holdOffset },
      });
    });
    await Promise.resolve();
    const initial = start();
    frames.flush();
    expect(stick).toHaveBeenCalledOnce();
    const next = start();
    expect(next).toBeLessThan(initial);
    select("b");
    expect(frames.pending()).toBe(0);
    expect(start()).toBe(next);
    select("a");
    await Promise.resolve();
    pinned = false;
    frames.flush();
    expect(start()).toBeLessThan(next);
    expect(start()).toBeGreaterThan(0);
    expect(holdOffset).toHaveBeenCalledOnce();
    host.dispatchEvent(new Event("scroll"));
    expect(start()).toBe(0);
    expect(holdOffset).toHaveBeenCalledTimes(2);
    expect(frames.pending()).toBe(0);
  });

  it("hands over one handle that reads sent prompts and focuses search, and takes it back on unmount", async () => {
    const handles: (TimelineHandle | null)[] = [];
    const [searchOpen, setSearchOpen] = createSignal(false);
    const client = makeClient(() => [{ type: "user_message", text: "Hello", messageId: "u1" }]);
    mount({
      client,
      threadId: "t-prompts",
      searchOpen,
      handleRef: (handle) => handles.push(handle),
    });
    const [handle] = handles;
    await vi.waitFor(() =>
      expect(handle!.readSentPrompts("t-prompts", 0)?.prompts).toEqual([
        { text: "Hello", origin: { primaryHostId: null, sourceHostId: "" } },
      ]),
    );
    expect(handle!.readSentPrompts("t-2", 0)).toBeNull();

    setSearchOpen(true);
    const input = await vi.waitFor(() => {
      const field = host.querySelector<HTMLInputElement>('input[aria-label="Find in thread"]');
      expect(field).not.toBeNull();
      return field!;
    });
    input.blur();
    handle!.focusSearch();
    expect(document.activeElement).toBe(input);

    dispose!();
    dispose = null;
    expect(handles).toEqual([handle, null]);
  });

  it("keeps Fork enabled through a brief reconnect without forking, then disables it on a longer one", async () => {
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const onFork = vi.fn(() => Promise.resolve());
    const client = makeClient(() => [
      { type: "user_message", text: "Hello", messageId: "u1" },
      { type: "assistant_message", text: "Hi", messageId: "a1" },
    ]);
    mount({ client, threadId: "t-fork", connState, onFork });
    const fork = () =>
      [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Fork from here"]')].at(-1)!;
    await vi.waitFor(() => expect(isDisabled(fork())).toBe(false));

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    setConnState("reconnecting");
    expect(isDisabled(fork())).toBe(false);
    fork().click();
    await vi.advanceTimersByTimeAsync(0);
    expect(onFork).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Reconnect before forking");

    await vi.advanceTimersByTimeAsync(RECONNECT_NOTICE_DELAY_MS);
    expect(isDisabled(fork())).toBe(true);
    setConnState("connected");
    expect(isDisabled(fork())).toBe(false);
  });

  it("applies dock clearance, renders dedicated bottom TurnStatusRow, keeps workingSlot 2-state, and updates aria-live without timer", async () => {
    const [status, setStatus] = createSignal<RenAgent["status"]>("running");
    const [waiting, setWaiting] = createSignal<WaitingActivity | null>(null);
    const [bottomInset, setBottomInset] = createSignal(108);
    const client = makeClient(() => [{ type: "user_message", text: "Hello", messageId: "u1" }]);
    mount({ client, threadId: "t-clearance", status, waiting, bottomInset });

    const scroll = host.querySelector<HTMLElement>("[data-timeline-scroll]")!;
    const clearance = await vi.waitFor(() => {
      const el = scroll.querySelector<HTMLElement>(":scope > [aria-hidden='true']");
      expect(el).not.toBeNull();
      return el!;
    });
    expect(scroll.style.getPropertyValue("--timeline-clearance")).toBe("");
    expect(clearance).not.toBe(scroll);
    expect(clearance.style.getPropertyValue("--timeline-clearance")).toBe(
      "max(84px, calc(108px + var(--timeline-tail-gap) - var(--composer-lift, 0px)))",
    );
    setBottomInset(164);
    expect(scroll.style.getPropertyValue("--timeline-clearance")).toBe("");
    expect(clearance.style.getPropertyValue("--timeline-clearance")).toBe(
      "max(84px, calc(164px + var(--timeline-tail-gap) - var(--composer-lift, 0px)))",
    );
    const live = host.querySelector<HTMLElement>("[aria-live='polite']")!;
    expect(live.closest("[data-working-status]")).toBeNull();

    await vi.waitFor(() => {
      const turnRow = host.querySelector<HTMLElement>("[data-working-status]");
      expect(turnRow?.textContent).toContain("Starting…");
      expect(turnRow?.hasAttribute("data-arrive")).toBe(false);
      expect(host.querySelector("[data-slot]")?.getAttribute("data-slot")).toBe("idle");
      expect(live.textContent).toBe("Starting…");
    });

    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
    });
    client.push({ type: "assistant_message", text: "Streaming reply", messageId: "a1" });
    vi.advanceTimersToNextFrame();
    await vi.advanceTimersByTimeAsync(REPLY_HANDOFF_MS);
    expect(host.querySelector("[data-slot]")?.getAttribute("data-slot")).toBe("reserve");

    setStatus("idle");
    await vi.waitFor(() => {
      expect(host.querySelector("[data-slot]")?.getAttribute("data-slot")).toBe("idle");
      expect(live.textContent).toBe("");
    });

    setWaiting({
      label: "Waiting on 1 subagent…",
      parts: ["1 subagent"],
      startedAtMs: Date.now(),
      targets: { threadIds: ["c1"], harnessSubagentIds: [], bgItemIds: [] },
      target: { kind: "menu" as const },
    });
    await vi.waitFor(() =>
      expect(host.querySelector("[data-working-status]")?.textContent).toContain(
        "Waiting on 1 subagent…",
      ),
    );
    expect(host.querySelectorAll("[aria-live='polite']")).toHaveLength(1);
    expect(host.querySelector("[aria-live='polite']")).toBe(live);
  });

  it("centers empty states below the top bar and open search on the main stage, and in the whole frame when embedded", async () => {
    const [searchOpen, setSearchOpen] = createSignal(false);
    const [bottomInset, setBottomInset] = createSignal(108);
    const client = makeClient(() => []);
    const emptyState = () =>
      vi.waitFor(() => {
        const title = [...host.querySelectorAll("p")].find(
          (el) => el.textContent === "No messages yet",
        );
        expect(title).toBeDefined();
        return title!.parentElement!;
      });
    const wrapTopInset = () =>
      host
        .querySelector<HTMLElement>("[data-context-scope]")!
        .style.getPropertyValue("--canvas-top-inset");

    mount({ client, threadId: "t-empty", searchOpen });
    const pane = await emptyState();
    expect(pane.style.getPropertyValue("--canvas-bottom-inset")).toBe("108px");
    expect(wrapTopInset()).toBe("");
    expect(pane.style.getPropertyValue("--canvas-top-inset")).toBe("var(--bar-inset, 0px)");
    setSearchOpen(true);
    expect(wrapTopInset()).toBe("");
    expect(pane.style.getPropertyValue("--canvas-top-inset")).toBe(
      "calc(var(--bar-inset, 0px) + 52px)",
    );
    setSearchOpen(false);
    expect(wrapTopInset()).toBe("");
    expect(pane.style.getPropertyValue("--canvas-top-inset")).toBe("var(--bar-inset, 0px)");
    dispose!();
    dispose = null;

    mount({ client, threadId: "t-embedded", embedded: true, bottomInset });
    const embeddedPane = await emptyState();
    expect(wrapTopInset()).toBe("");
    expect(embeddedPane.style.getPropertyValue("--canvas-bottom-inset")).toBe("");
    expect(embeddedPane.style.getPropertyValue("--canvas-top-inset")).toBe("");
    const embeddedScroll = host.querySelector<HTMLElement>("[data-timeline-scroll]")!;
    const embeddedClearance = embeddedScroll.querySelector<HTMLElement>(
      ":scope > [aria-hidden='true']",
    )!;
    expect(embeddedClearance).not.toBeNull();
    expect(embeddedScroll.style.getPropertyValue("--timeline-clearance")).toBe("");
    expect(embeddedClearance.style.getPropertyValue("--timeline-clearance")).toBe(
      "calc(108px + var(--timeline-tail-gap) + var(--peek-safe-bottom, 0px))",
    );
    setBottomInset(0);
    expect(embeddedClearance.style.getPropertyValue("--timeline-clearance")).toBe(
      "calc(var(--timeline-tail-gap) + var(--peek-safe-bottom, 0px))",
    );
  });

  it("scopes --canvas-top-inset to offline, loading, and error canvas panes instead of .wrap", async () => {
    const [searchOpen, setSearchOpen] = createSignal(false);
    const [hostOffline, setHostOffline] = createSignal<string | null>("Host offline");
    let rejectRefetch!: (err: Error) => void;
    const client = fakeRoutedClient({
      agents: {
        ref: () => ({
          timeline: {
            subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
            refetch: () =>
              new Promise((_resolve, reject) => {
                rejectRefetch = reject;
              }),
          },
        }),
      },
    });
    const wrapTopInset = () =>
      host
        .querySelector<HTMLElement>("[data-context-scope]")!
        .style.getPropertyValue("--canvas-top-inset");

    const onOpenHosts = vi.fn();
    const handles: (TimelineHandle | null)[] = [];
    mount({
      client,
      threadId: "t-offline",
      searchOpen,
      hostOffline,
      onOpenHosts,
      handleRef: (handle) => handles.push(handle),
    });
    const offlinePane = await vi.waitFor(() => {
      const title = [...host.querySelectorAll("p")].find((el) => el.textContent === "Host offline");
      expect(title).toBeDefined();
      return title!.parentElement!;
    });
    expect(wrapTopInset()).toBe("");
    expect(handles[0]?.offlinePaneOpen()).toBe(true);
    const action = offlinePane.querySelector("button")!;
    action.click();
    expect(onOpenHosts).toHaveBeenCalledExactlyOnceWith(action);
    expect(offlinePane.style.getPropertyValue("--canvas-top-inset")).toBe("var(--bar-inset, 0px)");
    setSearchOpen(true);
    expect(wrapTopInset()).toBe("");
    expect(offlinePane.style.getPropertyValue("--canvas-top-inset")).toBe(
      "calc(var(--bar-inset, 0px) + 52px)",
    );

    setHostOffline(null);
    expect(handles[0]?.offlinePaneOpen()).toBe(false);
    const loadingPane = await vi.waitFor(() => {
      const el = host.querySelector<HTMLElement>('[aria-busy="true"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(wrapTopInset()).toBe("");
    expect(loadingPane.style.getPropertyValue("--canvas-top-inset")).toBe(
      "calc(var(--bar-inset, 0px) + 52px)",
    );
    setSearchOpen(false);
    expect(loadingPane.style.getPropertyValue("--canvas-top-inset")).toBe("var(--bar-inset, 0px)");

    rejectRefetch(new Error("Load failed"));
    const errorPane = await vi.waitFor(() => {
      const title = [...host.querySelectorAll("p")].find(
        (el) => el.textContent === "Couldn't load thread",
      );
      expect(title).toBeDefined();
      return title!.parentElement!;
    });
    expect(wrapTopInset()).toBe("");
    expect(errorPane.style.getPropertyValue("--canvas-top-inset")).toBe("var(--bar-inset, 0px)");
    setSearchOpen(true);
    expect(errorPane.style.getPropertyValue("--canvas-top-inset")).toBe(
      "calc(var(--bar-inset, 0px) + 52px)",
    );
  });

  it("keeps the exact same TurnStatusRow DOM node across ackSend, server user echo, and first tool call", async () => {
    const optimistic = createOptimisticStore();
    const [status, setStatus] = createSignal<RenAgent["status"]>("idle");
    const client = makeClient(() => [{ type: "user_message", text: "Older", messageId: "u0" }]);
    mount({ client, threadId: "t-1", status, optimistic });
    await vi.waitFor(() => expect(host.textContent).toContain("Older"));

    optimistic.startSend({
      id: "client-s1",
      threadId: "t-1",
      startWorking: true,
      item: toTimelineItem(
        { type: "user_message", text: "direct", clientMessageId: "client-s1" },
        "user:client-s1",
      ),
    });
    const turnRow = await vi.waitUntil(() =>
      host.querySelector<HTMLElement>("[data-working-status]"),
    );
    const pill = turnRow.querySelector("[class*='pill']")!;
    const shimmer = turnRow.querySelector("[data-shimmer]")!;

    optimistic.ackSend("t-1", "client-s1");
    setStatus("running");
    client.push({
      type: "user_message",
      text: "direct",
      clientMessageId: "client-s1",
      messageId: "client-s1",
    });
    await vi.waitFor(() => expect(optimistic.messagesFor("t-1")).toHaveLength(0));
    expect(host.querySelector("[data-working-status]")).toBe(turnRow);

    client.push({ type: "tool_call", callId: "c1", name: "Read", status: "running" });
    await vi.waitFor(() => expect(host.querySelector("[data-single-step]")).not.toBeNull());
    expect(host.querySelector("[data-working-status]")).toBe(turnRow);
    expect(turnRow.querySelector("[class*='pill']")).toBe(pill);
    expect(turnRow.querySelector("[data-shimmer]")).toBe(shimmer);
    expect(turnRow.textContent).toContain("Working…");
  });

  it("balances workingSlot using real resolveWaitingActivity across ordinary replies, error-tail turn_failed, and running-subagent completion", async () => {
    const [status, setStatus] = createSignal<RenAgent["status"]>("running");
    const [subagents, setSubagents] = createSignal<SidebarNode[]>([]);
    const makeNode = (s: RenAgent["status"], children: SidebarNode[]): SidebarNode => {
      const thread = {
        id: "t-1",
        title: "parent",
        status: s,
        provider: "codex",
        model: "gpt-6.3-astra",
      } as RenAgent;
      const ownStatus = getThreadStatusKind(thread);
      return {
        thread,
        location: null,
        parentId: null,
        contextLabel: null,
        ownStatus,
        effectiveStatus: ownStatus,
        latestActivityAt: "2026-12-18T10:00:00.000Z",
        children,
      };
    };
    const waiting = () =>
      resolveWaitingActivity(
        makeNode(status(), subagents()),
        [],
        [],
        subagents().map((node) => ({ threadId: node.thread.id, name: "", node })),
      );
    const client = makeClient(() => [{ type: "user_message", text: "Hello", messageId: "u1" }]);
    mount({ client, threadId: "t-working", status, waiting });

    await vi.waitFor(() => {
      expect(host.querySelector("[data-working-status]")?.textContent).toContain("Starting…");
      expect(host.querySelector("[data-slot]")?.getAttribute("data-slot")).toBe("idle");
    });

    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
    });
    client.push({ type: "assistant_message", text: "Normal reply.", messageId: "a0" });
    vi.advanceTimersToNextFrame();
    await vi.advanceTimersByTimeAsync(REPLY_HANDOFF_MS);
    expect(host.querySelector("[data-slot]")?.getAttribute("data-slot")).toBe("reserve");

    setStatus("idle");
    await vi.waitFor(() => {
      expect(host.querySelector("[data-working-status]")).toBeNull();
      expect(host.querySelector("[data-slot]")?.getAttribute("data-slot")).toBe("idle");
      expect(host.querySelector('button[aria-label="Copy message"]')).not.toBeNull();
    });

    client.push({ type: "user_message", text: "Run build", messageId: "u2" });
    client.push({ type: "error", message: "Command exited 1" });
    setStatus("running");
    await vi.waitFor(() => {
      expect(host.querySelector("[data-working-status]")?.textContent).toContain("Thinking…");
      expect(host.querySelector("[data-slot]")?.getAttribute("data-slot")).toBe("idle");
    });

    setStatus("error");
    await vi.waitFor(() => {
      expect(host.querySelector("[data-working-status]")).toBeNull();
      expect(host.querySelector("[data-slot]")?.getAttribute("data-slot")).toBe("reserve");
    });

    const child: SidebarNode = {
      thread: {
        id: "c1",
        title: "worker",
        status: "running",
        provider: "codex",
        model: "gpt-6.3-astra",
      } as RenAgent,
      location: null,
      parentId: asHostKey("t-1"),
      contextLabel: null,
      ownStatus: "working",
      effectiveStatus: "working",
      latestActivityAt: "2026-12-18T10:00:00.000Z",
      children: [],
    };
    setSubagents([child]);
    setStatus("running");
    client.push({ type: "assistant_message", text: "Delegated work.", messageId: "a1" });
    vi.advanceTimersToNextFrame();
    await vi.advanceTimersByTimeAsync(REPLY_HANDOFF_MS);
    expect(host.querySelector("[data-working-status]")).toBeNull();
    expect(host.querySelector("[data-slot]")?.getAttribute("data-slot")).toBe("reserve-double");

    setStatus("idle");
    await vi.waitFor(() => {
      expect(host.querySelector("[data-working-status]")?.textContent).toContain(
        "Waiting on worker…",
      );
      expect(host.querySelector("[data-slot]")?.getAttribute("data-slot")).toBe("idle");
      expect(
        host.querySelectorAll('button[aria-label="Copy message"]').length,
      ).toBeGreaterThanOrEqual(2);
    });
  });

  it("places Scroll to latest after the timeline scroll region and focuses the scroll region on keyboard activation", async () => {
    const client = makeClient(() => [
      { type: "user_message", text: "First", messageId: "u1" },
      { type: "assistant_message", text: "Reply", messageId: "a1" },
    ]);
    const onReadyChange = vi.fn();
    mount({ client, threadId: "t-scroll", onReadyChange });
    await vi.waitFor(() => expect(onReadyChange).toHaveBeenCalledWith("t-scroll"));
    expect(host.textContent).toContain("Reply");

    const scroll = host.querySelector<HTMLDivElement>("[data-timeline-scroll]")!;
    Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 2000 });
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 500 });
    scroll.scrollTop = 0;
    scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
    scroll.dispatchEvent(new Event("scroll"));
    const jumpBtn = await vi.waitUntil(() =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Scroll to latest"]'),
    );
    expect(jumpBtn).not.toBeNull();
    expect(
      Boolean(scroll.compareDocumentPosition(jumpBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    jumpBtn.focus();
    jumpBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect(document.activeElement).toBe(scroll);
  });

  it("updates --timeline-scroll-pad-top for dynamically mounted nested floating notices under main without capping at 50% and bumps --timeline-scroll-pad-bottom for jumpBtn", async () => {
    const main = document.createElement("main");
    const edge = document.createElement("div");
    const inner = document.createElement("div");
    const timelineSlot = document.createElement("div");
    inner.append(timelineSlot);
    edge.append(inner);
    main.append(edge);
    document.body.append(main);

    const client = makeClient(() => [{ type: "user_message", text: "Hi", messageId: "u1" }]);
    const [bottomInset, setBottomInset] = createSignal(140);
    dispose = render(
      () => (
        <Timeline
          client={client}
          threadId="t1"
          thread={{ status: "idle" } as RenAgent}
          connState="connected"
          bottomInset={bottomInset()}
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
      timelineSlot,
    );
    await vi.waitFor(() => expect(timelineSlot.textContent).toContain("Hi"));

    const scroll = timelineSlot.querySelector<HTMLDivElement>("[data-timeline-scroll]")!;
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 400 });
    vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 400));

    const noticeWrap = document.createElement("div");
    const notice = document.createElement("div");
    notice.setAttribute("data-floating-notice", "");
    vi.spyOn(notice, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 12, 500, 232));
    noticeWrap.append(notice);
    inner.append(noticeWrap);

    await vi.waitFor(() =>
      expect(scroll.style.getPropertyValue("--timeline-scroll-pad-top")).toContain("212px"),
    );

    setBottomInset(60);
    await vi.waitFor(() =>
      expect(scroll.style.getPropertyValue("--timeline-scroll-pad-top")).toContain("244px"),
    );

    Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 2000 });
    scroll.scrollTop = 0;
    scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
    scroll.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() =>
      expect(scroll.style.getPropertyValue("--timeline-scroll-pad-bottom")).toContain("+ 36px"),
    );
    main.remove();
  });

  it("rebinds to main when Timeline mounts before attachment and ignores shell/main inert during boot or drawer open", async () => {
    const shell = document.createElement("div");
    shell.setAttribute("inert", "");
    const main = document.createElement("main");
    main.setAttribute("inert", "");
    const inner = document.createElement("div");
    const detachedSlot = document.createElement("div");
    main.append(inner);
    shell.append(main);
    document.body.append(shell);

    const client = makeClient(() => [{ type: "user_message", text: "Cold boot", messageId: "u1" }]);
    dispose = render(
      () => (
        <Timeline
          client={client}
          threadId="t-cold"
          thread={{ status: "idle" } as RenAgent}
          connState="connected"
          bottomInset={108}
          searchOpen={false}
          onCloseSearch={() => {}}
          isMobile
          refresh={null}
          historyDiverged={false}
          onDismissHistoryDiverged={() => {}}
          onRewind={() => Promise.resolve()}
          onFork={() => Promise.resolve()}
        />
      ),
      detachedSlot,
    );

    inner.append(detachedSlot);
    const scroll = detachedSlot.querySelector<HTMLDivElement>("[data-timeline-scroll]")!;
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 844 });
    vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 390, 844));

    const noticeWrap = document.createElement("div");
    const notice = document.createElement("div");
    notice.setAttribute("data-floating-notice", "");
    vi.spyOn(notice, "getBoundingClientRect").mockReturnValue(new DOMRect(16, 60, 358, 50));
    noticeWrap.append(notice);
    inner.append(noticeWrap);

    await vi.waitFor(() =>
      expect(scroll.style.getPropertyValue("--timeline-scroll-pad-top")).toContain("110px"),
    );
    shell.remove();
  });
});

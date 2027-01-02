import { makeToolCall } from "../../test/builders";
import type { AgentTimelineItem } from "@ren/protocol/agent-types";
import { fakeRoutedClient } from "../../test/fakeDaemon";
import { asHostKey } from "../../lib/daemon/hostRef";
import type { Thread } from "../../lib/daemon/domain";
import { flush as flushSync, flush, createRoot, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isDisabled } from "../../lib/interaction/inputGuards";
import { resolveWaitingActivity, type WaitingActivity } from "../../lib/threads/activeWork";
import { createOptimisticStore } from "../../lib/composer/optimistic";
import type { DaemonConnState, RoutedRenDaemonClient } from "../../lib/daemon/daemon";
import { RECONNECT_NOTICE_DELAY_MS } from "../../lib/pending";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import { REPLY_HANDOFF_MS } from "../../lib/timeline/timelineActivity";
import { getThreadStatusKind } from "../../lib/daemon/threads";
import { toTimelineItem } from "../../lib/timeline/timeline";
import { Timeline, type TimelineHandle } from "./Timeline";
import {
  createTopOverlayStack,
  resolveTimelineJumpTarget,
} from "../../lib/timeline/timelineEffects";
import { showsJumpPill } from "../../lib/motion/scrollAnchor";
import { createKeyboardFlight, readTranslateY } from "../../lib/platform/keyboardFlight";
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

function makeClient(items: (threadId: string) => readonly AgentTimelineItem[]) {
  let listener: ((event: Record<string, unknown>) => void) | null = null;
  let seq = 0;
  const client = fakeRoutedClient({
    threads: {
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
  const push = (item: AgentTimelineItem) => {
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
  status?: () => Thread["status"];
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
  topOverlays?: ReturnType<typeof createTopOverlayStack>;
  handleRef?: (handle: TimelineHandle | null) => void;
}) {
  dispose = render(
    () => (
      <Timeline
        embedded={opts.embedded}
        client={opts.client}
        threadId={opts.threadId}
        thread={{ status: opts.status?.() ?? "idle" } as Thread}
        waitingActivity={opts.waiting?.() ?? null}
        optimistic={opts.optimistic}
        onReadyChange={opts.onReadyChange}
        connState={opts.connState?.() ?? "connected"}
        hostOffline={opts.hostOffline?.() ?? null}
        onOpenHosts={opts.onOpenHosts ?? (() => {})}
        bottomInset={opts.bottomInset?.() ?? 108}
        searchOpen={opts.searchOpen?.() ?? false}
        {...(opts.topOverlays ? { topOverlays: opts.topOverlays } : {})}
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
  it("tracks the tallest visible notice and releases its space on exit or unmount", () => {
    const observers = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private callback: ResizeObserverCallback;
        constructor(callback: ResizeObserverCallback) {
          this.callback = callback;
        }
        observe(el: Element) {
          observers.set(el, this.callback);
        }
        disconnect() {
          for (const [el, callback] of observers) {
            if (callback === this.callback) observers.delete(el);
          }
        }
      },
    );
    const overlays = createTopOverlayStack();
    const first = document.createElement("div");
    const second = document.createElement("div");
    const [visible, setVisible] = createSignal(true);
    const refs = createRoot((stop) => {
      dispose = stop;
      return {
        first: overlays.createObserver(visible),
        second: overlays.createObserver(() => true),
      };
    });
    refs.first(first);
    refs.second(second);
    flush();
    const resize = (el: Element, height: number) =>
      observers.get(el)!(
        [
          {
            target: el,
            borderBoxSize: [{ blockSize: height, inlineSize: 100 }],
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      );
    resize(first, 42);
    resize(second, 64);
    flush();
    expect(overlays.height()).toBe(64);
    resize(first, 88);
    flush();
    expect(overlays.height()).toBe(88);
    setVisible(false);
    flush();
    expect(overlays.height()).toBe(64);
    dispose?.();
    dispose = null;
    flush();
    expect(overlays.height()).toBe(0);
    expect(observers.size).toBe(0);
  });

  it("mounts the full page at once and keeps live rows through search and a cached return", async () => {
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
    expect(rows()).toHaveLength(40);
    client.push({ type: "user_message", text: "just sent", messageId: "live-1" });
    frames.flush();
    expect(rows()).toHaveLength(41);
    expect(last?.isConnected).toBe(true);
    expect(host.textContent).toContain("just sent");
    setSearchOpen(true);
    await Promise.resolve();
    expect(rows()).toHaveLength(41);
    expect(last?.isConnected).toBe(true);
    setSearchOpen(false);
    select("light-tail");
    flushSync();
    await vi.waitFor(() => expect(host.textContent).toContain("light-tail0"));
    frames.flush();
    select("heavy-tail");
    flushSync();
    expect(host.textContent).toContain("heavy-tail39");
    expect(rows()).toHaveLength(41);
    select("light-tail");
    flushSync();
    await Promise.resolve();
    frames.flush();
    expect(rows()).toHaveLength(1);
    expect(host.textContent).toContain("light-tail0");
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
    flush();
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
    flush();
    expect(isDisabled(fork())).toBe(false);
    fork().click();
    await vi.advanceTimersByTimeAsync(0);
    expect(onFork).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Reconnect before forking");

    await vi.advanceTimersByTimeAsync(RECONNECT_NOTICE_DELAY_MS);
    expect(isDisabled(fork())).toBe(true);
    setConnState("connected");
    flush();
    expect(isDisabled(fork())).toBe(false);
  });

  it("applies dock clearance, renders dedicated bottom TurnStatusRow, keeps workingSlot 2-state, and updates aria-live without timer", async () => {
    const [status, setStatus] = createSignal<Thread["status"]>("running");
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
      scroll.style.getPropertyValue("scroll-padding-bottom"),
    );
    const initialClearance = clearance.style.getPropertyValue("--timeline-clearance");
    setBottomInset(164);
    flush();
    expect(scroll.style.getPropertyValue("--timeline-clearance")).toBe("");
    expect(clearance.style.getPropertyValue("--timeline-clearance")).toBe(
      scroll.style.getPropertyValue("scroll-padding-bottom"),
    );
    expect(clearance.style.getPropertyValue("--timeline-clearance")).not.toBe(initialClearance);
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
    flush();
    expect(wrapTopInset()).toBe("");
    expect(pane.style.getPropertyValue("--canvas-top-inset")).toBe(
      "calc(var(--bar-inset, 0px) + 52px)",
    );
    setSearchOpen(false);
    flush();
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
      embeddedScroll.style.getPropertyValue("scroll-padding-bottom"),
    );
    const initialClearance = embeddedClearance.style.getPropertyValue("--timeline-clearance");
    setBottomInset(0);
    flush();
    expect(embeddedClearance.style.getPropertyValue("--timeline-clearance")).not.toBe(
      initialClearance,
    );
    expect(embeddedClearance.style.getPropertyValue("--timeline-clearance")).toBe(
      embeddedScroll.style.getPropertyValue("scroll-padding-bottom"),
    );
  });

  it("scopes --canvas-top-inset to offline, loading, and error canvas panes instead of .wrap", async () => {
    const [searchOpen, setSearchOpen] = createSignal(false);
    const [hostOffline, setHostOffline] = createSignal<string | null>("Host offline");
    let rejectRefetch!: (err: Error) => void;
    const client = fakeRoutedClient({
      threads: {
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
    flushSync();
    flush();
    expect(onOpenHosts).toHaveBeenCalledExactlyOnceWith(action);
    expect(offlinePane.style.getPropertyValue("--canvas-top-inset")).toBe("var(--bar-inset, 0px)");
    setSearchOpen(true);
    flush();
    expect(wrapTopInset()).toBe("");
    expect(offlinePane.style.getPropertyValue("--canvas-top-inset")).toBe(
      "calc(var(--bar-inset, 0px) + 52px)",
    );

    setHostOffline(null);
    flush();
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
    flush();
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
    flush();
    expect(errorPane.style.getPropertyValue("--canvas-top-inset")).toBe(
      "calc(var(--bar-inset, 0px) + 52px)",
    );
  });

  it("keeps the exact same TurnStatusRow DOM node across ackSend, server user echo, and first tool call", async () => {
    const optimistic = createOptimisticStore();
    const [status, setStatus] = createSignal<Thread["status"]>("idle");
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

    client.push(makeToolCall("c1", { name: "Read", status: "running" }));
    await vi.waitFor(() => expect(host.querySelector("[data-single-step]")).not.toBeNull());
    expect(host.querySelector("[data-working-status]")).toBe(turnRow);
    expect(turnRow.querySelector("[class*='pill']")).toBe(pill);
    expect(turnRow.querySelector("[data-shimmer]")).toBe(shimmer);
    expect(turnRow.textContent).toContain("Working…");
  });

  it("balances workingSlot using real resolveWaitingActivity across ordinary replies, error-tail turn_failed, and running-subagent completion", async () => {
    const [status, setStatus] = createSignal<Thread["status"]>("running");
    const [subagents, setSubagents] = createSignal<SidebarNode[]>([]);
    const makeNode = (s: Thread["status"], children: SidebarNode[]): SidebarNode => {
      const thread = {
        id: "t-1",
        title: "parent",
        status: s,
        provider: "codex",
        model: "gpt-6.3-astra",
      } as Thread;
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
      } as Thread,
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

  it("switches jump direction only once each way as a tall reply crosses the clearance change", () => {
    let target: ReturnType<typeof resolveTimelineJumpTarget> = "reply";
    const scroll = (distance: number) => {
      target = resolveTimelineJumpTarget(target, distance, showsJumpPill(false, distance), 300);
      return target;
    };

    expect([139, 140, 141].map(scroll)).toEqual(["reply", "reply", "latest"]);
    for (const distance of [118, 119, 120, 119, 118, 117, 116, 109]) {
      expect(scroll(distance)).toBe("latest");
    }
    for (const distance of [108, 131, 130, 129]) {
      expect(scroll(distance)).toBe("reply");
    }
  });

  it("keeps the tail stable while Scroll to latest adds reveal padding and returns focus on keyboard activation", async () => {
    const client = makeClient(() => [
      { type: "user_message", text: "First", messageId: "u1" },
      { type: "assistant_message", text: "Reply", messageId: "a1" },
    ]);
    const onReadyChange = vi.fn();
    mount({ client, threadId: "t-scroll", onReadyChange });
    await vi.waitFor(() => expect(onReadyChange).toHaveBeenCalledWith("t-scroll"));
    expect(host.textContent).toContain("Reply");

    const scroll = host.querySelector<HTMLDivElement>("[data-timeline-scroll]")!;
    const spacer = scroll.querySelector<HTMLElement>(":scope > [aria-hidden='true']")!;
    const restingClearance = spacer.style.getPropertyValue("--timeline-clearance");
    expect(scroll.style.scrollPaddingBottom).toBe(restingClearance);
    Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 2000 });
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 500 });
    scroll.scrollTop = 0;
    scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
    scroll.dispatchEvent(new Event("scroll"));
    flush();
    const jumpBtn = await vi.waitUntil(() =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Scroll to latest"]'),
    );
    expect(jumpBtn).not.toBeNull();
    expect(
      Boolean(scroll.compareDocumentPosition(jumpBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    expect(spacer.style.getPropertyValue("--timeline-clearance")).toBe(restingClearance);
    expect(scroll.style.scrollPaddingBottom).toBeTruthy();
    expect(scroll.style.scrollPaddingBottom).not.toBe(restingClearance);
    jumpBtn.focus();
    jumpBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flush();
    expect(document.activeElement).toBe(scroll);
  });

  it("keeps the jump button visible and translated during interactive drag and translates a button mounted during a stationary hold", async () => {
    vi.useFakeTimers();
    const callbacks = new Set<ResizeObserverCallback>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private callback: ResizeObserverCallback;
        constructor(callback: ResizeObserverCallback) {
          this.callback = callback;
        }
        observe() {
          callbacks.add(this.callback);
        }
        disconnect() {
          callbacks.delete(this.callback);
        }
      },
    );
    const client = makeClient(() => [
      { type: "user_message", text: "First", messageId: "u1" },
      { type: "user_message", text: "Second", messageId: "u2" },
    ]);
    const onReadyChange = vi.fn();
    mount({ client, threadId: "t-interactive-jump", onReadyChange });
    await vi.waitFor(() => expect(onReadyChange).toHaveBeenCalledWith("t-interactive-jump"));

    const scroll = host.querySelector<HTMLDivElement>("[data-timeline-scroll]")!;
    let scrollHeight = 2000;
    let expanded = false;
    let top = 1500;
    const clientHeight = () => (expanded ? 800 : 500);
    Object.defineProperty(scroll, "scrollHeight", { configurable: true, get: () => scrollHeight });
    Object.defineProperty(scroll, "clientHeight", { configurable: true, get: clientHeight });
    Object.defineProperty(scroll, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, Math.max(0, scrollHeight - clientHeight())));
      },
    });

    scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: -350, bubbles: true }));
    scroll.scrollTop = 1150;
    scroll.dispatchEvent(new Event("scroll"));
    flush();
    await vi.advanceTimersByTimeAsync(50);
    flush();
    const jump = () => host.querySelector<HTMLButtonElement>("[data-timeline-jump]");
    const initialJump = jump();
    expect(initialJump?.dataset.state).toBe("open");
    if (initialJump) {
      initialJump.getBoundingClientRect = () => {
        const bottom = expanded ? 740 : 440;
        return new DOMRect(0, bottom - 36, 36, 36);
      };
    }

    const flight = createKeyboardFlight({
      write: () => {},
      onInteractiveExpand: (next) => {
        expanded = next;
        top = Math.min(top, Math.max(0, scrollHeight - clientHeight()));
      },
    });
    try {
      flight.set(300);
      flight.trackInteractive(250);
      flush();
      await vi.advanceTimersByTimeAsync(300);
      expect(jump()?.dataset.state).toBe("open");
      expect(readTranslateY(jump()?.style.translate)).toBe(-250);

      flight.trackInteractive(50);
      flush();
      await vi.advanceTimersByTimeAsync(300);
      expect(jump()).toBeNull();

      scrollHeight = 2130;
      for (const callback of callbacks) callback([], {} as ResizeObserver);
      await vi.advanceTimersByTimeAsync(20);
      flush();
      const remounted = jump();
      expect(remounted).not.toBeNull();
      expect(readTranslateY(remounted?.style.translate)).toBe(-50);
      expect(remounted?.style.willChange).toBe("translate");

      flight.trackInteractive(300);
      flush();
      expect(expanded).toBe(false);
      expect(remounted?.style.translate).toBe("");
      expect(remounted?.style.willChange).toBe("");
    } finally {
      flight.dispose();
    }
  });

  it("updates notice scroll-padding, focus insets, and jump target without shifting scrollTop or bottom clearance, and tracks search height separately", async () => {
    const observers = new Map<Element, ResizeObserverCallback[]>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private callback: ResizeObserverCallback;
        constructor(callback: ResizeObserverCallback) {
          this.callback = callback;
        }
        observe(el: Element) {
          const list = observers.get(el) ?? [];
          list.push(this.callback);
          observers.set(el, list);
        }
        disconnect() {
          for (const [el, list] of observers) {
            const next = list.filter((cb) => cb !== this.callback);
            if (next.length) observers.set(el, next);
            else observers.delete(el);
          }
        }
      },
    );
    const resize = (el: Element, height: number) => {
      for (const cb of observers.get(el) ?? []) {
        cb(
          [
            {
              target: el,
              borderBoxSize: [{ blockSize: height, inlineSize: 320 }],
            } as unknown as ResizeObserverEntry,
          ],
          {} as ResizeObserver,
        );
      }
    };
    const [noticeVisible, setNoticeVisible] = createSignal(false);
    const [searchOpen, setSearchOpen] = createSignal(false);
    const noticeEl = document.createElement("div");
    const {
      topOverlays,
      observeNotice,
      stop: stopOverlayRoot,
    } = createRoot((stop) => {
      const stack = createTopOverlayStack();
      return {
        topOverlays: stack,
        observeNotice: stack.createObserver(noticeVisible),
        stop,
      };
    });
    observeNotice(noticeEl);
    const client = makeClient(() => [
      { type: "user_message", text: "First", messageId: "u1" },
      { type: "assistant_message", text: "Reply", messageId: "a1" },
    ]);
    try {
      mount({ client, threadId: "t-notice-float", topOverlays, searchOpen });
      await vi.waitFor(() => expect(host.textContent).toContain("Reply"));
      const wrap = host.querySelector<HTMLDivElement>("[data-context-scope]")!;
      const scroll = host.querySelector<HTMLDivElement>("[data-timeline-scroll]")!;
      const column = scroll.firstElementChild as HTMLDivElement;
      const clearance = scroll.querySelector<HTMLDivElement>(":scope > [aria-hidden='true']")!;
      const replyRow = column.querySelectorAll<HTMLElement>("[data-timeline-key]")[1]!;

      let currentTop = 338;
      const scrollTopSet = vi.fn((value: number) => {
        currentTop = value;
      });
      Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 1161 });
      Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 823 });
      Object.defineProperty(scroll, "scrollTop", {
        configurable: true,
        get: () => currentTop,
        set: scrollTopSet,
      });
      Object.defineProperty(column, "offsetTop", { configurable: true, value: 0 });
      Object.defineProperty(replyRow, "offsetParent", { configurable: true, value: column });
      Object.defineProperty(replyRow, "offsetTop", { configurable: true, value: 414 });
      Object.defineProperty(clearance, "offsetTop", { configurable: true, value: 1017 });
      Object.defineProperty(clearance, "offsetHeight", { configurable: true, value: 144 });

      const origGetComputedStyle = window.getComputedStyle.bind(window);
      vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
        const style = origGetComputedStyle(el, pseudo);
        if (el !== scroll) return style;
        const noticeH =
          Number.parseFloat(scroll.style.getPropertyValue("--timeline-notice-height")) || 0;
        const padTop = scroll.hasAttribute("data-search-open") ? 116 : 76;
        const scrollPadTop = Math.max(padTop, noticeH > 0 ? noticeH + 16 : 0);
        return new Proxy(style, {
          get(target, prop, receiver) {
            if (prop === "paddingTop") return `${padTop}px`;
            if (prop === "scrollPaddingTop") return `${scrollPadTop}px`;
            const value = Reflect.get(target, prop, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      });

      const baseScrollPadding = scroll.style.scrollPaddingTop;
      const baseFocusTop = wrap.style.getPropertyValue("--timeline-focus-top-resolved");

      setNoticeVisible(true);
      flush();
      resize(noticeEl, 99);
      flush();

      expect(wrap.style.getPropertyValue("--timeline-notice-height")).toBe("99px");
      expect(scroll.style.getPropertyValue("--timeline-notice-height")).toBe("99px");
      expect(scroll.hasAttribute("data-search-open")).toBe(false);
      expect(scroll.style.scrollPaddingTop).toContain("--timeline-notice-inset");
      expect(wrap.style.getPropertyValue("--timeline-focus-top-resolved")).toContain(
        "--timeline-notice-inset",
      );
      expect(clearance.style.marginBottom).toBe("");
      expect(scrollTopSet).not.toHaveBeenCalled();
      expect(
        host.querySelector<HTMLButtonElement>('button[aria-label="Top of last reply"]'),
      ).not.toBeNull();

      setNoticeVisible(false);
      flush();

      expect(wrap.style.getPropertyValue("--timeline-notice-height")).toBe("0px");
      expect(scroll.style.getPropertyValue("--timeline-notice-height")).toBe("0px");
      expect(scroll.style.scrollPaddingTop).toBe(baseScrollPadding);
      expect(wrap.style.getPropertyValue("--timeline-focus-top-resolved")).toBe(baseFocusTop);
      expect(clearance.style.marginBottom).toBe("");
      expect(scrollTopSet).not.toHaveBeenCalled();

      setSearchOpen(true);
      flush();
      expect(scroll.hasAttribute("data-search-open")).toBe(true);

      setNoticeVisible(true);
      flush();
      resize(noticeEl, 148);
      flush();

      expect(scroll.style.getPropertyValue("--timeline-notice-height")).toBe("148px");
      expect(scroll.hasAttribute("data-search-open")).toBe(true);

      setSearchOpen(false);
      flush();
      expect(scroll.hasAttribute("data-search-open")).toBe(false);
    } finally {
      stopOverlayRoot();
    }
  });
});

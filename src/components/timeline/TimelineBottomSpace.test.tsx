import type { RenAgent } from "@ren/client";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isDisabled } from "../../lib/interaction/disabled";
import { resolveWaitingActivity, type WaitingActivity } from "../../lib/threads/activeWork";
import { createOptimisticStore } from "../../lib/composer/optimistic";
import type { DaemonConnState, RenDaemonClient } from "../../lib/daemon/daemon";
import { RECONNECT_NOTICE_DELAY_MS } from "../../lib/pending";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import { REPLY_HANDOFF_MS } from "../../lib/timeline/statusRow";
import { getThreadStatusKind } from "../../lib/daemon/threads";
import { toTimelineItem } from "../../lib/timeline/timeline";
import { Timeline, type TimelineHandle } from "./Timeline";
import { stubMatchMedia } from "../../test/domStubs";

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

function makeClient(items: () => readonly Record<string, unknown>[]) {
  let listener: ((event: Record<string, unknown>) => void) | null = null;
  let seq = 0;
  const client = {
    agents: {
      ref: () => ({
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
            const list = items();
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
  } as unknown as RenDaemonClient;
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
  client: RenDaemonClient;
  threadId?: () => string;
  status?: () => RenAgent["status"];
  waiting?: () => WaitingActivity | null;
  bottomInset?: () => number;
  embedded?: boolean;
  optimistic?: ReturnType<typeof createOptimisticStore>;
  onReadyChange?: (id: string | null) => void;
  connState?: () => DaemonConnState;
  hostOffline?: () => string | null;
  onFork?: () => Promise<void>;
  searchOpen?: () => boolean;
  handleRef?: (handle: TimelineHandle | null) => void;
}) {
  dispose = render(
    () => (
      <Timeline
        embedded={opts.embedded}
        client={opts.client}
        threadId={opts.threadId ? opts.threadId() : "t-1"}
        thread={{ status: opts.status ? opts.status() : "idle" } as RenAgent}
        waitingActivity={opts.waiting ? opts.waiting() : null}
        optimistic={opts.optimistic}
        onReadyChange={opts.onReadyChange}
        connState={opts.connState ? opts.connState() : "connected"}
        hostOffline={opts.hostOffline?.() ?? null}
        bottomInset={opts.bottomInset ? opts.bottomInset() : 108}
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
  it("hands over one handle that reads sent prompts and focuses search, and takes it back on unmount", async () => {
    const handles: (TimelineHandle | null)[] = [];
    const [searchOpen, setSearchOpen] = createSignal(false);
    const client = makeClient(() => [{ type: "user_message", text: "Hello", messageId: "u1" }]);
    mount({ client, searchOpen, handleRef: (handle) => handles.push(handle) });
    const [handle] = handles;
    await vi.waitFor(() => expect(handle!.readSentPrompts("t-1")).toEqual(["Hello"]));
    expect(handle!.readSentPrompts("t-2")).toEqual([]);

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
    mount({ client, connState, onFork });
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
    mount({ client, status, waiting, bottomInset });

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

    mount({ client, searchOpen });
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

    mount({ client, embedded: true, bottomInset });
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
    const client = {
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
    } as unknown as RenDaemonClient;
    const wrapTopInset = () =>
      host
        .querySelector<HTMLElement>("[data-context-scope]")!
        .style.getPropertyValue("--canvas-top-inset");

    mount({ client, searchOpen, hostOffline });
    const offlinePane = await vi.waitFor(() => {
      const title = [...host.querySelectorAll("p")].find((el) => el.textContent === "Host offline");
      expect(title).toBeDefined();
      return title!.parentElement!;
    });
    expect(wrapTopInset()).toBe("");
    expect(offlinePane.style.getPropertyValue("--canvas-top-inset")).toBe("var(--bar-inset, 0px)");
    setSearchOpen(true);
    expect(wrapTopInset()).toBe("");
    expect(offlinePane.style.getPropertyValue("--canvas-top-inset")).toBe(
      "calc(var(--bar-inset, 0px) + 52px)",
    );

    setHostOffline(null);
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
    mount({ client, status, optimistic });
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
    const turnRow = await vi.waitFor(() =>
      host.querySelector<HTMLElement>("[data-working-status]")!,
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
    mount({ client, threadId: () => "t-working", status, waiting });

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
      parentId: "t-1",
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
    mount({ client });
    await vi.waitFor(() => expect(host.textContent).toContain("Reply"));

    const scroll = host.querySelector<HTMLDivElement>("[data-timeline-scroll]")!;
    Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 2000 });
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 500 });
    scroll.scrollTop = 0;
    scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
    scroll.dispatchEvent(new Event("scroll"));
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));

    const jumpBtn = await vi.waitFor(() =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Scroll to latest"]')!,
    );
    expect(jumpBtn).not.toBeNull();
    expect(
      Boolean(scroll.compareDocumentPosition(jumpBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    jumpBtn.focus();
    jumpBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect(document.activeElement).toBe(scroll);
  });

  it("updates --timeline-scroll-pad-top for dynamically mounted nested setup banners under main without capping at 50% and bumps --timeline-scroll-pad-bottom for jumpBtn", async () => {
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

    const bannerWrap = document.createElement("div");
    const banner = document.createElement("div");
    banner.setAttribute("data-worktree-setup", "failed");
    vi.spyOn(banner, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 12, 500, 232));
    bannerWrap.append(banner);
    inner.append(bannerWrap);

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
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    await vi.waitFor(() =>
      expect(scroll.style.getPropertyValue("--timeline-scroll-pad-bottom")).toContain("+ 36px"),
    );
    main.remove();
  });

  it("sets --timeline-setup-pad for active WorktreeSetupBanner, ignores notices and inline/inert banners, and holds reading/bottom scroll anchors", async () => {
    const main = document.createElement("main");
    const inner = document.createElement("div");
    const timelineSlot = document.createElement("div");
    inner.append(timelineSlot);
    main.append(inner);
    document.body.append(main);

    const client = makeClient(() => [
      { type: "user_message", text: "First prompt", messageId: "u1" },
      { type: "assistant_message", text: "Reply", messageId: "a1" },
    ]);
    dispose = render(
      () => (
        <Timeline
          client={client}
          threadId="t-setup"
          thread={{ status: "idle" } as RenAgent}
          connState="connected"
          bottomInset={108}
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
    await vi.waitFor(() => expect(timelineSlot.textContent).toContain("Reply"));

    const scroll = timelineSlot.querySelector<HTMLDivElement>("[data-timeline-scroll]")!;
    const baseScrollHeight = 1600;
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 600 });
    Object.defineProperty(scroll, "scrollHeight", {
      configurable: true,
      get: () => {
        const pad = Number.parseInt(
          scroll.style.getPropertyValue("--timeline-setup-pad") || "0",
          10,
        );
        return baseScrollHeight + Math.max(0, pad - 54);
      },
    });
    vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));

    const notice = document.createElement("div");
    notice.setAttribute("data-floating-notice", "");
    vi.spyOn(notice, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 54, 300, 40));
    inner.append(notice);
    await vi.waitFor(() =>
      expect(scroll.style.getPropertyValue("--timeline-scroll-pad-top")).toContain("94px"),
    );
    expect(scroll.style.getPropertyValue("--timeline-setup-pad")).toBe("");

    const inlineWrap = document.createElement("div");
    inlineWrap.setAttribute("data-worktree-setup-inline", "");
    const inlineBanner = document.createElement("div");
    inlineBanner.setAttribute("data-worktree-setup", "running");
    vi.spyOn(inlineBanner, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 54, 420, 40));
    inlineWrap.append(inlineBanner);
    inner.append(inlineWrap);
    await Promise.resolve();
    expect(scroll.style.getPropertyValue("--timeline-setup-pad")).toBe("");

    scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight;
    let bannerTop = 54;
    const bannerWrap = document.createElement("div");
    const banner = document.createElement("div");
    banner.setAttribute("data-worktree-setup", "running");
    vi.spyOn(banner, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(40, bannerTop, 420, 40),
    );
    bannerWrap.append(banner);
    inner.append(bannerWrap);

    await vi.waitFor(() =>
      expect(scroll.style.getPropertyValue("--timeline-setup-pad")).toBe("94px"),
    );
    expect(scroll.scrollTop).toBe(scroll.scrollHeight - scroll.clientHeight);

    bannerTop = 104;
    main.setAttribute("data-search-open", "");
    await vi.waitFor(() =>
      expect(scroll.style.getPropertyValue("--timeline-setup-pad")).toBe("144px"),
    );
    expect(scroll.scrollTop).toBe(scroll.scrollHeight - scroll.clientHeight);

    scroll.scrollTop = 300;
    scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
    scroll.dispatchEvent(new Event("scroll"));
    banner.setAttribute("inert", "");
    await vi.waitFor(() => expect(scroll.style.getPropertyValue("--timeline-setup-pad")).toBe(""));
    expect(scroll.scrollTop).toBe(210);

    main.remove();
  });

  it("never applies --timeline-setup-pad to embedded timelines", async () => {
    const main = document.createElement("main");
    const banner = document.createElement("div");
    banner.setAttribute("data-worktree-setup", "running");
    vi.spyOn(banner, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 54, 420, 40));
    const slot = document.createElement("div");
    main.append(banner, slot);
    document.body.append(main);

    const client = makeClient(() => [{ type: "user_message", text: "Embedded", messageId: "u1" }]);
    dispose = render(
      () => (
        <Timeline
          embedded
          client={client}
          threadId="t-emb"
          thread={{ status: "idle" } as RenAgent}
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
      slot,
    );
    await vi.waitFor(() => expect(slot.textContent).toContain("Embedded"));
    const scroll = slot.querySelector<HTMLDivElement>("[data-timeline-scroll]")!;
    expect(scroll.style.getPropertyValue("--timeline-setup-pad")).toBe("");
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

    const bannerWrap = document.createElement("div");
    const banner = document.createElement("div");
    banner.setAttribute("data-worktree-setup", "running");
    vi.spyOn(banner, "getBoundingClientRect").mockReturnValue(new DOMRect(16, 60, 358, 50));
    bannerWrap.append(banner);
    inner.append(bannerWrap);

    await vi.waitFor(() =>
      expect(scroll.style.getPropertyValue("--timeline-setup-pad")).toBe("110px"),
    );
    expect(scroll.style.getPropertyValue("--timeline-scroll-pad-top")).toContain("110px");
    shell.remove();
  });
});

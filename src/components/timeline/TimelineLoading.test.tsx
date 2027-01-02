import { fakeRoutedClient } from "../../test/fakeDaemon";
import {
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  flush as flushSync,
  Show,
} from "solid-js";
import { render } from "@solidjs/web";
import type { Thread } from "../../lib/daemon/domain";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createOptimisticStore } from "../../lib/composer/optimistic";
import type { DaemonConnState } from "../../lib/daemon/daemon";
import * as scrollAnchor from "../../lib/motion/scrollAnchor";
import { PANE_LOADING_DELAY_MS, SLOW_LOADING_DELAY_MS } from "../../lib/pending";
import { ARRIVAL_AFTER_MS } from "../../lib/timeline/threadArrival";
import * as timelineEffects from "../../lib/timeline/timelineEffects";
import { SWITCH_HOLD_MS, SWITCH_LEAVE_MS } from "../../lib/timeline/timelineSwitchController";
import { makeThread, makeTimelineEntry, makeTimelinePage, makeToolCall } from "../../test/builders";
import { stubMatchMedia } from "../../test/domStubs";
import { Timeline } from "./Timeline";
import styles from "./Timeline.module.css";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  vi.stubGlobal("CSS", { escape: (value: string) => value, supports: () => false });
});

afterEach(() => {
  dispose?.();
  dispose = null;
  subscriptions.length = 0;
  arrival = Promise.withResolvers();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const page = {
  epoch: "e1",
  entries: [
    {
      seqStart: 1,
      seqEnd: 1,
      timestamp: "2026-12-19T10:00:00.000Z",
      item: { type: "user_message", text: "Loaded message", messageId: "u1" },
    },
  ],
  window: { maxSeq: 1 },
  startCursor: { epoch: "e1", seq: 1 },
  hasOlder: false,
  agent: { status: "idle" },
};

let arrival = Promise.withResolvers<unknown>();
const refetches: Record<string, () => Promise<unknown>> = {
  loaded: () => Promise.resolve(page),
  "long-reply": async () =>
    makeTimelinePage([
      makeTimelineEntry(1, { type: "assistant_message", text: "Long reply\n\n".repeat(60) }),
    ]),
  arriving: () => arrival.promise,
  unavailable: () => arrival.promise,
  "sender-loading": () => arrival.promise,
};
const subscriptions: { id: string; emit: (event: unknown) => void }[] = [];
const client = fakeRoutedClient({
  threads: {
    ref: (id: string) => ({
      timeline: {
        subscribe: (emit: (event: unknown) => void) => {
          subscriptions.push({ id, emit });
          return Object.assign(() => {}, { ready: Promise.resolve() });
        },
        refetch: () => refetches[id]?.() ?? new Promise(() => {}),
      },
    }),
  },
});

function mountThread(initial: string, api = client) {
  const [threadId, setThreadId] = createSignal(initial);
  dispose = render(
    () => (
      <Timeline
        client={threadId() === "offline" ? null : api}
        hostOffline={threadId() === "offline" ? "Host offline" : null}
        threadId={threadId()}
        thread={{ status: "idle" } as Thread}
        creating={false}
        creatingStatus={null}
        optimistic={createOptimisticStore()}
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
    document.body,
  );
  return setThreadId;
}

async function mountLoaded() {
  const setThreadId = mountThread("loaded");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Loaded message"));
  vi.useFakeTimers();
  return setThreadId;
}

const spinner = () => document.querySelector('[aria-label="Loading thread"]');
const loadingPane = () => document.querySelector('div[aria-busy="true"]:has(> div)');

it("starts the sender lookup before showing a timeline and never waits for a slow sender", async () => {
  const loaded: boolean[] = [];
  const fetchThread = vi.fn(() => {
    loaded.push(Boolean(document.querySelector('[data-thread-id="slow-sender"]')));
    return new Promise<null>(() => {});
  });
  mountThread("sender-loading", { ...client, fetchThread });
  arrival.resolve({
    ...page,
    entries: [
      {
        ...page.entries[0],
        item: makeToolCall("slow", {
          name: "agent_message",
          status: "completed",
          agentMessage: {
            event: "message",
            sender: { id: "slow-sender", title: "Worker" },
            text: "Done.",
          },
        }),
      },
    ],
  });
  await vi.waitFor(() =>
    expect(document.querySelector('[data-thread-id="slow-sender"]')).not.toBeNull(),
  );
  expect(loaded).toEqual([false]);
});

it("spins on a cold thread only after the pane delay", async () => {
  vi.useFakeTimers();
  mountThread("stalled");
  await vi.advanceTimersByTimeAsync(PANE_LOADING_DELAY_MS - 1);
  expect(spinner()).toBeNull();
  await vi.advanceTimersByTimeAsync(1);
  expect(spinner()).not.toBeNull();
});

it("keeps the loading pane out until the old thread has finished fading", async () => {
  const setThreadId = await mountLoaded();
  setThreadId("stalled");
  await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS + SWITCH_LEAVE_MS - 1);
  expect(document.body.textContent).toContain("Loaded message");
  expect([loadingPane(), spinner()]).toEqual([null, null]);
  await vi.advanceTimersByTimeAsync(1);
  expect(document.body.textContent).not.toContain("Loaded message");
  expect(loadingPane()?.contains(spinner())).toBe(true);
});

it("removes a stale reply jump when loading, error or offline panes replace the reply", async () => {
  const createAnchor = timelineEffects.createTimelineAnchor;
  const anchor = vi
    .spyOn(timelineEffects, "createTimelineAnchor")
    .mockImplementationOnce((options) => {
      const [jumpTarget] = createSignal(() => "reply" as const);
      return { ...createAnchor(options), jumpTarget };
    });
  const setThreadId = mountThread("long-reply");
  anchor.mockRestore();
  const jump = () => document.querySelector("[data-timeline-jump]");
  const expectReply = () => {
    expect(document.body.textContent).toContain("Long reply");
    expect(jump()).not.toBeNull();
  };
  await vi.waitFor(expectReply);
  vi.useFakeTimers();
  setThreadId("unavailable");
  await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS + SWITCH_LEAVE_MS);
  expect(loadingPane()).not.toBeNull();
  expect(jump()).toBeNull();
  arrival.reject(new Error("Thread unavailable"));
  await vi.advanceTimersByTimeAsync(0);
  expect(document.body.textContent).toContain("Thread unavailable");
  expect(jump()).toBeNull();

  setThreadId("long-reply");
  await vi.waitFor(expectReply);
  setThreadId("offline");
  await vi.advanceTimersByTimeAsync(0);
  expect(document.body.textContent).toContain("Host offline");
  expect(jump()).toBeNull();
});

it("never mounts the loading pane for a thread that arrives while the old one fades", async () => {
  const setThreadId = await mountLoaded();
  const mounted: Element[] = [];
  const observer = new MutationObserver(() =>
    mounted.push(...[loadingPane()].filter((el) => el !== null)),
  );
  observer.observe(document.body, { childList: true, subtree: true });
  setThreadId("arriving");
  await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS + SWITCH_LEAVE_MS / 2);
  arrival.resolve({
    ...page,
    entries: [
      {
        ...page.entries[0],
        item: { type: "user_message", text: "Arrived message", messageId: "u2" },
      },
    ],
  });
  await vi.advanceTimersByTimeAsync(SWITCH_LEAVE_MS);
  observer.disconnect();
  expect(document.body.textContent).toContain("Arrived message");
  expect(mounted).toEqual([]);
});

it("captions a stalled thread switch from the moment of the switch, not from when the old rows leave", async () => {
  const setThreadId = await mountLoaded();
  setThreadId("stalled");
  await vi.advanceTimersByTimeAsync(SLOW_LOADING_DELAY_MS - 1);
  expect(spinner()).not.toBeNull();
  expect(document.body.textContent).not.toContain("Loading thread…");
  await vi.advanceTimersByTimeAsync(1);
  expect(document.body.textContent).toContain("Loading thread…");
});

it("never lets the old thread's Retry reload the thread being opened, up to the end of its fade", async () => {
  const setThreadId = await mountLoaded();
  subscriptions.at(-1)!.emit({ event: { type: "error", error: "Live updates failed" } });
  flushSync();
  const inert = (el: HTMLElement | null): boolean =>
    Boolean(el && (el.hasAttribute("inert") || inert(el.parentElement)));
  const retry = () =>
    [...document.querySelectorAll("button")].find((el) => el.textContent === "Retry" && !inert(el));
  expect(retry()).toBeDefined();
  setThreadId("stalled");
  flushSync();
  for (let waited = 0; waited < SWITCH_HOLD_MS + SWITCH_LEAVE_MS; waited += 50) {
    retry()?.click();
    await vi.advanceTimersByTimeAsync(50);
  }
  expect(subscriptions.map(({ id }) => id)).toEqual(["loaded", "stalled"]);
  expect(retry()).toBeUndefined();
});

it("stays silent on bare visibilitychange and still catches up on subscription_restored and reconnect", async () => {
  const [connState, setConnState] = createSignal<DaemonConnState>("connected");
  let fetchCount = 0;
  const refetch = vi.fn(async () => {
    fetchCount++;
    return {
      ...page,
      entries: [
        ...page.entries,
        ...(fetchCount >= 2
          ? [
              {
                seqStart: fetchCount,
                seqEnd: fetchCount,
                timestamp: "2026-12-19T10:01:00.000Z",
                item: {
                  type: "assistant_message",
                  text: `Catch-up ${fetchCount}`,
                  messageId: `a${fetchCount}`,
                },
              },
            ]
          : []),
      ],
      window: { maxSeq: fetchCount },
    };
  });
  const localClient = fakeRoutedClient({
    threads: {
      ref: (id: string) => ({
        timeline: {
          subscribe: (emit: (event: unknown) => void) => {
            subscriptions.push({ id, emit });
            return Object.assign(() => {}, { ready: Promise.resolve() });
          },
          refetch,
        },
      }),
    },
  });

  dispose = render(
    () => (
      <Timeline
        client={localClient}
        threadId="loaded"
        thread={{ status: "idle" } as Thread}
        creating={false}
        creatingStatus={null}
        optimistic={createOptimisticStore()}
        connState={connState()}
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
    document.body,
  );
  await vi.waitFor(() => expect(document.body.textContent).toContain("Loaded message"));
  expect(refetch).toHaveBeenCalledTimes(1);

  document.dispatchEvent(new Event("visibilitychange"));
  await Promise.resolve();
  expect(refetch).toHaveBeenCalledTimes(1);

  subscriptions.at(-1)!.emit({ event: { type: "subscription_restored" } });
  await vi.waitFor(() => expect(document.body.textContent).toContain("Catch-up 2"));
  expect(refetch).toHaveBeenCalledTimes(2);

  setConnState("reconnecting");
  flushSync();
  setConnState("connected");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Catch-up 3"));
  expect(refetch).toHaveBeenCalledTimes(3);
});

it("animates arrival with transform only after columnReady commits, and skips WAAPI under reduced motion", async () => {
  const animateCalls: { frames: Keyframe[]; hasReadyClass: boolean }[] = [];
  const originalAnimate = HTMLElement.prototype.animate;
  HTMLElement.prototype.animate = function (frames, _options) {
    animateCalls.push({
      frames: Array.isArray(frames) ? frames : [],
      hasReadyClass: this.classList.contains(styles.columnReady ?? ""),
    });
    return {
      cancel: vi.fn(),
      addEventListener: vi.fn(),
    } as unknown as Animation;
  };
  let nextArrival = Promise.withResolvers<unknown>();
  const localClient = fakeRoutedClient({
    threads: {
      ref: (id: string) => ({
        timeline: {
          subscribe: (emit: (event: unknown) => void) => {
            subscriptions.push({ id, emit });
            return Object.assign(() => {}, { ready: Promise.resolve() });
          },
          refetch: () => (id === "loaded-arrival" ? Promise.resolve(page) : nextArrival.promise),
        },
      }),
    },
  });
  try {
    vi.useFakeTimers();
    const setThreadId = mountThread("loaded-arrival", localClient);
    await vi.advanceTimersByTimeAsync(20);
    expect(document.querySelector(`.${styles.columnReady}`)).not.toBeNull();
    animateCalls.length = 0;

    setThreadId("cold-dim");
    await vi.advanceTimersByTimeAsync(ARRIVAL_AFTER_MS + 100);
    nextArrival.resolve({
      ...page,
      entries: [
        {
          ...page.entries[0],
          item: { type: "user_message", text: "Dimmed arrival", messageId: "u-dim" },
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(animateCalls).toHaveLength(1);
    expect(animateCalls[0]?.hasReadyClass).toBe(true);
    expect(animateCalls[0]?.frames).toEqual([
      { transform: "translate3d(0, 4px, 0)" },
      { transform: "none" },
    ]);
    for (const frame of animateCalls[0]?.frames ?? []) {
      expect(frame).not.toHaveProperty("opacity");
    }

    nextArrival = Promise.withResolvers();
    setThreadId("loaded-arrival");
    await vi.advanceTimersByTimeAsync(20);
    animateCalls.length = 0;

    setThreadId("cold-leave");
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS + 40);
    nextArrival.resolve({
      ...page,
      entries: [
        {
          ...page.entries[0],
          item: { type: "user_message", text: "Mid-leaving arrival", messageId: "u-leave" },
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(animateCalls).toHaveLength(1);
    expect(animateCalls[0]?.hasReadyClass).toBe(true);
    for (const frame of animateCalls[0]?.frames ?? []) {
      expect(frame).not.toHaveProperty("opacity");
    }

    stubMatchMedia((query) => query === "(prefers-reduced-motion: reduce)");
    nextArrival = Promise.withResolvers();
    setThreadId("loaded-arrival");
    await vi.advanceTimersByTimeAsync(20);
    animateCalls.length = 0;

    setThreadId("cold-reduced");
    await vi.advanceTimersByTimeAsync(ARRIVAL_AFTER_MS + 100);
    nextArrival.resolve({
      ...page,
      entries: [
        {
          ...page.entries[0],
          item: { type: "user_message", text: "Reduced arrival", messageId: "u-reduced" },
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(animateCalls).toHaveLength(0);
  } finally {
    HTMLElement.prototype.animate = originalAnimate;
  }
});

it("binds the bottom anchor once and survives sibling search effects landing ahead of mount under a held async flush", async () => {
  const realBind = scrollAnchor.bindBottomAnchor;
  const disposeSpy = vi.fn();
  const bindSpy = vi.spyOn(scrollAnchor, "bindBottomAnchor").mockImplementation((options) => {
    const anchor = realBind(options);
    const originalDispose = anchor.dispose;
    return {
      ...anchor,
      dispose: () => {
        disposeSpy();
        originalDispose();
      },
    };
  });
  let resolveHold!: (value: string) => void;
  const [step, setStep] = createSignal(0);
  const [mounted, setMounted] = createSignal(false);
  const [searchOpen, setSearchOpen] = createSignal(true);
  try {
    dispose = render(() => {
      const held = createMemo(() =>
        step() === 0
          ? "idle"
          : new Promise<string>((resolve) => {
              resolveHold = resolve;
            }),
      );
      createRenderEffect(held, () => {});
      return (
        <Show when={mounted()}>
          <Timeline
            client={client}
            threadId="loaded"
            thread={{ status: "idle" } as Thread}
            creating={false}
            creatingStatus={null}
            optimistic={createOptimisticStore()}
            connState="connected"
            bottomInset={0}
            searchOpen={searchOpen()}
            onCloseSearch={() => {}}
            isMobile={true}
            refresh={null}
            historyDiverged={false}
            onDismissHistoryDiverged={() => {}}
            onRewind={() => Promise.resolve()}
            onFork={() => Promise.resolve()}
          />
        </Show>
      );
    }, document.body);

    flushSync();
    setStep(1);
    setSearchOpen(false);
    flushSync();
    setMounted(true);
    flushSync();

    resolveHold("done");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Loaded message"));
    expect(bindSpy).toHaveBeenCalledTimes(1);

    dispose();
    dispose = null;
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(bindSpy).toHaveBeenCalledTimes(1);
  } finally {
    bindSpy.mockRestore();
  }
});

it("handles synchronous onChange when createTimelineAnchor initializes while already ready", () => {
  const scrollEl = document.createElement("div");
  const columnEl = document.createElement("div");
  scrollEl.append(columnEl);
  document.body.append(scrollEl);
  let handle!: ReturnType<typeof timelineEffects.createTimelineAnchor>;
  const stop = createRoot((d) => {
    handle = timelineEffects.createTimelineAnchor({
      scrollEl: () => scrollEl,
      columnEl: () => columnEl,
      replyKey: () => null,
      ready: () => true,
      isKeyBlocked: () => false,
    });
    return d;
  });
  try {
    expect(() => flushSync()).not.toThrow();
    expect(handle.stickToBottom()).toBe(true);
    expect(handle.atLatest()).toBe(true);
  } finally {
    stop();
  }
});

it("guards focus, Tab/Shift+Tab routing, click shield, and activation throughout switching and fade, and cleans up on resume or completion", async () => {
  const beforeBtn = document.createElement("button");
  beforeBtn.textContent = "Before timeline";
  const afterBtn = document.createElement("button");
  afterBtn.textContent = "After timeline";
  const timelineHost = document.createElement("div");
  document.body.append(beforeBtn, timelineHost, afterBtn);

  const pendingArrival = Promise.withResolvers<unknown>();
  const localClient = fakeRoutedClient({
    threads: {
      ref: (id: string) => ({
        timeline: {
          subscribe: (emit: (event: unknown) => void) => {
            subscriptions.push({ id, emit });
            return Object.assign(() => {}, { ready: Promise.resolve() });
          },
          refetch: () => (id === "guard-loaded" ? Promise.resolve(page) : pendingArrival.promise),
        },
      }),
    },
  });

  const [threadId, setThreadId] = createSignal("guard-loaded");
  dispose = render(
    () => (
      <Timeline
        client={localClient}
        hostOffline={null}
        threadId={threadId()}
        thread={makeThread(threadId())}
        creating={false}
        creatingStatus={null}
        optimistic={createOptimisticStore()}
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
    timelineHost,
  );
  await vi.waitFor(() => expect(timelineHost.textContent).toContain("Loaded message"));
  vi.useFakeTimers();

  const scroll = timelineHost.querySelector("[data-timeline-scroll]");
  if (!(scroll instanceof HTMLElement)) throw new Error("expected timeline scroll element");
  const column = scroll.firstElementChild;
  if (!(column instanceof HTMLElement)) throw new Error("expected timeline column element");
  const shadowHost = document.createElement("div");
  shadowHost.setAttribute("data-shadow-focus", "");
  const shadowRoot = shadowHost.attachShadow({ mode: "open" });
  const shadowBtn = document.createElement("button");
  shadowBtn.setAttribute("data-ren-draft", "test draft");
  shadowBtn.textContent = "Send draft";
  shadowRoot.append(shadowBtn);
  column.append(shadowHost);
  const shadowClicks = vi.fn();
  shadowBtn.addEventListener("click", shadowClicks);

  const copyBtn = column.querySelector("button");
  if (!(copyBtn instanceof HTMLButtonElement)) throw new Error("expected column button");
  const clicks = vi.fn();
  copyBtn.addEventListener("click", clicks);
  shadowBtn.focus();
  expect(shadowRoot.activeElement).toBe(shadowBtn);

  setThreadId("guard-stalled");
  flushSync();

  expect(column.hasAttribute("inert")).toBe(false);
  expect(column.getAttribute("aria-hidden")).toBe("true");
  expect(timelineHost.querySelector("[data-timeline-switch-shield]")).not.toBeNull();
  expect(document.activeElement).toBe(scroll);

  const forwardTab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  scroll.dispatchEvent(forwardTab);
  expect(forwardTab.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(afterBtn);
  expect(shadowRoot.activeElement).toBeNull();

  const backwardTab = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  afterBtn.dispatchEvent(backwardTab);
  expect(backwardTab.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(scroll);

  shadowBtn.focus();
  expect(document.activeElement).not.toBe(shadowHost);
  expect(shadowRoot.activeElement).toBeNull();
  shadowBtn.click();
  expect(shadowClicks).not.toHaveBeenCalled();

  copyBtn.focus();
  expect(column.contains(document.activeElement)).toBe(false);

  await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS + 40);
  expect(timelineHost.querySelector("[data-timeline-switch-shield]")).not.toBeNull();
  copyBtn.focus();
  expect(column.contains(document.activeElement)).toBe(false);

  const enterKey = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  copyBtn.dispatchEvent(enterKey);
  expect(enterKey.defaultPrevented).toBe(true);
  copyBtn.click();
  expect(clicks).not.toHaveBeenCalled();

  setThreadId("guard-loaded");
  flushSync();
  expect(column.getAttribute("aria-hidden")).toBeNull();
  expect(timelineHost.querySelector("[data-timeline-switch-shield]")).toBeNull();
  copyBtn.focus();
  expect(document.activeElement).toBe(copyBtn);
  copyBtn.click();
  expect(clicks).toHaveBeenCalledTimes(1);

  setThreadId("guard-completing");
  flushSync();
  expect(timelineHost.querySelector("[data-timeline-switch-shield]")).not.toBeNull();
  pendingArrival.resolve({
    ...page,
    entries: [
      {
        ...page.entries[0],
        item: { type: "user_message", text: "Completed thread", messageId: "u-done" },
      },
    ],
  });
  await vi.advanceTimersByTimeAsync(20);
  expect(column.getAttribute("aria-hidden")).toBeNull();
  expect(timelineHost.querySelector("[data-timeline-switch-shield]")).toBeNull();
  const nextBtn = column.querySelector("button");
  if (!(nextBtn instanceof HTMLButtonElement)) throw new Error("expected next column button");
  nextBtn.focus();
  expect(document.activeElement).toBe(nextBtn);
});

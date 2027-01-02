import { createSignal, flush as flushSync, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearCrashLog } from "../../lib/platform/crashLog";
import { fakeRoutedClient } from "../../test/fakeDaemon";
import { makeThread } from "../../test/builders";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;
let origOffsetParent: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.resetModules();
  stubMatchMedia();
  vi.stubGlobal("CSS", { escape: (value: string) => value, supports: () => false });
  origOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
  Object.defineProperty(HTMLElement.prototype, "offsetParent", {
    configurable: true,
    get() {
      return document.body;
    },
  });
});

afterEach(() => {
  dispose?.();
  dispose = null;
  if (origOffsetParent) {
    Object.defineProperty(HTMLElement.prototype, "offsetParent", origOffsetParent);
  }
  document.body.replaceChildren();
  clearCrashLog();
  vi.doUnmock("./TimelineSearchBar");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mountTimeline() {
  const { Timeline } = await import("./Timeline");
  const [searchOpen, setSearchOpen] = createSignal(false);
  const [threadId, setThreadId] = createSignal("t1");
  const thread1 = makeThread("t1", { status: "idle" });
  const thread2 = makeThread("t2", { status: "idle" });
  const threads = [thread1, thread2];
  const client = fakeRoutedClient({
    threads: {
      ref: (id: string) => ({
        timeline: {
          subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
          refetch: async () => ({
            epoch: "e1",
            entries: [
              {
                seqStart: 1,
                seqEnd: 1,
                timestamp: "2026-12-19T10:00:00.000Z",
                item: {
                  type: "user_message",
                  text: id === "t1" ? "first thread text" : "second thread text",
                  messageId: `u-${id}`,
                },
              },
            ],
            window: { maxSeq: 1 },
            startCursor: { epoch: "e1", seq: 1 },
            hasOlder: false,
            agent: { status: "idle" },
          }),
        },
      }),
    },
  });
  let composerEl: HTMLTextAreaElement | undefined;
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(
    () => (
      <div>
        <Timeline
          client={client}
          clientEpoch={1}
          threadId={threadId()}
          thread={threadId() === "t1" ? thread1 : thread2}
          threads={threads}
          connState="connected"
          bottomInset={0}
          searchOpen={searchOpen()}
          onCloseSearch={() => setSearchOpen(false)}
          isMobile={false}
          refresh={null}
          historyDiverged={false}
          onDismissHistoryDiverged={() => {}}
          onRewind={() => Promise.resolve()}
          onFork={() => Promise.resolve()}
        />
        <textarea
          ref={(el) => {
            composerEl = el;
          }}
          aria-label="Composer"
        />
      </div>
    ),
    host,
  );
  await vi.waitFor(() => expect(host.textContent).toContain("first thread text"));
  return {
    host,
    searchOpen,
    setSearchOpen,
    setThreadId,
    composer: () => composerEl!,
    searchInput: () => host.querySelector<HTMLInputElement>('input[aria-label="Find in thread"]'),
  };
}

it("leaves no error pane in the timeline when search is closed before a delayed chunk import rejects", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let rejectChunk!: (error: Error) => void;
  const chunkGate = new Promise<never>((_, reject) => {
    rejectChunk = reject;
  });

  vi.doMock("./TimelineSearchBar", async () => {
    await chunkGate;
    return {};
  });

  const view = await mountTimeline();
  view.composer().focus();

  view.setSearchOpen(true);
  flushSync();
  expect(view.searchInput()).not.toBeNull();
  expect(document.activeElement).toBe(view.searchInput());

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  flushSync();
  expect(untrack(view.searchOpen)).toBe(false);
  expect(document.activeElement).toBe(view.composer());
  expect(view.searchInput()).toBeNull();

  rejectChunk(new Error("search chunk failed"));
  await Promise.resolve();
  await Promise.resolve();
  flushSync();

  expect(view.host.querySelector('[role="alert"]')).toBeNull();
  expect(view.host.textContent).toContain("first thread text");

  view.setThreadId("t2");
  flushSync();
  await vi.waitFor(() => expect(view.host.textContent).toContain("second thread text"));
  expect(view.host.querySelector('[role="alert"]')).toBeNull();
});

it("hides and resets a failed search boundary on close, then retries on reopen and preserves the loaded bar exit animation", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let rejectFirst!: (error: Error) => void;
  const firstGate = new Promise<never>((_, reject) => {
    rejectFirst = reject;
  });
  let attempts = 0;

  vi.doMock("./TimelineSearchBar", async (importOriginal) => {
    attempts += 1;
    if (attempts === 1) {
      await firstGate;
      return {};
    }
    return importOriginal();
  });

  const view = await mountTimeline();
  view.composer().focus();

  view.setSearchOpen(true);
  flushSync();
  expect(view.searchInput()).not.toBeNull();

  rejectFirst(new Error("transient search chunk failure"));
  await vi.waitFor(() => expect(view.host.querySelector('[role="alert"]')).not.toBeNull());

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  flushSync();
  expect(untrack(view.searchOpen)).toBe(false);
  expect(view.host.querySelector('[role="alert"]')).toBeNull();
  expect(document.activeElement).toBe(view.composer());

  view.setSearchOpen(true);
  flushSync();
  await vi.waitFor(() =>
    expect(view.host.querySelector('button[aria-label="Close search"]')).not.toBeNull(),
  );
  expect(view.host.querySelector('[role="alert"]')).toBeNull();

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  flushSync();
  expect(untrack(view.searchOpen)).toBe(false);
  const exitingBar = view.host.querySelector<HTMLElement>("search");
  expect(exitingBar).not.toBeNull();
  expect(exitingBar!.hasAttribute("inert")).toBe(true);
  expect(exitingBar!.querySelector('[data-state="closed"]')).not.toBeNull();
});

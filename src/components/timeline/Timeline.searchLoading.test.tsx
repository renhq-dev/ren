import { createSignal, flush as flushSync } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeRoutedClient } from "../../test/fakeDaemon";
import { makeThread } from "../../test/builders";
import { stubMatchMedia } from "../../test/domStubs";
import { Timeline } from "./Timeline";

const searchGate = vi.hoisted(() => {
  let release = () => {};
  return {
    ready: new Promise<void>((resolve) => {
      release = resolve;
    }),
    release: () => release(),
  };
});

vi.mock("./TimelineSearchBar", async (importOriginal) => {
  await searchGate.ready;
  return importOriginal();
});

let dispose: (() => void) | null = null;
let origOffsetParent: PropertyDescriptor | undefined;

beforeEach(() => {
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
  vi.unstubAllGlobals();
});

function mountWithComposer() {
  const [searchOpen, setSearchOpen] = createSignal(false);
  const composerSend = vi.fn();
  const thread = makeThread("t1", { status: "idle" });
  const client = fakeRoutedClient({
    threads: {
      ref: () => ({
        timeline: {
          subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
          refetch: async () => ({
            epoch: "e1",
            entries: [
              {
                seqStart: 1,
                seqEnd: 1,
                timestamp: "2026-12-19T10:00:00.000Z",
                item: { type: "user_message", text: "find this needle", messageId: "u1" },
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
    searchThreadTimeline: async () => ({
      epoch: "e1",
      matches: [{ seqStart: 1, seqEnd: 1, snippet: "find this needle" }],
      totalCount: 1,
      hasMore: false,
      nextCursor: null,
    }),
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
          threadId="t1"
          thread={thread}
          threads={[thread]}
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
          onKeyDown={(e) => {
            if (e.key === "Enter") composerSend();
          }}
        />
      </div>
    ),
    host,
  );
  return {
    host,
    searchOpen,
    setSearchOpen,
    composerSend,
    composer: () => composerEl!,
    searchInput: () => host.querySelector<HTMLInputElement>('input[aria-label="Find in thread"]'),
  };
}

it("focuses a search input immediately while the chunk is gated, blocks composer Enter, supports Escape before load, and preserves query and opener across lazy handoff", async () => {
  const view = mountWithComposer();
  await vi.waitFor(() => expect(view.host.textContent).toContain("find this needle"));

  view.composer().focus();
  expect(document.activeElement).toBe(view.composer());

  view.setSearchOpen(true);
  flushSync();

  const loadingInput = view.searchInput();
  expect(loadingInput).not.toBeNull();
  expect(document.activeElement).toBe(loadingInput);
  expect(view.host.querySelector('button[aria-label="Close search"]')).toBeNull();

  loadingInput!.value = "draft";
  loadingInput!.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();

  const enterEvent = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  loadingInput!.dispatchEvent(enterEvent);
  expect(enterEvent.defaultPrevented).toBe(true);
  expect(view.composerSend).not.toHaveBeenCalled();

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  flushSync();
  expect(view.searchOpen()).toBe(false);
  expect(document.activeElement).toBe(view.composer());

  view.setSearchOpen(true);
  flushSync();
  const secondLoadingInput = view.searchInput();
  expect(secondLoadingInput).not.toBeNull();
  expect(document.activeElement).toBe(secondLoadingInput);
  expect(secondLoadingInput!.value).toBe("");

  secondLoadingInput!.value = "needle";
  secondLoadingInput!.setSelectionRange(6, 6);
  secondLoadingInput!.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();

  const secondEnter = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  secondLoadingInput!.dispatchEvent(secondEnter);
  expect(secondEnter.defaultPrevented).toBe(true);
  expect(view.composerSend).not.toHaveBeenCalled();

  searchGate.release();
  await import("./TimelineSearchBar");
  await vi.waitFor(() =>
    expect(view.host.querySelector('button[aria-label="Close search"]')).not.toBeNull(),
  );

  const liveInput = view.searchInput();
  expect(liveInput).not.toBeNull();
  expect(liveInput!.value).toBe("needle");
  await vi.waitFor(() => expect(document.activeElement).toBe(liveInput));

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  flushSync();
  expect(view.searchOpen()).toBe(false);
  expect(document.activeElement).toBe(view.composer());
});

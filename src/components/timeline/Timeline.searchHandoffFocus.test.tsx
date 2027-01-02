import { createSignal, flush as flushSync, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { attachOverlay } from "../../lib/interaction/overlay";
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

it("preserves external focus and newer transient menus across lazy TimelineSearchBar resolution and respects external focus on pending Escape", async () => {
  const [searchOpen, setSearchOpen] = createSignal(false);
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
                item: { type: "user_message", text: "searchable line", messageId: "u1" },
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
  let externalBtnEl: HTMLButtonElement | undefined;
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
        />
        <button
          type="button"
          ref={(el) => {
            externalBtnEl = el;
          }}
        >
          External action
        </button>
      </div>
    ),
    host,
  );

  await vi.waitFor(() => expect(host.textContent).toContain("searchable line"));

  composerEl!.focus();
  setSearchOpen(true);
  flushSync();
  const loadingInput = host.querySelector<HTMLInputElement>('input[aria-label="Find in thread"]');
  expect(document.activeElement).toBe(loadingInput);

  externalBtnEl!.focus();
  expect(document.activeElement).toBe(externalBtnEl);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  flushSync();
  expect(untrack(searchOpen)).toBe(false);
  expect(document.activeElement).toBe(externalBtnEl);

  composerEl!.focus();
  setSearchOpen(true);
  flushSync();
  expect(document.activeElement).toBe(
    host.querySelector<HTMLInputElement>('input[aria-label="Find in thread"]'),
  );

  composerEl!.focus();
  expect(document.activeElement).toBe(composerEl);

  const onMenuClose = vi.fn();
  const menuEl = document.createElement("div");
  document.body.append(menuEl);
  const detachMenu = attachOverlay({
    modal: false,
    contains: (target) => menuEl.contains(target),
    onClose: (reason) => {
      onMenuClose(reason);
      detachMenu();
    },
  });

  try {
    searchGate.release();
    await import("./TimelineSearchBar");
    await vi.waitFor(() =>
      expect(host.querySelector('button[aria-label="Close search"]')).not.toBeNull(),
    );
    await Promise.resolve();

    expect(onMenuClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(composerEl);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flushSync();
    expect(onMenuClose).toHaveBeenCalledWith("escape");
    expect(untrack(searchOpen)).toBe(true);
    expect(document.activeElement).toBe(composerEl);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flushSync();
    expect(untrack(searchOpen)).toBe(false);
    expect(document.activeElement).toBe(composerEl);
  } finally {
    detachMenu();
    menuEl.remove();
  }
});

import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { createSignal, flush as flushSync } from "solid-js";
import type { WakeEvent, WatchView } from "@ren/protocol/ren/pr-watch";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";
import { arrivalMotion, type ArrivalMotion } from "../../lib/timeline/arrivals";
import { formatFullTimestamp } from "../../lib/timeFormat";
import type { PrWatchStore } from "../../lib/prWatch/prWatchStore";
import { toTimelineItem } from "../../lib/timeline/timeline";
import { prWakeEvent } from "../../test/prWakeEvent";
import PrTimelineRow, { QueuedPrWake } from "./PrWatchRows";
import { must } from "../../test/assert";
import { TimelineRow } from "./TimelineRow";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

const watch = (events: ({ kind: WakeEvent["kind"]; number: number } & Record<string, unknown>)[]) =>
  ({
    id: "pw_a",
    agentId: "t1",
    prs: ["https://github.com/acme/app/pull/12"],
    wakeOn: ["check_failed", "checks_finished", "merged_or_closed"],
    status: "active",
    statuses: [],
    wakes: [
      {
        seq: 1,
        messageId: "pr-watch:pw_a:1",
        events: events.map((entry) => prWakeEvent(entry.kind, entry.number, entry as never)),
      },
    ],
  }) as unknown as WatchView;

function fakeStore(view: WatchView | null) {
  return {
    hostState: () => ({ snapshot: null, available: true }),
    watchById: (_host: unknown, id: string | null | undefined) =>
      view && id === view.id ? view : null,
    wakeFor: (_host: unknown, messageId: string | undefined) =>
      view?.wakes.find((wake) => wake.messageId === messageId) ?? null,
    statusFor: () => null,
  } as unknown as PrWatchStore;
}

const wakeItem = toTimelineItem(
  {
    type: "user_message",
    text: "PR watch pw_a:\n- acme/app#12: check lint failed",
    messageId: "pr-watch:pw_a:1",
  },
  "5",
);
function mount(item: typeof wakeItem, store: PrWatchStore | null, arrival?: ArrivalMotion | null) {
  dispose = render(
    () => (
      <PluginFeaturesContext value={{ ...defaultPluginFeatures, prWatch: () => store }}>
        <PrTimelineRow item={item} hostId={null} isTurnStart arrival={arrival} />
      </PluginFeaturesContext>
    ),
    document.body,
  );
}

const cards = () => [...document.querySelectorAll("[class*='threadMessageCard']")];
const heads = () =>
  cards().map((card) => card.querySelector("[class*='threadMessageHead']")?.textContent);

describe("PR wake cards", () => {
  it("renders one card per PR like a thread message, failures first, never the raw message text", () => {
    mount(
      wakeItem,
      fakeStore(
        watch([
          { kind: "ready_to_merge", repo: "acme/app", number: 3, title: "Add ready marker" },
          {
            kind: "check_failed",
            repo: "acme/app",
            number: 12,
            title: "Break the tests",
            check: { name: "test", url: "https://ci.test/test" },
            pending: 1,
          },
        ]),
      ),
    );
    expect(heads()).toEqual([
      "#12 Break the testsfailed a check",
      "#3 Add ready markeris ready to merge",
    ]);
    expect(document.querySelectorAll("[data-timeline-key]")).toHaveLength(1);
    const firstCard = must(cards()[0], "first card");
    const link = firstCard.querySelector("a[href]") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("https://github.com/acme/app/pull/12");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(firstCard.querySelector("[class*='threadMessageVerbDanger']")?.textContent).toBe(
      "failed a check",
    );
    expect(cards()[1]?.querySelector("[class*='threadMessageVerbDanger']")).toBeNull();
    expect(firstCard.querySelector("[class*='threadMessagePreview']")?.textContent).toBe(
      "test failed, 1 running",
    );
    expect(document.body.textContent).not.toContain("PR watch pw_a");
    expect(document.querySelector("[class*='userBubble']")).toBeNull();
  });

  it("expands a card with more to read and leaves the others flat", () => {
    mount(
      wakeItem,
      fakeStore(
        watch([
          {
            kind: "review_or_comment",
            repo: "acme/app",
            number: 4,
            title: "Rename",
            type: "review",
            state: "CHANGES_REQUESTED",
            author: "alice",
            excerpt: "Keep the anchor",
            url: "https://gh.test/r",
          },
          { kind: "conflicts", repo: "acme/app", number: 5, title: "Other" },
        ]),
      ),
    );
    expect(cards().map((card) => card.getAttribute("data-expandable"))).toEqual(["true", null]);
    const toggle = must(cards()[0], "first card").querySelector(
      "button[aria-expanded]",
    ) as HTMLButtonElement;
    expect(toggle.getAttribute("aria-label")).toBe("Show details for #4 Rename");
    toggle.click();
    flushSync();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.body.textContent).toContain("alice: Keep the anchor");
    expect(document.body.textContent).toContain("View review");
  });

  it("keeps the summary and folded events in view when a links-only card expands", () => {
    mount(
      wakeItem,
      fakeStore(
        watch([
          {
            kind: "check_failed",
            repo: "acme/app",
            number: 12,
            title: "Break the tests",
            check: { name: "test", url: "https://ci.test/test" },
            pending: 2,
          },
          { kind: "conflicts", repo: "acme/app", number: 12, title: "Break the tests" },
        ]),
      ),
    );
    const card = must(cards()[0], "first card");
    expect(card.querySelector("[class*='threadMessagePreview']")?.textContent).toBe(
      "test failed, 2 running, conflicts",
    );
    (card.querySelector("button[aria-expanded]") as HTMLButtonElement).click();
    flushSync();
    expect(card.querySelector("[class*='threadMessagePreview']")).toBeNull();
    const body = card.querySelector("[class*='threadMessageBody']")!;
    expect(body.textContent).toContain("test failed, 2 running, conflicts");
    const link = body.querySelector("a")!;
    expect([link.textContent, link.getAttribute("href"), link.getAttribute("target")]).toEqual([
      "View test log",
      "https://ci.test/test",
      "_blank",
    ]);
  });

  it("falls back to a watch update card, never a You bubble, when the wake isn't known", () => {
    mount(wakeItem, null, arrivalMotion(wakeItem));
    expect(heads()).toEqual(["#12watch update"]);
    expect(cards()[0]?.getAttribute("data-arrive")).toBe("settle");
    expect(document.querySelector("[class*='userBubble']")).toBeNull();
  });

  it("settles only once when a fallback hydrates and keeps the card through unrelated updates", () => {
    const [store, setStore] = createSignal<PrWatchStore | null>(null);
    const update = (title: string) =>
      fakeStore(watch([{ kind: "ready_to_merge", repo: "acme/app", number: 12, title }]));
    dispose = render(
      () => (
        <PluginFeaturesContext value={{ ...defaultPluginFeatures, prWatch: store }}>
          <PrTimelineRow item={wakeItem} hostId={null} arrival="settle" />
        </PluginFeaturesContext>
      ),
      document.body,
    );
    expect(cards()[0]?.getAttribute("data-arrive")).toBe("settle");
    setStore(update("Ready"));
    flushSync();
    const card = must(cards()[0]);
    expect(card.hasAttribute("data-arrive")).toBe(false);
    const link = card.querySelector("a")!;
    link.focus();
    setStore(update("Ready"));
    flushSync();
    expect(document.activeElement).toBe(link);
    setStore(update("Updated"));
    flushSync();
    expect(link.textContent).toContain("Updated");
  });

  it("forwards arrival motion classified by arrivalMotion from TimelineRow to PR wake cards", async () => {
    const store = fakeStore(
      watch([{ kind: "ready_to_merge", repo: "acme/app", number: 12, title: "Ship it" }]),
    );
    dispose = render(
      () => (
        <PluginFeaturesContext value={{ ...defaultPluginFeatures, prWatch: () => store }}>
          <TimelineRow
            item={wakeItem}
            hostId={null}
            isTurnStart
            arrival={arrivalMotion(wakeItem)}
          />
        </PluginFeaturesContext>
      ),
      document.body,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(cards()).toHaveLength(1);
    expect(cards()[0]?.getAttribute("data-arrive")).toBe("settle");
  });

  it("renders one right-aligned below-card timestamp below a multi-card stack and keeps card headers clean", () => {
    const ts = new Date().toISOString();
    const timedWake = { ...wakeItem, timestamp: ts };
    mount(
      timedWake,
      fakeStore(
        watch([
          { kind: "ready_to_merge", repo: "acme/app", number: 3, title: "Add ready marker" },
          {
            kind: "check_failed",
            repo: "acme/app",
            number: 12,
            title: "Break the tests",
            check: { name: "test", url: "https://ci.test/test" },
            pending: 1,
          },
        ]),
      ),
    );
    expect(cards()).toHaveLength(2);
    for (const card of cards()) {
      expect(card.querySelector("time")).toBeNull();
    }
    const block = document.querySelector<HTMLElement>("[data-timeline-key]")!;
    const footers = block.querySelectorAll<HTMLElement>("[class*='footer']");
    expect(footers).toHaveLength(1);
    const footer = must(footers[0], "footer");
    expect(footer.className).toContain("right");
    expect(block.lastElementChild).toBe(footer);
    const timeEl = footer.querySelector("time")!;
    expect(timeEl.dateTime).toBe(ts);
    expect(timeEl.dataset.tooltip).toBe(formatFullTimestamp(ts));

    dispose?.();
    dispose = null;
    document.body.replaceChildren();
    mount(timedWake, null);
    expect(cards()).toHaveLength(1);
    expect(cards()[0]?.querySelector("time")).toBeNull();
    const fallbackFooter = document.querySelector<HTMLElement>(
      "[data-timeline-key] [class*='footer']",
    )!;
    expect(fallbackFooter.className).toContain("right");
    expect(fallbackFooter.querySelector("time")?.dateTime).toBe(ts);
  });
});

describe("queued PR wake", () => {
  function mountQueued(store: PrWatchStore | null) {
    dispose = render(
      () => (
        <PluginFeaturesContext value={{ ...defaultPluginFeatures, prWatch: () => store }}>
          <QueuedPrWake messageId="pr-watch:pw_a:1" hostId={null} />
        </PluginFeaturesContext>
      ),
      document.body,
    );
  }

  it("names the first PR with an overflow tooltip, then its verb and the rest", () => {
    mountQueued(
      fakeStore(
        watch([
          {
            kind: "check_failed",
            repo: "acme/app",
            number: 12,
            title: "Break the tests",
            check: { name: "test", url: "https://ci.test/test" },
            pending: 0,
          },
          { kind: "ready_to_merge", repo: "acme/app", number: 3, title: "Add ready marker" },
        ]),
      ),
    );
    const title = document.querySelector("[data-tooltip]")!;
    expect(title.textContent).toBe("#12 Break the tests");
    expect([
      title.getAttribute("data-tooltip"),
      title.getAttribute("data-tooltip-overflow"),
    ]).toEqual(["#12 Break the tests", "true"]);
    expect(title.nextElementSibling?.textContent).toBe("failed a check and 1 more");
  });

  it("reads Watch update when the wake isn't known", () => {
    mountQueued(null);
    expect(document.body.textContent).toBe("Watch update");
    expect(document.querySelector("[data-tooltip]")).toBeNull();
  });
});

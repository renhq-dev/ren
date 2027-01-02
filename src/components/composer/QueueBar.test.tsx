import { wakeMessageId as swarmWakeMessageId } from "@ren/protocol/ren/swarm";
import { wakeMessageId as workflowWakeMessageId } from "@ren/protocol/ren/workflows";
import { asHostId } from "../../lib/daemon/hostRef";
import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { createSwarmStore } from "../../lib/swarm/swarmStore";
import { createWorkflowStore } from "../../lib/workflows/workflowStore";
import { fakeRoutedClient } from "../../test/fakeDaemon";
import { fakePluginClient } from "../../test/fakePluginClient";
import { createRoot, createRenderEffect, createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import type { ThreadQueueItem } from "../../lib/daemon/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueueBarController } from "../../lib/composer/queueBarController";
import type { QueueExit } from "../../lib/composer/queueRows";
import { collectMediaViewerGallery } from "../../lib/media/mediaViewerGallery";
import { QueueBar, type QueueBarProps } from "./QueueBar";
import { stubMatchMedia } from "../../test/domStubs";

const item = (id: string): ThreadQueueItem => ({
  id,
  seq: 1,
  enqueuedAt: "2026-12-14T00:00:00.000Z",
  text: `Queued ${id}`,
  sender: { kind: "user" },
  held: false,
  state: "queued",
});

const queueOf = (
  items: () => ThreadQueueItem[],
  patch: Partial<QueueBarProps["queue"]> = {},
): QueueBarProps["queue"] => ({
  items,
  animateIn: () => false,
  intents: new Map<string, QueueExit>(),
  isPending: () => false,
  actionFor: () => null,
  sendNow: async () => {},
  editItem: async () => {},
  withdraw: async () => {},
  ...patch,
});

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("QueueBar while a prompt is pending", () => {
  it("disarms on the first busy render and resets the deck on the first render of another thread", () => {
    const [threadId, setThreadId] = createSignal("one");
    const rows = [item("a"), item("b")];
    const [busy, setBusy] = createSignal(false);
    const queue = queueOf(() => rows, { isPending: busy });
    const frames: unknown[] = [];
    const ctrl = createRoot((stop) => {
      dispose = stop;
      const bar = createQueueBarController({
        threadId,
        client: () => null,
        clientEpoch: () => 1,
        connState: () => "connected",
        locked: () => false,
        queue: () => queue,
        ghostClass: "",
      });
      createRenderEffect(
        () => [
          threadId(),
          bar.deck().mode,
          bar.rowMenu()?.id,
          bar.brokenImages(),
          busy(),
          bar.removal.armedKey(),
        ],
        (frame) => {
          frames.push(frame);
        },
      );
      return bar;
    });
    flush();
    ctrl.expandDeck(false);
    ctrl.toggleRowMenu("a", document.createElement("button"), false);
    ctrl.markBrokenImage("a");
    ctrl.removal.press("a");
    flush();
    expect(frames.at(-1)).toEqual(["one", "expanded", "a", { a: true }, false, "a"]);
    frames.length = 0;
    setBusy(true);
    flush();
    expect(frames).toEqual([["one", "expanded", undefined, { a: true }, true, null]]);
    setBusy(false);
    flush();
    ctrl.removal.press("a");
    flush();
    expect(ctrl.removal.armedKey()).toBe("a");
    frames.length = 0;
    setThreadId("two");
    flush();
    expect(frames).toEqual([["two", "collapsed", undefined, {}, false, null]]);
  });

  it("collapses the deck and offers no way to fan it out until the prompt is answered", () => {
    const [locked, setLocked] = createSignal(false);
    const items = [item("a"), item("b"), item("c")];
    dispose = render(
      () => (
        <QueueBar
          client={null}
          clientEpoch={1}
          threadId="thread"
          threads={[]}
          connState="connected"
          locked={locked()}
          queue={queueOf(() => items)}
        />
      ),
      document.body,
    );
    const showAll = () =>
      document.body.querySelector<HTMLButtonElement>(
        'button[aria-label="Show all 3 queued messages"]',
      );
    const expanded = () => document.body.querySelector('[data-expanded="true"]') !== null;

    showAll()!.click();
    flush();
    expect(expanded()).toBe(true);

    setLocked(true);
    flush();
    expect(expanded()).toBe(false);
    expect(showAll()).toBeNull();

    setLocked(false);
    flush();
    showAll()!.click();
    flush();
    expect(expanded()).toBe(true);
  });
});

describe("QueueBar message from an archived sender", () => {
  it("shows the sender's title when the queued message has none", async () => {
    const queued: ThreadQueueItem = {
      ...item("q1"),
      sender: { kind: "agent_message", agentId: "s1" },
    };
    const fetchThread = vi.fn(async () => ({
      id: "s1",
      title: "Archived captain",
      provider: "claude",
      model: "opus",
    }));
    dispose = render(
      () => (
        <QueueBar
          client={fakeRoutedClient({ fetchThread })}
          clientEpoch={1}
          threadId="t1"
          threads={[]}
          connState="connected"
          queue={queueOf(() => [queued])}
        />
      ),
      document.body,
    );

    const link = () => document.querySelector<HTMLElement>('button[data-thread-id="s1"]')!;
    expect(link().textContent).toContain("Another thread");
    await vi.waitFor(() => expect(link().textContent).toContain("Archived captain"));
    expect(fetchThread).toHaveBeenCalledTimes(1);
  });
});

describe("QueueBar Remove", () => {
  it("removes a queued message only on the second press of its armed Remove", async () => {
    const queued = item("q1");
    const withdraw = vi.fn(async () => {});
    dispose = render(
      () => (
        <QueueBar
          client={null}
          clientEpoch={1}
          threadId="t1"
          threads={[]}
          connState="connected"
          queue={queueOf(() => [queued], { withdraw })}
        />
      ),
      document.body,
    );
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    await settle();

    const removeButton = document.body.querySelector<HTMLButtonElement>(
      '[aria-label="Remove from queue"]',
    )!;
    removeButton.click();
    await settle();
    expect(withdraw).not.toHaveBeenCalled();
    expect(removeButton.getAttribute("aria-label")).toBe("Confirm remove");
    expect(removeButton.textContent).toBe("Confirm remove");

    removeButton.click();
    await settle();
    expect(withdraw).toHaveBeenCalledWith("q1");
  });

  it("arms Remove on a collapsed stack without expanding it and stays armed while removal is in flight", async () => {
    const items = [item("a"), item("b")];
    const [action, setAction] = createSignal<"remove" | null>(null);
    const withdraw = vi.fn(async () => {
      setAction("remove");
    });
    dispose = render(
      () => (
        <QueueBar
          client={null}
          clientEpoch={1}
          threadId="t1"
          threads={[]}
          connState="connected"
          queue={queueOf(() => items, {
            withdraw,
            actionFor: (id) => (id === "a" ? action() : null),
          })}
        />
      ),
      document.body,
    );
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    await settle();

    const removeButton = document.body.querySelector<HTMLButtonElement>(
      '[aria-label="Remove from queue"]',
    )!;
    const svg = removeButton.querySelector("svg")!;
    svg.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await settle();
    expect(document.body.querySelector('[data-expanded="true"]')).toBeNull();
    expect(removeButton.textContent).toBe("Confirm remove");

    removeButton.click();
    await settle();
    expect(withdraw).toHaveBeenCalledWith("a");
    expect(removeButton.textContent).toBe("Confirm remove");
    expect(removeButton.getAttribute("data-armed")).toBe("true");
  });

  it("removes through the row menu when Confirm remove keeps keyboard focus", async () => {
    const queued = item("q1");
    const withdraw = vi.fn(async () => {});
    dispose = render(
      () => (
        <QueueBar
          client={null}
          clientEpoch={1}
          threadId="t1"
          threads={[]}
          connState="connected"
          queue={queueOf(() => [queued], { withdraw })}
        />
      ),
      document.body,
    );
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    await settle();

    document.body
      .querySelector<HTMLButtonElement>('button[aria-label="Queued message actions"]')!
      .click();
    await settle();
    const menuRemove = () =>
      [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((el) =>
        el.textContent?.includes("emove"),
      );
    menuRemove()!.focus();
    menuRemove()!.click();
    await settle();
    expect(withdraw).not.toHaveBeenCalled();
    expect(menuRemove()!.textContent).toBe("Confirm remove");
    expect(document.activeElement).toBe(menuRemove());

    menuRemove()!.click();
    await settle();
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(withdraw).toHaveBeenCalledWith("q1");
  });

  it("opens queued message menu with instantOpen and closes immediately on confirmed withdrawal", () => {
    vi.useFakeTimers();
    try {
      const [items, setItems] = createSignal<ThreadQueueItem[]>([item("q1")]);
      const withdraw = vi.fn(async (id: string) => {
        setItems((prev) => prev.filter((entry) => entry.id !== id));
      });
      dispose = render(
        () => (
          <QueueBar
            client={null}
            clientEpoch={1}
            threadId="t1"
            threads={[]}
            connState="connected"
            queue={queueOf(items, { withdraw })}
          />
        ),
        document.body,
      );

      const menuTrigger = document.body.querySelector<HTMLButtonElement>(
        'button[aria-label="Queued message actions"]',
      )!;
      menuTrigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
      flush();
      const kbPop = document.body.querySelector<HTMLElement>(
        '[data-popover][aria-label="Queued message actions"]',
      )!;
      expect(kbPop.getAttribute("data-motion")).toBe("none");
      expect(kbPop.hasAttribute("data-instant-open")).toBe(true);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      flush();
      expect(
        document.body.querySelector('[data-popover][aria-label="Queued message actions"]'),
      ).toBeNull();

      menuTrigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      flush();
      const pop = document.body.querySelector<HTMLElement>(
        '[data-popover][aria-label="Queued message actions"]',
      )!;
      expect(pop.hasAttribute("data-instant-open")).toBe(true);
      expect(pop.hasAttribute("data-motion")).toBe(false);

      const removeBtn = [...pop.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (el) => el.textContent?.includes("Remove"),
      )!;
      removeBtn.click();
      flush();
      expect(removeBtn.textContent).toBe("Confirm remove");
      removeBtn.click();
      flush();
      expect(withdraw).toHaveBeenCalledExactlyOnceWith("q1");
      expect(document.body.querySelector('button[aria-label="Queued message actions"]')).toBeNull();
      expect(pop.dataset.state).toBe("closed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("confirms queued message removal with keyboard focus under reduced motion", () => {
    stubMatchMedia((query) => query === "(prefers-reduced-motion: reduce)");
    const withdraw = vi.fn(async () => {});
    dispose = render(
      () => (
        <QueueBar
          client={null}
          clientEpoch={1}
          threadId="t1"
          threads={[]}
          connState="connected"
          queue={queueOf(() => [item("q1")], { withdraw })}
        />
      ),
      document.body,
    );

    document.body
      .querySelector<HTMLButtonElement>('button[aria-label="Queued message actions"]')!
      .click();
    flush();
    const removeBtn = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((el) => el.textContent?.includes("Remove"))!;
    removeBtn.focus();
    removeBtn.click();
    flush();
    expect(removeBtn.textContent).toBe("Confirm remove");
    removeBtn.click();
    flush();
    expect(withdraw).toHaveBeenCalledExactlyOnceWith("q1");
  });
});

describe("QueueBar queued switch", () => {
  it("names the target model beside the harness and tags the alternate account once", () => {
    const queued: ThreadQueueItem = {
      ...item("s1"),
      providerSwitch: { provider: "claude-alt", model: "claude-opus-5-5" },
    };
    dispose = render(
      () => (
        <QueueBar
          client={null}
          clientEpoch={1}
          threadId="t1"
          threads={[]}
          connState="connected"
          queue={queueOf(() => [queued])}
          harnessCatalog={[
            {
              harnessId: "claude-alt",
              label: "Claude Code (Alternate)",
              parentHarnessId: "claude",
              models: [
                { id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, reasoningOptions: [] },
              ],
              permissions: [],
            },
          ]}
          alternateAccounts={[
            { id: "claude-alt", parentHarnessId: "claude", label: "Alternate", enabled: true },
          ]}
        />
      ),
      document.body,
    );
    const tag = document.body.querySelector("[data-queued-switch]")!;
    expect(tag.textContent).toBe("Claude Code / Opus 5.5Alternate");
    expect(tag.querySelectorAll("[data-account-tag]")).toHaveLength(1);
  });
});

describe("QueueBar floating expanded deck", () => {
  it("keeps surviving cards mounted and moves focusable controls with the lead", () => {
    const [items, setItems] = createSignal(["a", "b", "c", "d"].map(item));
    dispose = render(
      () => (
        <QueueBar
          client={null}
          clientEpoch={1}
          threadId="t1"
          threads={[]}
          connState="connected"
          queue={queueOf(items)}
        />
      ),
      document.body,
    );
    const cards = () => [...document.querySelectorAll<HTMLElement>("[data-flip-key]")];
    const visible = () => cards().filter((el) => !el.inert && !el.hasAttribute("aria-hidden"));
    const lead = () =>
      document.querySelector('[data-queue-action="send-now"]')?.closest("[data-flip-key]");
    const second = cards()[1];
    expect(cards()).toHaveLength(3);
    expect(visible()).toEqual([lead()]);
    setItems((prev) => prev.slice(1));
    flush();
    expect(lead()).toBe(second);
    expect(visible()).toEqual([second]);
    document
      .querySelector<HTMLButtonElement>('button[aria-expanded="false"][aria-label^="Show all"]')!
      .click();
    flush();
    expect(visible()).toHaveLength(3);
    expect(cards()[0]).toBe(second);
  });

  it("locks the outer slot height on expand and clears it on collapse and auto-collapse", () => {
    const [items, setItems] = createSignal<ThreadQueueItem[]>([item("a"), item("b"), item("c")]);
    dispose = render(
      () => (
        <QueueBar
          client={null}
          clientEpoch={1}
          threadId="t1"
          threads={[]}
          connState="connected"
          queue={queueOf(items)}
        />
      ),
      document.body,
    );

    const zone = document.body.firstElementChild as HTMLDivElement;
    vi.spyOn(zone, "getBoundingClientRect").mockReturnValue({
      top: 700,
      bottom: 752,
      left: 22,
      right: 600,
      width: 578,
      height: 52,
      x: 22,
      y: 700,
      toJSON: () => ({}),
    });

    expect(zone.style.height).toBe("");
    document.body
      .querySelector<HTMLButtonElement>('button[aria-label="Show all 3 queued messages"]')!
      .click();
    flush();
    expect(zone.getAttribute("data-expanded")).toBe("true");
    expect(zone.style.height).toBe("52px");
    expect(zone.style.zIndex).toBe("");
    expect(zone.querySelector("button[aria-expanded='true']")?.textContent).toBe(
      "Collapse queue (3)",
    );

    document.body.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!.click();
    flush();
    expect(zone.getAttribute("data-expanded")).toBeNull();
    expect(zone.style.height).toBe("");

    document.body
      .querySelector<HTMLButtonElement>('button[aria-label="Show all 3 queued messages"]')!
      .click();
    flush();
    expect(zone.style.height).toBe("52px");
    setItems([item("a")]);
    flush();
    expect(zone.getAttribute("data-expanded")).toBeNull();
    expect(zone.style.height).toBe("");

    setItems([item("a"), item("b")]);
    flush();
    document.body
      .querySelector<HTMLButtonElement>('button[aria-label="Show all 2 queued messages"]')!
      .click();
    flush();
    expect(zone.style.height).toBe("52px");
  });

  it("restores focus on keyboard Collapse stack and hands focus to the next row or composer on removal without stealing external focus", async () => {
    const [items, setItems] = createSignal<ThreadQueueItem[]>([item("a"), item("b")]);
    const main = document.createElement("main");
    const composer = document.createElement("textarea");
    const other = document.createElement("button");
    const slot = document.createElement("div");
    main.append(slot, composer, other);
    document.body.append(main);
    dispose = render(
      () => (
        <QueueBar
          client={null}
          clientEpoch={1}
          threadId="t1"
          threads={[]}
          connState="connected"
          queue={queueOf(items, {
            withdraw: async (id) => {
              setItems((prev) => prev.filter((entry) => entry.id !== id));
            },
          })}
        />
      ),
      slot,
    );

    const expandBtn = () =>
      slot.querySelector<HTMLButtonElement>('button[aria-label^="Show all"]')!;
    expandBtn().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flush();
    await Promise.resolve();
    const collapseBtn = slot.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!;
    expect(document.activeElement).toBe(collapseBtn);

    collapseBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flush();
    await Promise.resolve();
    expect(document.activeElement).toBe(expandBtn());

    expandBtn().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flush();
    await Promise.resolve();
    const firstRemove = slot.querySelector<HTMLButtonElement>(
      '[data-flip-key="a"] [data-queue-action="remove"]',
    )!;
    firstRemove.focus();
    firstRemove.click();
    flush();
    firstRemove.click();
    flush();
    await Promise.resolve();
    const secondRemove = slot.querySelector<HTMLButtonElement>(
      '[data-flip-key="b"] [data-queue-action="remove"]',
    )!;
    expect(document.activeElement).toBe(secondRemove);

    secondRemove.click();
    flush();
    secondRemove.click();
    flush();
    await Promise.resolve();
    expect(document.activeElement).toBe(composer);

    setItems([item("c")]);
    flush();
    other.focus();
    setItems([]);
    flush();
    await Promise.resolve();
    expect(document.activeElement).toBe(other);
  });

  it("hands off focus when narrow menu removal finishes synchronously and when async withdrawal blurs a disabled button", async () => {
    vi.useFakeTimers();
    try {
      const [items, setItems] = createSignal<ThreadQueueItem[]>([item("a"), item("b")]);
      const main = document.createElement("main");
      const composer = document.createElement("textarea");
      const slot = document.createElement("div");
      main.append(slot, composer);
      document.body.append(main);
      const pending: { finish?: () => void } = {};
      dispose = render(
        () => (
          <QueueBar
            client={null}
            clientEpoch={1}
            threadId="t1"
            threads={[]}
            connState="connected"
            queue={queueOf(items, {
              withdraw: async (id) => {
                if (id === "a") {
                  setItems((prev) => prev.filter((entry) => entry.id !== id));
                  return;
                }
                await new Promise<void>((resolve) => {
                  pending.finish = () => {
                    setItems((prev) => prev.filter((entry) => entry.id !== id));
                    resolve();
                  };
                });
              },
            })}
          />
        ),
        slot,
      );

      const trigger = slot.querySelector<HTMLButtonElement>(
        '[data-flip-key="a"] [data-queue-action="menu"]',
      )!;
      trigger.focus();
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
      flush();
      const removeMenuItem = [
        ...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ].find((el) => el.textContent?.includes("Remove"))!;
      removeMenuItem.focus();
      removeMenuItem.click();
      flush();
      removeMenuItem.click();
      flush();
      expect(
        [...slot.querySelectorAll<HTMLElement>("[data-flip-key]")].map((e) => e.dataset.flipKey),
      ).toEqual(["b"]);
      await Promise.resolve();
      const bMenuBtn = slot.querySelector<HTMLButtonElement>(
        '[data-flip-key="b"] [data-queue-action="menu"]',
      )!;
      expect(document.activeElement).toBe(bMenuBtn);

      const bRemove = slot.querySelector<HTMLButtonElement>(
        '[data-flip-key="b"] [data-queue-action="remove"]',
      )!;
      bRemove.focus();
      bRemove.click();
      flush();
      bRemove.click();
      flush();
      bRemove.blur();
      expect(document.activeElement).toBe(document.body);
      pending.finish?.();
      flush();
      await Promise.resolve();
      await Promise.resolve();
      expect(document.activeElement).toBe(composer);
    } finally {
      dispose?.();
      dispose = null;
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
    }
  });

  it("clears pending focus ownership when withdrawal fails internally so later dispatch does not steal focus", async () => {
    const [items, setItems] = createSignal<ThreadQueueItem[]>([item("a")]);
    const main = document.createElement("main");
    const composer = document.createElement("textarea");
    const slot = document.createElement("div");
    main.append(slot, composer);
    document.body.append(main);

    dispose = render(
      () => (
        <QueueBar
          client={null}
          clientEpoch={1}
          threadId="t1"
          threads={[]}
          connState="connected"
          queue={queueOf(items, {
            withdraw: async () => {},
          })}
        />
      ),
      slot,
    );

    const removeBtn = slot.querySelector<HTMLButtonElement>(
      '[data-flip-key="a"] [data-queue-action="remove"]',
    )!;
    removeBtn.focus();
    removeBtn.click();
    flush();
    removeBtn.click();
    flush();
    removeBtn.blur();
    expect(document.activeElement).toBe(document.body);

    await Promise.resolve();
    await Promise.resolve();

    setItems([]);
    flush();
    await Promise.resolve();
    await Promise.resolve();
    expect(document.activeElement).toBe(document.body);
  });
});

describe("QueueBar media attachment chips", () => {
  it("renders local queued videos as playable media viewer chips alongside images and falls back on remote threads", () => {
    const [threadId, setThreadId] = createSignal("t1");
    const queued: ThreadQueueItem = {
      ...item("q-media"),
      text: "Check these",
      attachments: [
        {
          type: "uploaded_file",
          id: "img-1",
          fileName: "dialog.png",
          mimeType: "image/png",
          size: 4096,
          path: "/Users/me/dialog.png",
          role: "image",
        },
        {
          type: "uploaded_file",
          id: "vid-1",
          fileName: "recording.mp4",
          mimeType: "video/mp4",
          size: 1_572_864,
          path: "/Users/me/recording.mp4",
        },
      ],
    };

    dispose = render(
      () => (
        <div data-host-id="">
          <QueueBar
            client={null}
            clientEpoch={1}
            threadId={threadId()}
            threads={[]}
            connState="connected"
            queue={queueOf(() => [queued])}
          />
        </div>
      ),
      document.body,
    );

    const videoChip = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Play recording.mp4"]',
    )!;
    expect(videoChip.dataset.tooltip).toBe("1.5 MB");
    expect(videoChip.dataset.tooltipOverflowText).toBe("recording.mp4");
    const zoom = document.body.querySelector<HTMLButtonElement>("button[data-zoom-trigger]")!;
    expect(zoom.dataset.tooltip).toBe("4 KB");
    expect(zoom.dataset.tooltipOverflowText).toBe("dialog.png");
    expect(videoChip.dataset.mediaViewerVideoSrc).toBe(
      "/local-video?path=%2FUsers%2Fme%2Frecording.mp4",
    );
    const gallery = collectMediaViewerGallery(videoChip);
    expect(gallery.index).toBe(1);
    expect(gallery.items).toHaveLength(2);
    expect(gallery.items[0]?.kind).toBe("image");
    expect(gallery.items[1]).toMatchObject({
      kind: "video",
      src: "/local-video?path=%2FUsers%2Fme%2Frecording.mp4",
      alt: "recording.mp4",
    });

    setThreadId("srv_gpu:t1");
    flush();
    expect(document.body.querySelector('button[aria-label="Play recording.mp4"]')).toBeNull();
    expect(document.body.textContent).toContain("recording.mp4");
    const file = document.body.querySelector<HTMLElement>('[data-tooltip="recording.mp4"]')!;
    expect(file.dataset.tooltipOverflow).toBe("true");
    expect(file.parentElement!.dataset.tooltip).toBeUndefined();
  });
});

describe("QueueBar held-Enter, remove failure focus, and narrow row menu arm announcement", () => {
  it("blocks held-Enter cascade on Send now while keeping neighbor focus handoff", async () => {
    stubMatchMedia((query) => query === "(prefers-reduced-motion: reduce)");
    const [items, setItems] = createSignal<ThreadQueueItem[]>([item("q1"), item("q2")]);
    const sendNow = vi.fn(async (target: ThreadQueueItem) => {
      setItems((prev) => prev.filter((entry) => entry.id !== target.id));
    });
    dispose = render(
      () => (
        <QueueBar
          client={null}
          clientEpoch={1}
          threadId="t1"
          threads={[]}
          connState="connected"
          queue={queueOf(items, { sendNow })}
        />
      ),
      document.body,
    );

    const sendBtn = () =>
      document.body.querySelector<HTMLButtonElement>('[data-queue-action="send-now"]')!;
    sendBtn().focus();
    sendBtn().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flush();
    await Promise.resolve();
    await Promise.resolve();

    expect(sendNow).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(sendBtn());
    expect(sendBtn().closest<HTMLElement>("[data-flip-key]")?.dataset.flipKey).toBe("q2");

    const repeatEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    sendBtn().dispatchEvent(repeatEnter);
    expect(repeatEnter.defaultPrevented).toBe(true);
    expect(sendNow).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    const freshEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    sendBtn().dispatchEvent(freshEnter);
    expect(freshEnter.defaultPrevented).toBe(false);
    sendBtn().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect(sendNow).toHaveBeenCalledTimes(2);
  });

  it("keeps focus on Remove via aria-disabled across a failed withdrawal and announces narrow rowMenu arming", async () => {
    const [actionId, setActionId] = createSignal<string | null>(null);
    let settleFailedWithdraw!: () => void;
    const withdraw = vi.fn(
      (id: string) =>
        new Promise<void>((resolve) => {
          setActionId(id);
          settleFailedWithdraw = () => {
            setActionId(null);
            resolve();
          };
        }),
    );
    dispose = render(
      () => (
        <QueueBar
          client={null}
          clientEpoch={1}
          threadId="t1"
          threads={[]}
          connState="connected"
          queue={queueOf(() => [item("q1")], {
            withdraw,
            actionFor: (id) => (actionId() === id ? "remove" : null),
          })}
        />
      ),
      document.body,
    );

    const removeBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-queue-action="remove"]',
    )!;
    removeBtn.focus();
    removeBtn.click();
    flush();
    expect(removeBtn.textContent).toBe("Confirm remove");
    removeBtn.click();
    flush();
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(removeBtn.disabled).toBe(false);
    expect(removeBtn.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(removeBtn);

    settleFailedWithdraw();
    flush();
    await Promise.resolve();
    await Promise.resolve();
    expect(removeBtn.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(removeBtn);

    document.body
      .querySelector<HTMLButtonElement>('button[aria-label="Queued message actions"]')!
      .click();
    flush();
    const menuRemove = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((el) => el.textContent?.includes("Remove"))!;
    menuRemove.click();
    flush();
    expect(document.body.querySelector("[data-live-announce]")?.textContent).toBe("Confirm remove");
  });

  it("blocks held-Enter from withdrawing via narrow menu Edit on open and latches held-Enter across Edit handoff", async () => {
    const editItem = vi.fn(async () => {});
    dispose = render(
      () => (
        <QueueBar
          client={null}
          clientEpoch={1}
          threadId="t1"
          threads={[]}
          connState="connected"
          queue={queueOf(() => [item("q1")], { editItem })}
        />
      ),
      document.body,
    );

    const actionsBtn = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Queued message actions"]',
    )!;
    actionsBtn.focus();
    actionsBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flush();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));

    const editMenuItem = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((el) => el.textContent?.includes("Edit"))!;
    expect(document.activeElement).toBe(editMenuItem);

    const repeatOnEdit = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    editMenuItem.dispatchEvent(repeatOnEdit);
    expect(repeatOnEdit.defaultPrevented).toBe(true);
    expect(editItem).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    const deliberateEdit = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    editMenuItem.dispatchEvent(deliberateEdit);
    expect(deliberateEdit.defaultPrevented).toBe(false);
    editMenuItem.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect(editItem).toHaveBeenCalledTimes(1);

    const leakedComposerEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(leakedComposerEnter);
    expect(leakedComposerEnter.defaultPrevented).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
  });

  it("closes a stale row menu and disarms removal on dispatch or reconnect", () => {
    const [items, setItems] = createSignal([item("a")]);
    const [epoch, setEpoch] = createSignal(1);
    dispose = render(
      () => (
        <QueueBar
          client={null}
          clientEpoch={epoch()}
          threadId="t1"
          threads={[]}
          connState="connected"
          queue={queueOf(items)}
        />
      ),
      document.body,
    );
    const trigger = document.querySelector<HTMLButtonElement>('[data-queue-action="menu"]')!;
    const arm = () => {
      trigger.click();
      flush();
      document.querySelector<HTMLButtonElement>('[role="menuitem"][data-arm]')!.click();
      flush();
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
    };
    arm();
    setEpoch(2);
    flush();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    arm();
    setItems([{ ...item("a"), state: "dispatching" }]);
    flush();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    setItems([item("a")]);
    flush();
    expect(document.querySelector('[data-queue-action="remove"]')?.getAttribute("aria-label")).toBe(
      "Remove from queue",
    );
  });

  it("does not move focus into another thread after the last row exits", async () => {
    const [thread, setThread] = createSignal("a");
    const [items, setItems] = createSignal([item("q")]);
    dispose = render(
      () => (
        <>
          <QueueBar
            client={null}
            clientEpoch={1}
            threadId={thread()}
            threads={[]}
            connState="connected"
            queue={queueOf(items)}
          />
          <textarea data-composer-input="" />
        </>
      ),
      document.body,
    );
    document.querySelector<HTMLButtonElement>('[data-queue-action="edit"]')!.focus();
    setItems([]);
    setThread("b");
    await Promise.resolve();
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps Send now and Edit slots mounted and disabled when the lead item enters dispatching", () => {
    const [items, setItems] = createSignal<ThreadQueueItem[]>([item("q1"), item("q2")]);
    dispose = render(
      () => (
        <QueueBar
          client={null}
          clientEpoch={1}
          threadId="t1"
          threads={[]}
          connState="connected"
          queue={queueOf(items)}
        />
      ),
      document.body,
    );

    const leadCard = () => document.body.querySelector<HTMLElement>('[data-flip-key="q1"]')!;
    const actionKinds = () =>
      [...leadCard().querySelectorAll<HTMLButtonElement>("[data-queue-action]")].map(
        (btn) => btn.dataset.queueAction,
      );
    const sendBtn = leadCard().querySelector<HTMLButtonElement>('[data-queue-action="send-now"]')!;
    const editBtn = leadCard().querySelector<HTMLButtonElement>('[data-queue-action="edit"]')!;
    expect(actionKinds()).toEqual(["edit", "send-now", "remove", "menu"]);
    expect(sendBtn.getAttribute("aria-busy")).toBeNull();

    setItems([{ ...item("q1"), state: "dispatching" }, item("q2")]);
    flush();

    expect(actionKinds()).toEqual(["edit", "send-now", "remove", "menu"]);
    expect(leadCard().querySelector('[data-queue-action="send-now"]')).toBe(sendBtn);
    expect(leadCard().querySelector('[data-queue-action="edit"]')).toBe(editBtn);
    expect(sendBtn.getAttribute("aria-busy")).toBe("true");
    expect(sendBtn.getAttribute("aria-disabled")).toBe("true");
    expect(editBtn.getAttribute("aria-disabled")).toBe("true");
  });

  it("renders cross-host queued swarm and workflow wakes with execution-host provenance and tags", () => {
    const homeSwarm = fakePluginClient();
    const peerSwarm = fakePluginClient();
    const homeWorkflow = fakePluginClient();
    const peerWorkflow = fakePluginClient();
    const queuedItems: ThreadQueueItem[] = [
      { ...item(swarmWakeMessageId("sw-1")), text: "raw swarm wake" },
      { ...item(workflowWakeMessageId("wf-1")), text: "raw workflow wake" },
    ];
    dispose = render(() => {
      const swarms = createSwarmStore({
        hosts: () => [
          { serverId: "home", client: homeSwarm.client },
          { serverId: "mac", client: peerSwarm.client },
        ],
        primaryHostId: () => "home",
      });
      const workflows = createWorkflowStore({
        hosts: () => [
          { serverId: "home", client: homeWorkflow.client },
          { serverId: "mac", client: peerWorkflow.client },
        ],
        primaryHostId: () => "home",
      });
      return (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            primaryHostId: () => asHostId("home"),
            hostLabel: (id) => (id === "mac" ? "Mac Studio" : "Home"),
          }}
        >
          <PluginFeaturesContext
            value={{
              ...defaultPluginFeatures,
              swarms,
              workflows: {
                store: () => workflows,
                reveal: () => {},
                target: () => null,
                clear: () => {},
              },
            }}
          >
            <QueueBar
              client={null}
              clientEpoch={1}
              threadId="owner"
              threads={[]}
              connState="connected"
              queue={queueOf(() => queuedItems)}
            />
          </PluginFeaturesContext>
        </HostRuntimeContext>
      );
    }, document.body);
    flush();

    peerSwarm.push({
      runs: [
        {
          id: "sw-1",
          originAgentId: "owner",
          originServerId: "home",
          name: "remote-board",
          status: "finished",
          peers: [],
          claims: [],
          signedOffCount: 0,
          messageCount: 0,
          commitCount: 0,
          recentCommits: [],
          worktree: "/repo",
          workspaceId: "ws-1",
          branch: "main",
          baseCommit: "abc",
          startedAt: "2026-12-14T00:00:00.000Z",
        },
      ],
    });
    peerWorkflow.push({
      runs: [
        {
          id: "wf-1",
          originAgentId: "owner",
          originServerId: "home",
          name: "review",
          title: "Cross-host check",
          description: "",
          status: "succeeded",
          startedAt: "2026-12-14T00:00:00.000Z",
          finishedAt: "2026-12-14T00:01:00.000Z",
          completedCalls: 1,
          totalCalls: 1,
          cachedCallCount: 0,
          phases: [],
          calls: [],
          display: { verdict: { label: "ship", tone: "ok" } },
        },
      ],
    });
    flush();

    const expand = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Show all 2 queued messages"]',
    );
    expand?.click();
    flush();

    const swarmCard = document.body.querySelector<HTMLElement>(
      `[data-flip-key="${swarmWakeMessageId("sw-1")}"]`,
    );
    const workflowCard = document.body.querySelector<HTMLElement>(
      `[data-flip-key="${workflowWakeMessageId("wf-1")}"]`,
    );
    expect(swarmCard?.querySelector('[data-host-id="mac"]')?.textContent).toContain("remote-board");
    expect(swarmCard?.querySelector("[data-host-tag]")?.textContent).toBe("Mac Studio");
    expect(workflowCard?.querySelector('[data-host-id="mac"]')?.textContent).toContain("ship");
    expect(workflowCard?.querySelector('[data-host-id="mac"]')?.textContent).toContain(
      "Cross-host check",
    );
    expect(workflowCard?.querySelector("[data-host-tag]")?.textContent).toBe("Mac Studio");
  });
});

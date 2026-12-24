import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import type { RenAgentQueueItem } from "@ren/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { createQueueIntents } from "../../lib/composer/queueRows";
import { QueueBar, type QueueBarProps } from "./QueueBar";
import { stubMatchMedia } from "../../test/domStubs";

const item = (id: string): RenAgentQueueItem => ({
  id,
  seq: 1,
  enqueuedAt: "2026-12-14T00:00:00.000Z",
  text: `Queued ${id}`,
  sender: { kind: "user" },
  held: false,
  state: "queued",
});

const queueOf = (
  items: () => RenAgentQueueItem[],
  patch: Partial<QueueBarProps["queue"]> = {},
): QueueBarProps["queue"] => ({
  items,
  animateIn: () => false,
  intents: createQueueIntents(),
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
    expect(expanded()).toBe(true);

    setLocked(true);
    expect(expanded()).toBe(false);
    expect(showAll()).toBeNull();

    setLocked(false);
    showAll()!.click();
    expect(expanded()).toBe(true);
  });
});

describe("QueueBar message from an archived sender", () => {
  it("shows the sender's title when the queued message has none", async () => {
    const queued: RenAgentQueueItem = {
      ...item("q1"),
      sender: { kind: "agent_message", agentId: "s1" },
    };
    const fetchAgent = vi.fn(async () => ({
      agent: { id: "s1", title: "Archived captain", provider: "claude", model: "opus" },
    }));
    dispose = render(
      () => (
        <QueueBar
          client={{ fetchAgent } as unknown as RenDaemonClient}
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
    expect(fetchAgent).toHaveBeenCalledTimes(1);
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
});

describe("QueueBar queued switch", () => {
  it("names the target model beside the harness and tags the alternate account once", () => {
    const queued: RenAgentQueueItem = {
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
              provider: "claude-alt",
              label: "Claude Code (Alternate)",
              parentProvider: "claude",
              models: [
                { id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, thinkingOptions: [] },
              ],
              modes: [],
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
  it("locks the outer slot height on expand and clears it on collapse and auto-collapse", () => {
    const [items, setItems] = createSignal<RenAgentQueueItem[]>([item("a"), item("b"), item("c")]);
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
    expect(zone.getAttribute("data-expanded")).toBe("true");
    expect(zone.style.height).toBe("52px");
    expect(zone.style.zIndex).toBe("");
    expect(zone.querySelector("button[aria-expanded='true']")?.textContent).toBe(
      "Collapse stack (3)",
    );

    document.body.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!.click();
    expect(zone.getAttribute("data-expanded")).toBeNull();
    expect(zone.style.height).toBe("");

    document.body
      .querySelector<HTMLButtonElement>('button[aria-label="Show all 3 queued messages"]')!
      .click();
    expect(zone.style.height).toBe("52px");
    setItems([item("a")]);
    expect(zone.getAttribute("data-expanded")).toBeNull();
    expect(zone.style.height).toBe("");

    setItems([item("a"), item("b")]);
    document.body
      .querySelector<HTMLButtonElement>('button[aria-label="Show all 2 queued messages"]')!
      .click();
    expect(zone.style.height).toBe("52px");
  });
});

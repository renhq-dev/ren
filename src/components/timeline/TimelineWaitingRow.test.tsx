import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import type { RenAgent, RenAgentBackgroundWorkItem } from "@ren/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveWaitingActivity } from "../../lib/threads/activeWork";
import type { HarnessSubagentInfo, RenDaemonClient } from "../../lib/daemon/daemon";
import { PrWatchContext } from "../../lib/prWatch/prWatchContext";
import { prWatchWorkItemId, type PrWatchRow } from "../../lib/prWatch/prWatchDetails";
import type { PrWatchStore } from "../../lib/prWatch/prWatchStore";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import { Timeline } from "./Timeline";
import { stubMatchMedia } from "../../test/domStubs";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;
beforeEach(() => {
  stubMatchMedia();
  vi.stubGlobal("CSS", { escape: (v: string) => v, supports: () => false });
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const client = {
  agents: {
    ref: () => ({
      timeline: {
        subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
        refetch: () =>
          Promise.resolve({
            epoch: "e1",
            entries: [
              {
                seqStart: 1,
                seqEnd: 1,
                timestamp: "2026-12-19T10:00:00.000Z",
                item: { type: "user_message", text: "Fan out", messageId: "u1" },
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
} as unknown as RenDaemonClient;
const child = (id: string, title: string): SidebarNode => ({
  thread: {
    id,
    title,
    provider: "codex",
    model: "gpt-6.3-astra",
    createdAt: `2026-12-19T09:0${id.length}:00.000Z`,
  } as RenAgent,
  location: null,
  parentId: "p",
  contextLabel: null,
  ownStatus: "working",
  effectiveStatus: "working",
  latestActivityAt: "2026-12-19T09:00:00.000Z",
  children: [],
});
const task = (id: string, description: string, canStop = true): RenAgentBackgroundWorkItem => ({
  id,
  kind: "shell",
  description,
  startedAt: "2026-12-19T09:00:00.000Z",
  canStop,
});

function mount(initial: {
  children?: SidebarNode[];
  peers?: SidebarNode[];
  harness?: HarnessSubagentInfo[];
  bg?: RenAgentBackgroundWorkItem[];
  prRows?: PrWatchRow[];
}) {
  const [children, setChildren] = createSignal(initial.children ?? []);
  const [harness] = createSignal(initial.harness ?? []);
  const [bg, setBg] = createSignal(initial.bg ?? []);
  const [stopError, setStopError] = createSignal<string | null>(null);
  const peek = vi.fn();
  const openSubagent = vi.fn();
  const peers = () =>
    [
      ...new Map([...children(), ...(initial.peers ?? [])].map((n) => [n.thread.id, n])).values(),
    ].map((n) => ({ threadId: n.thread.id, name: n.thread.title ?? "", node: n }));
  const activity: ThreadActivityStore = {
    subagents: children,
    subagentHostLabel: () => null,
    waitingPeers: peers,
    subscriptions: () => ({ peers: [], quietSubagentIds: new Set<string>() }),
    harnessSubagents: harness,
    runningHarnessSubagents: harness,
    bgItems: bg,
    bgKnown: () => true,
    stoppingIds: () => ({}),
    stopWork: vi.fn(() => Promise.resolve()),
    stopError,
    clearStopError: () => setStopError(null),
  };
  const node = (): SidebarNode => ({
    ...child("p", "parent"),
    parentId: null,
    ownStatus: "waiting",
    effectiveStatus: "waiting",
    children: children(),
  });
  const prStore = {
    watchedPrs: (threadId: string) => (threadId === "p" ? (initial.prRows ?? []) : []),
    stop: vi.fn(),
  } as unknown as PrWatchStore;
  dispose = render(
    () => (
      <PrWatchContext.Provider value={() => prStore}>
        <Timeline
          client={client}
          threadId="p"
          thread={{ status: "idle" } as RenAgent}
          waitingActivity={resolveWaitingActivity(node(), harness(), bg(), peers())}
          waitingActions={{ activity, threadId: "p", peek, openSubagent }}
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
      </PrWatchContext.Provider>
    ),
    host,
  );
  return { peek, openSubagent, setChildren, setBg, setStopError };
}
const rowButton = () => host.querySelector<HTMLElement>("[data-steps-group] [role='button']");
const menu = () => document.querySelector<HTMLElement>("[data-waiting-menu]");

describe("Timeline waiting row", () => {
  it("peeks single ren subagent, opens single harness subagent, and leaves bare wait non-interactive", async () => {
    const p = mount({ children: [child("c1", "new thread qa")] });
    const b1 = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    b1.click();
    expect([p.peek.mock.calls, menu()]).toEqual([[["c1"]], null]);
    dispose!();

    const h = mount({
      harness: [
        {
          id: "s1",
          provider: "claude",
          model: null,
          title: "Audit",
          subtitle: null,
          status: "running",
          cwd: null,
          createdAt: "",
        },
      ],
    });
    const b2 = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    b2.click();
    expect(h.openSubagent).toHaveBeenCalledWith("s1", b2);
    dispose!();

    mount({});
    await vi.waitFor(() =>
      expect(host.querySelector("[data-steps-group]")?.textContent).toContain("Waiting…"),
    );
    expect(rowButton()).toBeNull();
  });

  it("opens live-updating waiting menu, preserves focus when focused row ends, and switches to dialog role on read-only/stop-error", async () => {
    const qa = child("c1", "qa");
    const docs = child("c22", "docs");
    const t = mount({ children: [qa, docs], bg: [task("b1", "evals")] });
    const btn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    btn.click();
    await vi.waitFor(() => expect(menu()?.getAttribute("role")).toBe("menu"));
    const qaRow = [...menu()!.querySelectorAll<HTMLElement>("button")].find(
      (el) => el.dataset.threadId === "c1",
    )!;
    t.setChildren([qa]);
    await vi.waitFor(() => expect(menu()!.querySelectorAll("[data-thread-id]")).toHaveLength(1));
    expect(
      [...menu()!.querySelectorAll<HTMLElement>("button")].find(
        (el) => el.dataset.threadId === "c1",
      ),
    ).toBe(qaRow);

    t.setStopError("Couldn't stop task.");
    await vi.waitFor(() => expect(menu()?.getAttribute("role")).toBe("dialog"));
    menu()!.querySelector<HTMLButtonElement>("[role='alert'] button")!.click();
    await vi.waitFor(() => expect(menu()?.getAttribute("role")).toBe("menu"));

    t.setChildren([]);
    t.setBg([]);
    await vi.waitFor(() => expect(menu()).toBeNull());
    dispose!();

    mount({ bg: [task("b1", "watch", false), task("b2", "logs", false)] });
    const roBtn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    roBtn.click();
    await vi.waitFor(() => expect(menu()?.getAttribute("role")).toBe("dialog"));
    expect(menu()?.querySelectorAll("[role='menuitem']")).toHaveLength(0);
  });

  it("peeks the one thread it waits on and lists several beside subagents", async () => {
    const one = mount({ peers: [child("peer", "Release captain")] });
    const button = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    expect(button.textContent).toContain("Waiting on Release captain…");
    button.click();
    expect([one.peek.mock.calls, menu()]).toEqual([[["peer"]], null]);
    dispose!();

    mount({
      children: [child("c1", "qa")],
      peers: [child("c1", "qa"), child("peer", "Release captain")],
    });
    const many = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    many.click();
    await vi.waitFor(() =>
      expect(
        [...(menu()?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? [])].map(
          (el) => el.dataset.threadId,
        ),
      ).toEqual(["c1", "peer"]),
    );
  });

  it("names a watched PR in a still tail and lists its card in the waiting dialog", async () => {
    const pr: PrWatchRow = {
      key: "acme/app#482",
      watchId: "pw_a",
      pr: "https://github.com/acme/app/pull/482",
      url: "https://github.com/acme/app/pull/482",
      repo: "acme/app",
      number: 482,
      title: "Fix waiting rows",
      glyph: "open",
      word: "In review",
      danger: false,
      rank: 6,
      summary: [],
    };
    const watch: RenAgentBackgroundWorkItem = {
      id: prWatchWorkItemId(pr),
      kind: "monitor",
      description: "Watch PR",
      startedAt: "2026-12-19T09:00:00.000Z",
      canStop: true,
    };
    mount({ bg: [watch], prRows: [pr] });
    const btn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    expect(btn.textContent).toContain("Watching #482…");
    btn.click();
    await vi.waitFor(() => expect(menu()?.getAttribute("role")).toBe("dialog"));
    await vi.waitFor(() =>
      expect(menu()!.querySelector<HTMLAnchorElement>("[data-pr-watch-row] a")?.href).toBe(pr.url),
    );
    expect(menu()!.textContent).not.toContain("Watch PR");
  });

  it("shows formatted model on waiting harness subagent rows and falls back to working when null", async () => {
    mount({
      harness: [
        {
          id: "s1",
          provider: "claude",
          model: "claude-haiku-4-5",
          title: "Audit lanes",
          subtitle: "Explore, High",
          status: "running",
          cwd: null,
          createdAt: "2026-12-19T09:00:00.000Z",
        },
        {
          id: "s2",
          provider: "claude",
          model: null,
          title: "Fallback scan",
          subtitle: null,
          status: "running",
          cwd: null,
          createdAt: "2026-12-19T09:00:01.000Z",
        },
      ],
    });
    const btn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    btn.click();
    await vi.waitFor(() => expect(menu()?.querySelectorAll("[data-subagent-row]")).toHaveLength(2));
    const [withModel, withoutModel] = [
      ...menu()!.querySelectorAll<HTMLElement>("[data-subagent-row]"),
    ];
    expect(withModel.textContent).toContain("claude-haiku-4-5");
    expect(withModel.textContent).not.toContain("working");
    expect(withModel.dataset.tooltipDetail).toBe("claude-haiku-4-5, Explore, High");
    expect(withoutModel.textContent).toContain("working");
  });

  it("closes the waiting menu when its trigger is pressed again", async () => {
    mount({ children: [child("c1", "qa"), child("c22", "docs")] });
    const btn = await vi.waitFor(() => (expect(rowButton()).not.toBeNull(), rowButton()!));
    btn.click();
    await vi.waitFor(() => expect(btn.getAttribute("aria-expanded")).toBe("true"));
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    await vi.waitFor(() => expect(btn.getAttribute("aria-expanded")).toBe("false"));
  });
});

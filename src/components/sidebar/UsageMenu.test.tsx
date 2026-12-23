import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HarnessKeyView } from "@ren/protocol/ren/credentials";
import {
  reorderUsageSource,
  setUsagePin,
  setUsageUnpinned,
  usageApiKeyKey,
  usageWindowPinKey,
} from "../../lib/usage/usagePrefs";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import { stubMatchMedia } from "../../test/domStubs";
import { UsageMenu } from "./UsageMenu";

const panelGate = vi.hoisted(() => {
  let release = () => {};
  return { ready: new Promise<void>((r) => (release = r)), release: () => release() };
});
vi.mock("./UsageMenuView", async (importOriginal) => (await panelGate.ready, importOriginal()));

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
  document.body.innerHTML = "";
});

const report = (
  sourceId: string,
  sourceLabel: string,
  remainingPct: number,
  extra: Record<string, unknown> = {},
) =>
  ({
    id: `${sourceId}:1`,
    sourceId,
    sourceLabel,
    account: {},
    fetchedAt: "2026-12-18T11:00:00Z",
    successfulAt: "2026-12-18T11:00:00Z",
    report: {
      status: "available",
      windows: [
        {
          id: "weekly",
          label: "Weekly",
          usedPct: 100 - remainingPct,
          remainingPct,
          resetsAt: null,
          tone: "default",
        },
      ],
    },
    ...extra,
  }) as unknown as UsageReportEntry;
const REPORTS = [report("antigravity", "Antigravity", 0), report("claude", "Claude", 80)];
const keyView = (hasKey: boolean, mode: HarnessKeyView["mode"]): HarnessKeyView => ({
  hasKey,
  hint: null,
  mode,
  keySince: null,
});
const btn = (label: string) =>
  document.querySelector<HTMLButtonElement>(`[role=dialog] button[aria-label="${label}"]`);
const edit = () =>
  [...document.querySelectorAll("button")]
    .find((el) => /^(Edit|Done)$/.test(el.textContent))!
    .click();
const apiKeyRow = () => document.querySelector<HTMLElement>("[data-usage-api-key]");
const dialogText = () => document.querySelector("[role=dialog]")!.textContent;

function mount(
  view: HarnessKeyView | null,
  initialPins?: string[],
  reports = REPORTS,
  {
    isMobile = false,
    onClick = () => {},
  }: { isMobile?: boolean; onClick?: (e: MouseEvent) => void } = {},
) {
  const [pins, setPins] = createSignal(initialPins);
  const [unpinned, setUnpinned] = createSignal<string[] | undefined>(undefined);
  const [order, setOrder] = createSignal<string[] | undefined>(undefined);
  const [hidden, setHidden] = createSignal<string[]>([]);
  const host = document.createElement("div");
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <aside onClick={(e) => onClick(e)}>
          <UsageMenu
            reports={reports}
            antigravityKeyView={view}
            loaded
            refreshingAll={false}
            refreshingIds={new Set<string>()}
            error={null}
            nowMs={Date.parse("2026-12-18T12:00:00Z")}
            isMobile={isMobile}
            leftSidebarVisible
            onEnsureFresh={() => {}}
            onRefreshAll={() => {}}
            onRefreshReport={() => {}}
            pins={pins()}
            unpinned={unpinned()}
            order={order()}
            hidden={hidden()}
            onTogglePin={(key, defaults, next, hideKey) => {
              const pinned = next ?? !(pins() ?? defaults).includes(key);
              if (pinned && hideKey) setHidden((cur) => cur.filter((k) => k !== hideKey));
              setPins((cur) => setUsagePin(cur, defaults, key, pinned));
              setUnpinned((cur) => setUsageUnpinned(cur, key, pinned));
            }}
            onMoveReport={() => {}}
            onReorderReport={(id, toIndex, list) =>
              setOrder((cur) => reorderUsageSource(cur, list, id, toIndex))
            }
            onToggleHidden={(key) =>
              setHidden((cur) => (cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]))
            }
          />
        </aside>
      ),
      host,
    ),
  );
  const trigger = host.querySelector<HTMLButtonElement>("button[aria-haspopup=dialog]")!;
  return {
    trigger,
    tags: () => trigger.querySelectorAll("[data-api-key-tag]"),
    openRow: () => (trigger.click(), apiKeyRow()),
  };
}

async function loadPanel() {
  mount(null).trigger.click();
  await vi.waitFor(() => expect(dialogText()).toContain("Claude"));
  for (const d of disposers.splice(0)) d();
  document.body.innerHTML = "";
}

describe("UsageMenu", () => {
  it("shows loading stage on mobile/desktop until panel resolves, then focuses Edit", async () => {
    const mobile = mount(null, undefined, REPORTS, { isMobile: true });
    mobile.trigger.click();
    expect(document.querySelector('[role=dialog] [aria-busy="true"]')).not.toBeNull();
    btn("Close usage")!.click();
    expect(mobile.trigger.getAttribute("aria-expanded")).toBe("false");

    const desktop = mount(null);
    desktop.trigger.click();
    expect(document.querySelector('[role=dialog] [aria-busy="true"]')).not.toBeNull();
    panelGate.release();
    await import("./UsageMenuView");
    await vi.waitFor(() => expect(dialogText()).toContain("Claude"));
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Edit"));
  });
});

describe("UsageMenu API key, pin/hide & captions", () => {
  beforeAll(loadPanel);
  const CLAUDE_PIN = usageWindowPinKey("claude:1", "weekly");
  const API_KEY_PIN = usageApiKeyKey("antigravity:1");

  it("shows ON pill only when key mode is active, including with only key pinned or empty reports", () => {
    expect(mount(keyView(true, "subscription")).tags()).toHaveLength(0);
    expect(mount(keyView(true, "key")).trigger.textContent).toBe("0%ON80%");
    expect(mount(keyView(true, "key"), [CLAUDE_PIN, API_KEY_PIN]).trigger.textContent).toBe(
      "ON80%",
    );
    expect(mount(keyView(true, "key"), [API_KEY_PIN], []).trigger.textContent).toBe("ON");
    expect(mount(keyView(false, "subscription")).openRow()).toBeNull();
  });

  it("handles Spend links, Edit pin/hide interactions, and hiding the whole card", () => {
    const links: (string | null | undefined)[] = [];
    const t = mount(keyView(true, "key"), undefined, REPORTS, {
      onClick: (e) => {
        const a = (e.target as Element).closest("a");
        if (a) {
          e.preventDefault();
          links.push(a.getAttribute("href"));
        }
      },
    });
    const row = t.openRow()!;
    expect(row.dataset.usageApiKey).toBe("on");
    row.querySelector("a")!.click();
    expect(links).toEqual(["https://aistudio.google.com/spend"]);

    edit();
    expect(apiKeyRow()!.querySelector("a")).toBeNull();
    btn("Pin Antigravity API key")!.click();
    expect(t.trigger.textContent).toBe("0%80%");
    btn("Pin Antigravity API key")!.click();
    expect(t.trigger.textContent).toBe("0%ON80%");

    btn("Hide Antigravity API key")!.click();
    expect(btn("Pin Antigravity API key")!.getAttribute("aria-disabled")).toBeNull();
    expect(btn("Pin Antigravity API key")!.getAttribute("aria-pressed")).toBe("false");
    expect(t.trigger.textContent).toBe("0%80%");
    btn("Pin Antigravity API key")!.click();
    expect(btn("Hide Antigravity API key")).not.toBeNull();
    expect(btn("Pin Antigravity API key")!.getAttribute("aria-pressed")).toBe("true");
    expect(t.trigger.textContent).toBe("0%ON80%");

    btn("Hide Antigravity API key")!.click();
    expect(t.trigger.textContent).toBe("0%80%");
    btn("Show Antigravity API key")!.click();
    expect(t.trigger.textContent).toBe("0%ON80%");

    btn("Hide Antigravity Weekly")!.click();
    expect(t.trigger.textContent).toBe("ON80%");
    expect(btn("Pin Antigravity Weekly")!.getAttribute("aria-disabled")).toBeNull();
    btn("Pin Antigravity Weekly")!.click();
    expect(btn("Hide Antigravity Weekly")).not.toBeNull();
    expect(t.trigger.textContent).toBe("0%ON80%");

    btn("Hide Antigravity")!.click();
    expect(t.trigger.textContent).toBe("80%");
  });

  it("hides Pin on API key while Off and shows Claude API key row strictly on Default account", () => {
    const t = mount(keyView(true, "subscription"), [CLAUDE_PIN]);
    t.openRow();
    edit();
    expect(btn("Pin Antigravity API key")).toBeNull();
    expect(btn("Hide Antigravity API key")).not.toBeNull();
    btn("Hide Antigravity API key")!.click();
    expect(btn("Show Antigravity API key")).not.toBeNull();

    for (const d of disposers.splice(0)) d();
    document.body.innerHTML = "";

    const personalId = "claude:1.org-personal";
    const workId = "claude:2.org-work";
    const claudeReports: UsageReportEntry[] = [
      report("claude", "Claude", 80, {
        id: personalId,
        providerId: "claude",
        account: { label: "sam@personal.test" },
      }),
      report("claude", "Claude", 90, {
        id: workId,
        providerId: "claude-work",
        account: { label: "sam@work.test" },
      }),
    ];
    const host = document.createElement("div");
    document.body.append(host);
    const claudeView: HarnessKeyView = {
      hasKey: true,
      hint: "…1234",
      mode: "key",
      keySince: "2026-12-18T11:00:00.000Z",
    };
    disposers.push(
      render(
        () => (
          <UsageMenu
            reports={claudeReports}
            alternateAccounts={[
              {
                id: "claude-work",
                parentHarnessId: "claude",
                label: "Work",
                enabled: true,
                configDir: "/Users/sam/.claude-work",
              },
            ]}
            antigravityKeyView={null}
            claudeKeyView={claudeView}
            loaded
            refreshingAll={false}
            refreshingIds={new Set()}
            error={null}
            nowMs={Date.parse("2026-12-18T12:00:00Z")}
            isMobile={false}
            leftSidebarVisible
            onEnsureFresh={() => {}}
            onRefreshAll={() => {}}
            onRefreshReport={() => {}}
            pins={undefined}
            order={undefined}
            hidden={[]}
            onTogglePin={() => {}}
            onMoveReport={() => {}}
            onToggleHidden={() => {}}
          />
        ),
        host,
      ),
    );
    const trigger = host.querySelector<HTMLButtonElement>("button")!;
    expect(trigger.textContent).toBe("80%ON90%");
    trigger.click();
    const sections = [...document.querySelectorAll<HTMLElement>("[role=dialog] section")];
    expect(
      sections
        .find((el) => el.dataset.flipKey === personalId)
        ?.querySelector("[data-usage-api-key]")
        ?.getAttribute("data-usage-api-key"),
    ).toBe("on");
    expect(
      sections.find((el) => el.dataset.flipKey === workId)?.querySelector("[data-usage-api-key]"),
    ).toBeNull();
  });

  it("renders accessible reset icons and multi-window captions", () => {
    const withWindows = (
      windows: {
        id: string;
        label: string;
        remainingPct: number;
        resetsAt?: string;
        runsOutAt?: string;
      }[],
    ) =>
      ({
        id: "claude:1",
        sourceId: "claude",
        sourceLabel: "Claude",
        account: {},
        fetchedAt: "2026-12-18T11:00:00Z",
        successfulAt: "2026-12-18T11:00:00Z",
        report: {
          status: "available",
          windows: windows.map((w) => ({
            resetsAt: null,
            runsOutAt: null,
            ...w,
            usedPct: 100 - w.remainingPct,
            tone: "default",
          })),
        },
      }) as unknown as UsageReportEntry;
    const reset = "2026-12-21T09:00:00Z";
    const runsOut = "2026-12-19T12:00:00Z";
    mount(null, undefined, [
      withWindows([
        { id: "session", label: "5-hour", remainingPct: 30, resetsAt: reset, runsOutAt: runsOut },
        { id: "opus", label: "Opus", remainingPct: 0 },
      ]),
    ]).trigger.click();
    const resets = [
      ...document.querySelectorAll<HTMLElement>(
        '[role=dialog] [role="img"][aria-label^="Resets "]',
      ),
    ];
    expect(resets).toHaveLength(1);
    expect(resets[0].textContent).not.toMatch(/Resets/);
    expect(dialogText()).toContain("Runs out in 1d");
    expect(dialogText()).toContain("Limit reached");
    expect(dialogText()).toContain("Updated 1h ago");
  });

  it("drags cards in Edit mode with a compact header pill ghost without closing the popover on outside release or Escape", () => {
    stubMatchMedia((query) => query === "(prefers-reduced-motion: reduce)");
    const t = mount(null, undefined, [
      report("antigravity", "Antigravity", 10),
      report("claude", "Claude", 80),
      report("codex", "Codex", 55),
    ]);
    t.trigger.click();
    expect(document.querySelectorAll("[data-reorder-handle]")).toHaveLength(0);

    edit();
    const cardsWrap = document.querySelector<HTMLElement>("[data-reorder-item]")!.parentElement!;
    const sections = [...cardsWrap.querySelectorAll<HTMLElement>("[data-reorder-item]")];
    expect(sections.map((el) => el.dataset.reorderItem)).toEqual([
      "antigravity:1",
      "claude:1",
      "codex:1",
    ]);
    expect(cardsWrap.querySelectorAll("[data-reorder-handle]")).toHaveLength(3);

    vi.spyOn(cardsWrap, "getBoundingClientRect").mockReturnValue(new DOMRect(12, 100, 328, 360));
    sections.forEach((el, idx) => {
      vi.spyOn(el, "getBoundingClientRect").mockReturnValue(
        new DOMRect(12, 100 + idx * 124, 328, 116),
      );
      const header = el.querySelector<HTMLElement>("[data-reorder-ghost-anchor]")!;
      vi.spyOn(header, "getBoundingClientRect").mockReturnValue(
        new DOMRect(24, 110 + idx * 124, 304, 24),
      );
    });

    const codexHandle = sections[2].querySelector<HTMLElement>("[data-reorder-handle]")!;
    codexHandle.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
        isPrimary: true,
        clientX: 28,
        clientY: 368,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        clientX: 28,
        clientY: 112,
      }),
    );

    const ghost = document.querySelector<HTMLElement>("[data-drag-ghost]")!;
    expect(ghost).not.toBeNull();
    expect(ghost.textContent).toContain("Codex");
    expect(ghost.textContent).not.toContain("Weekly");
    expect(ghost.style.height).toBe("44px");
    expect(document.querySelector("[data-reorder-drop-line]")).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    expect(document.querySelector("[data-drag-ghost]")).toBeNull();
    window.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        clientX: 500,
        clientY: 112,
      }),
    );
    expect(document.querySelector("[role=dialog]")).not.toBeNull();

    codexHandle.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerId: 2,
        pointerType: "mouse",
        button: 0,
        isPrimary: true,
        clientX: 28,
        clientY: 368,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        pointerId: 2,
        pointerType: "mouse",
        isPrimary: true,
        clientX: 28,
        clientY: 112,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        pointerId: 2,
        pointerType: "mouse",
        isPrimary: true,
        clientX: 28,
        clientY: 112,
      }),
    );

    const reordered = [...cardsWrap.querySelectorAll<HTMLElement>("[data-reorder-item]")].map(
      (el) => el.dataset.reorderItem,
    );
    expect(reordered).toEqual(["codex:1", "antigravity:1", "claude:1"]);
    expect(t.trigger.textContent).toBe("55%10%80%");
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
});

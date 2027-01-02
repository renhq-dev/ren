import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import type { HarnessKeyView } from "@ren/protocol/ren/credentials";
import { usageApiKeyKey, usageWindowPinKey } from "../../lib/usage/usagePrefs";
import { reorderUsageSource, setUsagePin, setUsageUnpinned } from "../../lib/usage/usageSidebar";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import { UsageMenu } from "./UsageMenu";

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
    nowMs = Date.parse("2026-12-18T12:00:00Z"),
    onClick = () => {},
    onRefreshReport = () => {},
    onOpenHarness = () => {},
  }: {
    isMobile?: boolean;
    nowMs?: number | (() => number);
    onClick?: (e: MouseEvent) => void;
    onRefreshReport?: (reportId: string) => void;
    onOpenHarness?: (harnessId: string, opener: HTMLElement | null, hostId?: string | null) => void;
  } = {},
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
            nowMs={typeof nowMs === "function" ? nowMs() : nowMs}
            isMobile={isMobile}
            leftSidebarVisible
            onEnsureFresh={() => {}}
            onRefreshAll={() => {}}
            onRefreshReport={onRefreshReport}
            onOpenHarness={onOpenHarness}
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
            onMoveReport={(id, delta, list, displayedIds) =>
              setOrder((cur) =>
                reorderUsageSource(
                  cur,
                  list,
                  id,
                  must(displayedIds).indexOf(id) + delta,
                  displayedIds,
                ),
              )
            }
            onReorderReport={(id, toIndex, list, displayedIds) =>
              setOrder((cur) => reorderUsageSource(cur, list, id, toIndex, displayedIds))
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
    openRow: () => (trigger.click(), flushSync(), apiKeyRow()),
  };
}

async function loadPanel() {
  mount(null).trigger.click();
  await vi.waitFor(() => expect(dialogText()).toContain("Claude"));
  for (const d of disposers.splice(0)) d();
  document.body.innerHTML = "";
}

describe("UsageMenu API key, pin/hide & captions", () => {
  beforeAll(loadPanel);
  const CLAUDE_PIN = usageWindowPinKey("claude:1", "weekly");
  const API_KEY_PIN = usageApiKeyKey("antigravity:1");

  it("only warns about failed refreshes for pinned data and keeps cached values accessible", () => {
    const cached = report("claude", "Claude Code", 80);
    const failed = report("claude", "Claude Code", 80, {
      report: { status: "error", error: "Long diagnostic" },
      lastSuccessful: { report: cached.report, fetchedAt: cached.fetchedAt },
    });
    const { trigger } = mount(null, [CLAUDE_PIN], [failed]);
    expect(trigger.dataset.tooltipTone).toBe("danger");
    expect(trigger.dataset.tooltipDetail).toBeTruthy();
    expect(trigger.dataset.tooltipDetail).not.toContain("Long diagnostic");
    expect(trigger.getAttribute("aria-label")).toContain("80%");
    expect(mount(null, [], [failed]).trigger.dataset.tooltip).toBeUndefined();
  });

  it("shows a stale single-window plan and exposes its date-only reset on focus", () => {
    const entry = report("codex", "Codex", 80);
    if (entry.report.status !== "available") throw new Error("Expected usage");
    entry.report.planLabel = "Pro";
    const reset = "2026-12-28T09:00:00Z";
    must(entry.report.windows[0]).resetsAt = reset;
    mount(null, undefined, [entry]).openRow();
    expect(dialogText()).toContain("Pro");
    expect(dialogText()).toContain("1h ago");
    const time = document.querySelector<HTMLTimeElement>("[role=dialog] time")!;
    time.focus();
    expect(document.activeElement).toBe(time);
    expect(time.dateTime).toBe(reset);
    expect(time.dataset.tooltipDetail).toBe(time.getAttribute("aria-label"));
    expect(time.dataset.tooltipDetail).not.toBe(time.textContent);
  });

  it("shows On pill only when key mode is active, including with only key pinned or empty reports", () => {
    expect(mount(keyView(true, "subscription")).tags()).toHaveLength(0);
    expect(mount(keyView(true, "key")).trigger.textContent).toBe("0%On80%");
    expect(mount(keyView(true, "key"), [CLAUDE_PIN, API_KEY_PIN]).trigger.textContent).toBe(
      "On80%",
    );
    expect(mount(keyView(true, "key"), [API_KEY_PIN], []).trigger.textContent).toBe("On");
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
    flushSync();
    expect(links).toEqual(["https://aistudio.google.com/spend"]);

    edit();
    flushSync();
    expect(apiKeyRow()!.querySelector("a")).toBeNull();
    btn("Pin Antigravity API key")!.click();
    flushSync();
    expect(t.trigger.textContent).toBe("0%80%");
    btn("Pin Antigravity API key")!.click();
    flushSync();
    expect(t.trigger.textContent).toBe("0%On80%");

    btn("Hide Antigravity API key")!.click();
    flushSync();
    expect(btn("Pin Antigravity API key")!.getAttribute("aria-disabled")).toBeNull();
    expect(btn("Pin Antigravity API key")!.getAttribute("aria-pressed")).toBe("false");
    expect(t.trigger.textContent).toBe("0%80%");
    btn("Pin Antigravity API key")!.click();
    flushSync();
    expect(btn("Hide Antigravity API key")).not.toBeNull();
    expect(btn("Pin Antigravity API key")!.getAttribute("aria-pressed")).toBe("true");
    expect(t.trigger.textContent).toBe("0%On80%");

    btn("Hide Antigravity API key")!.click();
    flushSync();
    expect(t.trigger.textContent).toBe("0%80%");
    btn("Show Antigravity API key")!.click();
    flushSync();
    expect(t.trigger.textContent).toBe("0%On80%");

    btn("Hide Antigravity Weekly")!.click();
    flushSync();
    expect(t.trigger.textContent).toBe("On80%");
    expect(btn("Pin Antigravity Weekly")!.getAttribute("aria-disabled")).toBeNull();
    btn("Pin Antigravity Weekly")!.click();
    flushSync();
    expect(btn("Hide Antigravity Weekly")).not.toBeNull();
    expect(t.trigger.textContent).toBe("0%On80%");

    btn("Hide Antigravity")!.click();
    flushSync();
    expect(t.trigger.textContent).toBe("80%");
  });

  it("hides Pin on API key while Off and shows Claude API key row strictly on Default account", () => {
    const t = mount(keyView(true, "subscription"), [CLAUDE_PIN]);
    t.openRow();
    edit();
    flushSync();
    expect(btn("Pin Antigravity API key")).toBeNull();
    expect(btn("Hide Antigravity API key")).not.toBeNull();
    btn("Hide Antigravity API key")!.click();
    flushSync();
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
    expect(trigger.textContent).toBe("80%On90%");
    expect(trigger.dataset.tooltipDetail).toContain("Claude Code");
    trigger.click();
    flushSync();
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
    flushSync();
    const resets = [
      ...document.querySelectorAll<HTMLElement>('[role=dialog] time[aria-label^="Resets "]'),
    ];
    expect(resets).toHaveLength(1);
    expect(must(resets[0]).dataset.tooltipDetail).toBeUndefined();
    expect(must(resets[0], "reset label").textContent).not.toMatch(/Resets/);
    expect(dialogText()).toContain("Runs out in 1d");
    expect(dialogText()).toContain("Limit reached");
    expect(dialogText()).toContain("Updated 1h ago");
  });

  it("renders the pace caret across edge timeLeftPct values and omits it only when timing is unavailable", () => {
    const nowMs = Date.parse("2026-12-18T12:00:00Z");
    const isoAfter = (ms: number) => new Date(nowMs + ms).toISOString();
    const weekSec = 604_800;
    const weekMs = weekSec * 1000;
    const multiEntry: UsageReportEntry = {
      id: "antigravity:1",
      sourceId: "antigravity",
      sourceLabel: "Antigravity",
      account: {},
      fetchedAt: "2026-12-18T11:55:00Z",
      successfulAt: "2026-12-18T11:55:00Z",
      report: {
        status: "available",
        windows: [
          {
            id: "near-start",
            label: "Claude and GPT Weekly",
            usedPct: 10,
            remainingPct: 90,
            resetsAt: isoAfter(Math.round(weekMs * 0.985)),
            durationSeconds: weekSec,
            tone: "default",
          },
          {
            id: "full-window",
            label: "Gemini Weekly",
            usedPct: 5,
            remainingPct: 95,
            resetsAt: isoAfter(weekMs),
            durationSeconds: weekSec,
            tone: "default",
          },
          {
            id: "near-reset",
            label: "Claude and GPT 5h",
            usedPct: 68,
            remainingPct: 32,
            resetsAt: isoAfter(Math.round(18_000_000 * 0.005)),
            durationSeconds: 18_000,
            tone: "default",
          },
          {
            id: "sub-second",
            label: "Flash 5h",
            usedPct: 40,
            remainingPct: 60,
            resetsAt: isoAfter(500),
            durationSeconds: 18_000,
            tone: "default",
          },
          {
            id: "no-reset",
            label: "Untouched Weekly",
            usedPct: 0,
            remainingPct: 100,
            resetsAt: null,
            durationSeconds: weekSec,
            tone: "default",
          },
          {
            id: "expired",
            label: "Expired 5h",
            usedPct: 20,
            remainingPct: 80,
            resetsAt: isoAfter(-60_000),
            durationSeconds: 18_000,
            tone: "default",
          },
          {
            id: "no-duration",
            label: "Untimed Window",
            usedPct: 25,
            remainingPct: 75,
            resetsAt: isoAfter(3_600_000),
            tone: "default",
          },
        ],
      },
    };
    const singleEntry: UsageReportEntry = {
      id: "codex:1",
      sourceId: "codex",
      sourceLabel: "Codex",
      account: {},
      fetchedAt: "2026-12-18T11:55:00Z",
      successfulAt: "2026-12-18T11:55:00Z",
      report: {
        status: "available",
        windows: [
          {
            id: "weekly",
            label: "Weekly",
            usedPct: 50,
            remainingPct: 50,
            resetsAt: isoAfter(Math.round(weekMs * 0.5)),
            durationSeconds: weekSec,
            tone: "default",
          },
        ],
      },
    };

    const [clockMs, setClockMs] = createSignal(nowMs);
    mount(null, undefined, [multiEntry, singleEntry], { nowMs: clockMs }).trigger.click();
    flushSync();
    const sections = [...document.querySelectorAll<HTMLElement>("[role=dialog] section")];
    const multiSection = must(
      sections.find((el) => el.dataset.flipKey === "antigravity:1"),
      "multi-window section",
    );
    const multiCarets = [...multiSection.querySelectorAll<HTMLElement>('[data-pace-caret="true"]')];
    expect(multiCarets).toHaveLength(4);
    expect(
      Number.parseFloat(
        must(multiCarets[0], "near-start caret").style.getPropertyValue("--pace-left"),
      ),
    ).toBeCloseTo(98.5, 1);
    expect(
      Number.parseFloat(
        must(multiCarets[1], "full-window caret").style.getPropertyValue("--pace-left"),
      ),
    ).toBe(100);
    expect(
      Number.parseFloat(
        must(multiCarets[2], "near-reset caret").style.getPropertyValue("--pace-left"),
      ),
    ).toBeCloseTo(0.5, 1);
    expect(
      Number.parseFloat(
        must(multiCarets[3], "sub-second caret").style.getPropertyValue("--pace-left"),
      ),
    ).toBeGreaterThan(0);

    setClockMs(nowMs + 30_000);
    flushSync();
    expect(multiSection.querySelectorAll<HTMLElement>('[data-pace-caret="true"]')).toHaveLength(3);

    const singleSection = must(
      sections.find((el) => el.dataset.flipKey === "codex:1"),
      "single-window section",
    );
    const singleCarets = [
      ...singleSection.querySelectorAll<HTMLElement>('[data-pace-caret="true"]'),
    ];
    expect(singleCarets).toHaveLength(1);
    expect(
      Number.parseFloat(
        must(singleCarets[0], "single caret").style.getPropertyValue("--pace-left"),
      ),
    ).toBeCloseTo(50, 1);
  });

  it("gates header drag handles behind Edit mode with >1 source and updates footer order on reorder", () => {
    const single = mount(null, undefined, [report("claude", "Claude", 80)]);
    single.trigger.click();
    flushSync();
    edit();
    flushSync();
    expect(document.querySelectorAll("[data-reorder-handle]")).toHaveLength(0);
    for (const d of disposers.splice(0)) d();
    document.body.innerHTML = "";

    const t = mount(null, undefined, [
      report("antigravity", "Antigravity", 10),
      report("claude", "Claude", 80),
      report("codex", "Codex", 55),
    ]);
    t.trigger.click();
    flushSync();
    expect(document.querySelectorAll("[data-reorder-handle]")).toHaveLength(0);
    expect(t.trigger.textContent).toBe("10%80%55%");

    edit();
    flushSync();
    expect(document.querySelectorAll("[data-reorder-handle]")).toHaveLength(3);
    btn("Move Codex up")!.click();
    flushSync();
    expect(t.trigger.textContent).toBe("10%55%80%");

    edit();
    flushSync();
    expect(document.querySelectorAll("[data-reorder-handle]")).toHaveLength(0);
  });

  it("uses zero-motion when opened from keyboard and preserves pointer motion on pointer click", () => {
    const desktop = mount(null);
    desktop.trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flushSync();
    let popover = document.querySelector<HTMLElement>("[data-popover]")!;
    expect(popover.getAttribute("data-motion")).toBeNull();
    expect(document.getElementById(desktop.trigger.getAttribute("aria-controls")!)).toBe(popover);
    desktop.trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flushSync();

    desktop.trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flushSync();
    popover = document.querySelector<HTMLElement>("[data-popover]")!;
    expect(popover.getAttribute("data-motion")).toBe("none");
    desktop.trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flushSync();
    expect(document.querySelector<HTMLElement>("[data-popover]")).toBeNull();

    const mobile = mount(null, undefined, REPORTS, { isMobile: true });
    mobile.trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flushSync();
    const sheet = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(sheet.getAttribute("data-motion")).toBe("none");
    expect(document.getElementById(mobile.trigger.getAttribute("aria-controls")!)).toBe(sheet);
  });

  it("renders Option A unresolved footer (1 and 2+), Edit-mode Not reporting, hide/restore, empty-state fallback, and never touches the trigger pill", () => {
    const unresolvedEntry = (
      id: string,
      sourceId: string,
      providerId: string,
      sourceLabel: string,
      unresolved: NonNullable<UsageReportEntry["unresolved"]>,
      extra: Partial<UsageReportEntry> = {},
    ): UsageReportEntry => ({
      id,
      sourceId,
      providerId,
      sourceLabel,
      account: {},
      fetchedAt: "2026-12-18T11:00:00Z",
      defaultEnabled: false,
      report: {
        status: "unavailable",
        problem: { kind: "no_quota", detail: unresolved.detail },
      },
      unresolved,
      ...extra,
    });

    const claudeFail = unresolvedEntry("claude:__unresolved__", "claude", "claude", "Claude", {
      tier: "attention",
      reason: "keychain_error",
      title: "Couldn't read Keychain login",
      shortReason: "Couldn't read Keychain",
      detail:
        "Needs a Claude subscription login with Keychain access. API key logins don't report quota.",
    });
    const codexMissing = unresolvedEntry("codex:__unresolved__", "codex", "codex", "Codex", {
      tier: "attention",
      reason: "no_login",
      title: "No subscription login found",
      shortReason: "No subscription login",
      detail: "Sign in to a ChatGPT subscription in Codex to see quota here.",
    });
    const openCodeNonGo = unresolvedEntry(
      "opencode-go:__unresolved__",
      "opencode-go",
      "opencode",
      "OpenCode Go",
      {
        tier: "not_reporting",
        reason: "no_go_login",
        title: "No OpenCode Go login",
        shortReason: "No OpenCode Go login",
        detail: "OpenCode reports quota only for an OpenCode Go login.",
      },
    );
    const claudeApiKey = unresolvedEntry(
      "claude:__unresolved__:api",
      "claude",
      "claude",
      "Claude",
      {
        tier: "not_reporting",
        reason: "api_key",
        title: "Using API key",
        shortReason: "Using API key",
        detail: "API key logins don't report subscription quota.",
      },
    );

    const refreshed: string[] = [];
    const opened: Array<{ harnessId: string; hostId: string | null | undefined }> = [];

    const single = mount(
      null,
      undefined,
      [report("antigravity", "Antigravity", 98), claudeFail, openCodeNonGo],
      {
        onRefreshReport: (id) => refreshed.push(id),
        onOpenHarness: (harnessId, _opener, hostId) => opened.push({ harnessId, hostId }),
      },
    );
    expect(single.trigger.textContent).toBe("98%");
    single.trigger.click();
    flushSync();

    const singleFooter = document.querySelector<HTMLElement>('[data-unresolved-footer="single"]')!;
    expect(singleFooter).not.toBeNull();
    expect(singleFooter.textContent).toContain("Claude Code");
    expect(singleFooter.textContent).toContain("Unavailable");
    expect(dialogText()).not.toContain("No OpenCode Go login");
    expect(dialogText()).not.toContain("Couldn't read Keychain login");

    singleFooter.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    flushSync();
    expect(singleFooter.textContent).toContain("Couldn't read Keychain login");
    expect(singleFooter.textContent).toContain(
      "Needs a Claude subscription login with Keychain access.",
    );
    const retryBtn = [...singleFooter.querySelectorAll<HTMLButtonElement>("button")].find(
      (el) => el.textContent === "Retry",
    )!;
    retryBtn.click();
    flushSync();
    expect(refreshed).toEqual(["claude:__unresolved__"]);

    const openBtn = [...singleFooter.querySelectorAll<HTMLButtonElement>("button")].find((el) =>
      el.textContent?.includes("Harness settings"),
    )!;
    openBtn.click();
    flushSync();
    expect(opened).toEqual([{ harnessId: "claude", hostId: null }]);
    expect(single.trigger.getAttribute("aria-expanded")).toBe("false");

    single.trigger.click();
    flushSync();
    edit();
    flushSync();
    const notReporting = document.querySelector<HTMLElement>('[data-not-reporting="true"]')!;
    expect(notReporting).not.toBeNull();
    expect(notReporting.textContent).toContain("Not reporting");
    expect(notReporting.textContent).toContain("Claude Code");
    expect(notReporting.textContent).toContain("Couldn't read Keychain");
    expect(notReporting.textContent).toContain("OpenCode");
    expect(notReporting.textContent).toContain("No OpenCode Go login");

    btn("Hide Claude Code")!.click();
    flushSync();
    edit();
    flushSync();
    expect(document.querySelector("[data-unresolved-footer]")).toBeNull();

    edit();
    flushSync();
    btn("Show Claude Code")!.click();
    flushSync();
    edit();
    flushSync();
    expect(document.querySelector('[data-unresolved-footer="single"]')).not.toBeNull();

    edit();
    flushSync();
    btn("Open OpenCode harness")!.click();
    flushSync();
    expect(opened.at(-1)).toEqual({ harnessId: "opencode", hostId: null });

    for (const d of disposers.splice(0)) d();
    document.body.innerHTML = "";

    const multi = mount(null, undefined, [
      report("antigravity", "Antigravity", 98),
      claudeFail,
      codexMissing,
    ]);
    expect(multi.trigger.textContent).toBe("98%");
    multi.trigger.click();
    flushSync();
    const multiFooter = document.querySelector<HTMLElement>('[data-unresolved-footer="multi"]')!;
    expect(multiFooter).not.toBeNull();
    expect(multiFooter.textContent).toContain("2 harnesses without usage");
    multiFooter.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    flushSync();
    expect(multiFooter.textContent).toContain("Claude Code");
    expect(multiFooter.textContent).toContain("Codex");

    for (const d of disposers.splice(0)) d();
    document.body.innerHTML = "";

    const zeroActive = mount(null, undefined, [claudeFail]);
    expect(zeroActive.trigger.textContent).toBe("Usage");
    zeroActive.trigger.click();
    flushSync();
    expect(dialogText()).not.toContain("No usage data yet");
    expect(document.querySelector('[data-unresolved-footer="single"]')).not.toBeNull();

    for (const d of disposers.splice(0)) d();
    document.body.innerHTML = "";

    const onlyIntentional = mount(null, undefined, [claudeApiKey, openCodeNonGo]);
    onlyIntentional.trigger.click();
    flushSync();
    expect(dialogText()).toContain("No usage data yet");
    expect(document.querySelector("[data-unresolved-footer]")).toBeNull();
    edit();
    flushSync();
    expect(document.querySelector('[data-not-reporting="true"]')!.textContent).toContain(
      "Using API key",
    );

    for (const d of disposers.splice(0)) d();
    document.body.innerHTML = "";

    const remoteOpened: Array<{ harnessId: string; hostId: string | null | undefined }> = [];
    const remoteFail = unresolvedEntry(
      "claude:__unresolved__@srv_gpu",
      "claude",
      "claude",
      "Claude",
      claudeFail.unresolved!,
      { hostId: "srv_gpu", hostLabel: "GPU Box", rawReportId: "claude:__unresolved__" },
    );
    const remote = mount(null, undefined, [remoteFail], {
      onOpenHarness: (harnessId, _opener, hostId) => remoteOpened.push({ harnessId, hostId }),
    });
    remote.trigger.click();
    flushSync();
    const remoteFooter = document.querySelector<HTMLElement>('[data-unresolved-footer="single"]')!;
    expect(remoteFooter.dataset.hostId).toBe("srv_gpu");
    remoteFooter.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    flushSync();
    [...remoteFooter.querySelectorAll<HTMLButtonElement>("button")]
      .find((el) => el.textContent?.includes("Harness settings"))!
      .click();
    flushSync();
    expect(remoteOpened).toEqual([{ harnessId: "claude", hostId: "srv_gpu" }]);
  });

  it("keeps card order and section membership pinned while open during streamed updates and renders refresh errors below cards", () => {
    const claudeInit = report("claude", "Claude", 80);
    const antigravityPending: UsageReportEntry = {
      id: "antigravity:1",
      sourceId: "antigravity",
      sourceLabel: "Antigravity",
      account: {},
      fetchedAt: "2026-12-18T11:00:00Z",
      report: { status: "not_fetched" },
    };
    const codexUnresolved: UsageReportEntry = {
      id: "codex:__unresolved__",
      sourceId: "codex",
      providerId: "codex",
      sourceLabel: "Codex",
      account: {},
      fetchedAt: "2026-12-18T11:00:00Z",
      defaultEnabled: false,
      report: { status: "unavailable", problem: { kind: "no_quota", detail: "Sign in" } },
      unresolved: {
        tier: "attention",
        reason: "no_login",
        title: "No login",
        shortReason: "No login",
        detail: "Sign in to Codex.",
      },
    };
    const copilotOptionalPending: UsageReportEntry = {
      id: "copilot:1",
      sourceId: "copilot",
      sourceLabel: "Copilot",
      account: {},
      fetchedAt: "2026-12-18T11:00:00Z",
      defaultEnabled: false,
      report: { status: "not_fetched" },
    };

    const [liveReports, setLiveReports] = createSignal<UsageReportEntry[]>([
      antigravityPending,
      claudeInit,
      codexUnresolved,
      copilotOptionalPending,
    ]);
    const [order, setOrder] = createSignal<string[] | undefined>(undefined);
    let savedOrder: string[] = [];
    const [hidden, setHidden] = createSignal<string[]>([]);
    const [error, setError] = createSignal<string | null>(null);
    const onRefreshReport = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <UsageMenu
            reports={liveReports()}
            antigravityKeyView={null}
            loaded
            refreshingAll={false}
            refreshingIds={new Set()}
            error={error()}
            nowMs={Date.parse("2026-12-18T12:00:00Z")}
            isMobile={false}
            leftSidebarVisible
            onEnsureFresh={() => {}}
            onRefreshAll={() => {}}
            onRefreshReport={onRefreshReport}
            pins={undefined}
            order={order()}
            hidden={hidden()}
            onTogglePin={() => {}}
            onMoveReport={(id, delta, list, displayedIds) =>
              setOrder((cur) => {
                savedOrder = reorderUsageSource(
                  cur,
                  list,
                  id,
                  must(displayedIds).indexOf(id) + delta,
                  displayedIds,
                );
                return savedOrder;
              })
            }
            onReorderReport={(id, toIndex, list, displayedIds) =>
              setOrder((cur) => {
                savedOrder = reorderUsageSource(cur, list, id, toIndex, displayedIds);
                return savedOrder;
              })
            }
            onToggleHidden={(key) =>
              setHidden((cur) => (cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]))
            }
          />
        ),
        host,
      ),
    );

    const trigger = host.querySelector<HTMLButtonElement>("button[aria-haspopup=dialog]")!;
    const cardIds = () =>
      [...document.querySelectorAll<HTMLElement>("[role=dialog] section[data-reorder-item]")].map(
        (el) => el.dataset.reorderItem,
      );

    trigger.click();
    flushSync();
    expect(cardIds()).toEqual(["claude:1", "antigravity:1"]);
    expect(document.querySelector('[data-unresolved-footer="single"]')).not.toBeNull();

    setLiveReports([
      report("antigravity", "Antigravity", 42),
      {
        ...claudeInit,
        unresolved: {
          tier: "attention",
          reason: "keychain_error",
          title: "Auth expired",
          shortReason: "Auth expired",
          detail: "Re-authenticate.",
        },
      },
      report("codex", "Codex", 91, { id: "codex:acct-1" }),
      report("copilot", "Copilot", 75, { defaultEnabled: false }),
    ]);
    setHidden(["claude:1"]);
    setError("Couldn't refresh usage.");
    flushSync();

    expect(cardIds()).toEqual(["claude:1", "antigravity:1"]);
    const antigravityCard = document.querySelector<HTMLElement>(
      '[data-reorder-item="antigravity:1"]',
    )!;
    expect(antigravityCard.textContent).toContain("42%");
    const unresolvedFooter = document.querySelector<HTMLElement>(
      '[data-unresolved-footer="single"]',
    )!;
    expect(unresolvedFooter).not.toBeNull();
    expect(unresolvedFooter.dataset.recovered).toBe("true");
    unresolvedFooter.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    flushSync();
    expect(unresolvedFooter.textContent).not.toContain("No login");
    const retiredRetry = [...unresolvedFooter.querySelectorAll<HTMLButtonElement>("button")].find(
      (el) => el.textContent === "Retry",
    )!;
    expect(retiredRetry.disabled).toBe(true);
    retiredRetry.click();
    expect(onRefreshReport).not.toHaveBeenCalled();

    const cardsWrap = document.querySelector<HTMLElement>("[role=dialog] [class*='cards']")!;
    const alert = document.querySelector<HTMLElement>("[role=dialog] [role='alert']")!;
    expect(
      cardsWrap.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    edit();
    flushSync();
    btn("Move Antigravity up")!.click();
    flushSync();
    expect(cardIds()).toEqual(["antigravity:1", "claude:1"]);
    expect(savedOrder).toEqual(["antigravity:1", "claude:1"]);

    trigger.click();
    flushSync();
    trigger.click();
    flushSync();
    expect(cardIds()).toEqual(["antigravity:1", "codex:acct-1", "copilot:1"]);
  });

  it("keeps a not-fetched card visible across visibility edits and passes explicit hidden state on concurrent updates", () => {
    const [liveReports, setLiveReports] = createSignal<UsageReportEntry[]>([
      report("claude", "Claude", 80),
      report("codex", "Codex", 70),
      {
        id: "antigravity:1",
        sourceId: "antigravity",
        sourceLabel: "Antigravity",
        account: {},
        fetchedAt: "2026-12-18T11:00:00Z",
        report: { status: "not_fetched" },
      },
    ]);
    const [hidden, setHidden] = createSignal<string[]>([
      usageWindowPinKey("antigravity:1", "weekly"),
    ]);
    let savedHidden = [usageWindowPinKey("antigravity:1", "weekly")];
    const onToggleHidden = vi.fn((key: string, nextHidden?: boolean) => {
      setHidden((cur) => {
        const wantHidden = nextHidden ?? !cur.includes(key);
        savedHidden = wantHidden
          ? cur.includes(key)
            ? cur
            : [...cur, key]
          : cur.filter((k) => k !== key);
        return savedHidden;
      });
    });
    const host = document.createElement("div");
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <UsageMenu
            reports={liveReports()}
            antigravityKeyView={null}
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
            hidden={hidden()}
            onTogglePin={() => {}}
            onMoveReport={() => {}}
            onToggleHidden={onToggleHidden}
          />
        ),
        host,
      ),
    );

    const trigger = host.querySelector<HTMLButtonElement>("button[aria-haspopup=dialog]")!;
    const cardIds = () =>
      [...document.querySelectorAll<HTMLElement>("[role=dialog] section[data-reorder-item]")].map(
        (el) => el.dataset.reorderItem,
      );
    trigger.click();
    flushSync();
    expect(cardIds()).toEqual(["claude:1", "codex:1", "antigravity:1"]);

    setHidden((cur) => [...cur, "claude:1"]);
    flushSync();
    savedHidden = [...savedHidden, "claude:1"];

    edit();
    flushSync();
    btn("Hide Claude Code")!.click();
    flushSync();
    expect(onToggleHidden).toHaveBeenCalledWith("claude:1", true);
    expect(savedHidden).toContain("claude:1");

    edit();
    flushSync();
    expect(cardIds()).toEqual(["codex:1", "antigravity:1"]);

    setLiveReports([
      report("claude", "Claude", 80),
      report("codex", "Codex", 70),
      report("antigravity", "Antigravity", 50),
    ]);
    flushSync();
    expect(cardIds()).toEqual(["codex:1", "antigravity:1"]);

    trigger.click();
    flushSync();
    trigger.click();
    flushSync();
    expect(cardIds()).toEqual(["codex:1"]);
  });

  it("updates multi-item unresolved footer count as harnesses recover while keeping slots intact", () => {
    const codexUnresolved: UsageReportEntry = {
      id: "codex:__unresolved__",
      sourceId: "codex",
      sourceLabel: "Codex",
      account: {},
      fetchedAt: "2026-12-18T11:00:00Z",
      report: { status: "error", error: "No login" },
      unresolved: {
        tier: "attention",
        reason: "no_login",
        title: "No login",
        shortReason: "No login",
        detail: "Sign in to Codex.",
      },
    };
    const copilotUnresolved: UsageReportEntry = {
      id: "copilot:__unresolved__",
      sourceId: "copilot",
      sourceLabel: "Copilot",
      account: {},
      fetchedAt: "2026-12-18T11:00:00Z",
      report: { status: "error", error: "No login" },
      unresolved: {
        tier: "attention",
        reason: "no_login",
        title: "No login",
        shortReason: "No login",
        detail: "Sign in to Copilot.",
      },
    };
    const [liveReports, setLiveReports] = createSignal<UsageReportEntry[]>([
      report("claude", "Claude", 80),
      codexUnresolved,
      copilotUnresolved,
    ]);
    const host = document.createElement("div");
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <UsageMenu
            reports={liveReports()}
            antigravityKeyView={null}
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

    const trigger = host.querySelector<HTMLButtonElement>("button[aria-haspopup=dialog]")!;
    trigger.click();
    flushSync();

    const footer = () => document.querySelector<HTMLElement>('[data-unresolved-footer="multi"]')!;
    expect(footer().textContent).toContain("2 harnesses without usage");
    expect(footer().dataset.recovered).toBeUndefined();

    setLiveReports([
      report("claude", "Claude", 80),
      report("codex", "Codex", 90, { id: "codex:acct-1" }),
      copilotUnresolved,
    ]);
    flushSync();
    expect(footer().textContent).toContain("1 harness without usage");
    expect(footer().dataset.recovered).toBeUndefined();

    setLiveReports([
      report("claude", "Claude", 80),
      report("codex", "Codex", 90, { id: "codex:acct-1" }),
      report("copilot", "Copilot", 75, { id: "copilot:acct-1" }),
    ]);
    flushSync();
    expect(footer().dataset.recovered).toBe("true");
    expect(footer().textContent).toContain("Ready");
    expect(footer().textContent).not.toContain("without usage");
  });

  it("does not report Ready when a retired unresolved entry is replaced by an error or disappears without usage", () => {
    const codexUnresolved: UsageReportEntry = {
      id: "codex:__unresolved__",
      sourceId: "codex",
      sourceLabel: "Codex",
      account: {},
      fetchedAt: "2026-12-18T11:00:00Z",
      report: { status: "error", error: "No login" },
      unresolved: {
        tier: "attention",
        reason: "no_login",
        title: "No login",
        shortReason: "No login",
        detail: "Sign in to Codex.",
      },
    };
    const [liveReports, setLiveReports] = createSignal<UsageReportEntry[]>([
      report("claude", "Claude", 80),
      codexUnresolved,
    ]);
    const onRefreshReport = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <UsageMenu
            reports={liveReports()}
            antigravityKeyView={null}
            loaded
            refreshingAll={false}
            refreshingIds={new Set()}
            error={null}
            nowMs={Date.parse("2026-12-18T12:00:00Z")}
            isMobile={false}
            leftSidebarVisible
            onEnsureFresh={() => {}}
            onRefreshAll={() => {}}
            onRefreshReport={onRefreshReport}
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

    const trigger = host.querySelector<HTMLButtonElement>("button[aria-haspopup=dialog]")!;
    trigger.click();
    flushSync();

    const footer = () => document.querySelector<HTMLElement>('[data-unresolved-footer="single"]')!;
    footer().querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    flushSync();

    setLiveReports([
      report("claude", "Claude", 80),
      {
        id: "codex:acct-1",
        sourceId: "codex",
        sourceLabel: "Codex",
        account: {},
        fetchedAt: "2026-12-18T12:00:00Z",
        report: { status: "error", error: "Usage fetch timed out" },
      },
    ]);
    flushSync();

    expect(footer().dataset.recovered).toBeUndefined();
    expect(footer().textContent).not.toContain("Ready");
    const retryBtn = [...footer().querySelectorAll<HTMLButtonElement>("button")].find(
      (el) => el.textContent === "Retry",
    )!;
    expect(retryBtn.disabled).toBe(true);
    retryBtn.click();
    expect(onRefreshReport).not.toHaveBeenCalled();

    setLiveReports([report("claude", "Claude", 80)]);
    flushSync();
    expect(footer().dataset.recovered).toBeUndefined();
    expect(footer().textContent).not.toContain("Ready");
    expect(retryBtn.disabled).toBe(true);
  });

  it("exposes usage windows as accessible meters and offers a refresh recovery action when empty", () => {
    const onRefreshAll = vi.fn();
    const m = mount(null, undefined, REPORTS);
    m.trigger.click();
    flushSync();
    const meters = document.querySelectorAll('[role="dialog"] [role="meter"]');
    expect(meters.length).toBeGreaterThanOrEqual(2);
    expect(meters[0]!.getAttribute("aria-valuemin")).toBe("0");
    expect(meters[0]!.getAttribute("aria-valuemax")).toBe("100");
    expect(meters[0]!.getAttribute("aria-valuenow")).toBe("0");

    const singleWarn = report("grok", "Grok", 24, {
      report: {
        status: "available",
        windows: [
          {
            id: "weekly",
            label: "Weekly",
            usedPct: 76,
            remainingPct: 24,
            resetsAt: null,
            tone: "warning",
          },
        ],
      },
    });
    const warnHost = document.createElement("div");
    document.body.append(warnHost);
    disposers.push(
      render(
        () => (
          <UsageMenu
            reports={[singleWarn]}
            antigravityKeyView={null}
            loaded
            refreshingAll={false}
            refreshingIds={new Set<string>()}
            error={null}
            nowMs={Date.parse("2026-12-18T12:00:00Z")}
            isMobile={false}
            leftSidebarVisible
            onEnsureFresh={() => {}}
            onRefreshAll={() => {}}
            onRefreshReport={() => {}}
            onOpenHarness={() => {}}
            pins={undefined}
            order={undefined}
            hidden={[]}
            onTogglePin={() => {}}
            onMoveReport={() => {}}
            onToggleHidden={() => {}}
          />
        ),
        warnHost,
      ),
    );
    warnHost.querySelector<HTMLButtonElement>("button[aria-haspopup=dialog]")!.click();
    flushSync();
    const warnHeaderPct = [...document.querySelectorAll('[role="dialog"] span')].find(
      (el) => el.textContent === "24%",
    );
    expect(warnHeaderPct?.querySelector("svg")).not.toBeNull();

    const host = document.createElement("div");
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <UsageMenu
            reports={[]}
            antigravityKeyView={null}
            loaded
            refreshingAll={false}
            refreshingIds={new Set<string>()}
            error={null}
            nowMs={Date.parse("2026-12-18T12:00:00Z")}
            isMobile={false}
            leftSidebarVisible
            onEnsureFresh={() => {}}
            onRefreshAll={onRefreshAll}
            onRefreshReport={() => {}}
            onOpenHarness={() => {}}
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
    const emptyTrigger = host.querySelector<HTMLButtonElement>("button[aria-haspopup=dialog]")!;
    emptyTrigger.click();
    flushSync();
    const refreshBtn = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((el) => el.textContent === "Refresh");
    expect(refreshBtn).toBeDefined();
    refreshBtn!.click();
    expect(onRefreshAll).toHaveBeenCalledTimes(1);
  });
});

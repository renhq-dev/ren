import { makeToolItem } from "../../test/builders";
import { flush as flushSync, createRoot, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import type { Thread } from "../../lib/daemon/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resetRegisteredAlternateAccounts,
  setRegisteredAlternateAccounts,
} from "../../lib/harnesses/accountRegistry";
import type { HarnessKeyMode as AntigravityKeyMode } from "@ren/protocol/ren/credentials";
import {
  API_KEY_SPANS_LABEL,
  apiKeySwitchItems,
  insertApiKeyDividers,
  parseApiKeySpans,
  serializeApiKeySpans,
} from "../../lib/usage/apiKeyFallback";
import { createAntigravityKeyStore, createClaudeKeyStore } from "../../lib/usage/apiKeyStore";
import { API_KEY_SWITCH_TYPE, type TimelineItem } from "../../lib/timeline/timeline";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import { fakeKeyHost } from "../../test/fakeKeyHost";
import { createOutOfQuotaTail } from "./OutOfQuotaTail";

const QUOTA_ERROR: TimelineItem = {
  key: "turn-1-error",
  type: "assistant_message",
  text: "[System Error] You have exhausted your quota on this model.",
  timestamp: "2026-12-18T11:59:30.000Z",
};
const agent = (patch: Partial<Thread> = {}) =>
  ({
    id: "a",
    provider: "antigravity",
    model: "gemini-3-pro",
    status: "idle",
    labels: {},
    createdAt: "2026-12-18T09:00:00.000Z",
    updatedAt: "2026-12-18T09:30:00.000Z",
    ...patch,
  }) as Thread;
const report = (usedPct: number, resetsAt: string): UsageReportEntry => ({
  id: "antigravity:1",
  sourceId: "antigravity",
  sourceLabel: "Antigravity",
  account: {},
  fetchedAt: "2026-12-18T11:59:00Z",
  successfulAt: "2026-12-18T11:59:00Z",
  report: {
    status: "available",
    windows: [
      {
        id: "gemini-weekly",
        label: "Gemini · Weekly",
        usedPct,
        remainingPct: 100 - usedPct,
        resetsAt,
        tone: "default",
      },
    ],
  },
});
const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

function mountAgy(
  options: {
    thread?: Thread;
    connected?: () => boolean;
    hasKey?: boolean;
    mode?: AntigravityKeyMode;
    item?: TimelineItem;
    reports?: UsageReportEntry[];
  } = {},
) {
  const order: string[] = [];
  const server = {
    key: (options.hasKey ?? true) ? "AIzaSyKEY1234" : null,
    mode: options.mode ?? "subscription",
  };
  const [threads, setThreads] = createSignal<readonly Thread[]>([options.thread ?? agent()]);
  const [items, setItems] = createSignal<readonly TimelineItem[]>([options.item ?? QUOTA_ERROR]);
  const setItem = (next: TimelineItem | null) => setItems(next ? [next] : []);
  const timelineItems = () => {
    const current = threads().find((t) => t.id === "a");
    return insertApiKeyDividers(items(), apiKeySwitchItems(parseApiKeySpans(current?.labels)));
  };
  const refreshThread = vi.fn(async (id: string) => void order.push(`refresh:${id}`));
  const sendText = vi.fn(async (id: string, text: string) => {
    order.push(`send:${id}:${text}`);
    setItem({
      key: "optimistic-1",
      type: "user_message",
      text,
      timestamp: new Date().toISOString(),
    });
    flushSync();
  });
  const keyHost = fakeKeyHost("antigravity", server, order);
  const store = createRoot(
    (d) => (
      disposers.push(d),
      createAntigravityKeyStore({
        client: () => keyHost,
        connected: () => true,
        listThreads: async () => threads(),
        threads,
        reports: () => options.reports ?? [],
        refreshThread,
        updateThreadLabels: async (id, labels) => {
          setThreads((list) =>
            list.map((t) => (t.id === id ? { ...t, labels: { ...t.labels, ...labels } } : t)),
          );
        },
        refreshUsage: () => {},
        sendText,
      })
    ),
  );
  const tail = createOutOfQuotaTail({
    threads,
    store,
    reports: () => options.reports ?? [],
    connected: options.connected ?? (() => true),
  });
  let host = document.createElement("div");
  const remount = () => {
    host = document.createElement("div");
    document.body.append(host);
    disposers.push(render(() => <>{tail("a", timelineItems)}</>, host));
  };
  remount();
  return {
    host,
    server,
    remount,
    order,
    store,
    refreshThread,
    sendText,
    setItem,
    btn: (l: string) =>
      [...host.querySelectorAll("button")].find((el) => el.textContent?.trim() === l) ?? null,
    shown: () => host.querySelector("[data-out-of-quota]"),
  };
}

describe("out-of-quota tail (Antigravity)", () => {
  it.each([true, false])(
    "explains offline continuation without submitting (saved key %s)",
    async (hasKey) => {
      const [connected, setConnected] = createSignal(true);
      const view = mountAgy({ connected, hasKey });
      await flush();
      setConnected(false);
      flushSync();
      const submit = hasKey
        ? view.btn("Continue on API key")!
        : view.host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      submit.focus();
      expect(document.activeElement).toBe(submit);
      expect(submit.getAttribute("aria-disabled")).toBe("true");
      expect(submit.dataset.tooltip).toBeTruthy();
      submit.click();
      expect(view.sendText).not.toHaveBeenCalled();
      setConnected(true);
      flushSync();
      expect(submit.dataset.tooltip).toBeUndefined();
    },
  );

  it("loads the active account when a disconnected tail comes online and skips redundant loads once loaded", async () => {
    const [connected, setConnected] = createSignal(false);
    const view = mountAgy({ connected });
    const load = vi.spyOn(view.store, "load");
    flushSync();
    expect(load).not.toHaveBeenCalled();
    setConnected(true);
    flushSync();
    expect(load).toHaveBeenCalledOnce();
    await flush();
    expect(view.store.view()).not.toBeNull();
    load.mockClear();
    view.remount();
    flushSync();
    expect(load).not.toHaveBeenCalled();
  });

  it("switches to key, reloads, and sends continue; stops cleanly on reload error or rejected send", async () => {
    const t = mountAgy();
    await flush();
    t.refreshThread.mockRejectedValueOnce(new Error("Thread is gone"));
    t.btn("Continue on API key")!.click();
    await flush();
    expect([
      t.sendText.mock.calls.length,
      t.host.querySelector("[role=alert]")?.textContent?.includes("Thread is gone"),
    ]).toEqual([0, true]);

    t.sendText.mockImplementationOnce(async () => {
      t.setItem(QUOTA_ERROR);
      flushSync();
      throw new Error("Send failed");
    });
    t.btn("Continue on API key")!.click();
    await flush();
    expect(t.host.querySelector("[role=alert]")?.textContent).toContain("Send failed");

    t.btn("Continue on API key")!.click();
    await flush();
    expect([t.order.slice(-2), t.shown()]).toEqual([["refresh:a", "send:a:continue"], null]);
  });

  it("saves a pasted key and continues, keeps one continuation across remount, and hides on wait/reset/Claude/key-mode", async () => {
    const noKey = mountAgy({ hasKey: false });
    await flush();
    const input = noKey.host.querySelector<HTMLInputElement>("input[type=password]")!;
    input.value = "AIzaSyKEY1234";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    noKey.btn("Save and continue")!.click();
    await flush();
    expect(noKey.order).toEqual(["mode:key", "refresh:a", "send:a:continue"]);

    const wait = mountAgy();
    await flush();
    wait.btn("Not now")!.click();
    flushSync();
    expect(wait.shown()).toBeNull();
    wait.setItem({ ...QUOTA_ERROR, key: "turn-2-error" });
    flushSync();
    expect(wait.shown()).not.toBeNull();

    const claudeModel = mountAgy({ thread: agent({ model: "claude-sonnet-4-5" }) });
    await flush();
    expect(claudeModel.btn("Continue on API key")).toBeNull();

    const openSpan = {
      [API_KEY_SPANS_LABEL]: serializeApiKeySpans([{ from: "2026-12-18T11:00:00.000Z" }]),
    };
    const onKey = mountAgy({ thread: agent({ labels: openSpan }), mode: "key" });
    await flush();
    expect(onKey.shown()).toBeNull();

    vi.useFakeTimers({
      now: Date.parse("2026-12-18T12:00:00.000Z"),
      toFake: ["Date", "setInterval", "clearInterval"],
    });
    const reset = mountAgy({
      item: { ...QUOTA_ERROR, text: "[System Error] The model stopped." },
      reports: [report(100, "2026-12-18T12:00:20.000Z")],
    });
    await flush();
    expect(reset.shown()).not.toBeNull();
    vi.advanceTimersByTime(30_000);
    flushSync();
    expect(reset.shown()).toBeNull();
  });
});

describe("out-of-quota tail (personal Claude)", () => {
  const claudeError: TimelineItem = {
    key: "claude-turn-1",
    type: "error",
    text: "You've hit your limit · resets 5pm",
    timestamp: "2026-12-18T11:59:30.000Z",
  };

  function mountClaude(
    options: {
      provider?: string;
      hasKey?: boolean;
      mode?: AntigravityKeyMode;
      createdAt?: string;
      items?: readonly TimelineItem[];
    } = {},
  ) {
    const order: string[] = [];
    const state = {
      key: (options.hasKey ?? true) ? "sk-ant-12345678" : null,
      mode: options.mode ?? "subscription",
    };
    const thread = agent({
      id: "c1",
      provider: options.provider ?? "claude",
      model: "claude-sonnet-5",
      workspaceId: "ws-1",
      ...(options.createdAt ? { createdAt: options.createdAt } : {}),
    });
    const [threads, setThreads] = createSignal<readonly Thread[]>([thread]);
    const [items, setItems] = createSignal<readonly TimelineItem[]>(options.items ?? [claudeError]);
    const timelineItems = () => {
      const current = threads().find((t) => t.id === "c1");
      return insertApiKeyDividers(items(), apiKeySwitchItems(parseApiKeySpans(current?.labels)));
    };
    const sendText = vi.fn(async (id: string, text: string) => {
      order.push(`send:${id}:${text}`);
      setItems((prev) => [
        ...prev,
        { key: "u2", type: "user_message", text, timestamp: new Date().toISOString() },
      ]);
      flushSync();
    });
    const agyStore = createRoot(
      (d) => (
        disposers.push(d),
        createAntigravityKeyStore({
          client: () => null,
          connected: () => true,
          listThreads: async () => threads(),
          threads,
          reports: () => [],
          refreshThread: async () => {},
          updateThreadLabels: async () => {},
          refreshUsage: () => {},
          sendText: async () => {},
        })
      ),
    );
    const keyHost = fakeKeyHost("claude", state, order);
    const claudeStore = createRoot(
      (d) => (
        disposers.push(d),
        createClaudeKeyStore({
          client: () => keyHost,
          connected: () => true,
          listThreads: async () => threads(),
          threads,
          reports: () => [],
          refreshThread: async (id) => void order.push(`refresh:${id}`),
          updateThreadLabels: async (id, labels) => {
            setThreads((list) =>
              list.map((t) => (t.id === id ? { ...t, labels: { ...t.labels, ...labels } } : t)),
            );
          },
          refreshUsage: () => {},
          sendText,
        })
      ),
    );
    const tail = createOutOfQuotaTail({
      threads,
      store: agyStore,
      claudeStore,
      reports: () => [],
      connected: () => true,
    });
    const host = document.createElement("div");
    document.body.append(host);
    disposers.push(render(() => <>{tail("c1", timelineItems)}</>, host));
    return {
      host,
      order,
      sendText,
      setItems,
      btn: (label: string) =>
        [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) ?? null,
      shown: () => host.querySelector("[data-out-of-quota]"),
    };
  }

  it("continues Default Claude on key, tags Default when multi-account, and skips claude-work or already-on-key threads", async () => {
    setRegisteredAlternateAccounts([
      { id: "claude-alt", parentHarnessId: "claude", label: "Alternate", enabled: true },
    ]);
    try {
      const def = mountClaude({ hasKey: true });
      await flush();
      const card = def.host.querySelector<HTMLElement>("[data-out-of-quota='claude']")!;
      expect(card.querySelector("[data-account-tag]")!.textContent).toBe("Default");
      [...card.querySelectorAll("button")]
        .find((b) => b.textContent?.trim() === "Continue on API key")!
        .click();
      await flush();
      expect([def.order, def.host.querySelector("[data-out-of-quota]")]).toEqual([
        ["mode:key", "refresh:c1", "send:c1:continue"],
        null,
      ]);
    } finally {
      resetRegisteredAlternateAccounts();
    }

    const noKeyClaude = mountClaude({ hasKey: false });
    await flush();
    expect(noKeyClaude.host.querySelector<HTMLInputElement>("input")?.placeholder).toBe("sk-ant-…");
    expect(
      mountClaude({ provider: "claude-work", hasKey: true }).host.querySelector(
        "[data-out-of-quota]",
      ),
    ).toBeNull();
    expect(
      mountClaude({
        hasKey: true,
        mode: "key",
        createdAt: "2026-12-18T11:30:00.000Z",
      }).host.querySelector("[data-out-of-quota]"),
    ).toBeNull();
  });

  it("shows the reset countdown badge across hasKey, !hasKey, and unsupportedModel states and uses › in Settings › Harnesses", async () => {
    vi.useFakeTimers({
      now: Date.parse("2026-12-18T12:00:00.000Z"),
      toFake: ["Date", "setInterval", "clearInterval"],
    });
    const resetsAt = "2026-12-18T14:14:00.000Z";
    const claudeReport: UsageReportEntry = {
      ...report(100, resetsAt),
      report: {
        status: "available",
        windows: [
          {
            id: "claude-weekly",
            label: "Claude · Weekly",
            usedPct: 100,
            remainingPct: 0,
            resetsAt,
            tone: "default",
          },
        ],
      },
    };

    const withKey = mountAgy({ hasKey: true, reports: [report(100, resetsAt)] });
    await flush();
    const reset = withKey.shown()!.querySelector<HTMLTimeElement>("time[data-out-of-quota-reset]")!;
    reset.focus();
    expect(document.activeElement).toBe(reset);
    expect(reset.dateTime).toBe(resetsAt);
    expect(reset.dataset.tooltip).toBeTruthy();
    expect(reset.textContent).toBe("Resets in 2h 14m");
    expect(withKey.shown()!.textContent).toContain("Settings › Harnesses");

    const withoutKey = mountAgy({ hasKey: false, reports: [report(100, resetsAt)] });
    await flush();
    expect(withoutKey.shown()!.querySelector("[data-out-of-quota-reset]")!.textContent).toBe(
      "Resets in 2h 14m",
    );
    expect(withoutKey.shown()!.textContent).toContain("Settings › Harnesses");
    expect(withoutKey.shown()!.textContent).not.toContain("Settings → Harnesses");

    const unsupported = mountAgy({
      thread: agent({ model: "claude-sonnet-4-5" }),
      hasKey: true,
      reports: [claudeReport],
    });
    await flush();
    expect(unsupported.shown()!.querySelector("[data-out-of-quota-reset]")!.textContent).toBe(
      "Resets in 2h 14m",
    );
  });

  it("shows OutOfQuotaCard below trailing tool calls/notifications, dismisses via Wait keyed to the failure, and hides on new turns", async () => {
    const spendLimitError: TimelineItem = {
      key: "turn-err-155",
      type: "assistant_message",
      text: "[System Error] You've hit your individual spend limit · run /usage-credits to ask your admin for a higher limit · your 5-hour limit resets 10pm (Asia/Tokyo)\n\ncode: rate_limit",
      timestamp: "2026-12-18T11:59:30.000Z",
    };
    const trailingCall1: TimelineItem = {
      ...makeToolItem("bg-1"),
      name: "Task",
      timestamp: "2026-12-18T11:59:32.000Z",
    };
    const trailingNotice: TimelineItem = {
      key: "note:bg-2",
      type: "notification",
      level: "info",
      text: "Background task finished",
      timestamp: "2026-12-18T11:59:33.000Z",
    };

    const waited = mountClaude({
      hasKey: true,
      items: [spendLimitError, trailingCall1, trailingNotice],
    });
    await flush();
    expect(waited.shown()).not.toBeNull();
    waited.btn("Not now")!.click();
    flushSync();
    expect(waited.shown()).toBeNull();

    waited.setItems((prev) => [
      ...prev,
      { ...makeToolItem("bg-3"), name: "Task", timestamp: "2026-12-18T11:59:35.000Z" },
    ]);
    flushSync();
    expect(waited.shown()).toBeNull();

    const active = mountClaude({
      hasKey: true,
      items: [spendLimitError, trailingCall1],
    });
    await flush();
    expect(active.shown()).not.toBeNull();
    active.setItems((prev) => [
      ...prev,
      { key: "a-next", type: "assistant_message", text: "Resumed." },
    ]);
    flushSync();
    expect(active.shown()).toBeNull();

    const switched = mountClaude({
      hasKey: true,
      items: [
        spendLimitError,
        trailingCall1,
        { key: "api-key:on", type: API_KEY_SWITCH_TYPE, text: "Continued on API key" },
      ],
    });
    await flush();
    expect(switched.shown()).toBeNull();

    const rejected = mountClaude({
      hasKey: true,
      items: [spendLimitError, trailingCall1],
    });
    await flush();
    rejected.sendText.mockRejectedValueOnce(new Error("Send failed"));
    rejected.btn("Continue on API key")!.click();
    await flush();
    expect(rejected.shown()).not.toBeNull();
    expect(rejected.host.querySelector("[role=alert]")?.textContent).toContain("Send failed");
    rejected.btn("Continue on API key")!.click();
    await flush();
    expect(rejected.shown()).toBeNull();
    expect(rejected.order.slice(-2)).toEqual(["refresh:c1", "send:c1:continue"]);

    const rejectedWait = mountClaude({
      hasKey: true,
      items: [spendLimitError, trailingCall1],
    });
    await flush();
    rejectedWait.sendText.mockRejectedValueOnce(new Error("Send failed"));
    rejectedWait.btn("Continue on API key")!.click();
    await flush();
    expect(rejectedWait.shown()).not.toBeNull();
    const waitErrors: unknown[] = [];
    const onWindowError = (event: ErrorEvent) => {
      event.preventDefault();
      waitErrors.push(event.error);
    };
    window.addEventListener("error", onWindowError);
    try {
      rejectedWait.btn("Not now")!.click();
      flushSync();
    } finally {
      window.removeEventListener("error", onWindowError);
    }
    expect(waitErrors).toEqual([]);
    expect(rejectedWait.shown()).toBeNull();
  });
});

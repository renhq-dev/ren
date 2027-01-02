import { makeToolItem } from "../../test/builders";
import { describe, expect, it, vi } from "vitest";
import { catalog as pseudoBootCatalog } from "virtual:ren-i18n/en-XA";
import { catalog as pseudoUsageCatalog } from "virtual:ren-i18n/en-XA/usage";
import { createTranslator } from "../i18n/messages.ts";
import { API_KEY_SWITCH_TYPE } from "../timeline/timeline";
import {
  API_KEY_OFF_LABEL,
  API_KEY_ON_LABEL,
  API_KEY_SPANS_LABEL,
  apiKeySwitchItems,
  boundaryAt,
  closeApiKeySpan,
  findTrailingTurnFailure,
  formatApiKeySwitchLabel,
  hasOpenApiKeySpan,
  insertApiKeyDividers,
  isClaudeQuotaErrorText,
  isOnApiKey,
  isQuotaErrorText,
  openApiKeySpan,
  parseApiKeySpans,
  parseKeyChange,
  parseKeyView,
  serializeApiKeySpans,
  findExhaustedClaudeQuotaWindow,
  findExhaustedQuotaWindow,
  isDefaultClaudeThread,
  resolveOutOfQuotaCard,
  type OutOfQuotaInput,
} from "./apiKeyFallback";
import { formatKeySince, restartSummary } from "./apiKeyModeSwitch";
import { formatUsageResetPhrase } from "./usageDetailFormat";
import type { TimelineItem } from "../timeline/timeline";
import { groupTimelineBlocks } from "../timeline/turns";
import type { UsageReportEntry } from "./usageReconcile";
import { must } from "../../test/assert";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const report = (
  windows: { id: string; label: string; usedPct: number | null; resetsAt: string | null }[],
  extra: Record<string, unknown> = {},
) =>
  ({
    id: "antigravity:1",
    sourceId: "antigravity",
    sourceLabel: "Antigravity",
    account: {},
    fetchedAt: "2026-12-18T11:00:00Z",
    successfulAt: "2026-12-18T11:00:00Z",
    refresh: "manual",
    report: {
      status: "available",
      windows: windows.map((w) => ({
        ...w,
        remainingPct: w.usedPct === null ? null : 100 - w.usedPct,
        tone: "default",
      })),
    },
    ...extra,
  }) as UsageReportEntry;
const EXHAUSTED = report([
  { id: "gemini-weekly", label: "Gemini · Weekly", usedPct: 100, resetsAt: "2026-12-19T09:00:00Z" },
]);
const HEALTHY = report([
  { id: "gemini-weekly", label: "Gemini · Weekly", usedPct: 30, resetsAt: "2026-12-19T09:00:00Z" },
]);
const input = (patch: Partial<OutOfQuotaInput> = {}): OutOfQuotaInput => ({
  harnessId: "antigravity",
  model: "gemini-4-neon",
  running: false,
  lastError: null,
  lastItem: { key: "row-9", type: "assistant_message", text: "[System Error] upstream failure" },
  reports: [EXHAUSTED],
  nowMs: NOW,
  onKey: false,
  ...patch,
});

describe("apiKeyFallback contract", () => {
  it("reads key views and changes, and rejects anything else", () => {
    const raw = { hasKey: true, hint: "…WXYZ", mode: "key", keySince: "2026-12-19T09:00:00Z" };
    const view = { ...raw, keySince: "2026-12-19T09:00:00.000Z" };
    expect(parseKeyView(raw)).toEqual(view);
    expect(parseKeyView({ ...raw, mode: "subscription" })?.keySince).toBeNull();
    expect(parseKeyView({ ...raw, mode: "other" })).toBeNull();
    expect(parseKeyView(null)).toBeNull();
    expect(parseKeyChange({ ...raw, changed: true })).toEqual({ ...view, changed: true });
    expect(parseKeyChange(raw)?.changed).toBe(false);
    expect(isOnApiKey(parseKeyView(raw))).toBe(true);
    expect(isOnApiKey({ hasKey: false, mode: "key" })).toBe(false);
  });

  it("detects Antigravity quota errors/windows and hides card for other harnesses, running turns, or key mode", () => {
    expect([
      isQuotaErrorText("RESOURCE_EXHAUSTED"),
      isQuotaErrorText("HTTP 429 Too Many Requests"),
      isQuotaErrorText("Wrote 4290 lines"),
      isQuotaErrorText(null),
    ]).toEqual([true, true, false, false]);
    expect(findExhaustedQuotaWindow([EXHAUSTED], NOW)).toEqual({
      windowId: "gemini-weekly",
      resetsAt: "2026-12-19T09:00:00Z",
    });
    expect(findExhaustedQuotaWindow([EXHAUSTED], Date.parse("2026-12-19T09:00:00Z"))).toBeNull();
    expect(resolveOutOfQuotaCard(input())).toEqual({
      harness: "antigravity",
      turnKey: "row-9",
      claude: false,
      resetsAt: "2026-12-19T09:00:00Z",
    });
    expect(
      resolveOutOfQuotaCard(
        input({ model: "claude-opus-5-5", reports: [HEALTHY], lastError: "quota reached" }),
      )?.claude,
    ).toBe(true);
    for (const patch of [
      { harnessId: "codex" },
      { harnessId: "claude-work" },
      { running: true },
      { onKey: true },
      { reports: [HEALTHY] },
    ]) {
      expect(resolveOutOfQuotaCard(input(patch))).toBeNull();
    }
  });

  it("scopes personal Claude quota to local Default account only (never claude-work or remote)", () => {
    expect([
      isDefaultClaudeThread({ id: "t1", provider: "claude", workspaceId: "ws-1" }),
      isDefaultClaudeThread({ id: "t1", provider: "claude-work", workspaceId: "ws-1" }),
      isDefaultClaudeThread({ id: "srv_peer:t1", provider: "claude", workspaceId: "ws-1" }),
      isDefaultClaudeThread({ id: "t1", provider: "claude", workspaceId: "ws-1", internal: true }),
    ]).toEqual([true, false, false, false]);
    expect([
      isClaudeQuotaErrorText("You've hit your limit · resets 5pm"),
      isClaudeQuotaErrorText("You've hit your individual spend limit · resets 10pm (Asia/Tokyo)"),
      isClaudeQuotaErrorText("You've reached your spending limit"),
      isClaudeQuotaErrorText("Provider failed\n\ncode: rate_limit"),
      isClaudeQuotaErrorText("rate_limit_error"),
      isClaudeQuotaErrorText("network timeout"),
      isClaudeQuotaErrorText("check_rate_limit failed"),
      isClaudeQuotaErrorText("spend limited time"),
    ]).toEqual([true, true, true, true, true, false, false, false]);

    const personalFable = report(
      [
        {
          id: "weekly_model_fable",
          label: "Fable",
          usedPct: 100,
          resetsAt: "2026-12-21T09:00:00Z",
        },
      ],
      {
        id: "claude:1.org-p",
        providerId: "claude",
        sourceId: "claude",
        account: { label: "sam@p.test" },
      },
    );
    const workSpent = report(
      [{ id: "five_hour", label: "Session", usedPct: 100, resetsAt: "2026-12-18T14:00:00Z" }],
      {
        id: "claude:2.org-w",
        providerId: "claude-work",
        sourceId: "claude",
        account: { label: "sam@w.test" },
      },
    );
    const remoteSpent = report(
      [{ id: "five_hour", label: "Session", usedPct: 100, resetsAt: "2026-12-18T14:00:00Z" }],
      {
        id: "claude:r@gpu",
        providerId: "claude",
        sourceId: "claude",
        account: { label: "sam@p.test" },
        hostId: "srv_gpu",
      },
    );
    const ctx = {
      accounts: [{ id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: true }],
      parentHarnessByAccountId: new Map([["claude-work", "claude"]]),
    };
    expect(
      findExhaustedClaudeQuotaWindow([personalFable, workSpent], NOW, "claude-fable-1", ctx)
        ?.windowId,
    ).toBe("weekly_model_fable");
    expect(
      findExhaustedClaudeQuotaWindow(
        [personalFable, workSpent, remoteSpent],
        NOW,
        "claude-sonnet-5",
        ctx,
      ),
    ).toBeNull();
    expect(
      resolveOutOfQuotaCard(
        input({
          harnessId: "claude-work",
          model: "claude-sonnet-5",
          reports: [workSpent],
          ...ctx,
          lastItem: { key: "w", type: "error", text: "You've hit your limit" },
        }),
      ),
    ).toBeNull();
  });

  it("resolves trailing quota failures across post-error tool calls and notifications but stops at turns or switches", () => {
    const failure: TimelineItem = {
      key: "err-155",
      type: "assistant_message",
      text: "[System Error] You've hit your individual spend limit · resets 10pm\n\ncode: rate_limit",
    };
    const trailingTool: TimelineItem = makeToolItem("1", { name: "Task" });
    const trailingNotice: TimelineItem = {
      key: "note:1",
      type: "notification",
      level: "info",
      text: "Background task finished",
    };
    const trailing = findTrailingTurnFailure([failure, trailingTool, trailingNotice]);
    expect(trailing?.key).toBe("err-155");
    expect(
      resolveOutOfQuotaCard(
        input({
          harnessId: "claude",
          model: "claude-sonnet-5",
          reports: [],
          lastItem: trailing,
        }),
      ),
    ).toEqual({
      harness: "claude",
      turnKey: "err-155",
      claude: false,
      resetsAt: null,
    });

    const keyOn: TimelineItem = {
      key: "api-key:on",
      type: API_KEY_SWITCH_TYPE,
      text: API_KEY_ON_LABEL,
    };
    const keyOff: TimelineItem = {
      key: "api-key:off",
      type: API_KEY_SWITCH_TYPE,
      text: API_KEY_OFF_LABEL,
    };
    expect(findTrailingTurnFailure([failure, trailingTool, keyOn])).toBeNull();
    expect(findTrailingTurnFailure([failure, trailingTool, keyOn], "err-155")?.key).toBe("err-155");
    expect(findTrailingTurnFailure([failure, trailingTool, keyOn], "other-key")).toBeNull();
    expect(findTrailingTurnFailure([failure, trailingTool, keyOn, keyOff], "err-155")).toBeNull();

    for (const blocker of [
      { key: "u2", type: "user_message", text: "continue" },
      { key: "a2", type: "assistant_message", text: "Recovered." },
      keyOn,
      {
        key: "p1",
        type: "provider_switch",
        harnessSwitch: {
          fromHarness: "claude",
          toHarness: "codex",
          fromModel: null,
          toModel: null,
          context: null,
        },
      },
    ] satisfies TimelineItem[]) {
      expect(findTrailingTurnFailure([failure, trailingTool, blocker, trailingTool])).toBeNull();
    }
  });

  it("round-trips api key spans, places dividers outside turn endings, and formats copy across time zones", () => {
    const parsed = parseApiKeySpans({
      [API_KEY_SPANS_LABEL]: JSON.stringify([
        { from: "2026-12-18T10:00:00Z" },
        { from: "2026-12-18T12:00:00Z" },
      ]),
    });
    expect(parsed[0]).toEqual({ from: "2026-12-18T10:00:00.000Z", to: "2026-12-18T12:00:00.000Z" });
    expect(parseApiKeySpans({ [API_KEY_SPANS_LABEL]: "{nope" })).toEqual([]);
    expect(
      JSON.parse(
        serializeApiKeySpans(
          Array.from({ length: 30 }, (_, i) => ({
            from: new Date(NOW + i * 60_000).toISOString(),
          })),
        ),
      ),
    ).toHaveLength(20);
    const opened = openApiKeySpan([], "2026-12-18T10:00:00.000Z")!;
    expect([
      hasOpenApiKeySpan(opened),
      openApiKeySpan(opened, "2026-12-18T10:05:00.000Z"),
      closeApiKeySpan(
        closeApiKeySpan(opened, "2026-12-18T11:00:00.000Z")!,
        "2026-12-18T12:00:00.000Z",
      ),
    ]).toEqual([true, null, null]);
    expect(boundaryAt(NOW, "2026-12-18T12:00:05.000Z")).toBe("2026-12-18T12:00:05.001Z");

    const items: TimelineItem[] = [
      { key: "u1", type: "user_message", text: "hi", timestamp: "2026-12-18T09:00:00Z" },
      { key: "a1", type: "assistant_message", text: "err", timestamp: "2026-12-18T09:30:00Z" },
      { key: "u2", type: "user_message", text: "go", timestamp: "2026-12-18T10:01:00Z" },
      { key: "pending", type: "user_message", text: "next" },
    ];
    const dividers = apiKeySwitchItems([
      { from: "2026-12-18T10:00:00.000Z", to: "2026-12-18T10:30:00.000Z" },
    ]);
    const merged = insertApiKeyDividers(items, dividers);
    expect([must(merged[2]).type, merged.at(-1)?.key]).toEqual([API_KEY_SWITCH_TYPE, "pending"]);
    const blocks = groupTimelineBlocks(insertApiKeyDividers(items.slice(0, 3), dividers));
    expect(
      blocks.find((b) => b.key === "a1")?.kind === "item" &&
        (blocks.find((b) => b.key === "a1") as { isTurnEnd?: boolean }).isTurnEnd,
    ).toBe(true);
    expect(
      insertApiKeyDividers(
        items.slice(2),
        apiKeySwitchItems([{ from: "2026-12-18T08:00:00.000Z" }]),
      ),
    ).toHaveLength(2);

    expect(restartSummary({ restart: 3, busy: 2 })).toBe(
      "Restarts 3 threads, stopping 2 in progress",
    );
    expect(restartSummary({ restart: 0, busy: 0 })).toBe("Restarts 0 threads");
    expect(restartSummary({ restart: 1, busy: 0 })).toBe("Restarts 1 thread");
    expect(restartSummary({ restart: 1_000_000, busy: 1_000 })).toBe(
      "Restarts 1,000,000 threads, stopping 1,000 in progress",
    );
    const pseudo = createTranslator({
      locale: "en-XA",
      catalog: { ...pseudoBootCatalog, ...pseudoUsageCatalog },
    });
    expect(restartSummary({ restart: 2, busy: 1 }, pseudo)).toBe(
      pseudo.t("usage.apiKey.restartsThreadsBusy", { count: 2, busy: 1 }),
    );
    expect(formatApiKeySwitchLabel(API_KEY_ON_LABEL, pseudo)).toBe(
      pseudo.t("usage.apiKey.continuedOnKey"),
    );
    expect(formatKeySince(null, { translator: pseudo })).toBe(pseudo.t("usage.apiKey.onKey"));
    expect(
      formatUsageResetPhrase("2026-12-18T11:00:00Z", NOW, { locale: "en-US", timeZone: "UTC" }),
    ).toBeNull();
    try {
      vi.stubEnv("TZ", "America/New_York");
      expect(formatKeySince("2026-12-18T11:30:00.000Z", { locale: "en-US" })).toBe(
        "On API key since 6:30 AM",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

import { describe, expect, it } from "vitest";
import { DEFAULT_SIDEBAR_STATE, type SidebarState } from "@ren/protocol/ren/sidebar";
import {
  applyPushedUsageReport,
  filterVisibleUsageReports,
  mergeMultiHostUsageReports,
  mergeUsageReport,
  reconcileTargetedUsageRefresh,
  reconcileUsageReportList,
  type UsageReportEntry,
  type UsageReportWindow,
} from "./usageReconcile";
import {
  countUsageReportsBySource,
  matchAccountUsageReport,
  resolveUsageSectionIdentity,
} from "./usageIdentity";
import {
  defaultUsagePins,
  filterHiddenUsageReports,
  findDefaultClaudeUsageReport,
  orderUsageReports,
  resolveUsageHarnessId,
  resolveUsageMetaRows,
  selectUnresolvedUsageReports,
  usageApiKeyKey,
  usageBalancePinKey,
  usageExtraUsageHideKey,
  usageWindowPinKey,
} from "./usagePrefs";
import {
  applyUsagePin,
  applyUsageReorder,
  formatSidebarUsageTooltip,
  moveUsageReport,
  reorderUsageReport,
  reorderUsageSource,
  resolveEffectiveUsagePins,
  selectSidebarApiKeyEntries,
  selectSidebarUsageSources,
  setUsageHidden,
  setUsagePin,
  setUsageUnpinned,
  toggleUsagePin,
} from "./usageSidebar";
import {
  formatStaleUpdated,
  formatUsageProblem,
  formatUsageReset,
  formatUsageResetPhrase,
  formatUsageUnresolvedCountLabel,
} from "./usageDetailFormat";
import { formatUsageBalance, formatUsageBalanceShort, resolveWindowPace } from "./usageFormat";
import { catalog as pseudoBootCatalog } from "virtual:ren-i18n/en-XA";
import { catalog as pseudoUsageCatalog } from "virtual:ren-i18n/en-XA/usage";
import { createTranslator } from "../i18n/messages.ts";
import { must } from "../../test/assert";

const HOUR = 3600;
const NOW = Date.parse("2026-12-14T04:00:00Z");
const at = (sec: number) => new Date(NOW + sec * 1000).toISOString();
const win = (patch: Partial<UsageReportWindow>): UsageReportWindow => ({
  id: "five_hour",
  label: "5-hour",
  usedPct: 20,
  remainingPct: 80,
  durationSeconds: 5 * HOUR,
  resetsAt: at(3 * HOUR),
  tone: "ok",
  ...patch,
});

const AGY: UsageReportEntry = {
  id: "antigravity:1",
  sourceId: "antigravity",
  sourceLabel: "Antigravity",
  account: {},
  fetchedAt: "2026-12-13T13:48:59.597Z",
  successfulAt: "2026-12-13T13:49:04.262Z",
  refresh: "manual",
  report: {
    status: "available",
    windows: [
      {
        id: "gemini-weekly",
        label: "Gemini · Weekly",
        summary: true,
        usedPct: 8.3,
        remainingPct: 91.7,
        tone: "ok",
      },
      { id: "gemini-5h", label: "Gemini · 5h", usedPct: 17.3, remainingPct: 82.7, tone: "ok" },
      {
        id: "3p-weekly",
        label: "Claude and GPT · Weekly",
        summary: true,
        usedPct: 100,
        remainingPct: 0,
        tone: "danger",
      },
      {
        id: "3p-5h",
        label: "Claude and GPT · 5h · Disabled",
        usedPct: null,
        remainingPct: null,
        tone: "default",
      },
    ],
  },
};

const CLAUDE: UsageReportEntry = {
  id: "claude:1",
  sourceId: "claude",
  sourceLabel: "Claude",
  account: { label: "user@example.com" },
  fetchedAt: "2026-12-14T03:52:17.913Z",
  successfulAt: "2026-12-14T03:52:17.913Z",
  report: {
    status: "available",
    planLabel: "Max 20x",
    windows: [
      { id: "weekly", label: "Weekly", summary: true, usedPct: 6, remainingPct: 94, tone: "ok" },
      {
        id: "weekly_model_fable",
        label: "Weekly · Fable",
        usedPct: 7,
        remainingPct: 93,
        tone: "ok",
      },
    ],
    balances: [],
    details: [{ id: "extra_usage", label: "Extra usage", value: "Disabled" }],
  },
};

const CODEX: UsageReportEntry = {
  id: "codex:1",
  sourceId: "codex",
  sourceLabel: "Codex",
  account: { label: "user@example.com" },
  fetchedAt: "2026-12-14T03:57:46.125Z",
  successfulAt: "2026-12-14T03:57:47.069Z",
  report: {
    status: "available",
    planLabel: "prolite",
    windows: [
      { id: "weekly", label: "Weekly", summary: true, usedPct: 38, remainingPct: 62, tone: "ok" },
    ],
    balances: [{ id: "credits", label: "Credits", remaining: 62500, unit: "credits", tone: "ok" }],
    details: [],
  },
};

const OPENCODE_OFF: UsageReportEntry = {
  id: "opencode-go:1",
  sourceId: "opencode-go",
  sourceLabel: "OpenCode Go",
  account: {},
  fetchedAt: "2026-12-14T03:57:46.378Z",
  defaultEnabled: false,
  report: { status: "unavailable", problem: { kind: "no_quota", detail: "No subscription" } },
};

describe("usage merge and reconcile", () => {
  it("merges live pushes without regressing newer updates, preserves defaultEnabled:false, and removes gone reports", () => {
    let list = mergeUsageReport([], CODEX);
    list = mergeUsageReport(list, CLAUDE);
    list = mergeUsageReport(list, AGY);
    expect(list.map((r) => r.sourceId)).toEqual(["antigravity", "claude", "codex"]);

    const liveCodex: UsageReportEntry = {
      ...CODEX,
      fetchedAt: "2026-12-14T04:01:00.000Z",
      report: {
        status: "available",
        windows: [{ id: "weekly", label: "Weekly", summary: true, usedPct: 68, remainingPct: 32 }],
      },
    };
    list = applyPushedUsageReport(list, liveCodex);
    const reconciled = reconcileUsageReportList(list, [AGY, CLAUDE, CODEX]);
    const codexAfter = reconciled.find((r) => r.id === "codex:1")!;
    expect(
      codexAfter.report.status === "available" ? codexAfter.report.windows[0]?.remainingPct : null,
    ).toBe(32);

    expect(
      applyPushedUsageReport(reconciled, { ...CODEX, id: "unlisted:99" }).some(
        (r) => r.id === "unlisted:99",
      ),
    ).toBe(false);
    expect(
      applyPushedUsageReport([OPENCODE_OFF], {
        ...OPENCODE_OFF,
        defaultEnabled: undefined,
        fetchedAt: "2026-12-14T04:05:00.000Z",
      })[0]?.defaultEnabled,
    ).toBe(false);

    const buffered = new Map<string, UsageReportEntry>([
      ["codex:1", liveCodex],
      ["unlisted:99", { ...CODEX, id: "unlisted:99" }],
    ]);
    expect(reconcileUsageReportList([], [CODEX], buffered)).toHaveLength(1);

    const afterRemoval = reconcileTargetedUsageRefresh(reconciled, "codex:1", []);
    expect(afterRemoval.some((r) => r.id === "codex:1")).toBe(false);
    const older: UsageReportEntry = { ...CODEX, fetchedAt: "2026-12-14T03:00:00.000Z" };
    expect(applyPushedUsageReport([CODEX], older)).toEqual([CODEX]);
    expect(reconcileTargetedUsageRefresh([CLAUDE, CODEX], "codex:1", [CLAUDE])).toEqual([CLAUDE]);
  });

  it("hides unavailable defaultEnabled:false reports and rejects past resets", () => {
    expect(filterVisibleUsageReports([CODEX, OPENCODE_OFF, CLAUDE]).map((r) => r.id)).toEqual([
      "codex:1",
      "claude:1",
    ]);
    expect(
      formatUsageReset("2026-12-14T03:00:00Z", NOW, { locale: "en-GB", timeZone: "UTC" }),
    ).toBeNull();
    expect(
      formatUsageReset("2026-12-15T06:30:00Z", Date.parse("2026-12-15T04:00:00Z"), {
        locale: "en-GB",
        timeZone: "America/New_York",
      })?.compact,
    ).toBe("Tue 01:30");
    expect(
      formatUsageReset("2026-12-14T04:00:59.999Z", Date.parse("2026-12-14T04:00:00.000Z"), {
        locale: "en-GB",
        timeZone: "UTC",
      })?.tooltip,
    ).toBe("Resets soon");
    expect(
      formatUsageReset("2026-12-14T04:01:00.000Z", Date.parse("2026-12-14T04:00:00.000Z"), {
        locale: "en-GB",
        timeZone: "UTC",
      })?.tooltip,
    ).toBe("Resets in 1m");
  });
});

describe("usage pins, hide, and order", () => {
  const REPORTS = [CODEX, OPENCODE_OFF, CLAUDE, AGY];
  const DEFAULTS = [
    "antigravity:1/window/gemini-weekly",
    "antigravity:1/window/3p-weekly",
    "claude:1/window/weekly",
    "codex:1/window/weekly",
  ];

  it("materializes defaults on first toggle, preserves stale pins, applies custom order, and moves by step", () => {
    expect(defaultUsagePins(REPORTS)).toEqual(DEFAULTS);
    expect(selectSidebarUsageSources(REPORTS, { pins: [] })).toEqual([]);
    expect(formatSidebarUsageTooltip([])).toBe("Usage");
    expect(setUsagePin(undefined, DEFAULTS, "claude:1/window/weekly", false)).toEqual(
      DEFAULTS.filter((p) => p !== "claude:1/window/weekly"),
    );
    expect(setUsagePin(["gone:1/window/weekly"], DEFAULTS, "codex:1/window/weekly", true)).toEqual([
      "gone:1/window/weekly",
      "codex:1/window/weekly",
    ]);
    expect(
      orderUsageReports(REPORTS, ["codex:1", "opencode-go:1", "antigravity:1"]).map((r) => r.id),
    ).toEqual(["codex:1", "opencode-go:1", "antigravity:1", "claude:1"]);
    const saved = ["opencode-go:1", "claude:1", "codex:1", "antigravity:1"];
    expect(
      reorderUsageSource(saved, filterVisibleUsageReports(REPORTS), "antigravity:1", 0),
    ).toEqual(["opencode-go:1", "antigravity:1", "claude:1", "codex:1"]);
    expect(reorderUsageSource(saved, filterVisibleUsageReports(REPORTS), "claude:1", 2)).toEqual([
      "opencode-go:1",
      "codex:1",
      "antigravity:1",
      "claude:1",
    ]);
    expect(reorderUsageSource(saved, filterVisibleUsageReports(REPORTS), "claude:1", 0)).toEqual(
      saved,
    );

    let state: SidebarState = {
      ...DEFAULT_SIDEBAR_STATE,
      usagePins: ["claude:1/window/weekly"],
      usageHidden: ["codex:1/window/weekly", "other:1"],
      usageUnpinned: ["antigravity:1/api-key"],
      usageOrder: saved,
    };
    let mutations = 0;
    const sidebar = {
      state: () => state,
      setUsagePinned: (input: Parameters<typeof applyUsagePin>[1]) => {
        mutations++;
        state = applyUsagePin(state, input);
      },
      reorderUsage: (input: Parameters<typeof applyUsageReorder>[1]) => {
        mutations++;
        state = applyUsageReorder(state, input);
      },
      setUsageHidden: (key: string, hidden: boolean) => {
        mutations++;
        state = setUsageHidden(state, key, hidden);
      },
    };
    reorderUsageReport(sidebar, "antigravity:1", 0, filterVisibleUsageReports(REPORTS));
    expect(mutations).toBe(1);
    expect(state.usageOrder).toEqual(["opencode-go:1", "antigravity:1", "claude:1", "codex:1"]);
    moveUsageReport(sidebar, "antigravity:1", -1, filterVisibleUsageReports(REPORTS));
    expect(mutations).toBe(1);
    toggleUsagePin(sidebar, "codex:1/window/weekly", DEFAULTS, true, "codex:1/window/weekly");
    expect(mutations).toBe(2);
    expect(state.usagePins).toEqual(["claude:1/window/weekly", "codex:1/window/weekly"]);
    expect(state.usageHidden).toEqual(["other:1"]);
    toggleUsagePin(
      sidebar,
      "antigravity:1/api-key",
      [...DEFAULTS, "antigravity:1/api-key"],
      true,
      "antigravity:1/api-key",
    );
    expect(state.usageUnpinned).toBeUndefined();
    expect(state.usagePins).toContain("antigravity:1/api-key");
    moveUsageReport(sidebar, "codex:1", -1, filterVisibleUsageReports(REPORTS));
    expect(state.usageOrder).toEqual(["opencode-go:1", "antigravity:1", "codex:1", "claude:1"]);
  });

  it("filters hidden sections/rows and unifies Extra usage status+spend under one hide key", () => {
    expect(
      filterHiddenUsageReports(filterVisibleUsageReports(REPORTS), ["codex:1"]).map((r) => r.id),
    ).toEqual(["claude:1", "antigravity:1"]);
    expect(
      filterHiddenUsageReports(filterVisibleUsageReports(REPORTS), [
        usageWindowPinKey("codex:1", "weekly"),
        usageBalancePinKey("codex:1", "credits"),
      ]).map((r) => r.id),
    ).toEqual(["claude:1", "antigravity:1"]);

    const extraKey = usageExtraUsageHideKey("claude:1");
    const withExtra: UsageReportEntry = {
      ...CLAUDE,
      report: {
        status: "available",
        windows: [{ id: "weekly", label: "Weekly", summary: true, usedPct: 6, remainingPct: 94 }],
        balances: [
          { id: "extra_usage_monthly", label: "Extra usage", used: 12.4, limit: 50, unit: "usd" },
        ],
        details: [
          { id: "extra_usage", label: "Extra usage", value: "Enabled" },
          { id: "tier", label: "Tier", value: "Pro" },
        ],
      },
    };
    const rows = resolveUsageMetaRows(
      "claude:1",
      withExtra.report.status === "available" ? withExtra.report : null,
    );
    expect(rows.map((r) => r.hideKey)).toEqual([extraKey, null]);
    const hidden = filterHiddenUsageReports(filterVisibleUsageReports([withExtra]), [extraKey]);
    const hiddenReport = must(hidden[0]).report;
    expect(
      resolveUsageMetaRows(
        "claude:1",
        hiddenReport.status === "available" ? hiddenReport : null,
      ).map((r) => r.id),
    ).toEqual(["detail:tier"]);
  });

  it("pins API keys strictly to Default local reports, never alternate accounts or remote hosts", () => {
    const personal: UsageReportEntry = {
      ...CLAUDE,
      id: "claude:1.org-personal",
      providerId: "claude",
      account: { label: "sam@personal.test" },
    };
    const work: UsageReportEntry = {
      ...CLAUDE,
      id: "claude:2.org-work",
      providerId: "claude-work",
      account: { label: "sam@work.test" },
    };
    const remote: UsageReportEntry = {
      ...CLAUDE,
      id: "claude:1.org-personal@srv_gpu",
      providerId: "claude",
      hostId: "srv_gpu",
      hostLabel: "GPU",
      account: { label: "sam@personal.test" },
    };
    const accounts = [
      { id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: true },
    ];
    const parentHarnessByAccountId = new Map([["claude-work", "claude"]]);
    const opts = { accounts, parentHarnessByAccountId };

    expect(
      findDefaultClaudeUsageReport([personal, work, remote], accounts, parentHarnessByAccountId)
        ?.id,
    ).toBe(personal.id);
    expect(
      findDefaultClaudeUsageReport([work, remote], accounts, parentHarnessByAccountId),
    ).toBeNull();
    const pins = defaultUsagePins([personal, work, remote], { hasClaudeKey: true, ...opts });
    expect(pins).toContain(usageApiKeyKey(personal.id));
    expect(pins).not.toContain(usageApiKeyKey(work.id));
    expect(pins).not.toContain(usageApiKeyKey(remote.id));

    expect(
      selectSidebarApiKeyEntries(
        [personal, work],
        new Set([usageApiKeyKey(personal.id)]),
        new Set([usageApiKeyKey(personal.id)]),
        { antigravity: false, claude: true, ...opts },
      ),
    ).toEqual([]);
    expect(
      selectSidebarApiKeyEntries([], new Set(), new Set(["antigravity:remote-agy@srv_gpu"]), {
        antigravity: true,
        claude: false,
      }).map((entry) => entry.reportId),
    ).toEqual(["antigravity"]);

    const uniqueRemote = selectSidebarUsageSources([remote]);
    expect(must(uniqueRemote[0]).hostBadge).toBeUndefined();

    const colliding = selectSidebarUsageSources([personal, remote]);
    expect(colliding.map((s) => [s.id, s.hostBadge ?? null])).toEqual([
      [personal.id, null],
      [remote.id, "GPU"],
    ]);

    const untagged: UsageReportEntry = { ...work, providerId: undefined };
    expect(
      findDefaultClaudeUsageReport(
        [untagged],
        [{ ...must(accounts[0]), enabled: false }],
        parentHarnessByAccountId,
      ),
    ).toBeNull();
    expect(findDefaultClaudeUsageReport([untagged], [], new Map())?.id).toBe(work.id);
    expect(findDefaultClaudeUsageReport([work], [], new Map())).toBeNull();

    expect(
      selectSidebarApiKeyEntries([work], new Set(), new Set([work.id]), {
        antigravity: false,
        claude: true,
        ...opts,
      }),
    ).toEqual([]);
    expect(
      selectSidebarApiKeyEntries(
        [{ ...work, sourceId: "claude-work", id: "claude-work:1" }],
        new Set(),
        new Set(),
        { antigravity: false, claude: true, ...opts },
      ),
    ).toEqual([]);
    expect(
      selectSidebarApiKeyEntries([remote], new Set(), new Set(), {
        antigravity: false,
        claude: true,
        ...opts,
      }),
    ).toEqual([
      { harness: "claude", reportId: "claude", brand: "claude-code", label: "Claude Code" },
    ]);
    expect(
      selectSidebarApiKeyEntries([], new Set(), new Set(), {
        antigravity: false,
        claude: true,
        ...opts,
      }),
    ).toEqual([
      { harness: "claude", reportId: "claude", brand: "claude-code", label: "Claude Code" },
    ]);
    expect(
      selectSidebarApiKeyEntries([], new Set(), new Set(["claude:1.org-personal/api-key"]), {
        antigravity: false,
        claude: true,
        ...opts,
      }),
    ).toEqual([]);
    expect(
      selectSidebarApiKeyEntries([], new Set(), new Set(["claude:1.org-personal"]), {
        antigravity: false,
        claude: true,
        ...opts,
      }),
    ).toEqual([]);
    expect(
      selectSidebarApiKeyEntries([], new Set(), new Set(["claude"]), {
        antigravity: false,
        claude: true,
        ...opts,
      }),
    ).toEqual([]);
    expect(
      selectSidebarApiKeyEntries([], new Set(), new Set(), {
        antigravity: false,
        claude: true,
        unpinned: new Set(["claude:1.org-personal/api-key"]),
        ...opts,
      }),
    ).toEqual([]);

    const agyKey = usageApiKeyKey(AGY.id);
    expect(
      resolveEffectiveUsagePins(REPORTS, ["claude:1/window/weekly"], undefined, {
        hasAntigravityKey: true,
      }),
    ).toEqual(["claude:1/window/weekly", agyKey]);
    expect(
      resolveEffectiveUsagePins(REPORTS, ["claude:1/window/weekly"], [agyKey], {
        hasAntigravityKey: true,
      }),
    ).toEqual(["claude:1/window/weekly"]);
    expect(setUsageUnpinned(undefined, agyKey, false)).toEqual([agyKey]);
    expect(setUsageUnpinned([agyKey], agyKey, true)).toBeUndefined();
  });
});

describe("usage pace", () => {
  it("warns when the reported run-out comes before the reset, and clamps ticks", () => {
    expect(resolveWindowPace(win({}), NOW)).toEqual({
      tone: "default",
      runOutLabel: null,
      timeLeftPct: 60,
    });
    expect(resolveWindowPace(win({ runsOutAt: at(42 * 60) }), NOW)).toMatchObject({
      tone: "warning",
      runOutLabel: "Runs out in 42m",
    });
    expect(
      resolveWindowPace(win({ usedPct: 90, remainingPct: 10, runsOutAt: at(4 * HOUR) }), NOW),
    ).toMatchObject({ tone: "default", runOutLabel: null });
    expect(
      resolveWindowPace(win({ usedPct: 60, remainingPct: 40, runsOutAt: null }), NOW),
    ).toMatchObject({ tone: "default", runOutLabel: null });
    expect(resolveWindowPace(win({ usedPct: 100, remainingPct: 0 }), NOW)).toEqual({
      tone: "danger",
      runOutLabel: "Limit reached",
      timeLeftPct: 60,
    });
    expect(resolveWindowPace(win({ resetsAt: at(-60), runsOutAt: at(60) }), NOW)).toEqual({
      tone: "default",
      runOutLabel: null,
      timeLeftPct: null,
    });
    expect(resolveWindowPace(win({ resetsAt: at(6 * HOUR) }), NOW).timeLeftPct).toBe(100);
  });
});

describe("usage multi-account and multi-host identity", () => {
  const PERSONAL_ORG = "6f1d2c3b-4a59-4e8f-9a7b-1c2d3e4f5a6b";
  const WORK_ORG = "9e8d7c6b-5a49-4f3e-8d2c-1b0a9f8e7d6c";
  const PERSONAL_ID = `claude:0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d.${PERSONAL_ORG}`;
  const WORK_ID = `claude:5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a.${WORK_ORG}`;
  const make = (id: string, email: string, pct: number, providerId?: string): UsageReportEntry => ({
    id,
    sourceId: "claude",
    ...(providerId ? { providerId } : {}),
    sourceLabel: "Claude",
    account: { label: email },
    fetchedAt: "2026-12-14T03:59:00Z",
    report: { status: "available", windows: [win({ remainingPct: pct, usedPct: 100 - pct })] },
  });
  const personal = make(PERSONAL_ID, "sam@personal.test", 64, "claude");
  const work = make(WORK_ID, "sam@work.test", 92, "claude-work");
  const accounts = [{ id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: true }];
  const parentHarnessByAccountId = new Map([["claude-work", "claude"]]);

  it("labels and matches reports by the account the host tagged, never by guessing", () => {
    const remote: UsageReportEntry = {
      ...make("claude:lab@srv_gpu", "ml@lab.test", 80, "claude-work"),
      hostId: "srv_gpu",
    };
    const stranger = make("claude:unclaimed", "pi@elsewhere.test", 32);
    const reports = [personal, work, remote, stranger];
    const counts = countUsageReportsBySource(reports, parentHarnessByAccountId);
    const badge = (entry: UsageReportEntry) => {
      const { accountBadge, accountTooltip } = resolveUsageSectionIdentity(
        entry,
        counts,
        accounts,
        parentHarnessByAccountId,
      );
      return [accountBadge, accountTooltip];
    };
    expect(badge(personal)).toEqual(["Default", "sam@personal.test"]);
    expect(badge(work)).toEqual(["Work", "sam@work.test"]);
    expect(badge(remote)).toEqual(["ml@lab.test", null]);
    expect(badge(stranger)).toEqual(["pi@elsewhere.test", null]);

    const workAccount = { id: "claude-work", parentHarnessId: "claude" };
    const defaultAccount = { id: "claude", parentHarnessId: "claude" };
    expect(
      matchAccountUsageReport(reports, workAccount, accounts, parentHarnessByAccountId)?.id,
    ).toBe(WORK_ID);
    expect(
      matchAccountUsageReport(reports, defaultAccount, accounts, parentHarnessByAccountId)?.id,
    ).toBe(PERSONAL_ID);
    expect(
      matchAccountUsageReport([remote, stranger], workAccount, accounts, parentHarnessByAccountId),
    ).toBeNull();
    expect(
      matchAccountUsageReport([work, stranger], defaultAccount, accounts, parentHarnessByAccountId),
    ).toBeNull();
  });

  it("deduplicates shared remote accounts while keeping distinct users in the same org", () => {
    const remoteShared = make("claude:different-local-id", "sam@personal.test", 64);
    const remoteDistinct = make("claude:remote-lab.org99999", "ml@lab.test", 80);
    const merged = mergeMultiHostUsageReports(
      [personal],
      [{ hostId: "srv_gpu", hostLabel: "GPU Box", reports: [remoteShared, remoteDistinct] }],
      { parentHarnessByAccountId },
    );
    expect(merged.map((r) => [r.id, r.hostLabel ?? null])).toEqual([
      [PERSONAL_ID, null],
      ["claude:remote-lab.org99999@srv_gpu", "GPU Box"],
    ]);

    const sharedOrg = "org_shared_12345678";
    const alice = make(`claude:acct_alice_0001.${sharedOrg}`, "alice@team.test", 50);
    const bob = make(`claude:acct_bob_0002.${sharedOrg}`, "bob@team.test", 70);
    const orgMerged = mergeMultiHostUsageReports(
      [alice],
      [{ hostId: "srv_gpu", hostLabel: "GPU Box", reports: [bob] }],
      { parentHarnessByAccountId },
    );
    expect(orgMerged).toHaveLength(2);
  });

  it("prefers a healthier peer reading for a shared account while preserving primary card identity", () => {
    const primaryRejected: UsageReportEntry = {
      id: "codex:acct-shared",
      sourceId: "codex",
      providerId: "codex",
      sourceLabel: "Codex",
      account: {},
      fetchedAt: "2026-12-14T04:05:00.000Z",
      report: {
        status: "unavailable",
        problem: { kind: "rejected", status: 401, refreshedBy: "codex" },
      },
      loginErrors: [
        {
          harness: "Codex",
          report: {
            status: "unavailable",
            problem: { kind: "rejected", status: 401, refreshedBy: "codex" },
          },
        },
      ],
      lastSuccessful: {
        fetchedAt: "2026-12-14T04:00:00.000Z",
        report: {
          status: "available",
          windows: [{ id: "weekly", label: "Weekly", remainingPct: 0, usedPct: 100 }],
        },
      },
    };
    const peerAvailable: UsageReportEntry = {
      id: "codex:acct-shared",
      sourceId: "codex",
      providerId: "codex",
      sourceLabel: "Codex",
      account: { label: "sam@personal.test" },
      fetchedAt: "2026-12-14T04:05:01.000Z",
      successfulAt: "2026-12-14T04:05:01.000Z",
      report: {
        status: "available",
        planLabel: "pro",
        windows: [{ id: "weekly", label: "Weekly", remainingPct: 100, usedPct: 0 }],
      },
    };
    const merged = mergeMultiHostUsageReports(
      [primaryRejected],
      [
        { hostId: "srv_mini", hostLabel: "mini", reports: [peerAvailable] },
        {
          hostId: "srv_other",
          hostLabel: "other",
          reports: [{ ...peerAvailable, id: "codex:other-tail" }],
        },
      ],
      { parentHarnessByAccountId },
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: "codex:acct-shared",
      providerId: "codex",
      account: { label: "sam@personal.test" },
      fetchedAt: "2026-12-14T04:05:01.000Z",
      successfulAt: "2026-12-14T04:05:01.000Z",
      report: {
        status: "available",
        planLabel: "pro",
        windows: [{ id: "weekly", remainingPct: 100, usedPct: 0 }],
      },
    });
    expect(merged[0]?.hostId).toBeUndefined();
    expect(merged[0]?.hostLabel).toBeUndefined();
    expect(merged[0]?.loginErrors).toBeUndefined();
    expect(merged[0]?.lastSuccessful).toBeUndefined();

    const expiredPrimaryClaude: UsageReportEntry = {
      id: PERSONAL_ID,
      sourceId: "claude",
      providerId: "claude",
      sourceLabel: "Claude",
      account: {},
      fetchedAt: "2026-12-14T04:05:00.000Z",
      report: {
        status: "unavailable",
        problem: {
          kind: "expired",
          expiresAt: "2026-12-14T03:00:00.000Z",
          refreshedBy: "claude",
        },
      },
    };
    const healthyPeerClaude: UsageReportEntry = {
      ...personal,
      fetchedAt: "2026-12-14T04:05:01.000Z",
      successfulAt: "2026-12-14T04:05:01.000Z",
    };
    const mergedClaude = mergeMultiHostUsageReports(
      [expiredPrimaryClaude],
      [{ hostId: "srv_mini", hostLabel: "mini", reports: [healthyPeerClaude] }],
      { parentHarnessByAccountId },
    );
    expect(mergedClaude).toHaveLength(1);
    expect(mergedClaude[0]).toMatchObject({
      id: PERSONAL_ID,
      providerId: "claude",
      account: { label: "sam@personal.test" },
      report: { status: "available" },
    });
    expect(mergedClaude[0]?.hostId).toBeUndefined();
    expect(mergedClaude[0]?.hostLabel).toBeUndefined();

    const primaryDeferred: UsageReportEntry = {
      ...peerAvailable,
      refreshDeferred: { reason: "rate limited", retryAt: "2026-12-14T04:10:00.000Z" },
    };
    const fromDeferred = mergeMultiHostUsageReports(
      [primaryDeferred],
      [{ hostId: "srv_mini", hostLabel: "mini", reports: [peerAvailable] }],
      { parentHarnessByAccountId },
    );
    expect(fromDeferred[0]?.refreshDeferred).toBeUndefined();

    const primaryDisabled: UsageReportEntry = {
      ...primaryRejected,
      defaultEnabled: false,
    };
    const fromDisabled = mergeMultiHostUsageReports(
      [primaryDisabled],
      [{ hostId: "srv_mini", hostLabel: "mini", reports: [peerAvailable] }],
      { parentHarnessByAccountId },
    );
    expect(fromDisabled[0]?.defaultEnabled).toBeUndefined();
    expect(fromDisabled[0]?.report.status).toBe("available");

    const peerOnly = mergeMultiHostUsageReports(
      [],
      [
        { hostId: "srv_bad", hostLabel: "Bad", reports: [primaryRejected] },
        { hostId: "srv_good", hostLabel: "Good", reports: [peerAvailable] },
      ],
      { parentHarnessByAccountId },
    );
    expect(
      peerOnly.map((r) => [r.id, r.rawReportId, r.hostId, r.hostLabel, r.report.status]),
    ).toEqual([
      ["codex:acct-shared@srv_bad", "codex:acct-shared", "srv_good", "Good", "available"],
    ]);
    expect(
      selectSidebarUsageSources(peerOnly, {
        pins: [usageWindowPinKey("codex:acct-shared@srv_bad", "weekly")],
        parentHarnessByAccountId,
      }).map((source) => [source.id, source.values.map((value) => value.valueText)]),
    ).toEqual([["codex:acct-shared@srv_bad", ["100%"]]]);

    const personalRejected: UsageReportEntry = {
      ...primaryRejected,
      id: "codex:acct-personal",
      account: { label: "sam@personal.test" },
    };
    const teamAvailable: UsageReportEntry = {
      ...peerAvailable,
      id: "codex:acct-team",
      account: { label: "sam@personal.test" },
    };
    const crossWorkspace = mergeMultiHostUsageReports(
      [personalRejected],
      [{ hostId: "srv_mini", hostLabel: "mini", reports: [teamAvailable] }],
      { parentHarnessByAccountId },
    );
    expect(crossWorkspace).toHaveLength(1);
    expect(crossWorkspace[0]?.id).toBe("codex:acct-personal");
    expect(crossWorkspace[0]?.report.status).toBe("unavailable");

    const copilotPrimaryRejected: UsageReportEntry = {
      id: "copilot:default",
      sourceId: "copilot",
      providerId: "copilot",
      sourceLabel: "Copilot",
      account: { label: "octocat" },
      fetchedAt: "2026-12-14T04:05:00.000Z",
      report: {
        status: "unavailable",
        problem: { kind: "rejected", status: 401, refreshedBy: "copilot" },
      },
    };
    const copilotOtherUserAvailable: UsageReportEntry = {
      id: "copilot:default",
      sourceId: "copilot",
      providerId: "copilot",
      sourceLabel: "Copilot",
      account: { label: "hubot" },
      fetchedAt: "2026-12-14T04:05:01.000Z",
      report: {
        status: "available",
        windows: [{ id: "monthly", label: "Monthly", remainingPct: 90, usedPct: 10 }],
      },
    };
    const crossCopilot = mergeMultiHostUsageReports(
      [copilotPrimaryRejected],
      [{ hostId: "srv_mini", hostLabel: "mini", reports: [copilotOtherUserAvailable] }],
      { parentHarnessByAccountId },
    );
    expect(crossCopilot[0]?.report.status).toBe("unavailable");

    const peerDisabledError: UsageReportEntry = {
      id: "codex:acct-shared",
      sourceId: "codex",
      providerId: "codex",
      sourceLabel: "Codex",
      account: { label: "sam@personal.test" },
      fetchedAt: "2026-12-14T04:05:01.000Z",
      defaultEnabled: false,
      report: { status: "error", error: "Temporary outage" },
      lastSuccessful: {
        fetchedAt: "2026-12-14T04:00:00.000Z",
        report: {
          status: "available",
          windows: [{ id: "weekly", label: "Weekly", remainingPct: 80, usedPct: 20 }],
        },
      },
    };
    const peerEnabledError: UsageReportEntry = {
      ...peerDisabledError,
      defaultEnabled: undefined,
    };
    const withPeerDisabledError = mergeMultiHostUsageReports(
      [primaryRejected],
      [{ hostId: "srv_mini", hostLabel: "mini", reports: [peerDisabledError] }],
      { parentHarnessByAccountId },
    );
    expect(filterVisibleUsageReports(withPeerDisabledError)).toHaveLength(1);
    expect(withPeerDisabledError[0]?.report.status).toBe("unavailable");

    const withPeerEnabledError = mergeMultiHostUsageReports(
      [primaryRejected],
      [{ hostId: "srv_mini", hostLabel: "mini", reports: [peerEnabledError] }],
      { parentHarnessByAccountId },
    );
    expect(withPeerEnabledError[0]?.report.status).toBe("unavailable");

    const pathHash = "a".repeat(64);
    const openCodePrimaryRejected: UsageReportEntry = {
      id: `opencode-go:${pathHash}`,
      sourceId: "opencode-go",
      providerId: "opencode",
      sourceLabel: "OpenCode Go",
      account: {},
      fetchedAt: "2026-12-14T04:05:00.000Z",
      report: {
        status: "unavailable",
        problem: { kind: "rejected", status: 401, refreshedBy: "opencode" },
      },
    };
    const openCodePeerAvailable: UsageReportEntry = {
      id: `opencode-go:${pathHash}`,
      sourceId: "opencode-go",
      providerId: "opencode",
      sourceLabel: "OpenCode Go",
      account: {},
      fetchedAt: "2026-12-14T04:05:01.000Z",
      report: {
        status: "available",
        windows: [{ id: "weekly", label: "Weekly", remainingPct: 80, usedPct: 20 }],
      },
    };
    const unlabeledPathHash = mergeMultiHostUsageReports(
      [openCodePrimaryRejected],
      [{ hostId: "srv_mini", hostLabel: "mini", reports: [openCodePeerAvailable] }],
      { parentHarnessByAccountId },
    );
    expect(unlabeledPathHash[0]?.report.status).toBe("unavailable");

    const musePrimaryRejected: UsageReportEntry = {
      id: `muse:${pathHash}`,
      sourceId: "muse",
      providerId: "muse",
      sourceLabel: "Muse Code",
      account: { label: "Muse Code" },
      fetchedAt: "2026-12-14T04:05:00.000Z",
      report: {
        status: "unavailable",
        problem: { kind: "rejected", status: 401, refreshedBy: "muse" },
      },
    };
    const musePeerAvailable: UsageReportEntry = {
      ...musePrimaryRejected,
      fetchedAt: "2026-12-14T04:05:01.000Z",
      report: {
        status: "available",
        windows: [{ id: "weekly", label: "Weekly", remainingPct: 75, usedPct: 25 }],
      },
    };
    expect(
      mergeMultiHostUsageReports(
        [musePrimaryRejected],
        [{ hostId: "srv_mini", hostLabel: "mini", reports: [musePeerAvailable] }],
        { parentHarnessByAccountId },
      )[0]?.report.status,
    ).toBe("unavailable");

    const openRouterPrimaryRejected: UsageReportEntry = {
      id: "openrouter:key",
      sourceId: "openrouter",
      sourceLabel: "OpenRouter",
      account: { label: "API key spend" },
      fetchedAt: "2026-12-14T04:05:00.000Z",
      report: {
        status: "unavailable",
        problem: { kind: "rejected", status: 401 },
      },
    };
    const openRouterPeerAvailable: UsageReportEntry = {
      ...openRouterPrimaryRejected,
      fetchedAt: "2026-12-14T04:05:01.000Z",
      report: {
        status: "available",
        windows: [],
        balances: [{ id: "spend", label: "Spend", remaining: 10, unit: "usd" }],
      },
    };
    expect(
      mergeMultiHostUsageReports(
        [openRouterPrimaryRejected],
        [{ hostId: "srv_mini", hostLabel: "mini", reports: [openRouterPeerAvailable] }],
        { parentHarnessByAccountId },
      )[0]?.report.status,
    ).toBe("unavailable");

    const cursorStorePrimaryRejected: UsageReportEntry = {
      id: "cursor:store-abc123",
      sourceId: "cursor",
      sourceLabel: "Cursor",
      account: {},
      fetchedAt: "2026-12-14T04:05:00.000Z",
      report: {
        status: "unavailable",
        problem: { kind: "rejected", status: 401, refreshedBy: "cursor" },
      },
    };
    const cursorStorePeerAvailable: UsageReportEntry = {
      ...cursorStorePrimaryRejected,
      fetchedAt: "2026-12-14T04:05:01.000Z",
      report: {
        status: "available",
        windows: [{ id: "plan", label: "Plan usage", remainingPct: 60, usedPct: 40 }],
      },
    };
    expect(
      mergeMultiHostUsageReports(
        [cursorStorePrimaryRejected],
        [{ hostId: "srv_mini", hostLabel: "mini", reports: [cursorStorePeerAvailable] }],
        { parentHarnessByAccountId },
      )[0]?.report.status,
    ).toBe("unavailable");

    const cursorAccountPrimaryRejected: UsageReportEntry = {
      ...cursorStorePrimaryRejected,
      id: "cursor:account-abc123",
    };
    const cursorAccountPeerAvailable: UsageReportEntry = {
      ...cursorStorePeerAvailable,
      id: "cursor:account-abc123",
    };
    expect(
      mergeMultiHostUsageReports(
        [cursorAccountPrimaryRejected],
        [{ hostId: "srv_mini", hostLabel: "mini", reports: [cursorAccountPeerAvailable] }],
        { parentHarnessByAccountId },
      )[0]?.report.status,
    ).toBe("available");

    const primaryNewerError: UsageReportEntry = {
      id: "codex:acct-shared",
      sourceId: "codex",
      providerId: "codex",
      sourceLabel: "Codex",
      account: { label: "sam@personal.test" },
      fetchedAt: "2026-12-14T04:05:00.000Z",
      report: { status: "error", error: "Temporary 500" },
      lastSuccessful: {
        fetchedAt: "2026-12-14T04:04:00.000Z",
        report: {
          status: "available",
          windows: [{ id: "weekly", label: "Weekly", remainingPct: 0, usedPct: 100 }],
        },
      },
    };
    const stalePeerAvailable: UsageReportEntry = {
      ...peerAvailable,
      fetchedAt: "2026-12-14T01:00:00.000Z",
      successfulAt: "2026-12-14T01:00:00.000Z",
      report: {
        status: "available",
        planLabel: "pro",
        windows: [{ id: "weekly", label: "Weekly", remainingPct: 90, usedPct: 10 }],
      },
    };
    const keptNewerLocal = mergeMultiHostUsageReports(
      [primaryNewerError],
      [{ hostId: "srv_mini", hostLabel: "mini", reports: [stalePeerAvailable] }],
      { parentHarnessByAccountId },
    );
    expect(keptNewerLocal[0]?.report.status).toBe("error");
    expect(keptNewerLocal[0]?.lastSuccessful?.fetchedAt).toBe("2026-12-14T04:04:00.000Z");

    const replacedWithFresherPeer = mergeMultiHostUsageReports(
      [primaryNewerError],
      [{ hostId: "srv_mini", hostLabel: "mini", reports: [peerAvailable] }],
      { parentHarnessByAccountId },
    );
    expect(replacedWithFresherPeer[0]?.report.status).toBe("available");
    expect(replacedWithFresherPeer[0]?.successfulAt).toBe("2026-12-14T04:05:01.000Z");

    const newerExhaustedPeer: UsageReportEntry = {
      ...peerAvailable,
      fetchedAt: "2026-12-14T04:04:00.000Z",
      successfulAt: "2026-12-14T04:04:00.000Z",
      report: {
        status: "available",
        planLabel: "pro",
        windows: [{ id: "weekly", label: "Weekly", remainingPct: 0, usedPct: 100 }],
      },
    };
    const peerStaleFirst = mergeMultiHostUsageReports(
      [primaryRejected],
      [
        { hostId: "srv_a", hostLabel: "Peer A", reports: [stalePeerAvailable] },
        { hostId: "srv_b", hostLabel: "Peer B", reports: [newerExhaustedPeer] },
      ],
      { parentHarnessByAccountId },
    );
    const peerFreshFirst = mergeMultiHostUsageReports(
      [primaryRejected],
      [
        { hostId: "srv_b", hostLabel: "Peer B", reports: [newerExhaustedPeer] },
        { hostId: "srv_a", hostLabel: "Peer A", reports: [stalePeerAvailable] },
      ],
      { parentHarnessByAccountId },
    );
    expect(peerStaleFirst[0]?.successfulAt).toBe("2026-12-14T04:04:00.000Z");
    expect(peerFreshFirst[0]?.successfulAt).toBe("2026-12-14T04:04:00.000Z");
    expect(
      peerStaleFirst[0]?.report.status === "available"
        ? peerStaleFirst[0].report.windows[0]?.remainingPct
        : null,
    ).toBe(0);
    expect(
      peerFreshFirst[0]?.report.status === "available"
        ? peerFreshFirst[0].report.windows[0]?.remainingPct
        : null,
    ).toBe(0);

    const olderHealthyPeer: UsageReportEntry = {
      ...peerAvailable,
      fetchedAt: "2026-12-14T04:00:00.000Z",
      successfulAt: "2026-12-14T04:00:00.000Z",
      report: {
        status: "available",
        planLabel: "pro",
        windows: [{ id: "weekly", label: "Weekly", remainingPct: 90, usedPct: 10 }],
      },
    };
    const newerDeferredPeer: UsageReportEntry = {
      ...peerAvailable,
      fetchedAt: "2026-12-14T04:41:00.000Z",
      successfulAt: "2026-12-14T04:40:00.000Z",
      refreshDeferred: { reason: "rate limited", retryAt: "2026-12-14T04:45:00.000Z" },
      report: {
        status: "available",
        planLabel: "pro",
        windows: [{ id: "weekly", label: "Weekly", remainingPct: 0, usedPct: 100 }],
      },
    };
    const deferredOrderAB = mergeMultiHostUsageReports(
      [primaryRejected],
      [
        { hostId: "srv_a", hostLabel: "Peer A", reports: [olderHealthyPeer] },
        { hostId: "srv_b", hostLabel: "Peer B", reports: [newerDeferredPeer] },
      ],
      { parentHarnessByAccountId },
    );
    const deferredOrderBA = mergeMultiHostUsageReports(
      [primaryRejected],
      [
        { hostId: "srv_b", hostLabel: "Peer B", reports: [newerDeferredPeer] },
        { hostId: "srv_a", hostLabel: "Peer A", reports: [olderHealthyPeer] },
      ],
      { parentHarnessByAccountId },
    );
    expect(deferredOrderAB[0]?.successfulAt).toBe("2026-12-14T04:40:00.000Z");
    expect(deferredOrderBA[0]?.successfulAt).toBe("2026-12-14T04:40:00.000Z");
    expect(
      deferredOrderAB[0]?.report.status === "available"
        ? deferredOrderAB[0].report.windows[0]?.remainingPct
        : null,
    ).toBe(0);
    expect(
      deferredOrderBA[0]?.report.status === "available"
        ? deferredOrderBA[0].report.windows[0]?.remainingPct
        : null,
    ).toBe(0);

    const peerOnlyNewerError: UsageReportEntry = {
      ...primaryNewerError,
      fetchedAt: "2026-12-14T04:41:00.000Z",
      lastSuccessful: {
        fetchedAt: "2026-12-14T04:40:00.000Z",
        report: {
          status: "available",
          windows: [{ id: "weekly", label: "Weekly", remainingPct: 0, usedPct: 100 }],
        },
      },
    };
    const peerOnlyAB = mergeMultiHostUsageReports(
      [],
      [
        { hostId: "srv_a", hostLabel: "Peer A", reports: [olderHealthyPeer] },
        { hostId: "srv_b", hostLabel: "Peer B", reports: [peerOnlyNewerError] },
      ],
      { parentHarnessByAccountId },
    );
    const peerOnlyBA = mergeMultiHostUsageReports(
      [],
      [
        { hostId: "srv_b", hostLabel: "Peer B", reports: [peerOnlyNewerError] },
        { hostId: "srv_a", hostLabel: "Peer A", reports: [olderHealthyPeer] },
      ],
      { parentHarnessByAccountId },
    );
    expect(peerOnlyAB[0]?.hostId).toBe("srv_b");
    expect(peerOnlyBA[0]?.hostId).toBe("srv_b");

    const deferredPrimaryBase: UsageReportEntry = {
      ...peerAvailable,
      fetchedAt: "2026-12-14T04:01:00.000Z",
      successfulAt: "2026-12-14T04:00:00.000Z",
      refreshDeferred: { reason: "rate limited", retryAt: "2026-12-14T04:05:00.000Z" },
      report: {
        status: "available",
        planLabel: "pro",
        windows: [{ id: "weekly", label: "Weekly", remainingPct: 20, usedPct: 80 }],
      },
    };
    const peerHealthyMid: UsageReportEntry = {
      ...peerAvailable,
      fetchedAt: "2026-12-14T04:05:00.000Z",
      successfulAt: "2026-12-14T04:05:00.000Z",
      report: {
        status: "available",
        planLabel: "pro",
        windows: [{ id: "weekly", label: "Weekly", remainingPct: 10, usedPct: 90 }],
      },
    };
    const deferredPrimaryAB = mergeMultiHostUsageReports(
      [deferredPrimaryBase],
      [
        { hostId: "srv_a", hostLabel: "Peer A", reports: [peerHealthyMid] },
        { hostId: "srv_b", hostLabel: "Peer B", reports: [newerDeferredPeer] },
      ],
      { parentHarnessByAccountId },
    );
    const deferredPrimaryBA = mergeMultiHostUsageReports(
      [deferredPrimaryBase],
      [
        { hostId: "srv_b", hostLabel: "Peer B", reports: [newerDeferredPeer] },
        { hostId: "srv_a", hostLabel: "Peer A", reports: [peerHealthyMid] },
      ],
      { parentHarnessByAccountId },
    );
    expect(deferredPrimaryAB[0]?.successfulAt).toBe("2026-12-14T04:05:00.000Z");
    expect(deferredPrimaryBA[0]?.successfulAt).toBe("2026-12-14T04:05:00.000Z");
    expect(deferredPrimaryAB[0]?.refreshDeferred).toBeUndefined();
    expect(deferredPrimaryBA[0]?.refreshDeferred).toBeUndefined();
  });

  it("partitions unresolved reports, keeps remote unresolved distinct, excludes them from sidebar pill, and replaces on retry", () => {
    const unresolvedClaude: UsageReportEntry = {
      id: "claude:__unresolved__",
      sourceId: "claude",
      providerId: "claude",
      sourceLabel: "Claude",
      account: {},
      fetchedAt: "2026-12-14T04:00:00.000Z",
      defaultEnabled: false,
      report: {
        status: "unavailable",
        problem: { kind: "no_quota", detail: "Needs Keychain access." },
      },
      unresolved: {
        tier: "attention",
        reason: "keychain_error",
        title: "Couldn't read Keychain login",
        shortReason: "Couldn't read Keychain",
        detail: "Needs a Claude subscription login with Keychain access.",
      },
    };
    const nonGoOpenCode: UsageReportEntry = {
      id: "opencode-go:__unresolved__",
      sourceId: "opencode-go",
      providerId: "opencode",
      sourceLabel: "OpenCode Go",
      account: {},
      fetchedAt: "2026-12-14T04:00:00.000Z",
      defaultEnabled: false,
      report: {
        status: "unavailable",
        problem: { kind: "no_quota", detail: "OpenCode reports quota only for Go." },
      },
      unresolved: {
        tier: "not_reporting",
        reason: "no_go_login",
        title: "No OpenCode Go login",
        shortReason: "No OpenCode Go login",
        detail: "OpenCode reports quota only for an OpenCode Go login.",
      },
    };

    expect(filterVisibleUsageReports([personal, unresolvedClaude, nonGoOpenCode])).toEqual([
      personal,
    ]);
    expect(selectSidebarUsageSources([unresolvedClaude, nonGoOpenCode])).toEqual([]);
    expect(resolveUsageHarnessId(nonGoOpenCode)).toBe("opencode");
    expect(
      resolveUsageHarnessId(
        { sourceId: "claude", providerId: "claude-work" },
        parentHarnessByAccountId,
      ),
    ).toBe("claude");

    const split = selectUnresolvedUsageReports([personal, unresolvedClaude, nonGoOpenCode]);
    expect(split.attention.map((r) => r.id)).toEqual(["claude:__unresolved__"]);
    expect(split.notReporting.map((r) => r.id)).toEqual([
      "claude:__unresolved__",
      "opencode-go:__unresolved__",
    ]);

    const hiddenSplit = selectUnresolvedUsageReports(
      [personal, unresolvedClaude, nonGoOpenCode],
      ["claude:__unresolved__"],
    );
    expect(hiddenSplit.attention).toEqual([]);
    expect(hiddenSplit.attentionAll.map((r) => r.id)).toEqual(["claude:__unresolved__"]);
    expect(hiddenSplit.notReporting.map((r) => r.id)).toEqual([
      "claude:__unresolved__",
      "opencode-go:__unresolved__",
    ]);

    const multiHost = mergeMultiHostUsageReports(
      [unresolvedClaude],
      [{ hostId: "srv_gpu", hostLabel: "GPU Box", reports: [unresolvedClaude] }],
      { parentHarnessByAccountId },
    );
    expect(multiHost.map((r) => [r.id, r.hostId ?? null])).toEqual([
      ["claude:__unresolved__", null],
      ["claude:__unresolved__@srv_gpu", "srv_gpu"],
    ]);

    const stalePersonal: UsageReportEntry = {
      ...personal,
      fetchedAt: "2026-12-14T04:00:00.000Z",
      report: {
        status: "available",
        windows: [{ id: "five_hour", label: "5-hour", remainingPct: 90, usedPct: 10 }],
      },
    };
    const newerPersonal: UsageReportEntry = {
      ...personal,
      fetchedAt: "2026-12-14T04:05:00.000Z",
      report: {
        status: "available",
        windows: [{ id: "five_hour", label: "5-hour", remainingPct: 27, usedPct: 73 }],
      },
    };
    const replaced = reconcileTargetedUsageRefresh(
      [
        newerPersonal,
        unresolvedClaude,
        {
          ...unresolvedClaude,
          id: "claude:__unresolved__:claude-work",
          providerId: "claude-work",
        },
        nonGoOpenCode,
      ],
      "claude:__unresolved__",
      [stalePersonal],
      "claude",
    );
    expect(replaced.map((r) => r.id)).toEqual([PERSONAL_ID, "opencode-go:__unresolved__"]);
    expect(must(replaced[0]).fetchedAt).toBe("2026-12-14T04:05:00.000Z");

    const openCodeDisabledNoQuota: UsageReportEntry = {
      ...nonGoOpenCode,
      defaultEnabled: false,
      unresolved: undefined,
    };
    const openCodeRejected: UsageReportEntry = {
      ...nonGoOpenCode,
      fetchedAt: "2026-12-14T04:10:00.000Z",
      defaultEnabled: undefined,
      unresolved: undefined,
      report: { status: "unavailable", problem: { kind: "rejected", status: 401 } },
    };
    const transitioned = reconcileUsageReportList([nonGoOpenCode], [openCodeRejected]);
    expect(must(transitioned[0]).defaultEnabled).toBeUndefined();
    expect(filterVisibleUsageReports(transitioned)).toHaveLength(1);
    const reenabledList = reconcileUsageReportList([openCodeDisabledNoQuota], [openCodeRejected]);
    expect(must(reenabledList[0]).defaultEnabled).toBeUndefined();
    expect(filterVisibleUsageReports(reenabledList)).toHaveLength(1);
    const reenabledStream = mergeUsageReport([openCodeDisabledNoQuota], openCodeRejected);
    expect(must(reenabledStream[0]).defaultEnabled).toBeUndefined();

    const conflictingPrimaryMap = new Map([["work", "claude"]]);
    expect(
      resolveUsageHarnessId(
        {
          sourceId: "codex",
          providerId: "work",
          unresolved: {
            ...unresolvedClaude.unresolved!,
            harnessId: "codex",
          },
        },
        conflictingPrimaryMap,
      ),
    ).toBe("codex");
    expect(
      resolveUsageHarnessId(
        {
          sourceId: "opencode-go",
          providerId: "work",
          unresolved: {
            ...nonGoOpenCode.unresolved!,
            harnessId: "opencode",
          },
        },
        conflictingPrimaryMap,
      ),
    ).toBe("work");

    expect(
      resolveUsageHarnessId(
        {
          sourceId: "claude",
          providerId: "claude-remote-only",
          unresolved: {
            ...unresolvedClaude.unresolved!,
            harnessId: "claude",
          },
        },
        new Map(),
      ),
    ).toBe("claude");

    expect(
      resolveUsageHarnessId(
        {
          sourceId: "opencode-go",
          providerId: "opencode-work",
          unresolved: {
            ...nonGoOpenCode.unresolved!,
            harnessId: "opencode",
          },
        },
        new Map(),
      ),
    ).toBe("opencode-work");

    expect(
      selectSidebarApiKeyEntries(
        [unresolvedClaude],
        new Set(),
        new Set(["claude:__unresolved__"]),
        { antigravity: false, claude: true },
      ).map((entry) => entry.harness),
    ).toEqual(["claude"]);
  });

  it("localizes usage formatters across en, en-XA, DST boundaries, USD compact notation, and plural edges", () => {
    const pseudo = createTranslator({
      locale: "en-XA",
      catalog: { ...pseudoBootCatalog, ...pseudoUsageCatalog },
    });
    const reset = formatUsageReset("2026-12-15T06:30:00Z", Date.parse("2026-12-15T04:00:00Z"), {
      locale: "en-GB",
      timeZone: "America/New_York",
      translator: pseudo,
    });
    expect(reset?.label).toBe(
      pseudo.t("usage.reset.weekdayAtTime", { weekday: "Tue", time: "01:30" }),
    );
    expect(
      formatUsageResetPhrase("2026-12-14T08:00:00Z", NOW, {
        locale: "en-GB",
        timeZone: "UTC",
        translator: pseudo,
      }),
    ).toBe(pseudo.t("usage.reset.phrase.atTime", { time: "08:00" }));

    const dstReset = formatUsageReset("2026-03-08T14:00:00Z", Date.parse("2026-03-08T05:30:00Z"), {
      locale: "en-US",
      timeZone: "America/New_York",
    });
    expect(dstReset?.label).toBe("Resets at 10:00 AM");

    expect(
      formatUsageBalanceShort({ id: "b1", label: "Spend", remaining: 1_500_000, unit: "usd" }),
    ).toBe("$1.5M");
    expect(
      formatUsageBalance({ id: "b2", label: "Credits", remaining: 1_500_000, unit: "credits" }),
    ).toBe("1.5M left");
    expect(
      formatUsageBalance({ id: "b3", label: "Spend", used: 12.4, limit: 50, unit: "usd" }, pseudo),
    ).toBe(pseudo.t("usage.balance.usedOfLimit", { used: "$12.40", limit: "$50.00" }));
    expect(formatUsageProblem({ kind: "expired", expiresAt: "2026-12-14T00:00:00Z" }, pseudo)).toBe(
      pseudo.t("usage.problem.sessionExpired"),
    );
    expect(formatUsageUnresolvedCountLabel(0)).toBe("0 harnesses without usage");
    expect(formatUsageUnresolvedCountLabel(1)).toBe("1 harness without usage");
    expect(formatUsageUnresolvedCountLabel(1_000_000)).toBe("1,000,000 harnesses without usage");
    expect(formatUsageUnresolvedCountLabel(2, pseudo)).toBe(
      pseudo.t("usage.unresolved.count", { count: 2 }),
    );
    expect(formatStaleUpdated("2026-12-14T03:00:00Z", NOW)).toBe("1h ago");
    expect(resolveWindowPace(win({ usedPct: 100, remainingPct: 0 }), NOW, pseudo).runOutLabel).toBe(
      pseudo.t("usage.pace.limitReached"),
    );
  });
});

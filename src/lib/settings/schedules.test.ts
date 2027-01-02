import { describe, expect, it } from "vitest";
import { validateCronExpression as validateProtocolCronExpression } from "@ren/protocol/schedule/cron-expression";
import type { HarnessCatalogEntry } from "../harnesses/models";
import type { Profile } from "../harnesses/profiles";
import { catalog as pseudoBootCatalog } from "virtual:ren-i18n/en-XA";
import { catalog as pseudoSchedulesCatalog } from "virtual:ren-i18n/en-XA/schedules";
import { createTranslator } from "../i18n/messages.ts";
import {
  applyCadencePreset,
  cadencePresets,
  cadenceSource,
  describeCadence,
  describeCadenceInZone,
  describeCronPreview,
  describeRepeats,
  detectCadencePreset,
  foreignTimeZone,
  isValidTimeZone,
  listTimeZones,
  normalizeCronExpression,
  parseCronCadence,
  scheduleTimeZone,
  validateCronExpression,
} from "./scheduleCron";
import {
  buildScheduleCreate,
  buildScheduleUpdate,
  canUseWorktree,
  draftFromSchedule,
  includeScheduleProject,
  isScheduleDraftDirty,
  listScheduleProjects,
  matchScheduleProfile,
  newScheduleDraft,
  pickScheduleHarness,
  pickScheduleModel,
  pickScheduleProfile,
  pickScheduleProject,
  validateScheduleDraft,
  type ScheduleDraft,
} from "./scheduleDraft";
import {
  isThreadSchedule,
  keepEarlierRuns,
  sortSchedules,
  toSchedule,
  type Schedule,
  type StoredSchedule,
  type TimeContext,
} from "./scheduleModel";
import {
  describeEnds,
  describeNextRun,
  formatRunSnippet,
  formatRunTime,
  formatScheduleRunDuration,
  formatScheduleRunSnippet,
  formatScheduleState,
} from "./schedules";
import { must } from "../../test/assert";

const NOW = "2026-12-15T10:00:00.000Z";
const context: TimeContext = { nowMs: Date.parse(NOW), timeZone: "Europe/Madrid", locale: "en-GB" };
type StoredRun = StoredSchedule["runs"][number];
type Cadence = StoredSchedule["cadence"];

const run = (id: string, over: Partial<StoredRun> = {}): StoredRun => ({
  id,
  scheduledFor: NOW,
  startedAt: "2026-12-15T06:00:00.000Z",
  endedAt: "2026-12-15T06:04:12.000Z",
  status: "succeeded",
  agentId: null,
  output: "All good",
  error: null,
  ...over,
});
const newAgent = (config: Record<string, unknown> = {}) =>
  ({
    type: "new-agent",
    config: { provider: "claude", cwd: "/Users/me/code/ren/", ...config },
  }) as StoredSchedule["target"];
const stored = (over: Partial<StoredSchedule> = {}): StoredSchedule => ({
  id: "s1",
  name: "Morning check",
  prompt: "Look for flaky tests",
  cadence: { type: "cron", expression: "0 7 * * *", timezone: "Europe/Madrid" },
  target: newAgent(),
  status: "active",
  createdAt: NOW,
  updatedAt: NOW,
  nextRunAt: "2026-12-16T06:00:00.000Z",
  lastRunAt: null,
  pausedAt: null,
  expiresAt: null,
  maxRuns: null,
  runs: [],
  ...over,
});
const schedule = (over: Partial<StoredSchedule> = {}): Schedule => toSchedule(stored(over))!;
const cron = (expression: string, timezone?: string): Cadence => ({
  type: "cron",
  expression,
  ...(timezone ? { timezone } : {}),
});

const catalog: HarnessCatalogEntry[] = [
  {
    harnessId: "claude",
    label: "Claude Code",
    defaultPermissionId: "default",
    models: [
      {
        id: "opus",
        label: "Opus",
        isDefault: true,
        reasoningOptions: [
          { id: "low", label: "Low" },
          { id: "high", label: "High" },
        ],
        defaultReasoningId: "low",
      },
      { id: "haiku", label: "Haiku", reasoningOptions: [{ id: "low", label: "Low" }] },
    ],
    permissions: [
      { id: "default", label: "Ask" },
      { id: "bypassPermissions", label: "Full access" },
    ],
  },
  {
    harnessId: "codex",
    label: "Codex",
    models: [{ id: "gpt", label: "GPT", reasoningOptions: [] }],
    permissions: [{ id: "full", label: "Full access" }],
  },
];
const neon: Profile = {
  id: "neon",
  name: "Neon",
  harnessId: "claude",
  model: "opus",
  reasoningId: "high",
  permissionId: "bypassPermissions",
};
const draftOf = (over: Partial<ScheduleDraft> = {}): ScheduleDraft => ({
  name: "Flake patrol",
  prompt: "Check overnight CI",
  cwd: "/Users/me/code/ren",
  usesWorktree: false,
  harnessId: "claude",
  model: "opus",
  reasoningId: "high",
  permissionId: "bypassPermissions",
  options: null,
  instructions: "",
  expression: "0 9 * * 1-5",
  timeZone: "America/New_York",
  ...over,
});

describe("schedule mapping, sorting, and run status", () => {
  it("filters non-thread targets, applies host defaults, sorts runs newest-first, and flags latest failure only", () => {
    const heartbeat = { type: "agent", agentId: "a1" } as StoredSchedule["target"];
    expect([
      isThreadSchedule({ target: heartbeat }),
      toSchedule(stored({ target: heartbeat })),
    ]).toEqual([false, null]);
    expect(schedule({ name: "  ", prompt: "Line\n\n  two\n" }).title).toBe("Line two");
    expect(schedule()).toMatchObject({
      path: "~/code/ren/",
      locationName: "ren",
      usesWorktree: false,
      archivesThread: true,
    });

    const failed = run("failed", {
      status: "failed",
      startedAt: "2026-12-14T06:00:00.000Z",
      output: "partial",
      error: "Out of credits",
    });
    const running = run("running", { status: "running", endedAt: null });
    expect(schedule({ runs: [failed] })).toMatchObject({ lastRunFailed: true, isRunning: false });
    expect(schedule({ runs: [failed, run("ok")] }).lastRunFailed).toBe(false);
    expect(schedule({ runs: [failed, running] })).toMatchObject({
      lastRunFailed: false,
      isRunning: true,
    });
    expect(schedule({ runs: [run("a"), run("b")] }).runs.map((r) => r.id)).toEqual(["b", "a"]);
    const mappedFailed = must(schedule({ runs: [failed] }).runs[0]);
    expect(mappedFailed).toMatchObject({
      id: "failed",
      state: "failed",
      durationMs: 86_652_000,
      text: "Out of credits",
    });
    expect(formatScheduleRunDuration(mappedFailed)).toBe("1d");
    expect(formatScheduleRunSnippet(mappedFailed)).toBe("Out of credits");
    const mappedOk = must(schedule({ runs: [run("ok")] }).runs[0]);
    expect(mappedOk.durationMs).toBe(252_000);
    expect(formatScheduleRunDuration(mappedOk)).toBe("4m 12s");
    const emptyFailed = must(
      schedule({ runs: [run("empty-fail", { status: "failed", output: "", error: null })] })
        .runs[0],
    );
    const emptyOk = must(
      schedule({ runs: [run("empty-ok", { output: "", endedAt: null })] }).runs[0],
    );
    expect(formatScheduleRunSnippet(emptyFailed)).toBe("Failed");
    expect(formatScheduleRunSnippet(emptyOk)).toBe("No output");
    expect(formatScheduleRunDuration(emptyOk)).toBe("");
    const fullHistory = schedule({
      hasEarlierRuns: false,
      runs: [
        run("r1", {
          startedAt: "2026-12-14T06:00:00.000Z",
          endedAt: "2026-12-14T06:01:30.000Z",
          output: "",
          status: "failed",
          error: null,
        }),
        run("r2", { startedAt: "2026-12-15T06:00:00.000Z", endedAt: "2026-12-15T06:02:00.000Z" }),
      ],
    });
    const pagedUpdate = schedule({
      hasEarlierRuns: true,
      runs: [
        run("r2", { startedAt: "2026-12-15T06:00:00.000Z", endedAt: "2026-12-15T06:02:00.000Z" }),
        run("r3", { startedAt: "2026-12-16T06:00:00.000Z", endedAt: "2026-12-16T06:00:45.000Z" }),
      ],
    });
    const merged = keepEarlierRuns(pagedUpdate, fullHistory);
    expect(merged.hasEarlierRuns).toBe(false);
    expect(
      merged.runs.map((r) => ({ id: r.id, state: r.state, durationMs: r.durationMs })),
    ).toEqual([
      { id: "r3", state: "succeeded", durationMs: 45_000 },
      { id: "r2", state: "succeeded", durationMs: 120_000 },
      { id: "r1", state: "failed", durationMs: 90_000 },
    ]);
    expect(formatRunSnippet("# Report\n- [log](https://x.dev/a_b) `some_file.ts`")).toBe(
      "Report log some_file.ts",
    );
    expect(formatRunSnippet("word ".repeat(5000)).length).toBeLessThanOrEqual(240);
  });

  it("sorts active soonest-first, then paused, then finished without mutating input", () => {
    const named = (name: string, over: Partial<StoredSchedule> = {}) =>
      schedule({ id: name, name, ...over });
    const input = [
      named("done", { status: "completed", nextRunAt: null }),
      named("paused", { status: "paused", nextRunAt: null }),
      named("later", { nextRunAt: "2026-12-20T06:00:00.000Z" }),
      named("unscheduled", { nextRunAt: null }),
      named("soon", { nextRunAt: "2026-12-15T11:00:00.000Z" }),
    ];
    expect(sortSchedules(input).map((s) => s.id)).toEqual([
      "soon",
      "later",
      "unscheduled",
      "paused",
      "done",
    ]);
    expect(must(input[0]).id).toBe("done");
  });
});

describe("cadence, time zones, and cron validation", () => {
  it("reads cron/interval cadences, handles unknown/foreign zones, and detects aliases", () => {
    expect(describeCadence(cron("0 7 * * *"), "en-GB")).toBe("Daily at 07:00");
    expect(describeCadence(cron("30 8 * * 1-5"), "en-GB")).toBe("Weekdays at 08:30");
    expect(describeCadence(cron("0 9 11,22 * *"), "en-GB")).toBe(
      "Monthly on the 11th and 22nd at 09:00",
    );
    expect(describeCadence(cron("0 9 * * 1,3,5"), "en-GB")).toBe("Mon, Wed, and Fri at 09:00");
    expect(describeCadence(cron("0 9 * * 2"), "en-GB")).toBe("Tuesdays at 09:00");
    expect(describeCadence({ type: "every", everyMs: 60_000 })).toBe("Every minute");
    expect(describeCadence({ type: "every", everyMs: 5 * 60_000 })).toBe("Every 5 min");
    expect(describeCadence({ type: "every", everyMs: 30_000 })).toBe("Every 30 sec");
    expect(describeCadence({ type: "every", everyMs: 1_000 })).toBe("Every second");
    expect(describeCadence({ type: "every", everyMs: 3_600_000 })).toBe("Every hour");
    expect(describeCadence({ type: "every", everyMs: 24 * 3_600_000 })).toBe("Every day");
    expect(describeCadence({ type: "every", everyMs: 48 * 3_600_000 })).toBe("Every 2 days");
    expect(describeCadence(cron("nonsense"), "en-GB")).toBe("nonsense");
    expect(describeCadence(cron("0 9 1 * 1"), "en-GB")).toBe("0 9 1 * 1");
    expect([
      describeCadence({ type: "every", everyMs: 6 * 3_600_000 }),
      cadenceSource({ type: "every", everyMs: 6 * 3_600_000 }),
      scheduleTimeZone({ type: "every", everyMs: 60_000 }),
    ]).toEqual(["Every 6 hours", "6h", null]);
    expect(parseCronCadence("0 7 * * *")).toEqual({
      kind: "parsed",
      day: { kind: "daily" },
      time: { kind: "at_times", times: [{ hour: 7, minute: 0 }] },
    });
    expect(parseCronCadence("0 9 1 * 1")).toEqual({ kind: "unsupported", raw: "0 9 1 * 1" });
    expect(parseCronCadence("nonsense")).toEqual({ kind: "unsupported", raw: "nonsense" });
    expect(describeRepeats({ type: "every", everyMs: 6 * 3_600_000 })).toEqual({
      label: "Every 6 hours",
      source: null,
      isRaw: false,
    });
    expect(describeRepeats(cron("0 7 * * *"), "en-GB")).toEqual({
      label: "Daily at 07:00",
      source: "0 7 * * *",
      isRaw: false,
    });
    expect(describeRepeats(cron("0 9 1 * 1"), "en-GB")).toEqual({
      label: "0 9 1 * 1",
      source: "0 9 1 * 1",
      isRaw: true,
    });
    expect(
      describeCadenceInZone(cron("0 7 * * *", "America/New_York"), {
        timeZone: "Europe/Madrid",
        locale: "en-GB",
      }),
    ).toBe("Daily at 07:00 New York time");
    expect(
      foreignTimeZone(cron("0 7 * * *", "Asia/Calcutta"), { timeZone: "Asia/Kolkata" }),
    ).toBeNull();
    expect(foreignTimeZone(cron("0 7 * * *"), { timeZone: "Etc/UTC" })).toBeNull();
    expect(foreignTimeZone(cron("0 7 * * *"), { timeZone: "Europe/Madrid" })).toBe("UTC");
  });

  it("validates cron expressions including impossible calendar dates, and round-trips presets", () => {
    for (const good of ["0 9 * * 1-5", "*/15 * * * *", "0 0 29 2 *", "0 9 31 2,3 *"]) {
      expect(validateCronExpression(good), good).toBeNull();
    }
    for (const bad of [
      "",
      "0 9 * *",
      "60 9 * * *",
      "0 24 * * *",
      "0 9 0 * *",
      "0 9 * 13 *",
      "0 9 * * 7",
      "*/0 * * * *",
      "0 17-9 * * *",
    ]) {
      expect(validateCronExpression(bad), bad).not.toBeNull();
    }
    for (const impossible of ["0 9 31 2 *", "0 9 30 2 *", "0 9 31 4,6,9,11 *"]) {
      expect(validateCronExpression(impossible), impossible).toContain("never comes");
    }
    for (const preset of ["hourly", "daily", "weekdays"] as const) {
      expect(detectCadencePreset(applyCadencePreset("30 7 * * *", preset))).toBe(preset);
    }
    expect(applyCadencePreset("*/5 * * * *", "weekdays")).toBe("0 9 * * 1-5");
    expect(
      describeCronPreview("0 9 * * 1-5", "America/New_York", {
        timeZone: "Europe/Madrid",
        locale: "en-GB",
      }),
    ).toBe("Weekdays at 09:00 New York time");
    expect(
      describeCronPreview("0 9 31 2 *", "UTC", { timeZone: "Europe/Madrid", locale: "en-GB" }),
    ).toBeNull();
    expect(
      describeCronPreview("0 9 1 * 1", "UTC", { timeZone: "Europe/Madrid", locale: "en-GB" }),
    ).toBeNull();
  });

  it("rejects overflow steps, impossible annual dates, and non-IANA/prototype timezones consistently with protocol validator", () => {
    const previewCtx = { timeZone: "Europe/Madrid", locale: "en-GB" };
    for (const overflow of [
      "*/99999999999999999999 * * * *",
      `*/${"9".repeat(320)} * * * *`,
      "0-59/9007199254740993 * * * *",
      "0 0-23/99999999999999999999 * * *",
    ]) {
      expect(validateCronExpression(overflow), overflow).not.toBeNull();
      expect(validateProtocolCronExpression(overflow), overflow).not.toBeNull();
      expect(parseCronCadence(overflow), overflow).toEqual({ kind: "unsupported", raw: overflow });
    }

    expect(validateCronExpression("0-59/9007199254740992 * * * *")).toBeNull();
    expect(validateProtocolCronExpression("0-59/9007199254740992 * * * *")).toBeNull();

    for (const invalidZone of [
      "",
      "  UTC  ",
      "+05:00",
      "-03:30",
      "__proto__",
      "constructor",
      "Not/Zone",
    ]) {
      expect(isValidTimeZone(invalidZone), invalidZone).toBe(false);
    }
    expect(isValidTimeZone("Etc/GMT+12")).toBe(true);
    expect(normalizeCronExpression("  0\t9  *  *  1-5 \n")).toBe("0 9 * * 1-5");

    for (const impossible of [
      "0 9 30 2 *",
      "0 9 31 2 *",
      "0 9 31 4 *",
      "0 9 31 6 *",
      "0 9 31 9 *",
      "0 9 31 11 *",
    ]) {
      expect(validateCronExpression(impossible), impossible).not.toBeNull();
      expect(parseCronCadence(impossible), impossible).toEqual({
        kind: "unsupported",
        raw: impossible,
      });
      expect(describeCadence({ type: "cron", expression: impossible }, "en-GB"), impossible).toBe(
        impossible,
      );
      expect(describeCronPreview(impossible, "UTC", previewCtx), impossible).toBeNull();
    }

    expect(validateCronExpression("0 9 29 2 *")).toBeNull();
    expect(parseCronCadence("0 9 29 2 *")).toEqual({
      kind: "parsed",
      day: { kind: "annual_date", month: 2, day: 29 },
      time: { kind: "at_times", times: [{ hour: 9, minute: 0 }] },
    });
  });

  it("formats next run, expiresAt cap, past runs, and end conditions in device zone", () => {
    const ending = schedule({
      nextRunAt: "2026-12-16T06:00:00.000Z",
      expiresAt: "2026-12-15T11:00:00.000Z",
    });
    const invalid = schedule({ nextRunAt: "not-a-date" });
    expect(describeNextRun(invalid, context)).toEqual(describeNextRun(ending, context));
    expect(formatScheduleState(invalid, context)).toBe(formatScheduleState(ending, context));
    expect(formatScheduleState(ending, context)).toBe("No more runs");
    expect(describeNextRun(ending, context)).toEqual({ text: "No more runs", side: null });
    expect(formatScheduleState(schedule({ nextRunAt: "2026-12-15T23:30:00.000Z" }), context)).toBe(
      "Tomorrow 00:30",
    );
    expect(formatRunTime("2025-12-10T06:00:00.000Z", context)).toBe("10 Dec 2025 at 07:00");
    expect(formatRunTime("invalid", context)).toBe("");
    expect(describeEnds({ maxRuns: null, expiresAt: null }, context)).toBeNull();
    expect(describeEnds({ maxRuns: 1, expiresAt: null }, context)).toBe("After 1 run");
    expect(describeEnds({ maxRuns: 0, expiresAt: null }, context)).toBe("After 0 runs");
    expect(describeEnds({ maxRuns: 1_000_000, expiresAt: null }, context)).toBe(
      "After 1,000,000 runs",
    );
    expect(describeEnds({ maxRuns: 3, expiresAt: "2026-12-16T06:00:00.000Z" }, context)).toBe(
      "After 3 runs or Tomorrow at 07:00",
    );
  });

  it("keeps Gregorian/Latin day math deterministic across DST boundaries and localizes in en-XA", () => {
    const pseudo = createTranslator({
      locale: "en-XA",
      catalog: { ...pseudoBootCatalog, ...pseudoSchedulesCatalog },
    });
    const springNow = Date.parse("2026-03-08T05:30:00.000Z");
    const springCtx: TimeContext = {
      nowMs: springNow,
      timeZone: "America/New_York",
      locale: "ar-SA-u-ca-islamic-nu-arab",
      translator: pseudo,
    };
    expect(formatRunTime("2026-03-08T13:00:00.000Z", springCtx)).toContain(
      pseudo.t("schedules.dayTime.long.today", { time: "" }).slice(0, 5),
    );
    expect(formatRunTime("2026-03-09T13:00:00.000Z", springCtx)).toContain(
      pseudo.t("schedules.dayTime.long.tomorrow", { time: "" }).slice(0, 5),
    );

    const fallNow = Date.parse("2026-11-01T05:30:00.000Z");
    const fallCtx: TimeContext = {
      nowMs: fallNow,
      timeZone: "America/New_York",
      locale: "en-US",
    };
    expect(formatRunTime("2026-11-02T14:00:00.000Z", fallCtx)).toBe("Tomorrow at 09:00 AM");
    expect(describeCadence(cron("0 7 * * *"), "en-GB", pseudo)).toBe(
      pseudo.t("schedules.cron.atTimes.daily", { times: "07:00" }),
    );
    expect(cadencePresets(pseudo).map((preset) => preset.label)).toEqual([
      pseudo.t("schedules.preset.hourly"),
      pseudo.t("schedules.preset.daily"),
      pseudo.t("schedules.preset.weekdays"),
      pseudo.t("schedules.preset.custom"),
    ]);
    expect(validateCronExpression("", pseudo)).toBe(pseudo.t("schedules.validation.enterWhen"));
  });
});

describe("schedule projects, drafts, and payloads", () => {
  it("dedupes projects, disables worktree for non-git roots, and pins requested zones + UTC first", () => {
    const projects = includeScheduleProject(
      listScheduleProjects([
        {
          projectId: "ren",
          projectDisplayName: "ren",
          projectRootPath: "/Users/me/code/ren/",
          projectKind: "git",
        } as never,
        {
          projectId: "ren",
          projectDisplayName: "dup",
          projectRootPath: "/Users/me/code/ren/",
          projectKind: "git",
        } as never,
        {
          projectId: "notes",
          projectDisplayName: "notes",
          projectRootPath: "/Users/me/code/notes",
          projectKind: "non_git",
        } as never,
      ]),
      "/tmp/scratch",
    );
    expect(canUseWorktree(projects, "/Users/me/code/notes")).toBe(false);
    expect(
      pickScheduleProject(draftOf({ usesWorktree: true }), "/Users/me/code/notes", projects)
        .usesWorktree,
    ).toBe(false);
    expect(
      pickScheduleProject(draftOf({ usesWorktree: true }), "/tmp/scratch", projects).usesWorktree,
    ).toBe(true);
    const zones = listTimeZones(["Europe/Madrid", "America/New_York", ""]);
    expect(zones.slice(0, 3)).toEqual(["Europe/Madrid", "America/New_York", "UTC"]);
  });

  it("handles draft defaults, profile matching, harness/model resets, validation, and dirty tracking", () => {
    expect(
      newScheduleDraft({
        cwd: "/Users/me/code/ren/",
        timeZone: "America/New_York",
        profiles: [neon],
        catalog,
      }),
    ).toEqual(draftOf({ name: "", prompt: "" }));
    expect(
      pickScheduleHarness(draftOf({ options: { fast: true }, instructions: "Be brief" }), "codex"),
    ).toMatchObject({ harnessId: "codex", model: "", options: null, instructions: "" });
    expect(pickScheduleModel(draftOf({ reasoningId: "low" }), "haiku", catalog).reasoningId).toBe(
      "low",
    );
    expect(pickScheduleModel(draftOf(), "haiku", catalog).reasoningId).toBe("");

    const tuned: Profile = {
      ...neon,
      id: "tuned",
      options: { fast: true },
      instructions: "Be brief",
    };
    const applied = pickScheduleProfile(draftOf({ harnessId: "codex" }), tuned, catalog);
    expect(matchScheduleProfile(applied, [tuned])).toBe(tuned);

    const every = toSchedule(stored({ cadence: { type: "every", everyMs: 7 * 60_000 } }))!;
    const everyDraft = draftFromSchedule(every, "UTC");
    expect(validateScheduleDraft({ ...everyDraft, prompt: "Changed" }, everyDraft)).toEqual({});
    expect(validateScheduleDraft(everyDraft)).toHaveProperty("expression");
    expect(
      isScheduleDraftDirty(
        draftOf(),
        draftOf({ name: " Flake patrol ", expression: "0  9 * * 1-5" }),
      ),
    ).toBe(false);
    expect(isScheduleDraftDirty(draftOf(), draftOf({ usesWorktree: true }))).toBe(true);
  });

  it("preserves stored harness settings when editing a schedule and clears reasoning on request", () => {
    const config = {
      provider: "claude-work",
      cwd: "/repo",
      isolation: "worktree",
      model: "opus",
      thinkingOptionId: "high",
      modeId: "plan",
      providerOptions: { fast: true },
      systemPrompt: "Be brief",
    };
    const draft = draftFromSchedule(schedule({ target: newAgent(config) }), "UTC");
    expect(buildScheduleCreate(draft).target).toEqual({ type: "new-agent", config });
    expect(buildScheduleUpdate("s1", draft, { ...draft, reasoningId: "" })).toEqual({
      id: "s1",
      newAgentConfig: { thinkingOptionId: null },
    });
  });

  it("builds minimal create/update payloads without runOnCreate", () => {
    const created = buildScheduleCreate(
      draftOf({
        name: "  ",
        prompt: " Check CI \n",
        options: { fast: true },
        instructions: " Be brief ",
      }),
    );
    expect(created).toEqual({
      name: null,
      prompt: "Check CI",
      cadence: { type: "cron", expression: "0 9 * * 1-5", timezone: "America/New_York" },
      target: {
        type: "new-agent",
        config: {
          provider: "claude",
          cwd: "/Users/me/code/ren",
          isolation: "local",
          model: "opus",
          thinkingOptionId: "high",
          modeId: "bypassPermissions",
          providerOptions: { fast: true },
          systemPrompt: "Be brief",
        },
      },
    });
    expect(created).not.toHaveProperty("runOnCreate");
    expect(buildScheduleUpdate("s1", draftOf(), draftOf({ name: "Flake patrol " }))).toBeNull();
    expect(
      buildScheduleUpdate(
        "s1",
        draftOf(),
        draftOf({ name: "", prompt: "New", usesWorktree: true }),
      ),
    ).toEqual({
      id: "s1",
      name: null,
      prompt: "New",
      newAgentConfig: { isolation: "worktree" },
    });
    const tuned = draftOf({ options: { fast: true }, instructions: "Be brief" });
    expect(buildScheduleUpdate("s1", draftOf(), tuned)).toEqual({
      id: "s1",
      newAgentConfig: { providerOptions: { fast: true }, systemPrompt: "Be brief" },
    });
    expect(buildScheduleUpdate("s1", tuned, draftOf())).toEqual({
      id: "s1",
      newAgentConfig: { providerOptions: null, systemPrompt: null },
    });
    expect(buildScheduleUpdate("s1", draftOf(), draftOf({ permissionId: "plan" }))).toEqual({
      id: "s1",
      newAgentConfig: { modeId: "plan" },
    });
    expect(buildScheduleUpdate("s1", draftOf(), draftOf({ permissionId: "" }))).toEqual({
      id: "s1",
      newAgentConfig: { modeId: null },
    });
  });
});

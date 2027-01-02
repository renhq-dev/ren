import type { Project } from "../../../lib/daemon/domain";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sortSchedules, type Schedule } from "../../../lib/settings/scheduleModel";
import type { SchedulesStore } from "../../../lib/settings/schedulesStore";
import { stubMatchMedia } from "../../../test/domStubs";
import { mountSettings, type MountedSettings } from "../settingsTrail.fixtures";
import SchedulesSettings from "./SchedulesSettings";

const makeSchedule = (id: string, patch: Partial<Schedule> = {}): Schedule => ({
  id,
  revision: "v1",
  name: id,
  title: id,
  prompt: `Prompt ${id}`,
  status: "active",
  cadence: { type: "cron", expression: "0 7 * * *" },
  nextRunAt: "2026-12-19T09:00:00.000Z",
  expiresAt: null,
  maxRuns: null,
  harnessId: "claude",
  model: "opus",
  reasoningId: undefined,
  permissionId: undefined,
  options: null,
  instructions: "",
  cwd: "/repo",
  path: "/repo",
  locationName: "repo",
  usesWorktree: false,
  archivesThread: true,
  isRunning: false,
  lastRunFailed: false,
  runs: [],
  hasEarlierRuns: false,
  ...patch,
});

let view: MountedSettings | null = null;
beforeEach(() => {
  stubMatchMedia();
});
afterEach(() => {
  view?.close();
  view = null;
});

function mountSchedules(
  initial: readonly Schedule[],
  opts: { hostId?: string | null; projects?: readonly Project[] } = {},
) {
  const [schedules, setSchedules] = createSignal<readonly Schedule[] | null>(
    sortSchedules(initial),
  );
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [open, setOpen] = createSignal(true);
  const [hostId, setHostId] = createSignal<string | null>(opts.hostId ?? null);
  const [clientEpoch, setClientEpoch] = createSignal(0);
  const retry = vi.fn();

  const store = {
    schedules,
    pending: () => null,
    saving: () => false,
    startingId: () => null,
    loadingRunsId: () => null,
    nowMs: () => Date.parse("2026-12-19T08:00:00.000Z"),
    connected: () => true,
    actionError: () => null,
    loadError,
    clearActionError: () => {},
    retry,
    act: async () => {},
    runNow: async () => {},
    loadEarlierRuns: async () => true,
    create: async () => ({ id: "new", error: null }),
    update: async () => ({ id: "s1", error: null }),
  } as unknown as SchedulesStore;

  view = mountSettings((onRegisterCloseGuard) => (
    <SchedulesSettings
      client={null}
      clientEpoch={clientEpoch()}
      connState="connected"
      hostId={hostId()}
      readFile={null}
      projects={opts.projects ?? []}
      profiles={[]}
      harnessCatalog={[]}
      open={open()}
      isMobile={false}
      panelEl={() => undefined}
      keepStore={() => store}
      canOpenThread={() => false}
      onOpenThread={() => {}}
      onReconnect={() => {}}
      onRegisterCloseGuard={onRegisterCloseGuard}
      onRequestDialogClose={() => {}}
    />
  ));

  return { view, setSchedules, setLoadError, setOpen, setHostId, setClientEpoch, retry };
}

describe("SchedulesSettings stable ordering and error placement", () => {
  it("keeps run status on the keyboard disclosure and names the schedule edit action", () => {
    const schedule = makeSchedule("s1", {
      runs: [
        {
          id: "r1",
          state: "failed",
          startedAt: "2026-12-19T07:00:00.000Z",
          durationMs: 100,
          text: "Timeout",
          threadId: null,
        },
      ],
    });
    const { view: mounted } = mountSchedules([schedule]);
    mounted.click("[data-schedule-id]");
    const edit = mounted.container.querySelector<HTMLButtonElement>(
      '[aria-label="Edit schedule"]',
    )!;
    expect(edit.dataset.tooltip).toBeTruthy();
    expect(edit.dataset.tooltip).not.toBe(edit.getAttribute("aria-label"));
    const run = mounted.container.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    run.focus();
    expect(document.activeElement).toBe(run);
    expect(run.dataset.tooltip).toBe(run.querySelector('[role="img"]')!.getAttribute("aria-label"));
    run.click();
    flush();
    expect(run.getAttribute("aria-expanded")).toBe("true");
  });

  it("pins initial order across poll nextRunAt advances and Pause toggles, appends additions, drops deletes, and places refresh errors below rows", () => {
    const s1 = makeSchedule("s1", {
      title: "Morning",
      status: "active",
      nextRunAt: "2026-12-19T08:15:00.000Z",
    });
    const s2 = makeSchedule("s2", {
      title: "Evening",
      status: "active",
      nextRunAt: "2026-12-19T18:00:00.000Z",
    });
    const s3 = makeSchedule("s3", {
      title: "Paused Job",
      status: "paused",
      nextRunAt: null,
    });

    const { view: mounted, setSchedules, setLoadError, setOpen } = mountSchedules([s3, s2, s1]);
    const rowIds = () =>
      [...mounted.container.querySelectorAll<HTMLElement>("[data-schedule-id]")].map(
        (el) => el.dataset.scheduleId,
      );
    expect(rowIds()).toEqual(["s1", "s2", "s3"]);

    setSchedules(
      sortSchedules([
        { ...s1, status: "paused", nextRunAt: null },
        { ...s2, isRunning: true, nextRunAt: "2026-12-20T18:00:00.000Z" },
        { ...s3, status: "active", nextRunAt: "2026-12-19T08:05:00.000Z" },
      ]),
    );
    flush();
    expect(rowIds()).toEqual(["s1", "s2", "s3"]);
    expect(mounted.container.querySelector('[data-schedule-id="s1"]')?.textContent).toContain(
      "Paused",
    );
    expect(mounted.container.querySelector('[data-schedule-id="s2"]')?.textContent).toContain(
      "Running",
    );

    const s4 = makeSchedule("s4", {
      title: "Urgent",
      status: "active",
      nextRunAt: "2026-12-19T08:01:00.000Z",
    });
    setSchedules(
      sortSchedules([
        s4,
        { ...s1, status: "paused", nextRunAt: null },
        { ...s2, isRunning: true, nextRunAt: "2026-12-20T18:00:00.000Z" },
        { ...s3, status: "active", nextRunAt: "2026-12-19T08:05:00.000Z" },
      ]),
    );
    flush();
    expect(rowIds()).toEqual(["s1", "s2", "s3", "s4"]);

    setSchedules(
      sortSchedules([
        s4,
        { ...s2, isRunning: true, nextRunAt: "2026-12-20T18:00:00.000Z" },
        { ...s3, status: "active", nextRunAt: "2026-12-19T08:05:00.000Z" },
      ]),
    );
    flush();
    expect(rowIds()).toEqual(["s2", "s3", "s4"]);

    setLoadError("Poll timed out.");
    flush();
    const rows = mounted.container.querySelectorAll<HTMLElement>("[data-schedule-id]");
    const lastRow = rows[rows.length - 1]!;
    const alert = mounted.container.querySelector<HTMLElement>('[role="alert"]')!;
    expect(alert.textContent).toContain("Poll timed out.");
    expect(Boolean(lastRow.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(
      true,
    );

    setOpen(false);
    flush();
    setOpen(true);
    flush();
    expect(rowIds()).toEqual(["s4", "s3", "s2"]);
  });

  it("keeps remote schedule order pinned across unrelated peer epoch ticks and resets on host change", () => {
    const s1 = makeSchedule("s1", {
      title: "First",
      status: "active",
      nextRunAt: "2026-12-19T08:10:00.000Z",
    });
    const s2 = makeSchedule("s2", {
      title: "Second",
      status: "active",
      nextRunAt: "2026-12-19T09:00:00.000Z",
    });
    const {
      view: mounted,
      setSchedules,
      setClientEpoch,
      setHostId,
    } = mountSchedules([s1, s2], { hostId: "srv_peer_a" });
    const rowIds = () =>
      [...mounted.container.querySelectorAll<HTMLElement>("[data-schedule-id]")].map(
        (el) => el.dataset.scheduleId,
      );
    expect(rowIds()).toEqual(["s1", "s2"]);

    setSchedules(sortSchedules([{ ...s1, status: "paused", nextRunAt: null }, s2]));
    flush();
    expect(rowIds()).toEqual(["s1", "s2"]);

    setClientEpoch((n) => n + 1);
    flush();
    expect(rowIds()).toEqual(["s1", "s2"]);

    setHostId("srv_peer_b");
    flush();
    expect(rowIds()).toEqual(["s2", "s1"]);
  });

  it("keeps load errors prominent when no schedule rows are shown", () => {
    const { view: mounted, setLoadError } = mountSchedules([]);
    setLoadError("Couldn't reach host.");
    flush();
    const alert = mounted.container.querySelector<HTMLElement>('[role="alert"]')!;
    expect(alert.textContent).toContain("Couldn't reach host.");
  });

  it("matches non-Git schedules by raw cwd even when display path is home-abbreviated", async () => {
    const noteSchedule = makeSchedule("s-notes", {
      title: "Daily notes",
      cwd: "/Users/alice/notes",
      path: "~/notes",
      locationName: "notes",
      usesWorktree: false,
    });
    const project = {
      projectId: "proj-notes",
      projectRootPath: "/Users/alice/notes",
      projectDisplayName: "notes",
      projectKind: "directory",
    } as Project;
    const { view: mounted } = mountSchedules([noteSchedule], { projects: [project] });

    const row = mounted.container.querySelector<HTMLButtonElement>(
      '[data-schedule-id="s-notes"] button, button[data-schedule-id="s-notes"]',
    )!;
    row.click();

    await vi.waitFor(() => expect(mounted.container.textContent).toContain("Directory"));
    expect(mounted.container.textContent).not.toContain("Main checkout");
  });
});

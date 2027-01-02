import { createSignal, flush as flushSolid } from "solid-js";
import { defaultHostRuntime, HostRuntimeContext } from "../../lib/hostRuntime";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SchedulesClient } from "../../lib/daemon/client";
import { t } from "../../lib/i18n/runtime";
import { isDisabled } from "../../lib/interaction/inputGuards";
import { contentHostId } from "../../lib/daemon/hostRef";
import { PANE_LOADING_DELAY_MS } from "../../lib/pending";
import { createAppOverlayStore } from "../../lib/shell/appOverlays";
import { stubMatchMedia } from "../../test/domStubs";
import { HeartbeatDialog } from "./HeartbeatDialog";

const target = { threadId: "peer:t1", scheduleId: "h1", title: "Watch CI" };
const at = "2026-12-15T08:00:00.000Z";
const run = {
  id: "ok",
  status: "succeeded" as const,
  agentId: "t1",
  scheduledFor: at,
  startedAt: at,
  endedAt: at,
  output: "**Ready**",
  error: null,
};
const schedule = {
  id: target.scheduleId,
  name: target.title,
  prompt: "Report on tests",
  target: { type: "agent" as const, agentId: "t1" },
  cadence: { type: "cron" as const, expression: "*/15 * * * *" },
  status: "active" as const,
  createdAt: at,
  updatedAt: at,
  nextRunAt: "2026-12-15T08:15:00.000Z",
  lastRunAt: at,
  pausedAt: null,
  maxRuns: 10,
  expiresAt: null,
  runs: [
    run,
    {
      ...run,
      id: "bad",
      status: "failed" as const,
      output: null,
      error: "Agent already has an active run",
    },
  ],
};
const result = { requestId: "r", schedule, error: null };
let dispose: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(at));
  stubMatchMedia((q) => q === "(prefers-reduced-motion: reduce)");
});
afterEach(() => {
  dispose();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (label: string) =>
  [...(dialog()?.querySelectorAll("button") ?? [])].find(
    (b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  );
const flush = () => vi.advanceTimersByTimeAsync(0);

function mount() {
  const opener = document.createElement("button");
  opener.style.position = "fixed";
  const host = document.createElement("div");
  document.body.append(opener, host);
  opener.focus();
  const [online, setOnline] = createSignal(true);
  const [items, change] = createSignal<[]>([]);
  const inspect = vi.fn<SchedulesClient["scheduleInspect"]>().mockResolvedValue(result);
  const runOnce = vi
    .fn<SchedulesClient["scheduleRunOnce"]>()
    .mockResolvedValue({ ...result, runId: "manual" });
  const stop = vi
    .fn<SchedulesClient["scheduleDelete"]>()
    .mockResolvedValue({ scheduleId: "h1", requestId: "r", error: null });
  const client = {
    schedules: {
      scheduleInspect: inspect,
      scheduleRunOnce: runOnce,
      scheduleDelete: stop,
    },
    readFile: vi.fn(),
  };
  const getClientForHost = (id: string | null) => (online() && id === "peer" ? client : null);
  const overlays = createAppOverlayStore();
  dispose = render(
    () => (
      <HostRuntimeContext
        value={{ ...defaultHostRuntime, hostLabel: (id) => (id === "peer" ? "Build box" : null) }}
      >
        <HeartbeatDialog
          target={overlays.heartbeat()}
          getClientForHost={getClientForHost}
          bgItems={items}
          isMobile={false}
          byKeyboard={overlays.heartbeatByKeyboard()}
          getReturnFocusEl={overlays.heartbeatReturnFocus}
          onClose={overlays.closeHeartbeat}
        />
      </HostRuntimeContext>
    ),
    host,
  );
  return {
    open: (byKeyboard = true) => overlays.openHeartbeat(target, opener, byKeyboard),
    opener,
    inspect,
    runOnce,
    stop,
    setOnline,
    refresh: () => change([]),
  };
}

describe("HeartbeatDialog", () => {
  it("dismisses before the first readout resolves and restores focus on subsequent opens", async () => {
    const ctx = mount();
    ctx.opener.onclick = () => ctx.open(false);
    const escape = () =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    ctx.open();
    flushSolid();
    expect(dialog()).not.toBeNull();
    escape();
    await vi.advanceTimersByTimeAsync(500);
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(ctx.opener);

    for (const keyboard of [false, true]) {
      if (keyboard) ctx.open();
      else ctx.opener.click();
      await vi.advanceTimersByTimeAsync(32);
      expect(dialog()?.querySelector('[role="region"]')).toBeTruthy();
      expect(dialog()?.contains(document.activeElement)).toBe(true);
      if (keyboard) escape();
      else button("Close")!.click();
      await vi.advanceTimersByTimeAsync(500);
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(ctx.opener);
    }
  });

  it("delays loading, retries on the owning host and keeps expanded history visible after removal", async () => {
    const ctx = mount();
    const pending = Promise.withResolvers<typeof result>();
    ctx.inspect.mockReturnValueOnce(pending.promise);
    ctx.open();
    flushSolid();
    expect(dialog()?.textContent).toContain(target.title);
    expect(dialog()?.querySelector("[data-host-tag]")?.textContent).toBe("Build box");
    expect(dialog()?.querySelector('[role="status"]')).toBeNull();
    await vi.advanceTimersByTimeAsync(PANE_LOADING_DELAY_MS + 1);
    expect(dialog()?.querySelector('[aria-label="Loading heartbeat"]')).toBeTruthy();
    pending.reject(new Error("Unavailable"));
    await flush();
    button("Retry")!.click();
    await flush();
    expect(ctx.inspect).toHaveBeenCalledWith({ id: "h1" });
    expect(contentHostId(dialog())).toBe("peer");
    const rows = dialog()!.querySelectorAll<HTMLButtonElement>(
      '[role="listitem"] button[aria-expanded]',
    );
    expect(rows[0]?.textContent).toContain("0s");
    rows.forEach((row) => row.click());
    await vi.advanceTimersByTimeAsync(300);
    expect(dialog()?.querySelector("strong")?.textContent).toBe("Ready");
    expect(contentHostId(dialog()?.querySelector("strong"))).toBe("peer");
    expect(dialog()?.textContent?.match(/already has an active run/g)).toHaveLength(2);
    expect(button("Open thread")).toBeUndefined();
    ctx.setOnline(false);
    flushSolid();
    for (const action of ["Delete", "Run now"]) {
      const control = button(action)!;
      expect(control.disabled).toBe(false);
      expect(control.dataset.tooltip).toBe(t("timeline.workflow.offline"));
      expect(isDisabled(control)).toBe(true);
    }
    expect(isDisabled(button("Run now")!)).toBe(true);
    ctx.inspect.mockRejectedValueOnce(
      new Error("Schedule not found: h1 requestType=schedule/inspect code=schedule_request_failed"),
    );
    ctx.setOnline(true);
    await flush();
    expect(dialog()?.textContent).toContain("removed");
    expect(dialog()?.querySelector("strong")?.textContent).toBe("Ready");
    expect(button("Run now")).toBeUndefined();
    expect(button("Stop")).toBeUndefined();
  });

  it("checks a due heartbeat without overlapping slow inspections and stops on close", async () => {
    const ctx = mount();
    ctx.inspect.mockResolvedValueOnce({ ...result, schedule: { ...schedule, nextRunAt: at } });
    ctx.open();
    await flush();
    const pending = Promise.withResolvers<typeof result>();
    ctx.inspect.mockReturnValueOnce(pending.promise);
    await vi.advanceTimersByTimeAsync(7000);
    expect(ctx.inspect).toHaveBeenCalledTimes(2);
    dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click();
    pending.resolve(result);
    await vi.advanceTimersByTimeAsync(5000);
    expect(dialog()).toBeNull();
    expect(ctx.inspect).toHaveBeenCalledTimes(2);
  });

  it("pins new ticks until refresh and polls running ticks through completion", async () => {
    const ctx = mount();
    ctx.open();
    await flush();
    const active = {
      ...schedule,
      runs: [
        ...schedule.runs,
        {
          ...run,
          id: "manual",
          status: "running" as const,
          startedAt: "2026-12-15T08:01:00.000Z",
          endedAt: null,
          output: null,
        },
      ],
    };
    ctx.inspect.mockResolvedValueOnce({ ...result, schedule: active });
    button("Run now")!.click();
    await flush();
    expect(ctx.runOnce).toHaveBeenCalledWith({ id: "h1" });
    expect(ctx.inspect).toHaveBeenCalledTimes(2);
    expect(isDisabled(button("Run now")!)).toBe(true);
    expect(dialog()?.querySelectorAll('[role="listitem"]')).toHaveLength(2);
    button("Refresh")!.click();
    flushSolid();
    expect(dialog()?.querySelectorAll('[role="listitem"]')).toHaveLength(3);
    ctx.inspect.mockResolvedValue({
      ...result,
      schedule: { ...schedule, status: "completed", nextRunAt: null },
    });
    await vi.advanceTimersByTimeAsync(3100);
    expect(dialog()?.textContent).toContain("Finished");
    expect(button("Stop")).toBeUndefined();
    expect(button("Run now")).toBeUndefined();
  });

  it("refreshes on inventory changes, confirms deletion and returns keyboard focus", async () => {
    const ctx = mount();
    ctx.open();
    await flush();
    ctx.inspect.mockResolvedValueOnce({ ...result, schedule: { ...schedule, prompt: "Updated" } });
    ctx.refresh();
    await flush();
    expect(dialog()?.textContent).toContain("Updated");
    button("Delete")!.click();
    flushSolid();
    expect(ctx.stop).not.toHaveBeenCalled();
    button("Confirm delete")!.click();
    await vi.advanceTimersByTimeAsync(500);
    expect(ctx.stop).toHaveBeenCalledWith({ id: "h1" });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(ctx.opener);
  });
});

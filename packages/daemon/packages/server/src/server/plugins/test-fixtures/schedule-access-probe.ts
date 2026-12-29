import type { PluginServerContext } from "@ren/plugin/server";

/**
 * Calls every `ren.schedules` method and reports each outcome. Runs unchanged in a test and
 * inside a server plugin, so every plugin context is held to the same calls. It deletes the
 * schedule it creates; when creating is refused it aims the rest at `scheduleId`.
 */
export async function probeScheduleAccess(
  ren: Pick<PluginServerContext["ren"], "schedules">,
  input: { scheduleId: string; agentId: string },
) {
  let { scheduleId } = input;
  async function outcome(call: () => Promise<unknown>): Promise<string> {
    try {
      await call();
      return "ok";
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }
  return {
    list: await outcome(() => ren.schedules.list()),
    create: await outcome(async () => {
      const created = await ren.schedules.create({
        prompt: "Probe",
        cadence: { type: "cron", expression: "0 0 1 1 *" },
        target: { type: "agent", agentId: input.agentId },
      });
      scheduleId = created.id;
    }),
    inspect: await outcome(() => ren.schedules.inspect(scheduleId)),
    logs: await outcome(() => ren.schedules.logs(scheduleId)),
    update: await outcome(() => ren.schedules.update(scheduleId, { name: "probed" })),
    pause: await outcome(() => ren.schedules.pause(scheduleId)),
    resume: await outcome(() => ren.schedules.resume(scheduleId)),
    runOnce: await outcome(() => ren.schedules.runOnce(scheduleId)),
    delete: await outcome(() => ren.schedules.delete(scheduleId)),
  };
}

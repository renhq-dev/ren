import { z } from "zod";

export const HOST_UPDATE_PLUGIN_ID = "ren-host-update";
export const HOST_UPDATE_FENCE = "host-update.fence";
export const HOST_UPDATE_FENCE_MS = 120_000;

export const WorkerTargetSchema = z.strictObject({
  protocolVersion: z.number().int().positive(),
  renProtocolVersion: z.number().int().nonnegative(),
});
export type WorkerTarget = z.infer<typeof WorkerTargetSchema>;

const count = z.number().int().nonnegative();
export const BlockingWorkSchema = z.strictObject({
  activeAgents: count,
  activeWorkflows: count,
  activeSwarms: count,
  activeSchedules: count,
  incompatibleTerminals: count,
  blocking: z.boolean(),
});
export type BlockingWork = z.infer<typeof BlockingWorkSchema>;

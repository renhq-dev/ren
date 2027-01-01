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

export const ReleaseVersionSchema = z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
export const HostUpdateTargetSchema = z.strictObject({
  targetVersion: z.union([ReleaseVersionSchema, z.literal("latest")]),
});

export const HostUpdateStateSchema = z.strictObject({
  canSelfUpdate: z.boolean(),
  work: BlockingWorkSchema.nullable(),
  pending: z
    .strictObject({
      targetVersion: ReleaseVersionSchema,
      requestedAt: z.string(),
      mode: z.enum(["when-idle", "now"]),
      state: z.enum(["pending", "applying", "failed"]),
      lastError: z.string().nullable(),
      terminalWorker: WorkerTargetSchema.optional(),
    })
    .nullable(),
});

export const HostUpdateStatusSchema = HostUpdateStateSchema.extend({
  ownerKind: z.enum(["managed", "npm", "checkout"]),
  currentVersion: ReleaseVersionSchema.nullable(),
  latestVersion: ReleaseVersionSchema.nullable(),
});

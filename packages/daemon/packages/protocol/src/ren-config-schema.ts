import { z } from "zod";

export function normalizeLifecycleCommands(commands: unknown): string[] {
  if (typeof commands === "string") {
    return commands.trim().length > 0 ? [commands] : [];
  }
  if (!Array.isArray(commands)) {
    return [];
  }
  return commands.filter((command): command is string => {
    return typeof command === "string" && command.trim().length > 0;
  });
}

export const RenLifecycleCommandRawSchema = z.union([z.string(), z.array(z.string())]);

export const RenWorktreeConfigRawSchema = z
  .object({
    setup: RenLifecycleCommandRawSchema.optional(),
    teardown: RenLifecycleCommandRawSchema.optional(),
    // Checked by WorktreeConfigSchema, where an invalid value falls back to the default, so it
    // never stops ren.json from being edited or sent to the app.
    teardownTimeoutMs: z.unknown().optional(),
    terminals: z.unknown().optional(),
  })
  .passthrough();

export const RenMetadataGenerationEntrySchema = z
  .object({
    instructions: z.string().optional(),
  })
  .passthrough()
  .catch({});

export const RenMetadataGenerationSchema = z
  .object({
    title: RenMetadataGenerationEntrySchema.optional(),
    branchName: RenMetadataGenerationEntrySchema.optional(),
  })
  // COMPAT(projectMetadataAgentTitle): `agentTitle` project metadata prompts were removed
  // in v0.1.96; keep legacy ren.json parseable until 2026-12-16.
  .passthrough()
  .catch({});

export const RenConfigRawSchema = z
  .object({
    worktree: RenWorktreeConfigRawSchema.optional(),
    metadataGeneration: RenMetadataGenerationSchema.optional(),
    // Where a new worktree branches from when neither the request nor the project names a base.
    // Checked by RenConfigSchema, where an invalid value falls back to the repository default.
    defaultBaseBranch: z.unknown().optional(),
  })
  .passthrough();

// Node timers can't wait longer than this; a longer delay fires at once.
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export const WorktreeConfigSchema = RenWorktreeConfigRawSchema.extend({
  setup: z.unknown().optional().transform(normalizeLifecycleCommands),
  teardown: z.unknown().optional().transform(normalizeLifecycleCommands),
  // Its own catch, so an invalid limit doesn't drop the commands with the rest of the worktree.
  teardownTimeoutMs: z
    .number()
    .int()
    .positive()
    .max(MAX_TIMER_DELAY_MS)
    .optional()
    .catch(undefined),
})
  .passthrough()
  .catch({ setup: [], teardown: [] });

export const RenConfigSchema = RenConfigRawSchema.extend({
  worktree: WorktreeConfigSchema.optional(),
  metadataGeneration: RenMetadataGenerationSchema.optional(),
  defaultBaseBranch: z.string().trim().min(1).optional().catch(undefined),
})
  .passthrough()
  .catch({});

export const RenConfigRevisionSchema = z.object({
  mtimeMs: z.number(),
  size: z.number(),
});

export const ProjectConfigRpcErrorSchema = z.discriminatedUnion("code", [
  z.object({ code: z.literal("project_not_found") }),
  z.object({ code: z.literal("invalid_project_config") }),
  z.object({
    code: z.literal("stale_project_config"),
    currentRevision: RenConfigRevisionSchema.nullable(),
  }),
  z.object({ code: z.literal("write_failed") }),
]);

export type RenMetadataGenerationEntry = z.infer<typeof RenMetadataGenerationEntrySchema>;
export type RenMetadataGeneration = z.infer<typeof RenMetadataGenerationSchema>;
export type RenConfigRaw = z.infer<typeof RenConfigRawSchema>;
export type RenConfig = z.infer<typeof RenConfigSchema>;
export type RenConfigRevision = z.infer<typeof RenConfigRevisionSchema>;
export type ProjectConfigRpcError = z.infer<typeof ProjectConfigRpcErrorSchema>;

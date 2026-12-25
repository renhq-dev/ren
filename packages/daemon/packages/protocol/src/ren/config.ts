import { z } from "zod";

const RenFeatureSchema = z.object({ enabled: z.boolean() });
const RenFeaturePatchSchema = RenFeatureSchema.partial();

export const MAX_TITLE_INSTRUCTIONS = 4000;

export const RenConfigSchema = z.object({
  threadTitles: RenFeatureSchema.extend({
    instructions: z.string().max(MAX_TITLE_INSTRUCTIONS).optional(),
  }),
  visuals: RenFeatureSchema,
  promptPredictions: RenFeatureSchema.extend({
    model: z
      .string()
      .regex(/^[^/]+\/.+$/)
      .max(200)
      .nullable()
      .optional(),
  }),
  mainCheckoutAutoUpdate: RenFeatureSchema,
});

export const RenConfigPatchSchema = z.object({
  threadTitles: RenFeaturePatchSchema.extend({
    instructions: z.string().max(MAX_TITLE_INSTRUCTIONS).optional(),
  }).optional(),
  visuals: RenFeaturePatchSchema.optional(),
  promptPredictions: RenFeaturePatchSchema.extend({
    model: z
      .string()
      .regex(/^[^/]+\/.+$/)
      .max(200)
      .nullable()
      .optional(),
  }).optional(),
  mainCheckoutAutoUpdate: RenFeaturePatchSchema.optional(),
});

export type RenConfig = z.infer<typeof RenConfigSchema>;
export type RenConfigPatch = z.infer<typeof RenConfigPatchSchema>;
export type RenFeature = keyof RenConfig;

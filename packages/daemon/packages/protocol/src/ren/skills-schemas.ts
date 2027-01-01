import { z } from "zod";

export const HostSkillSchema = z.object({
  name: z.string(),
  description: z.string(),
  paths: z.array(z.string()),
  providers: z.array(z.string()),
  modelInvocable: z.boolean(),
  userInvocable: z.boolean(),
});

export const BuiltInSkillSchema = HostSkillSchema.extend({
  on: z.boolean(),
});

export const HostSkillsSchema = z.object({
  builtIn: z.array(BuiltInSkillSchema),
  personal: z.array(HostSkillSchema),
});

export const HostSkillsChangeSchema = z.object({
  skills: HostSkillsSchema,
  confirm: z.array(z.string()),
});

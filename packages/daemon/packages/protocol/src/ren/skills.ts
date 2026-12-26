import type { z } from "zod";
import type {
  BuiltInSkillSchema,
  HostSkillSchema,
  HostSkillsChangeSchema,
  HostSkillsSchema,
} from "./plugin-rpc-schemas.js";

export const SKILLS_PLUGIN_ID = "ren-skills";

export type HostSkill = z.infer<typeof HostSkillSchema>;
export type BuiltInSkill = z.infer<typeof BuiltInSkillSchema>;
export type HostSkills = z.infer<typeof HostSkillsSchema>;
export type HostSkillsChange = z.infer<typeof HostSkillsChangeSchema>;

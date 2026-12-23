export const SKILLS_PLUGIN_ID = "ren-skills";

export interface HostSkill {
  name: string;
  description: string;
  paths: string[];
  providers: string[];
  modelInvocable: boolean;
  userInvocable: boolean;
}

export interface BuiltInSkill extends HostSkill {
  on: boolean;
}

export interface HostSkills {
  builtIn: BuiltInSkill[];
  personal: HostSkill[];
}

export interface HostSkillsChange {
  skills: HostSkills;
  confirm: string[];
}

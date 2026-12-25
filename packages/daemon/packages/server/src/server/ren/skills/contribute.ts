import { homedir } from "node:os";
import type { PluginServerContext } from "@ren/plugin/server";
import { SKILLS_PLUGIN_ID } from "@ren/protocol/ren/skills";
import { resolveSkillTargets } from "../../orchestration-skills/internal/paths.js";
import { handleRenRpcs } from "../rpc.js";
import { createSkillsManager, type SkillsHost } from "./manage.js";

export type { SkillsHost } from "./manage.js";

export const contributeSkills = (host: SkillsHost) => (server: PluginServerContext) => {
  const home = homedir();
  const skills = createSkillsManager(host, {
    home,
    env: process.env,
    targets: resolveSkillTargets(home),
  });
  handleRenRpcs(server, SKILLS_PLUGIN_ID, {
    list: () => skills.list(),
    read: ({ name }) => skills.read(name),
    set: ({ names, on, confirmed }) => skills.set(names, on, confirmed),
  });
  return () => undefined;
};

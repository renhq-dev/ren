import { homedir } from "node:os";
import type { PluginServerContext } from "@ren/plugin/server";
import { SKILLS_PLUGIN_ID } from "@ren/protocol/ren/skills";
import { resolveSkillTargets } from "../../orchestration-skills/internal/paths.js";
import { handleRenRpcs, renRpc } from "../rpc.js";
import { createSkillsManager, type SkillsHost } from "./manage.js";
import { listRpc, readRpc, setRpc } from "./rpc.js";

export type { SkillsHost } from "./manage.js";

export const contributeSkills = (host: SkillsHost) => (server: PluginServerContext) => {
  const home = homedir();
  const skills = createSkillsManager(host, {
    home,
    env: process.env,
    targets: resolveSkillTargets(home),
  });
  handleRenRpcs(server, SKILLS_PLUGIN_ID, {
    list: renRpc(listRpc, () => skills.list()),
    read: renRpc(readRpc, ({ name }) => skills.read(name)),
    set: renRpc(setRpc, ({ names, on, confirmed }) => skills.set(names, on, confirmed)),
  });
  return () => undefined;
};

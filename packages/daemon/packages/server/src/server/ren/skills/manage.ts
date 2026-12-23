import type { HostSkills, HostSkillsChange } from "@ren/protocol/ren/skills";
import type { OrchestrationSkills, SkillsSnapshot } from "../../orchestration-skills/index.js";
import type { SkillTargets } from "../../orchestration-skills/internal/operations.js";
import { findSkills, readBundledSkills, type FoundSkill } from "./catalog.js";
import { findEdited } from "./edits.js";
import { resolveSkillRoots, type SkillProviders } from "./roots.js";

export interface SkillsHost {
  builtInSkills: Pick<OrchestrationSkills, "getStatus" | "saveSelection">;
  providers(): SkillProviders;
}

export interface SkillsEnv {
  home: string;
  env: Readonly<Record<string, string | undefined>>;
  targets: SkillTargets;
}

function namesOn(status: SkillsSnapshot): Set<string> {
  if (status.state === "not-installed") return new Set();
  const { available, selection } = status;
  const listed = new Set(selection.mode === "all" ? selection.except : selection.skills);
  return new Set(available.filter((name) => listed.has(name) === (selection.mode === "custom")));
}

const summary = ({ body: _body, ...skill }: FoundSkill) => skill;

export function createSkillsManager(host: SkillsHost, at: SkillsEnv) {
  const find = async () => findSkills(await resolveSkillRoots(host.providers(), at), at.home);

  const describe = async (status: SkillsSnapshot): Promise<HostSkills> => {
    const [found, bundled] = await Promise.all([find(), readBundledSkills(at.targets.sourceDir)]);
    const on = namesOn(status);
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
    return {
      builtIn: [...bundled.values()]
        .map((skill) => ({
          ...summary(skill),
          paths: found.get(skill.name)?.paths ?? [],
          providers: found.get(skill.name)?.providers ?? [],
          on: on.has(skill.name),
        }))
        .sort(byName),
      personal: [...found.values()]
        .filter((skill) => !bundled.has(skill.name))
        .map(summary)
        .sort(byName),
    };
  };

  const apply = async (
    names: readonly string[],
    turnOn: boolean,
    confirmed: readonly string[],
  ): Promise<HostSkillsChange> => {
    const status = await host.builtInSkills.getStatus();
    const unknown = names.find((name) => !status.available.includes(name));
    if (unknown !== undefined) throw new Error(`${unknown} isn't a built-in skill.`);

    const on = namesOn(status);
    const changing = names.filter((name) => on.has(name) !== turnOn);
    const edited = await findEdited(changing, at.targets.installDirs);
    const confirm = edited.filter((name) => !confirmed.includes(name));
    const ready = changing.filter((name) => !confirm.includes(name));
    if (ready.length === 0) return { skills: await describe(status), confirm };

    for (const name of ready) {
      if (turnOn) on.add(name);
      else on.delete(name);
    }
    const except = status.available.filter((name) => !on.has(name));
    const saved = await host.builtInSkills.saveSelection({ mode: "all", except }, ready, ready);
    return { skills: await describe(saved), confirm };
  };

  let changes: Promise<unknown> = Promise.resolve();

  return {
    list: () => changes.then(async () => describe(await host.builtInSkills.getStatus())),
    read: async (name: string) => {
      const skill =
        (await find()).get(name) ?? (await readBundledSkills(at.targets.sourceDir)).get(name);
      if (!skill) throw new Error(`${name} is no longer on this host.`);
      return { body: skill.body };
    },
    set: (names: readonly string[], on: boolean, confirmed: readonly string[]) => {
      const change = changes.then(() => apply(names, on, confirmed));
      changes = change.catch(() => undefined);
      return change;
    },
  };
}

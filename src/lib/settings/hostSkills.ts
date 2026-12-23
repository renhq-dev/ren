import type { HostSkill } from "@ren/protocol/ren/skills";
import { searchSkills } from "../composer/skills";
import { formatHarnessLabel, type HarnessCatalogEntry } from "../harnesses/models";

export function filterHostSkills<T extends HostSkill>(skills: readonly T[], query: string): T[] {
  return searchSkills(skills, query.replace(/(^|\s)\//g, "$1"), {
    matchDescriptionSubstrings: true,
  });
}

export function describeSkillHarnesses(
  skill: HostSkill,
  catalog: readonly HarnessCatalogEntry[],
): string {
  const labels = catalog
    .filter((entry) => skill.providers.includes(entry.provider))
    .map((entry) => formatHarnessLabel(entry.provider, entry.label));
  return labels.join(", ") || "None";
}

export function describeSkillRuns(skill: HostSkill): string {
  if (!skill.modelInvocable) return `Only with /${skill.name}`;
  return skill.userInvocable
    ? `When a task matches, or with /${skill.name}`
    : "When a task matches";
}

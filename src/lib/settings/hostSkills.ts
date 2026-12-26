import type { HostSkill } from "@ren/protocol/ren/skills";
import { searchSkills } from "../composer/skills";
import { formatHarnessLabel, type HarnessCatalogEntry } from "../harnesses/models";
import { i18n, t } from "../i18n/runtime";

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
  return labels.length > 0
    ? i18n().format.list(labels, { type: "unit", style: "short" })
    : t("settings.skills.none");
}

export function describeSkillRuns(skill: HostSkill): string {
  if (!skill.modelInvocable) return t("settings.skills.runsOnlySlash", { name: skill.name });
  return skill.userInvocable
    ? t("settings.skills.runsMatchOrSlash", { name: skill.name })
    : t("settings.skills.runsMatch");
}

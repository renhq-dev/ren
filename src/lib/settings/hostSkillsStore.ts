import { createSignal } from "solid-js";
import { SKILLS_PLUGIN_ID, type HostSkill, type HostSkills } from "@ren/protocol/ren/skills";
import type { RenDaemonClient } from "../daemon/daemon";
import { daemonErrorText, invokeRenRpc } from "../daemon/daemonRpc";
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
    .filter((entry) => skill.providers.includes(entry.harnessId))
    .map((entry) => formatHarnessLabel(entry.harnessId, entry.label));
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

export function createHostSkillsStore(client: RenDaemonClient) {
  const [skills, setSkills] = createSignal<HostSkills | null>(null);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [switching, setSwitching] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const latest = new Map<string, number>();
  let revision = 0;
  let presses = 0;

  const show = (next: HostSkills) => {
    revision++;
    setSkills(next);
    setLoadError(null);
  };

  const markSwitching = (names: readonly string[], on: boolean | null) =>
    setSwitching((prev) => {
      const next = new Map(prev);
      for (const name of names) {
        if (on === null) next.delete(name);
        else next.set(name, on);
      }
      return next;
    });

  return {
    skills,
    loadError,
    actionError,
    switching,
    dismissError: () => setActionError(null),
    reload: async () => {
      const mine = ++revision;
      setLoadError(null);
      try {
        const next = await invokeRenRpc(client.admin, SKILLS_PLUGIN_ID, "list", {});
        if (mine === revision) show(next);
      } catch (err) {
        if (mine === revision) setLoadError(daemonErrorText(err));
      }
    },
    read: async (name: string) =>
      (await invokeRenRpc(client.admin, SKILLS_PLUGIN_ID, "read", { name })).body,
    set: async (
      names: readonly string[],
      on: boolean,
      confirmed: readonly string[] = [],
    ): Promise<string[]> => {
      const press = ++presses;
      for (const name of names) latest.set(name, press);
      const current = () => names.filter((name) => latest.get(name) === press);
      markSwitching(names, on);
      setActionError(null);
      try {
        const change = await invokeRenRpc(client.admin, SKILLS_PLUGIN_ID, "set", {
          names,
          on,
          confirmed,
        });
        show(change.skills);
        return change.confirm.filter((name) => current().includes(name));
      } catch (err) {
        if (current().length > 0) {
          const error = daemonErrorText(err);
          const single = names.length === 1 ? names[0] : undefined;
          setActionError(
            single !== undefined
              ? on
                ? t("settings.skills.toggleOnFailed", { name: single, error })
                : t("settings.skills.toggleOffFailed", { name: single, error })
              : on
                ? t("settings.skills.toggleBuiltInOnFailed", { error })
                : t("settings.skills.toggleBuiltInOffFailed", { error }),
          );
        }
        return [];
      } finally {
        markSwitching(current(), null);
      }
    },
  };
}

export type HostSkillsStore = ReturnType<typeof createHostSkillsStore>;

const stores = new WeakMap<RenDaemonClient, HostSkillsStore>();

export function getHostSkillsStore(client: RenDaemonClient): HostSkillsStore {
  const store = stores.get(client) ?? createHostSkillsStore(client);
  stores.set(client, store);
  return store;
}

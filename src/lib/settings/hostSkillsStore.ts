import { batch, createSignal } from "solid-js";
import { SKILLS_PLUGIN_ID, type HostSkills, type HostSkillsChange } from "@ren/protocol/ren/skills";
import type { RenDaemonClient } from "../daemon/daemon";
import { daemonErrorText } from "../daemon/daemonRpc";

export function createHostSkillsStore(client: RenDaemonClient) {
  const [skills, setSkills] = createSignal<HostSkills | null>(null);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [switching, setSwitching] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const latest = new Map<string, number>();
  let revision = 0;
  let presses = 0;

  const invoke = (method: string, input: unknown) =>
    client.admin.invokePluginRpc(SKILLS_PLUGIN_ID, method, input);

  const show = (next: HostSkills) => {
    revision++;
    batch(() => {
      setSkills(next);
      setLoadError(null);
    });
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
        const next = (await invoke("list", {})) as HostSkills;
        if (mine === revision) show(next);
      } catch (err) {
        if (mine === revision) setLoadError(daemonErrorText(err));
      }
    },
    read: async (name: string) => ((await invoke("read", { name })) as { body: string }).body,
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
        const change = (await invoke("set", { names, on, confirmed })) as HostSkillsChange;
        show(change.skills);
        return change.confirm.filter((name) => current().includes(name));
      } catch (err) {
        const what = names.length === 1 ? names[0] : "the built-in skills";
        if (current().length > 0) {
          setActionError(`Couldn't turn ${what} ${on ? "on" : "off"}. ${daemonErrorText(err)}`);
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

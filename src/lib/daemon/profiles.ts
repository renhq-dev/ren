import { createSignal, type Accessor } from "solid-js";
import { i18n } from "../i18n/runtime";
import type { DaemonConfig, HostConfigStore } from "./hostConfigStore";
import {
  deleteProfile,
  generateProfileId,
  mergeEditedProfile,
  moveProfileById,
  moveProfileToIndex,
  normalizeProfiles,
  serializeProfile,
  upsertProfile,
  type Profile,
} from "./profileRecords";

export type ProfileInput = Omit<Profile, "id" | "icon" | "color" | "extra"> & { id?: string };

export interface HostProfiles {
  list: Accessor<Profile[]>;
  loaded: Accessor<boolean>;
  error: Accessor<string | null>;
  refresh: () => Promise<Profile[]>;
  save: (input: ProfileInput, base?: Profile | null) => Promise<Profile[]>;
  remove: (profileId: string) => Promise<Profile[]>;
  move: (profileId: string, delta: -1 | 1) => Promise<Profile[]>;
  moveTo: (profileId: string, toIndex: number) => Promise<Profile[]>;
}

const sameOrder = (a: readonly Profile[], b: readonly Profile[]) =>
  a.length === b.length && a.every((p, index) => p.id === b[index]?.id);

export function createProfilesStore(getStore: () => HostConfigStore | null) {
  const [optimistic, setOptimistic] = createSignal<Profile[] | null>(null);
  const [stale, setStale] = createSignal(false);
  let staleConfig: DaemonConfig | null = null;
  let cachedRaw: unknown;
  let cachedProfiles: Profile[] = [];
  let mutationSeq = 0;
  let writeChain: Promise<unknown> = Promise.resolve();

  const enqueueWrite = <T>(task: () => Promise<T>): Promise<T> => {
    const run = writeChain.then(task, task);
    writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const committed = (): Profile[] => {
    const raw = getStore()?.config()?.agentProfiles;
    if (raw === cachedRaw) return cachedProfiles;
    cachedRaw = raw;
    cachedProfiles = normalizeProfiles(raw);
    return cachedProfiles;
  };

  const list = (): Profile[] => optimistic() ?? committed();

  const loaded = (): boolean => {
    const store = getStore();
    if (!store?.loaded()) return false;
    if (stale() && store.config() === staleConfig) return false;
    return true;
  };

  const error = (): string | null => getStore()?.error() ?? null;

  const refresh = async (): Promise<Profile[]> => {
    const store = getStore();
    if (!store) throw new Error(i18n().t("errors.common.notConnected"));
    const config = await store.refresh();
    if (getStore() !== store) return list();
    setStale(false);
    staleConfig = null;
    return normalizeProfiles(config?.agentProfiles);
  };

  const persistProfiles = async (compute: (fresh: Profile[]) => Profile[]): Promise<Profile[]> => {
    const store = getStore();
    if (!store) throw new Error(i18n().t("errors.common.notConnected"));
    const res = await store.capture();
    let freshConfig: DaemonConfig | null;
    if (res.status === "fulfilled") {
      res.commit();
      freshConfig = res.config;
    } else if (res.status === "rejected") {
      throw res.reason;
    } else {
      if (getStore() !== store) throw new Error(i18n().t("errors.common.notConnected"));
      freshConfig = store.config();
    }
    const fresh = normalizeProfiles(freshConfig?.agentProfiles);
    const prevById = new Map(fresh.map((p) => [p.id, p]));
    const serialized = compute(fresh).map((p) => serializeProfile(p, prevById.get(p.id)));
    const saved = await store.patch({ agentProfiles: serialized });
    setStale(false);
    staleConfig = null;
    return normalizeProfiles(saved.agentProfiles);
  };

  const mutate = (change: (fresh: Profile[]) => Profile[]): Promise<Profile[]> => {
    if (!getStore()) return Promise.reject(new Error(i18n().t("errors.common.notConnected")));
    const seq = ++mutationSeq;
    return enqueueWrite(async () => {
      try {
        return await persistProfiles(change);
      } finally {
        if (mutationSeq === seq) setOptimistic(null);
      }
    });
  };

  const mutateOptimistic = (
    optimisticNext: (current: Profile[]) => Profile[],
    remoteNext: (fresh: Profile[]) => Profile[],
  ): Promise<Profile[]> => {
    if (!getStore()) return Promise.reject(new Error(i18n().t("errors.common.notConnected")));
    const previous = list();
    const next = optimisticNext(previous);
    if (sameOrder(previous, next)) return Promise.resolve(previous);
    const seq = ++mutationSeq;
    setOptimistic(next);
    return enqueueWrite(async () => {
      try {
        return await persistProfiles(remoteNext);
      } finally {
        if (mutationSeq === seq) setOptimistic(null);
      }
    });
  };

  const save = (input: ProfileInput, base?: Profile | null): Promise<Profile[]> =>
    mutate((fresh) => {
      if (input.id) {
        const existing = fresh.find((p) => p.id === input.id);
        if (!existing) {
          throw new Error(i18n().t("locations.profiles.error.deletedElsewhere"));
        }
        return upsertProfile(fresh, mergeEditedProfile(existing, input, base));
      }
      const id = generateProfileId(
        input.name,
        fresh.map((p) => p.id),
      );
      return upsertProfile(fresh, { ...input, id });
    });

  const remove = (profileId: string): Promise<Profile[]> =>
    mutate((fresh) => deleteProfile(fresh, profileId));

  const move = (profileId: string, delta: -1 | 1): Promise<Profile[]> =>
    mutateOptimistic(
      (current) => moveProfileById(current, profileId, delta),
      (fresh) => moveProfileById(fresh, profileId, delta),
    );

  const moveTo = (profileId: string, toIndex: number): Promise<Profile[]> =>
    mutateOptimistic(
      (current) => moveProfileToIndex(current, profileId, toIndex),
      (fresh) => moveProfileToIndex(fresh, profileId, toIndex),
    );

  const markStale = () => {
    staleConfig = getStore()?.config() ?? null;
    setStale(true);
  };

  const reset = () => {
    staleConfig = null;
    setStale(false);
    setOptimistic(null);
  };

  const handle: HostProfiles = {
    list,
    loaded,
    error,
    refresh,
    save,
    remove,
    move,
    moveTo,
  };

  return {
    handle,
    markStale,
    reset,
  };
}

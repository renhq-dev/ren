import { batch, createSignal, type Accessor } from "solid-js";
import type { RenApi } from "@ren/client";
import { errorText } from "../errorText";
import {
  deleteProfile,
  generateProfileId,
  mergeEditedProfile,
  moveProfileById,
  normalizeProfiles,
  serializeProfile,
  upsertProfile,
  type Profile,
} from "../harnesses/profiles";
import { subscribeScopedEvent, type ManagedSub } from "./client";

export type ProfileInput = Omit<Profile, "id" | "icon" | "color" | "extra"> & { id?: string };

export interface HostProfiles {
  list: Accessor<Profile[]>;
  loaded: Accessor<boolean>;
  error: Accessor<string | null>;
  refresh: () => Promise<Profile[]>;
  save: (input: ProfileInput, base?: Profile | null) => Promise<Profile[]>;
  remove: (profileId: string) => Promise<Profile[]>;
  move: (profileId: string, delta: -1 | 1) => Promise<Profile[]>;
}

type SerializedProfiles = NonNullable<Parameters<RenApi["config"]["patch"]>[0]["agentProfiles"]>;

const fetchDaemonConfig = async (
  api: RenApi,
): Promise<{
  profiles: Profile[];
  providers?: Record<string, unknown>;
}> => {
  const res = await api.config.get();
  const cfg = res.config as Record<string, unknown> | undefined;
  const harnessConfigs =
    cfg && "providers" in cfg && cfg.providers && typeof cfg.providers === "object"
      ? (cfg.providers as Record<string, unknown>)
      : undefined;
  return {
    profiles: normalizeProfiles(res.config?.agentProfiles),
    ...(harnessConfigs ? { providers: harnessConfigs } : {}),
  };
};

export function createProfilesStore(
  connection: () => { api: RenApi } | null,
  onHarnessConfigs?: (harnessConfigs: Record<string, unknown> | undefined) => void,
) {
  const [profiles, setProfiles] = createSignal<Profile[]>([]);
  const [profilesLoaded, setProfilesLoaded] = createSignal(false);
  const [profilesError, setProfilesError] = createSignal<string | null>(null);
  let epoch = 0;
  let sub: ManagedSub | null = null;

  const commit = (next: Profile[]) => {
    batch(() => {
      setProfiles(next);
      setProfilesLoaded(true);
      setProfilesError(null);
    });
  };

  const capture = async (api: RenApi): Promise<() => void> => {
    const start = epoch;
    try {
      const fetched = await fetchDaemonConfig(api);
      return () => {
        if (epoch === start) {
          commit(fetched.profiles);
          if (fetched.providers !== undefined) onHarnessConfigs?.(fetched.providers);
        }
      };
    } catch (err) {
      const message = errorText(err);
      return () => {
        if (epoch === start) setProfilesError(message);
      };
    }
  };

  const refresh = async (): Promise<Profile[]> => {
    const conn = connection();
    if (!conn) throw new Error("Not connected");
    const start = epoch;
    try {
      const fetched = await fetchDaemonConfig(conn.api);
      if (connection() !== conn) return profiles();
      if (epoch === start) {
        commit(fetched.profiles);
        if (fetched.providers !== undefined) onHarnessConfigs?.(fetched.providers);
      }
      return fetched.profiles;
    } catch (err) {
      setProfilesError(errorText(err));
      throw err;
    }
  };

  const mutate = async (change: (fresh: Profile[]) => Profile[]): Promise<Profile[]> => {
    const conn = connection();
    if (!conn) throw new Error("Not connected");
    const { profiles: fresh } = await fetchDaemonConfig(conn.api);
    const prevById = new Map(fresh.map((p) => [p.id, p]));
    const serialized = change(fresh).map((p) =>
      serializeProfile(p, prevById.get(p.id)),
    ) as SerializedProfiles;
    const res = await conn.api.config.patch({ agentProfiles: serialized });
    const saved = normalizeProfiles(res.config?.agentProfiles);
    epoch++;
    commit(saved);
    return saved;
  };

  const save = (input: ProfileInput, base?: Profile | null): Promise<Profile[]> =>
    mutate((fresh) => {
      if (input.id) {
        const existing = fresh.find((p) => p.id === input.id);
        if (!existing) {
          throw new Error("This profile was deleted on another device.");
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
    mutate((fresh) => moveProfileById(fresh, profileId, delta));

  const observe = (api: RenApi, isCurrent: () => boolean) => {
    if (sub) return;
    const managed = subscribeScopedEvent(
      api,
      "status.daemon_config_changed",
      (msg) => {
        if (!isCurrent() || msg.type !== "status") return;
        const payload = msg.payload as unknown as Record<string, unknown> | undefined;
        if (!payload || payload.status !== "daemon_config_changed") return;
        const cfg = payload.config as Record<string, unknown> | undefined;
        if (!cfg) return;
        if ("providers" in cfg) {
          const harnessConfigs =
            cfg.providers && typeof cfg.providers === "object"
              ? (cfg.providers as Record<string, unknown>)
              : undefined;
          onHarnessConfigs?.(harnessConfigs);
        }
        if (!("agentProfiles" in cfg)) return;
        epoch++;
        commit(normalizeProfiles(cfg.agentProfiles));
      },
      () => {
        if (!isCurrent()) return;
        if (sub === managed) sub = null;
      },
    );
    sub = managed;
  };

  const release = () => {
    if (!sub) return;
    sub.release();
    sub = null;
  };

  const markStale = () => setProfilesLoaded(false);

  const reset = () => {
    setProfilesLoaded(false);
    setProfilesError(null);
  };

  const handle: HostProfiles = {
    list: profiles,
    loaded: profilesLoaded,
    error: profilesError,
    refresh,
    save,
    remove,
    move,
  };

  return {
    handle,
    capture,
    observe,
    release,
    markStale,
    reset,
  };
}

import type { HostAdd, HostDirectory, HostSummary, HostUpdate, RenProject } from "@ren/client";
import type { ProjectLocationDefaults } from "../sidebar/sidebar";
import type { ProjectDefault } from "@ren/protocol/ren/sidebar";
import type { SchedulesClient } from "../daemon/client";
import type { DaemonConnState, HostProfiles, RenDaemonClient } from "../daemon/daemon";
import type { PeerChannel } from "../daemon/hostPool";
import type { HostOption } from "../daemon/hostOptions";
import type { Profile } from "../daemon/profileRecords";
import type { RegisteredAlternateAccount } from "../harnesses/accountRegistry";
import type { HarnessCatalogEntry } from "../harnesses/models";
import type { HarnessesEntryTarget } from "../threads/threadDialogs";
import type { InstructionsTargetRequest } from "./instructionsStore";

export type GeneralEntryPage = "dictation";
export type HostsEntryPage = "remote-access";
export type ProfilesEntryPage = "new-profile";
export type HarnessesEntryPage = HarnessesEntryTarget;

export type AppSettingsEntryPage =
  | { tab: "general"; page: GeneralEntryPage }
  | { tab: "hosts"; page: HostsEntryPage }
  | { tab: "instructions"; page: InstructionsTargetRequest };

export type HostSettingsEntryPage =
  | { tab: "profiles"; page: ProfilesEntryPage }
  | { tab: "harnesses"; page: HarnessesEntryPage };

export type SettingsEntryPage = AppSettingsEntryPage | HostSettingsEntryPage;

export interface ProjectDefaults extends ProjectLocationDefaults {
  clearProjectDefaults: (projectId: string) => void;
  harnesses: Record<string, ProjectDefault>;
  setHarness: (projectId: string, value: ProjectDefault | null) => void;
}

export interface SettingsHostScope {
  offlineNotice?: string | null;
  catalogLoaded?: boolean;
  value: string;
  isRemote: boolean;
  options: readonly HostOption[];
  onChange: (hostId: string) => void;
}

export interface HostsSettingsData {
  loaded: boolean;
  primaryHost: HostDirectory["self"] | null;
  hosts: readonly HostSummary[];
  onAddHost: (input: HostAdd) => Promise<HostSummary>;
  onUpdateHost: (registrationId: string, patch: HostUpdate) => Promise<HostSummary>;
  onRemoveHost: (registrationId: string) => Promise<void>;
  getHostChannel?: (
    serverId: string,
  ) => Pick<PeerChannel, "client" | "threadsAuthoritative" | "locationsAuthoritative"> | null;
}

export interface ProfilesSettingsData {
  client: RenDaemonClient | null;
  connState: DaemonConnState;
  defaultCwd: string;
  profiles: HostProfiles;
  harnessCatalog: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly RegisteredAlternateAccount[];
}

export interface SchedulesSettingsData {
  client: SchedulesClient | null;
  clientEpoch: number;
  connState: DaemonConnState;
  harnessCatalog: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly RegisteredAlternateAccount[];
  profiles: readonly Profile[];
  projects: readonly RenProject[];
  hostId: string | null;
  readFile: RenDaemonClient["readFile"] | null;
  canOpenThread: (threadId: string) => boolean;
  onReconnect: () => void;
  onOpenThread: (threadId: string) => void;
}

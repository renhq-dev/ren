import { lazy } from "solid-js";

export type SettingsTab =
  | "general"
  | "remote-access"
  | "hosts"
  | "harnesses"
  | "profiles"
  | "instructions"
  | "skills"
  | "schedules"
  | "projects";

export type SettingsView = SettingsTab | "index";

type SettingsGroupScope = "app" | "host";

export interface SettingsGroup {
  id: string;
  label: string;
  scope: SettingsGroupScope;
  tabs: ReadonlyArray<{ id: SettingsTab; label: string }>;
}

export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  {
    id: "app",
    label: "App",
    scope: "app",
    tabs: [
      { id: "general", label: "General" },
      { id: "remote-access", label: "Remote access" },
      { id: "hosts", label: "Hosts" },
    ],
  },
  {
    id: "threads",
    label: "Threads",
    scope: "host",
    tabs: [
      { id: "projects", label: "Projects" },
      { id: "harnesses", label: "Harnesses" },
      { id: "profiles", label: "Profiles" },
      { id: "schedules", label: "Schedules" },
    ],
  },
  {
    id: "guidance",
    label: "Guidance",
    scope: "host",
    tabs: [
      { id: "instructions", label: "Instructions" },
      { id: "skills", label: "Skills" },
    ],
  },
];

export const SETTINGS_TABS = SETTINGS_GROUPS.flatMap((group) => group.tabs);

export const settingsTabLabel = (view: SettingsView) =>
  SETTINGS_TABS.find((tab) => tab.id === view)?.label ?? "Settings";

export const isHostSettingsTab = (view: SettingsView) =>
  SETTINGS_GROUPS.some(
    (group) => group.scope === "host" && group.tabs.some((tab) => tab.id === view),
  );

export const loadHarnesses = () => import("./HarnessesSettings");
export const loadSystem = () => import("../../lib/settings/systemWarm");
export const loadSchedules = () => import("./schedules/SchedulesSettings");

export const SETTINGS_PAGES = {
  general: lazy(() => import("./GeneralSettings")),
  "remote-access": lazy(() => import("./RemoteAccessSettings")),
  hosts: lazy(() => import("./HostsSettings")),
  harnesses: lazy(loadHarnesses),
  profiles: lazy(() => import("./ProfilesSettings")),
  instructions: lazy(() => import("./InstructionsSettings")),
  skills: lazy(() => import("./SkillsSettings")),
  schedules: lazy(loadSchedules),
  projects: lazy(() => import("./ProjectsSettings")),
} satisfies Record<SettingsTab, { preload: () => Promise<unknown> }>;

export const preloadSettings = () =>
  Promise.all(Object.values(SETTINGS_PAGES).map((page) => page.preload()));

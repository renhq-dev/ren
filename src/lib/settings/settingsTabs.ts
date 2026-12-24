export type SettingsTab =
  | "general"
  | "instructions"
  | "hosts"
  | "harnesses"
  | "profiles"
  | "projects"
  | "skills"
  | "schedules";

export type SettingsUtilityView = "shortcuts" | "about";

export type SettingsPage = SettingsTab | SettingsUtilityView;

export type SettingsView = SettingsPage | "index";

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
      { id: "instructions", label: "Instructions" },
      { id: "hosts", label: "Hosts" },
    ],
  },
  {
    id: "host",
    label: "Host",
    scope: "host",
    tabs: [
      { id: "harnesses", label: "Harnesses" },
      { id: "profiles", label: "Profiles" },
      { id: "projects", label: "Projects" },
      { id: "skills", label: "Skills" },
      { id: "schedules", label: "Schedules" },
    ],
  },
];

export const SETTINGS_TABS = SETTINGS_GROUPS.flatMap((group) => group.tabs);

const UTILITY_LABELS: Readonly<Record<SettingsUtilityView, string>> = {
  shortcuts: "Keyboard shortcuts",
  about: "About ren",
};

export const settingsTabLabel = (view: SettingsView) =>
  SETTINGS_TABS.find((tab) => tab.id === view)?.label ??
  (view in UTILITY_LABELS ? UTILITY_LABELS[view as SettingsUtilityView] : "Settings");

export const isHostSettingsTab = (view: SettingsView) =>
  SETTINGS_GROUPS.some(
    (group) => group.scope === "host" && group.tabs.some((tab) => tab.id === view),
  );

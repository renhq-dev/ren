const APP_TABS = [
  { id: "general", label: "General" },
  { id: "instructions", label: "Instructions" },
  { id: "hosts", label: "Hosts" },
] as const;

const HOST_TABS = [
  { id: "harnesses", label: "Harnesses" },
  { id: "profiles", label: "Profiles" },
  { id: "projects", label: "Projects" },
  { id: "skills", label: "Skills" },
  { id: "schedules", label: "Schedules" },
] as const;

const UTILITY_VIEWS = [
  { id: "shortcuts", label: "Keyboard shortcuts" },
  { id: "about", label: "About ren" },
] as const;

type AppSettingsTab = (typeof APP_TABS)[number]["id"];
type HostSettingsTab = (typeof HOST_TABS)[number]["id"];
export type SettingsTab = AppSettingsTab | HostSettingsTab;
type SettingsUtilityView = (typeof UTILITY_VIEWS)[number]["id"];
export type AppSettingsPage = AppSettingsTab | SettingsUtilityView;
export type HostSettingsPage = HostSettingsTab;
export type SettingsPage = AppSettingsPage | HostSettingsPage;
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
    tabs: APP_TABS,
  },
  {
    id: "host",
    label: "Host",
    scope: "host",
    tabs: HOST_TABS,
  },
];

export const SETTINGS_TABS = SETTINGS_GROUPS.flatMap((group) => group.tabs);

export const SETTINGS_PAGE_IDS: readonly SettingsPage[] = [
  ...APP_TABS.map((tab) => tab.id),
  ...HOST_TABS.map((tab) => tab.id),
  ...UTILITY_VIEWS.map((view) => view.id),
];

const HOST_TAB_IDS = new Set<string>(HOST_TABS.map((tab) => tab.id));

const PAGE_LABELS = new Map<SettingsPage, string>([
  ...APP_TABS.map((tab) => [tab.id, tab.label] as const),
  ...HOST_TABS.map((tab) => [tab.id, tab.label] as const),
  ...UTILITY_VIEWS.map((view) => [view.id, view.label] as const),
]);

export const settingsTabLabel = (view: SettingsView) =>
  view === "index" ? "Settings" : (PAGE_LABELS.get(view) ?? "Settings");

export const settingsPageLoadingName = (page: SettingsPage) =>
  page === "general" ? "general settings" : settingsTabLabel(page).toLowerCase();

export const isHostSettingsTab = (view: SettingsView): view is HostSettingsPage =>
  HOST_TAB_IDS.has(view);

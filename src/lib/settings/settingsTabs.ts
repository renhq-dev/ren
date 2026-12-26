import { getActiveTranslator } from "../i18n/messages.ts";

type SettingsNavLabelKey =
  | "settings.nav.general"
  | "settings.nav.instructions"
  | "settings.nav.hosts"
  | "settings.nav.harnesses"
  | "settings.nav.profiles"
  | "settings.nav.projects"
  | "settings.nav.skills"
  | "settings.nav.schedules"
  | "settings.nav.shortcuts"
  | "settings.nav.about";

type SettingsLoadingKey =
  | "settings.nav.loadingName.general"
  | "settings.nav.loadingName.instructions"
  | "settings.nav.loadingName.hosts"
  | "settings.nav.loadingName.harnesses"
  | "settings.nav.loadingName.profiles"
  | "settings.nav.loadingName.projects"
  | "settings.nav.loadingName.skills"
  | "settings.nav.loadingName.schedules"
  | "settings.nav.loadingName.shortcuts"
  | "settings.nav.loadingName.about";

type SettingsTabSpec<Id extends string, Key extends SettingsNavLabelKey> = {
  readonly id: Id;
  readonly labelKey: Key;
};

const APP_TABS = [
  { id: "general", labelKey: "settings.nav.general" },
  { id: "instructions", labelKey: "settings.nav.instructions" },
  { id: "hosts", labelKey: "settings.nav.hosts" },
] as const satisfies readonly SettingsTabSpec<string, SettingsNavLabelKey>[];

const HOST_TABS = [
  { id: "harnesses", labelKey: "settings.nav.harnesses" },
  { id: "profiles", labelKey: "settings.nav.profiles" },
  { id: "projects", labelKey: "settings.nav.projects" },
  { id: "skills", labelKey: "settings.nav.skills" },
  { id: "schedules", labelKey: "settings.nav.schedules" },
] as const satisfies readonly SettingsTabSpec<string, SettingsNavLabelKey>[];

const UTILITY_VIEWS = [
  { id: "shortcuts", labelKey: "settings.nav.shortcuts" },
  { id: "about", labelKey: "settings.nav.about" },
] as const satisfies readonly SettingsTabSpec<string, SettingsNavLabelKey>[];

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

const makeTab = <Id extends SettingsTab>(spec: {
  readonly id: Id;
  readonly labelKey: SettingsNavLabelKey;
}) => ({
  id: spec.id,
  get label() {
    return getActiveTranslator().t(spec.labelKey);
  },
});

const APP_TAB_ITEMS = APP_TABS.map(makeTab);
const HOST_TAB_ITEMS = HOST_TABS.map(makeTab);

export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  {
    id: "app",
    get label() {
      return getActiveTranslator().t("settings.nav.group.app");
    },
    scope: "app",
    tabs: APP_TAB_ITEMS,
  },
  {
    id: "host",
    get label() {
      return getActiveTranslator().t("settings.nav.group.host");
    },
    scope: "host",
    tabs: HOST_TAB_ITEMS,
  },
];

export const SETTINGS_TABS = SETTINGS_GROUPS.flatMap((group) => group.tabs);

export const SETTINGS_PAGE_IDS: readonly SettingsPage[] = [
  ...APP_TABS.map((tab) => tab.id),
  ...HOST_TABS.map((tab) => tab.id),
  ...UTILITY_VIEWS.map((view) => view.id),
];

const HOST_TAB_IDS = new Set<string>(HOST_TABS.map((tab) => tab.id));

const PAGE_LABEL_KEYS = new Map<SettingsPage, SettingsNavLabelKey>([
  ...APP_TABS.map((tab) => [tab.id, tab.labelKey] as const),
  ...HOST_TABS.map((tab) => [tab.id, tab.labelKey] as const),
  ...UTILITY_VIEWS.map((view) => [view.id, view.labelKey] as const),
]);

const PAGE_LOADING_KEYS: Readonly<Record<SettingsPage, SettingsLoadingKey>> = {
  general: "settings.nav.loadingName.general",
  instructions: "settings.nav.loadingName.instructions",
  hosts: "settings.nav.loadingName.hosts",
  harnesses: "settings.nav.loadingName.harnesses",
  profiles: "settings.nav.loadingName.profiles",
  projects: "settings.nav.loadingName.projects",
  skills: "settings.nav.loadingName.skills",
  schedules: "settings.nav.loadingName.schedules",
  shortcuts: "settings.nav.loadingName.shortcuts",
  about: "settings.nav.loadingName.about",
};

export const settingsTabLabel = (view: SettingsView) => {
  const tr = getActiveTranslator();
  if (view === "index") return tr.t("settings.nav.settings");
  const key = PAGE_LABEL_KEYS.get(view);
  return key ? tr.t(key) : tr.t("settings.nav.settings");
};

export const settingsPageLoadingName = (page: SettingsPage) =>
  getActiveTranslator().t(PAGE_LOADING_KEYS[page]);

export const isHostSettingsTab = (view: SettingsView): view is HostSettingsPage =>
  HOST_TAB_IDS.has(view);

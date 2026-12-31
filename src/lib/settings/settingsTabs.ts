import { getActiveTranslator } from "../i18n/messages.ts";

const APP_TABS = ["general", "instructions", "hosts"] as const;
const HOST_TABS = ["harnesses", "profiles", "projects", "skills", "schedules"] as const;
const UTILITY_VIEWS = ["shortcuts", "about"] as const;

export type HostSettingsPage = (typeof HOST_TABS)[number];
export type AppSettingsPage = (typeof APP_TABS)[number] | (typeof UTILITY_VIEWS)[number];
export const SETTINGS_GROUPS = { app: APP_TABS, host: HOST_TABS, more: UTILITY_VIEWS };
export const SETTINGS_TABS = [...APP_TABS, ...HOST_TABS] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];
export const SETTINGS_PAGE_IDS = [...SETTINGS_TABS, ...UTILITY_VIEWS] as const;
export type SettingsPage = (typeof SETTINGS_PAGE_IDS)[number];
export type SettingsView = SettingsPage | "index";

export const settingsTabLabel = (view: SettingsView) =>
  getActiveTranslator().t(view === "index" ? "settings.nav.settings" : `settings.nav.${view}`);

export const settingsPageLoadingName = (page: SettingsPage) =>
  getActiveTranslator().t(`settings.nav.loadingName.${page}`);

export const isHostSettingsTab = (view: SettingsView): view is HostSettingsPage =>
  HOST_TABS.some((id) => id === view);

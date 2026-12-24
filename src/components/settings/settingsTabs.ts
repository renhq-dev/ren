import { lazy } from "solid-js";
import type { SettingsPage } from "../../lib/settings/settingsTabs";

export const loadHarnesses = () => import("./HarnessesSettings");
export const loadSystem = () => import("../../lib/settings/systemWarm");
export const loadSchedules = () => import("./schedules/SchedulesSettings");

export const SETTINGS_PAGES = {
  general: lazy(() => import("./GeneralSettings")),
  instructions: lazy(() => import("./InstructionsSettings")),
  hosts: lazy(() => import("./HostsSettings")),
  harnesses: lazy(loadHarnesses),
  profiles: lazy(() => import("./ProfilesSettings")),
  projects: lazy(() => import("./ProjectsSettings")),
  skills: lazy(() => import("./SkillsSettings")),
  schedules: lazy(loadSchedules),
  shortcuts: lazy(() => import("./ShortcutsView")),
  about: lazy(() => import("./AboutView")),
} satisfies Record<SettingsPage, { preload: () => Promise<unknown> }>;

const SETTINGS_PRELOAD_PRIORITY: readonly SettingsPage[] = ["general", "harnesses"];

export const SETTINGS_PRELOADERS: readonly (() => Promise<unknown>)[] = [
  ...SETTINGS_PRELOAD_PRIORITY,
  ...(Object.keys(SETTINGS_PAGES) as SettingsPage[]).filter(
    (page) => !SETTINGS_PRELOAD_PRIORITY.includes(page),
  ),
].map((page) => () => SETTINGS_PAGES[page].preload());

export const preloadSettings = () =>
  Promise.all(Object.values(SETTINGS_PAGES).map((page) => page.preload()));

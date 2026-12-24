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

export const preloadSettings = () =>
  Promise.all(Object.values(SETTINGS_PAGES).map((page) => page.preload()));

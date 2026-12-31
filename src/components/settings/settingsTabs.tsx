import type { JSX } from "@solidjs/web";
import { lazy, type Component } from "solid-js";
import CalendarClock from "@lucide/solid/icons/calendar-clock";
import Folder from "@lucide/solid/icons/folder";
import Info from "@lucide/solid/icons/info";
import Keyboard from "@lucide/solid/icons/keyboard";
import Layers from "@lucide/solid/icons/layers";
import Puzzle from "@lucide/solid/icons/puzzle";
import ScrollText from "@lucide/solid/icons/scroll-text";
import Server from "@lucide/solid/icons/server";
import SlidersHorizontal from "@lucide/solid/icons/sliders-horizontal";
import SquareCode from "@lucide/solid/icons/square-code";
import type { ApiKeyHarness } from "@ren/protocol/ren/credentials";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import type { SignInAccountRequest } from "../../lib/threads/threadDialogs";
import type { AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { AppUpdatesStore } from "../../lib/platform/appUpdates";
import type { SchedulesStore } from "../../lib/settings/schedulesStore";
import type { RegisterCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import type {
  AppSettingsEntryPage,
  GeneralEntryPage,
  HarnessesEntryPage,
  HostSettingsEntryPage,
  HostsEntryPage,
  HostsSettingsData,
  ProfilesEntryPage,
  ProfilesSettingsData,
  ProjectDefaults,
  SchedulesSettingsData,
  SettingsEntryPage,
} from "../../lib/settings/settingsData";
import {
  isHostSettingsTab,
  SETTINGS_PAGE_IDS,
  type AppSettingsPage,
  type HostSettingsPage,
  type SettingsPage,
  type SettingsView,
} from "../../lib/settings/settingsTabs";
import type { ApiKeyStore } from "../../lib/usage/apiKeyStore";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";

export type {
  AppSettingsEntryPage,
  GeneralEntryPage,
  HarnessesEntryPage,
  HostSettingsEntryPage,
  HostsEntryPage,
  ProfilesEntryPage,
  ProjectDefaults,
  SettingsEntryPage,
};

type AppEntryPageFor<T extends AppSettingsEntryPage["tab"]> = Extract<
  AppSettingsEntryPage,
  { tab: T }
>["page"];

type HostEntryPageFor<T extends HostSettingsEntryPage["tab"]> = Extract<
  HostSettingsEntryPage,
  { tab: T }
>["page"];

export const isHostEntryPage = (entry: SettingsEntryPage): entry is HostSettingsEntryPage =>
  isHostSettingsTab(entry.tab);

const appEntryPageFor = <T extends AppSettingsEntryPage["tab"]>(
  entry: AppSettingsEntryPage | null,
  tab: T,
) => (entry?.tab === tab ? entry.page : null) as AppEntryPageFor<T> | null;

const hostEntryPageFor = <T extends HostSettingsEntryPage["tab"]>(
  entry: HostSettingsEntryPage | null,
  tab: T,
) => (entry?.tab === tab ? entry.page : null) as HostEntryPageFor<T> | null;

export type { SignInAccountRequest };

export interface AdminSettingsProps {
  client: RenDaemonClient | null;
  connected: boolean;
  onRegisterCloseGuard: RegisterCloseGuard;
}

type SettingsNavIcon = Component<{
  size: number;
  strokeWidth: number;
  "aria-hidden": "true";
}>;

interface LazySettingsComponent {
  preload: () => Promise<unknown>;
}

interface SettingsPageInputs {
  readonly isMobile: boolean;
  readonly onEntryPageShown: () => void;
  readonly onRequestDialogClose: () => void;
}

export interface AppSettingsInputs extends SettingsPageInputs {
  readonly primaryClient: RenDaemonClient | null;
  readonly primaryConnected: boolean;
  readonly primaryHarnessCatalog: readonly HarnessCatalogEntry[];
  readonly hosts: HostsSettingsData;
  readonly appUpdates: AppUpdatesStore;
  readonly onShowUpdateInSidebar: () => void;
}

export interface AppSettingsPageDeps extends AppSettingsInputs {
  readonly entryPage: AppSettingsEntryPage | null;
  readonly onNavigateTab: (tab: SettingsView) => void;
  readonly onWhatsNewViewed: () => void;
  readonly onRegisterCloseGuard: RegisterCloseGuard;
}

export interface HostSettingsInputs extends SettingsPageInputs {
  readonly projectDefaults: ProjectDefaults | null;
  readonly harnessCatalog: readonly HarnessCatalogEntry[];
  readonly alternateAccounts: readonly AlternateAccount[];
  readonly usageReports: readonly UsageReportEntry[];
  readonly profiles: ProfilesSettingsData;
  readonly onAccountsChanged: () => void | Promise<void>;
}

export interface HostSettingsPageDeps extends HostSettingsInputs, Readonly<AdminSettingsProps> {
  readonly isActiveHost: boolean;
  readonly hostId: string | null;
  readonly isRemote: boolean;
  readonly remoteHostLabel: string | null;
  readonly panelEl: () => HTMLElement | undefined;
  readonly instructionsCatalog: readonly HarnessCatalogEntry[] | undefined;
  readonly apiKeys: Record<ApiKeyHarness, ApiKeyStore> | undefined;
  readonly schedulesData: SchedulesSettingsData;
  readonly keepSchedulesStore: (create: () => SchedulesStore) => SchedulesStore;
  readonly entryPage: HostSettingsEntryPage | null;
  readonly onSignInAccount: ((input: SignInAccountRequest) => void) | undefined;
  readonly onNavigateTab: (tab: SettingsView | HostSettingsEntryPage) => void;
}

interface SettingsPageDescriptor<T, Scope, Deps extends object> {
  readonly id: T;
  readonly scope: Scope;
  readonly icon: SettingsNavIcon;
  readonly component: LazySettingsComponent;
  readonly render: Component<Deps>;
}

export type AppSettingsPageDescriptor<T extends AppSettingsPage = AppSettingsPage> =
  SettingsPageDescriptor<T, "app", AppSettingsPageDeps>;

export type HostSettingsPageDescriptor<T extends HostSettingsPage = HostSettingsPage> =
  SettingsPageDescriptor<T, "host", HostSettingsPageDeps>;

export type SettingsPageRegistry = {
  readonly [K in AppSettingsPage]: AppSettingsPageDescriptor<K>;
} & {
  readonly [K in HostSettingsPage]: HostSettingsPageDescriptor<K>;
};

export const loadHarnesses = () => import("./HarnessesSettings");
export const loadSystem = () => import("../../lib/settings/systemWarm");
export const loadSchedules = () => import("./schedules/SchedulesSettings");

function defineAppPage<T extends AppSettingsPage, P extends object = Record<string, never>>(
  id: T,
  icon: SettingsNavIcon,
  load: () => Promise<{ default: Component<P> }>,
  render: (Page: Component<P>, deps: AppSettingsPageDeps) => JSX.Element,
): AppSettingsPageDescriptor<T> {
  const Page = lazy(load);
  return {
    id,
    scope: "app",
    icon,
    component: Page,
    render: (deps) => render(Page, deps),
  };
}

function defineHostPage<T extends HostSettingsPage, P extends object = Record<string, never>>(
  id: T,
  icon: SettingsNavIcon,
  load: () => Promise<{ default: Component<P> }>,
  render: (Page: Component<P>, deps: HostSettingsPageDeps) => JSX.Element,
): HostSettingsPageDescriptor<T> {
  const Page = lazy(load);
  return {
    id,
    scope: "host",
    icon,
    component: Page,
    render: (deps) => render(Page, deps),
  };
}

export const SETTINGS_PAGE_DESCRIPTORS = {
  general: defineAppPage(
    "general",
    SlidersHorizontal,
    () => import("./GeneralSettings"),
    (Page, deps) => (
      <Page
        client={deps.primaryClient}
        connected={deps.primaryConnected}
        harnessCatalog={deps.primaryHarnessCatalog}
        entryPage={appEntryPageFor(deps.entryPage, "general")}
        onEntryPageShown={deps.onEntryPageShown}
        onRequestDialogClose={deps.onRequestDialogClose}
        onRegisterCloseGuard={deps.onRegisterCloseGuard}
      />
    ),
  ),
  instructions: defineAppPage(
    "instructions",
    ScrollText,
    () => import("./InstructionsSettings"),
    (Page, deps) => (
      <Page
        client={deps.primaryClient}
        connected={deps.primaryConnected}
        onOpenHarnesses={() => deps.onNavigateTab("harnesses")}
        onOpenSkills={() => deps.onNavigateTab("skills")}
        harnessCatalog={deps.primaryHarnessCatalog}
        entryPage={appEntryPageFor(deps.entryPage, "instructions")}
        onEntryPageShown={deps.onEntryPageShown}
        onRegisterCloseGuard={deps.onRegisterCloseGuard}
        onRequestDialogClose={deps.onRequestDialogClose}
      />
    ),
  ),
  hosts: defineAppPage(
    "hosts",
    Server,
    () => import("./HostsSettings"),
    (Page, deps) => (
      <Page
        data={deps.hosts}
        primaryClient={deps.primaryClient}
        current={deps.appUpdates.current}
        shell={deps.appUpdates.shell}
        serverUpdateVersion={deps.appUpdates.serverUpdateVersion()}
        connected={deps.primaryConnected}
        isMobile={deps.isMobile}
        entryPage={appEntryPageFor(deps.entryPage, "hosts")}
        onEntryPageShown={deps.onEntryPageShown}
        onRegisterCloseGuard={deps.onRegisterCloseGuard}
        onRequestDialogClose={deps.onRequestDialogClose}
      />
    ),
  ),
  harnesses: defineHostPage("harnesses", SquareCode, loadHarnesses, (Page, deps) => (
    <Page
      client={deps.client}
      connected={deps.connected}
      hostLabel={deps.remoteHostLabel}
      accounts={deps.alternateAccounts}
      usageReports={deps.usageReports}
      apiKeys={deps.apiKeys}
      instructionsCatalog={deps.instructionsCatalog}
      syncGlobalRegistry={!deps.isRemote}
      entryPage={hostEntryPageFor(deps.entryPage, "harnesses")}
      onEntryPageShown={deps.onEntryPageShown}
      onOpenProfiles={() => deps.onNavigateTab("profiles")}
      onSignInAccount={deps.onSignInAccount}
      onAccountsChanged={deps.onAccountsChanged}
      onRegisterCloseGuard={deps.onRegisterCloseGuard}
      onRequestDialogClose={deps.onRequestDialogClose}
    />
  )),
  profiles: defineHostPage(
    "profiles",
    Layers,
    () => import("./ProfilesSettings"),
    (Page, deps) => (
      <Page
        {...deps.profiles}
        isMobile={deps.isMobile}
        entryPage={hostEntryPageFor(deps.entryPage, "profiles")}
        onEntryPageShown={deps.onEntryPageShown}
        onOpenInstructions={() => deps.onNavigateTab("instructions")}
        onRequestDialogClose={deps.onRequestDialogClose}
        onRegisterCloseGuard={deps.onRegisterCloseGuard}
      />
    ),
  ),
  projects: defineHostPage(
    "projects",
    Folder,
    () => import("./ProjectsSettings"),
    (Page, deps) => (
      <Page
        client={deps.client}
        connected={deps.connected}
        defaults={deps.projectDefaults}
        onNewProfile={() => deps.onNavigateTab({ tab: "profiles", page: "new-profile" })}
        harnessCatalog={deps.harnessCatalog}
        profiles={deps.profiles.profiles.list()}
        alternateAccounts={deps.alternateAccounts}
        allowBrowse={!deps.isRemote}
        isMobile={deps.isMobile}
        onRequestDialogClose={deps.onRequestDialogClose}
        onRegisterCloseGuard={deps.onRegisterCloseGuard}
      />
    ),
  ),
  skills: defineHostPage(
    "skills",
    Puzzle,
    () => import("./SkillsSettings"),
    (Page, deps) => (
      <Page
        client={deps.client}
        connected={deps.connected}
        harnessCatalog={deps.harnessCatalog}
        hostId={deps.hostId}
        onOpenInstructions={() => deps.onNavigateTab("instructions")}
        onRegisterCloseGuard={deps.onRegisterCloseGuard}
      />
    ),
  ),
  schedules: defineHostPage("schedules", CalendarClock, loadSchedules, (Page, deps) => (
    <Page
      {...deps.schedulesData}
      open={deps.isActiveHost}
      isMobile={deps.isMobile}
      panelEl={deps.panelEl}
      keepStore={deps.keepSchedulesStore}
      onRegisterCloseGuard={deps.onRegisterCloseGuard}
      onRequestDialogClose={deps.onRequestDialogClose}
    />
  )),
  shortcuts: defineAppPage(
    "shortcuts",
    Keyboard,
    () => import("./ShortcutsView"),
    (Page) => <Page />,
  ),
  about: defineAppPage(
    "about",
    Info,
    () => import("./AboutView"),
    (Page, deps) => (
      <Page
        appUpdates={deps.appUpdates}
        onShowUpdateInSidebar={deps.onShowUpdateInSidebar}
        onWhatsNewViewed={deps.onWhatsNewViewed}
      />
    ),
  ),
} satisfies SettingsPageRegistry;

const SETTINGS_PRELOAD_PRIORITY: readonly SettingsPage[] = ["general", "harnesses"];

export const SETTINGS_PRELOADERS: readonly (() => Promise<unknown>)[] = [
  ...SETTINGS_PRELOAD_PRIORITY,
  ...SETTINGS_PAGE_IDS.filter((page) => !SETTINGS_PRELOAD_PRIORITY.includes(page)),
].map((page) => () => SETTINGS_PAGE_DESCRIPTORS[page].component.preload());

export const preloadSettings = () =>
  Promise.all(Object.values(SETTINGS_PAGE_DESCRIPTORS).map((page) => page.component.preload()));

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
import { getActiveTranslator } from "../../lib/i18n/messages.ts";
import { ensureI18nNamespaces } from "../../lib/i18n/runtime";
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
import type {
  AppSettingsPage,
  HostSettingsPage,
  SettingsPage,
  SettingsView,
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

export const settingsPageLoadingName = (page: SettingsPage) =>
  getActiveTranslator().t(`settings.nav.loadingName.${page}`);

interface SettingsPageDescriptor<D extends object> {
  readonly icon: SettingsNavIcon;
  readonly loadingName: () => string;
  readonly preload: () => void;
  readonly render: Component<D>;
}

type SettingsPageRegistry = Record<AppSettingsPage, SettingsPageDescriptor<AppSettingsPageDeps>> &
  Record<HostSettingsPage, SettingsPageDescriptor<HostSettingsPageDeps>>;

const GeneralSettings = lazy(() => import("./GeneralSettings"));
const InstructionsSettings = lazy(() => import("./InstructionsSettings"));
const HostsSettings = lazy(() => import("./HostsSettings"));
const HarnessesSettings = lazy(async () => {
  const [mod] = await Promise.all([import("./HarnessesSettings"), ensureI18nNamespaces(["usage"])]);
  return mod;
});
const ProfilesSettings = lazy(() => import("./ProfilesSettings"));
const ProjectsSettings = lazy(() => import("./ProjectsSettings"));
const SkillsSettings = lazy(() => import("./SkillsSettings"));
const SchedulesSettings = lazy(async () => {
  const [mod] = await Promise.all([
    import("./schedules/SchedulesSettings"),
    ensureI18nNamespaces(["schedules"]),
  ]);
  return mod;
});
const ShortcutsView = lazy(() => import("./ShortcutsView"));
const AboutView = lazy(() => import("./AboutView"));

function definePage<D extends object, P extends object>(
  icon: SettingsNavIcon,
  Page: Component<P> & { preload: () => Promise<unknown> },
  page: SettingsPage,
  render: (Page: Component<P>, deps: D) => JSX.Element,
): SettingsPageDescriptor<D> {
  return {
    icon,
    loadingName: () => settingsPageLoadingName(page),
    preload: () => {
      void Page.preload().catch(() => {});
    },
    render: (deps) => render(Page, deps),
  };
}

export const SETTINGS_PAGE_DESCRIPTORS: SettingsPageRegistry = {
  general: definePage(SlidersHorizontal, GeneralSettings, "general", (Page, deps) => (
    <Page
      client={deps.primaryClient}
      connected={deps.primaryConnected}
      harnessCatalog={deps.primaryHarnessCatalog}
      entryPage={deps.entryPage?.tab === "general" ? deps.entryPage.page : null}
      onEntryPageShown={deps.onEntryPageShown}
      onRequestDialogClose={deps.onRequestDialogClose}
      onRegisterCloseGuard={deps.onRegisterCloseGuard}
    />
  )),
  instructions: definePage(ScrollText, InstructionsSettings, "instructions", (Page, deps) => (
    <Page
      client={deps.primaryClient}
      connected={deps.primaryConnected}
      onOpenHarnesses={() => deps.onNavigateTab("harnesses")}
      onOpenSkills={() => deps.onNavigateTab("skills")}
      harnessCatalog={deps.primaryHarnessCatalog}
      entryPage={deps.entryPage?.tab === "instructions" ? deps.entryPage.page : null}
      onEntryPageShown={deps.onEntryPageShown}
      onRegisterCloseGuard={deps.onRegisterCloseGuard}
      onRequestDialogClose={deps.onRequestDialogClose}
    />
  )),
  hosts: definePage(Server, HostsSettings, "hosts", (Page, deps) => (
    <Page
      data={deps.hosts}
      primaryClient={deps.primaryClient}
      current={deps.appUpdates.current}
      shell={deps.appUpdates.shell}
      fleet={deps.appUpdates.fleet}
      serverUpdateVersion={deps.appUpdates.serverUpdateVersion()}
      hostUpdate={deps.appUpdates.hostUpdate()}
      connected={deps.primaryConnected}
      isMobile={deps.isMobile}
      entryPage={deps.entryPage?.tab === "hosts" ? deps.entryPage.page : null}
      onEntryPageShown={deps.onEntryPageShown}
      onRegisterCloseGuard={deps.onRegisterCloseGuard}
      onRequestDialogClose={deps.onRequestDialogClose}
    />
  )),
  harnesses: definePage(SquareCode, HarnessesSettings, "harnesses", (Page, deps) => (
    <Page
      client={deps.client}
      connected={deps.connected}
      hostLabel={deps.remoteHostLabel}
      accounts={deps.alternateAccounts}
      usageReports={deps.usageReports}
      apiKeys={deps.apiKeys}
      instructionsCatalog={deps.instructionsCatalog}
      syncGlobalRegistry={!deps.isRemote}
      entryPage={deps.entryPage?.tab === "harnesses" ? deps.entryPage.page : null}
      onEntryPageShown={deps.onEntryPageShown}
      onOpenProfiles={() => deps.onNavigateTab("profiles")}
      onSignInAccount={deps.onSignInAccount}
      onAccountsChanged={deps.onAccountsChanged}
      onRegisterCloseGuard={deps.onRegisterCloseGuard}
      onRequestDialogClose={deps.onRequestDialogClose}
    />
  )),
  profiles: definePage(Layers, ProfilesSettings, "profiles", (Page, deps) => (
    <Page
      {...deps.profiles}
      isMobile={deps.isMobile}
      entryPage={deps.entryPage?.tab === "profiles" ? deps.entryPage.page : null}
      onEntryPageShown={deps.onEntryPageShown}
      onOpenInstructions={() => deps.onNavigateTab("instructions")}
      onRequestDialogClose={deps.onRequestDialogClose}
      onRegisterCloseGuard={deps.onRegisterCloseGuard}
    />
  )),
  projects: definePage(Folder, ProjectsSettings, "projects", (Page, deps) => (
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
  )),
  skills: definePage(Puzzle, SkillsSettings, "skills", (Page, deps) => (
    <Page
      client={deps.client}
      connected={deps.connected}
      harnessCatalog={deps.harnessCatalog}
      hostId={deps.hostId}
      onOpenInstructions={() => deps.onNavigateTab("instructions")}
      onRegisterCloseGuard={deps.onRegisterCloseGuard}
    />
  )),
  schedules: definePage(CalendarClock, SchedulesSettings, "schedules", (Page, deps) => (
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
  shortcuts: definePage(Keyboard, ShortcutsView, "shortcuts", (Page) => <Page />),
  about: definePage(Info, AboutView, "about", (Page, deps) => (
    <Page
      appUpdates={deps.appUpdates}
      onShowUpdateInSidebar={deps.onShowUpdateInSidebar}
      onOpenHosts={() => deps.onNavigateTab("hosts")}
      onWhatsNewViewed={deps.onWhatsNewViewed}
    />
  )),
};

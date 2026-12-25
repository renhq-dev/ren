import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  getOwner,
  Match,
  on,
  onCleanup,
  runWithOwner,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { PRIMARY_HOST_VALUE } from "../../lib/daemon/hostOptions";
import type { ApiKeyHarness } from "@ren/protocol/ren/credentials";
import type { ApiKeyStore } from "../../lib/usage/apiKeyStore";
import type { AppUpdatesStore } from "../../lib/platform/appUpdates";
import type { AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import { preloadSoon } from "../../lib/idle";
import type { InstructionsTargetRequest } from "../../lib/settings/instructionsStore";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import type { SchedulesStore } from "../../lib/settings/schedulesStore";
import type { RegisterCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import type { ProjectDefault } from "@ren/protocol/ren/sidebar";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import type { SchedulesSettingsData } from "./schedules/SchedulesSettings";
import type { HostsSettingsData } from "./HostsSettings";
import type { ProfilesSettingsData } from "./ProfilesSettings";
import { Dialog } from "../ui/Dialog";
import { DialogHeader, type Crumb } from "../ui/DialogHeader";
import { bindTrailSlide, createDialogTrail, DialogTrailContext } from "../ui/DialogTrail";
import { LazyBoundary } from "../ui/LazyBoundary";
import split from "../ui/SplitDialog.module.css";
import styles from "./SettingsDialog.module.css";
import {
  SettingsIndex,
  SettingsRail,
  type SettingsBadges,
  type SettingsHostScope,
} from "./SettingsNav";
import {
  isHostSettingsTab,
  settingsTabLabel,
  type SettingsPage,
  type SettingsTab,
  type SettingsView,
} from "../../lib/settings/settingsTabs";
import {
  loadSystem,
  loadHarnesses,
  loadSchedules,
  preloadSettings,
  SETTINGS_PAGES,
  SETTINGS_PRELOADERS,
} from "./settingsTabs";

export { type SettingsPage, type SettingsTab, type SettingsView };
export type GeneralEntryPage = "dictation";
export type HostsEntryPage = "remote-access";
export type ProfilesEntryPage = "new-profile";
export interface HarnessesEntryPage {
  harnessId: string;
  verifyAccountId?: string;
}
export type SettingsEntryPage =
  | { tab: "general"; page: GeneralEntryPage }
  | { tab: "hosts"; page: HostsEntryPage }
  | { tab: "profiles"; page: ProfilesEntryPage }
  | { tab: "harnesses"; page: HarnessesEntryPage }
  | { tab: "instructions"; page: InstructionsTargetRequest };
type EntryPageFor<T extends SettingsEntryPage["tab"]> = Extract<
  SettingsEntryPage,
  { tab: T }
>["page"];

export interface SignInAccountRequest {
  parentHarnessId: string;
  accountId: string;
  label: string;
  command: string;
  homeDir: string | null;
}

export interface ProjectDefaults {
  harnesses: Record<string, ProjectDefault>;
  setHarness: (projectId: string, value: ProjectDefault | null) => void;
}

export interface AdminSettingsProps {
  client: RenDaemonClient | null;
  connected: boolean;
  onRegisterCloseGuard: RegisterCloseGuard;
}

interface SettingsDialogProps extends AdminSettingsProps {
  open: boolean;
  isMobile: boolean;
  motion?: "none";
  tab: SettingsView;
  onTabChange: (tab: SettingsView) => void;
  onClose: () => void;
  getReturnFocusEl?: () => HTMLElement | null;
  restoreFocus?: boolean;
  onBeforeClose?: (
    reason: "escape" | "close",
    nextTab?: SettingsView | null,
    departing?: boolean,
  ) => boolean;
  projectDefaults: ProjectDefaults;
  harnessCatalog: readonly HarnessCatalogEntry[];
  primaryHarnessCatalog: readonly HarnessCatalogEntry[];
  alternateAccounts: readonly AlternateAccount[];
  usageReports: readonly UsageReportEntry[];
  apiKeys: Record<ApiKeyHarness, ApiKeyStore>;
  onSignInAccount: (input: SignInAccountRequest) => void;
  onAccountsChanged: () => void | Promise<void>;
  entryPage: SettingsEntryPage | null;
  onEntryPageShown: () => void;
  onRequestDialogClose: () => void;
  schedulesForHost: (hostKey: string) => SchedulesSettingsData;
  profiles: ProfilesSettingsData;
  hosts: HostsSettingsData;
  hostScope: SettingsHostScope | null;
  primaryClient: RenDaemonClient | null;
  primaryConnected: boolean;
  appUpdates: AppUpdatesStore;
  onShowUpdateInSidebar: () => void;
  onOpenWhatsNew?: () => void;
  onClick?: (e: MouseEvent) => void;
}

const {
  general: GeneralSettings,
  instructions: InstructionsSettings,
  hosts: HostsSettings,
  harnesses: HarnessesSettings,
  profiles: ProfilesSettings,
  projects: ProjectsSettings,
  skills: SkillsSettings,
  schedules: SchedulesSettings,
  shortcuts: ShortcutsView,
  about: AboutView,
} = SETTINGS_PAGES;

export function SettingsDialog(props: SettingsDialogProps) {
  const owner = getOwner();
  const trail = createDialogTrail();
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  const [schedulesStores, setSchedulesStores] = createSignal<ReadonlyMap<string, SchedulesStore>>(
    new Map(),
  );
  const hostScopeKey = () => props.hostScope?.value ?? PRIMARY_HOST_VALUE;
  const pageKey = createMemo(() => {
    if (props.tab === "index") return null;
    return isHostSettingsTab(props.tab) ? `${props.tab}:${hostScopeKey()}` : props.tab;
  });
  const pageName = () =>
    props.tab === "general" ? "general settings" : settingsTabLabel(props.tab).toLowerCase();
  const isRemoteHost = () => Boolean(props.hostScope?.isRemote);
  const remoteHostLabel = createMemo(() => {
    const scope = props.hostScope;
    if (!scope?.isRemote) return null;
    return scope.options.find((opt) => opt.value === scope.value)?.label ?? null;
  });
  const schedulesStore = () => schedulesStores().get(hostScopeKey()) ?? null;
  let contentEl: HTMLDivElement | undefined;
  let headerEl: HTMLDivElement | undefined;
  let hostScopeHadFocus = false;
  bindTrailSlide({
    host: panel,
    content: () => contentEl,
    place: () => {
      const depth = trail.steps().length;
      if (!props.isMobile) return { tab: props.tab, depth };
      return { tab: "settings", depth: props.tab === "index" ? 0 : depth + 1 };
    },
    open: () => props.open,
  });

  createEffect(() => {
    if (!props.open) trail.cancel();
  });

  createComputed(
    on(
      hostScopeKey,
      () => {
        hostScopeHadFocus =
          isHostSettingsTab(props.tab) && Boolean(contentEl?.contains(document.activeElement));
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      hostScopeKey,
      () => {
        if (!isHostSettingsTab(props.tab)) return;
        trail.cancel();
        if (!props.open || !hostScopeHadFocus) return;
        hostScopeHadFocus = false;
        if (!panel()?.contains(document.activeElement)) {
          moveFocus(props.isMobile ? backEl() : navRow(props.tab));
        }
      },
      { defer: true },
    ),
  );

  const keepSchedulesStore = (key: string, create: () => SchedulesStore) => {
    const kept = untrack(schedulesStores).get(key);
    if (kept) return kept;
    const store = runWithOwner(owner, create);
    if (!store) throw new Error("Failed to initialize schedules store");
    setSchedulesStores((prev) => {
      const next = new Map(prev);
      next.set(key, store);
      return next;
    });
    return store;
  };

  const current = () => trail.steps().at(-1);
  const busy = () => (current() ?? trail.root())?.busy?.() ?? false;
  const title = () => current()?.label() ?? settingsTabLabel(props.tab);
  const rootCrumbLabel = () => {
    const scope = props.hostScope;
    if (!scope || !isHostSettingsTab(props.tab)) return "Settings";
    return scope.options.find((option) => option.value === scope.value)?.label ?? "Settings";
  };
  const crumbs = createMemo<Crumb[]>(() => {
    const disabled = busy();
    const steps = trail.steps();
    const parents: Crumb[] = [];
    if (props.isMobile && props.tab !== "index") {
      parents.push({ label: rootCrumbLabel(), disabled, onSelect: () => requestTab("index") });
    }
    if (steps.length === 0) return parents;
    return [
      ...parents,
      {
        label: settingsTabLabel(props.tab),
        disabled,
        onSelect: (byKeyboard) => trail.backTo(0, byKeyboard),
      },
      ...steps.slice(0, -1).map((step, index) => ({
        label: step.label(),
        disabled,
        onSelect: (byKeyboard: boolean) => trail.backTo(index + 1, byKeyboard),
      })),
    ];
  });

  const badges = createMemo<SettingsBadges>(() => {
    const schedules = schedulesStore()?.schedules() ?? [];
    return {
      schedules: {
        live: schedules.some((schedule) => schedule.isRunning) ? "Running" : null,
      },
    };
  });

  for (const preload of SETTINGS_PRELOADERS) preloadSoon(preload);

  createEffect(() => {
    if (props.open) void preloadSettings().catch(() => {});
  });

  createEffect(() => {
    const primary = props.primaryClient;
    if (!props.primaryConnected || !primary) return;
    preloadSoon(() => loadSystem().then((mod) => mod.prime(primary)));
  });

  createEffect(() => {
    const client = props.client;
    const key = hostScopeKey();
    const remote = isRemoteHost();
    if (!props.open || !props.connected || !client) return;
    let live = true;
    const releases: Array<() => void> = [];
    void loadHarnesses()
      .then((mod) => {
        if (live) releases.push(mod.warm(client, { syncGlobalRegistry: !remote }));
      })
      .catch(() => {});
    void loadSchedules()
      .then((mod) => {
        if (live) {
          const data = props.schedulesForHost(key);
          keepSchedulesStore(key, () =>
            mod.openSchedulesStore(data, () => props.open && hostScopeKey() === key),
          );
        }
      })
      .catch(() => {});
    onCleanup(() => {
      live = false;
      for (const release of releases) release();
    });
  });

  const requestClose = (reason: "escape" | "close") => {
    const parent = reason === "escape" && props.isMobile && props.tab !== "index" ? "index" : null;
    if (props.onBeforeClose?.(reason, parent)) return;
    if (parent) props.onTabChange(parent);
    else props.onClose();
  };

  const requestTab = (tab: SettingsView) => {
    if (tab === props.tab || props.onBeforeClose?.("close", tab)) return;
    props.onTabChange(tab);
  };

  const dialogOpen = createMemo(() => props.open);
  const onShowUpdateInSidebar = createMemo(() => props.onShowUpdateInSidebar);
  const onOpenWhatsNew = createMemo(() => props.onOpenWhatsNew);
  const isDialogInteractive = () => {
    const panelEl = panel();
    return Boolean(
      dialogOpen() &&
      panelEl &&
      panelEl.dataset.catchable !== "true" &&
      !contentEl?.closest("[inert]"),
    );
  };
  const showUpdateInSidebar = () => {
    if (!isDialogInteractive()) return;
    onShowUpdateInSidebar()();
  };
  const openWhatsNew = () => {
    if (!isDialogInteractive()) return;
    onOpenWhatsNew()?.();
  };

  const navRow = (tab: SettingsView) =>
    panel()?.querySelector<HTMLElement>(
      `[data-settings-tab="${tab}"], [data-settings-utility="${tab}"]`,
    );
  const backEl = () => headerEl?.querySelector<HTMLElement>("[data-crumb-back]");
  const moveFocus = (target: HTMLElement | null | undefined) => {
    (target ?? panel())?.focus({ preventScroll: true });
    if (target?.dataset.settingsTab && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "nearest" });
    }
  };

  createEffect(
    on(
      () => props.tab,
      (tab, previous) => {
        const active = document.activeElement;
        if (!props.open || (active !== panel() && panel()?.contains(active))) return;
        if (tab === "index") moveFocus(previous && navRow(previous));
        else moveFocus(props.isMobile ? backEl() : null);
      },
      { defer: true },
    ),
  );

  let focused: Element | null = null;
  let crumbFocused = false;

  createComputed(
    on(
      () => props.isMobile,
      () => {
        focused = document.activeElement;
        crumbFocused =
          !!focused?.closest('[aria-label="Breadcrumb"]') && !!headerEl?.contains(focused);
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      () => props.isMobile,
      (mobile) => {
        if (!props.open || !focused || (focused.isConnected && !crumbFocused)) return;
        moveFocus((mobile || crumbFocused ? backEl() : null) ?? navRow(props.tab));
      },
      { defer: true },
    ),
  );

  const entryPageFor = <T extends SettingsEntryPage["tab"]>(tab: T) =>
    (props.entryPage?.tab === tab ? props.entryPage.page : null) as EntryPageFor<T> | null;

  createEffect(() => {
    const primary = props.primaryClient;
    if (!props.open || !props.primaryConnected || !primary) return;
    let live = true;
    let release: (() => void) | undefined;
    void loadSystem()
      .then((mod) => {
        if (live) release = mod.warm(primary);
      })
      .catch(() => {});
    onCleanup(() => {
      live = false;
      release?.();
    });
  });

  return (
    <Dialog
      when={props.open}
      sheet={props.isMobile}
      surface={props.isMobile ? "opaque" : "split"}
      motion={props.motion}
      data-settings-dialog=""
      expandForKeyboard
      returnFocus={props.getReturnFocusEl}
      restoreFocus={props.restoreFocus}
      class={`${styles.panel} ${props.isMobile ? styles.panelSheet : ""}`}
      aria-label={title()}
      ref={(el) => {
        setPanel(el);
        onCleanup(() => setPanel(undefined));
      }}
      onClick={(e) => props.onClick?.(e)}
      canDismiss={() => !busy()}
      requestDismiss={() => !props.onBeforeClose?.("close", null, true)}
      onClose={(reason) => requestClose(reason === "escape" ? "escape" : "close")}
    >
      {() => (
        <DialogTrailContext.Provider value={trail}>
          <div class={props.isMobile ? styles.body : split.split}>
            <Show when={!props.isMobile}>
              <SettingsRail
                view={props.tab}
                badges={badges()}
                hostScope={props.hostScope}
                disabled={busy()}
                onSelect={requestTab}
              />
            </Show>
            <div class={`${styles.stage} ${props.isMobile ? "" : split.pane}`}>
              <DialogHeader
                ref={(el) => {
                  headerEl = el;
                  trail.setHeader(el);
                }}
                title={title()}
                titleIcon={current()?.icon?.()}
                trail={crumbs()}
                closeLabel="Close settings"
                closeDisabled={busy()}
                action={(current() ?? trail.root())?.action?.()}
                class={props.isMobile ? undefined : split.paneHeader}
                onClose={() => requestClose("close")}
              />
              <div
                ref={(el) => {
                  contentEl = el;
                  onCleanup(() => {
                    contentEl = undefined;
                  });
                }}
                class={styles.content}
              >
                <Show
                  when={pageKey()}
                  keyed
                  fallback={
                    <SettingsIndex
                      badges={badges()}
                      hostScope={props.hostScope}
                      onSelect={requestTab}
                    />
                  }
                >
                  {(_pageKey) => {
                    const hostKey = untrack(hostScopeKey);
                    const name = untrack(pageName);
                    return (
                      <LazyBoundary title={`Couldn't load ${name}`} label={`Loading ${name}`}>
                        <Switch>
                          <Match when={props.tab === "general"}>
                            <GeneralSettings
                              client={props.primaryClient}
                              connected={props.primaryConnected}
                              harnessCatalog={props.primaryHarnessCatalog}
                              entryPage={entryPageFor("general")}
                              onEntryPageShown={props.onEntryPageShown}
                              onRequestDialogClose={props.onRequestDialogClose}
                              onRegisterCloseGuard={props.onRegisterCloseGuard}
                            />
                          </Match>
                          <Match when={props.tab === "projects"}>
                            <ProjectsSettings
                              client={props.client}
                              connected={props.connected}
                              defaults={props.projectDefaults}
                              harnessCatalog={props.harnessCatalog}
                              profiles={props.profiles.profiles.list()}
                              alternateAccounts={props.alternateAccounts}
                              allowBrowse={!props.hostScope?.isRemote}
                              isRemote={Boolean(props.hostScope?.isRemote)}
                              isMobile={props.isMobile}
                              onRequestDialogClose={props.onRequestDialogClose}
                              onRegisterCloseGuard={props.onRegisterCloseGuard}
                            />
                          </Match>
                          <Match when={props.tab === "schedules"}>
                            <SchedulesSettings
                              {...props.schedulesForHost(hostKey)}
                              open={props.open && hostScopeKey() === hostKey}
                              isMobile={props.isMobile}
                              panelEl={panel}
                              keepStore={(create) => keepSchedulesStore(hostKey, create)}
                              onRegisterCloseGuard={props.onRegisterCloseGuard}
                              onRequestDialogClose={props.onRequestDialogClose}
                            />
                          </Match>
                          <Match when={props.tab === "profiles"}>
                            <ProfilesSettings
                              {...props.profiles}
                              isMobile={props.isMobile}
                              entryPage={entryPageFor("profiles")}
                              onEntryPageShown={props.onEntryPageShown}
                              onOpenInstructions={() => requestTab("instructions")}
                              onRequestDialogClose={props.onRequestDialogClose}
                              onRegisterCloseGuard={props.onRegisterCloseGuard}
                            />
                          </Match>
                          <Match when={props.tab === "instructions"}>
                            <InstructionsSettings
                              client={props.primaryClient}
                              connected={props.primaryConnected}
                              onOpenHarnesses={() => requestTab("harnesses")}
                              onOpenSkills={() => requestTab("skills")}
                              harnessCatalog={props.primaryHarnessCatalog}
                              entryPage={entryPageFor("instructions")}
                              onEntryPageShown={props.onEntryPageShown}
                              onRegisterCloseGuard={props.onRegisterCloseGuard}
                              onRequestDialogClose={props.onRequestDialogClose}
                            />
                          </Match>
                          <Match when={props.tab === "skills"}>
                            <SkillsSettings
                              client={props.client}
                              connected={props.connected}
                              harnessCatalog={props.harnessCatalog}
                              hostId={props.hostScope?.isRemote ? props.hostScope.value : null}
                              onOpenInstructions={() => requestTab("instructions")}
                              onRegisterCloseGuard={props.onRegisterCloseGuard}
                            />
                          </Match>
                          <Match when={props.tab === "harnesses"}>
                            <HarnessesSettings
                              client={props.client}
                              connected={props.connected}
                              hostLabel={remoteHostLabel()}
                              accounts={props.alternateAccounts}
                              usageReports={isRemoteHost() ? [] : props.usageReports}
                              apiKeys={isRemoteHost() ? undefined : props.apiKeys}
                              instructionsCatalog={
                                isRemoteHost() ? undefined : props.primaryHarnessCatalog
                              }
                              syncGlobalRegistry={!isRemoteHost()}
                              entryPage={entryPageFor("harnesses")}
                              onEntryPageShown={props.onEntryPageShown}
                              onOpenProfiles={() => requestTab("profiles")}
                              onSignInAccount={isRemoteHost() ? undefined : props.onSignInAccount}
                              onAccountsChanged={props.onAccountsChanged}
                              onRegisterCloseGuard={props.onRegisterCloseGuard}
                              onRequestDialogClose={props.onRequestDialogClose}
                            />
                          </Match>
                          <Match when={props.tab === "hosts"}>
                            <HostsSettings
                              data={props.hosts}
                              primaryClient={props.primaryClient}
                              current={props.appUpdates.current}
                              shell={props.appUpdates.shell}
                              connected={props.primaryConnected}
                              isMobile={props.isMobile}
                              entryPage={entryPageFor("hosts")}
                              onEntryPageShown={props.onEntryPageShown}
                              onRegisterCloseGuard={props.onRegisterCloseGuard}
                              onRequestDialogClose={props.onRequestDialogClose}
                            />
                          </Match>
                          <Match when={props.tab === "shortcuts"}>
                            <ShortcutsView />
                          </Match>
                          <Match when={props.tab === "about"}>
                            <AboutView
                              appUpdates={props.appUpdates}
                              onShowUpdateInSidebar={showUpdateInSidebar}
                              onOpenWhatsNew={openWhatsNew}
                            />
                          </Match>
                        </Switch>
                      </LazyBoundary>
                    );
                  }}
                </Show>
              </div>
            </div>
          </div>
        </DialogTrailContext.Provider>
      )}
    </Dialog>
  );
}

import {
  createMemo,
  createRoot,
  createSignal,
  getOwner,
  lazy,
  onCleanup,
  runWithOwner,
  Show,
  untrack,
} from "solid-js";
import { PRIMARY_HOST_VALUE } from "../../lib/daemon/hostOptions";
import { t } from "../../lib/i18n/runtime";
import { preloadSoon, schedulePreload } from "../../lib/idle";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { ownedRef } from "../../lib/ownedRef";
import { bindHostResource } from "../../lib/settings/hostResource";
import type { SchedulesStore } from "../../lib/settings/schedulesStore";
import { bindSettingsDialogFocus } from "../../lib/settings/settingsDialogLifecycle";
import type { SchedulesSettingsData } from "./schedules/SchedulesSettings";
import { HostTag } from "../ui/HostTag";
import { NoticeAction } from "../ui/States";
import { Callout } from "../ui/Callout";
import { Dialog } from "../ui/Dialog";
import { DialogHeader, type Crumb } from "../ui/DialogHeader";
import { bindTrailSlide, createDialogTrail, DialogTrailContext } from "../ui/DialogTrail";
import { LazyBoundary } from "../ui/LazyBoundary";
import split from "../ui/SplitDialog.module.css";
import styles from "./SettingsDialog.module.css";
import parts from "./SettingsParts.module.css";
import type { SettingsBadges, SettingsHostScope } from "./SettingsNav";
import {
  isHostSettingsTab,
  settingsPageLoadingName,
  settingsTabLabel,
  type AppSettingsPage,
  type HostSettingsPage,
  type SettingsPage,
  type SettingsTab,
  type SettingsView,
} from "../../lib/settings/settingsTabs";
import {
  isHostEntryPage,
  loadHarnesses,
  loadSchedules,
  loadSystem,
  preloadSettings,
  SETTINGS_PAGE_DESCRIPTORS,
  SETTINGS_PRELOADERS,
  type AdminSettingsProps,
  type AppSettingsEntryPage,
  type AppSettingsInputs,
  type AppSettingsPageDeps,
  type GeneralEntryPage,
  type HarnessesEntryPage,
  type HostSettingsEntryPage,
  type HostSettingsInputs,
  type HostSettingsPageDeps,
  type HostsEntryPage,
  type ProfilesEntryPage,
  type ProjectDefaults,
  type SettingsEntryPage,
  type SignInAccountRequest,
} from "./settingsTabs";

export type {
  AdminSettingsProps,
  GeneralEntryPage,
  HarnessesEntryPage,
  HostsEntryPage,
  ProfilesEntryPage,
  ProjectDefaults,
  SettingsEntryPage,
  SettingsPage,
  SettingsTab,
  SettingsView,
  SignInAccountRequest,
};

const SettingsBody = lazy(() => import("./SettingsNav"));

type ActiveSettingsPage =
  | { readonly scope: "app"; readonly page: AppSettingsPage }
  | { readonly scope: "host"; readonly page: HostSettingsPage; readonly hostKey: string };

interface SettingsDialogProps extends AdminSettingsProps, AppSettingsInputs, HostSettingsInputs {
  open: boolean;
  motion?: "none" | undefined;
  tab: SettingsView;
  onTabChange: (tab: SettingsView | SettingsEntryPage) => void;
  onClose: () => void;
  getReturnFocusEl?: () => HTMLElement | null;
  restoreFocus?: boolean;
  onBeforeClose?: (
    reason: "escape" | "close",
    nextTab?: SettingsView | SettingsEntryPage | null,
    departing?: boolean,
  ) => boolean;
  apiKeys: NonNullable<HostSettingsPageDeps["apiKeys"]>;
  onSignInAccount: NonNullable<HostSettingsPageDeps["onSignInAccount"]>;
  entryPage: SettingsEntryPage | null;
  schedulesForHost: (hostKey: string) => SchedulesSettingsData;
  hostScope: SettingsHostScope | null;
  onWhatsNewViewed?: AppSettingsPageDeps["onWhatsNewViewed"] | undefined;
  onClick?: (e: MouseEvent) => void;
}

export function SettingsDialog(props: SettingsDialogProps) {
  let disposeSchedules: (() => void) | undefined;
  const keptSchedules = new Map<string, SchedulesStore>();
  const schedulesOwner = createRoot((dispose) => {
    disposeSchedules = dispose;
    return getOwner();
  });
  onCleanup(() => {
    keptSchedules.clear();
    disposeSchedules?.();
  });
  const trail = createDialogTrail();
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  const [schedulesStores, setSchedulesStores] = createSignal<ReadonlyMap<string, SchedulesStore>>(
    new Map(),
  );
  const hostScopeKey = createMemo(() => props.hostScope?.value ?? PRIMARY_HOST_VALUE);
  const activePage = createMemo<ActiveSettingsPage | null>(
    () => {
      const tab = props.tab;
      if (tab === "index") return null;
      if (isHostSettingsTab(tab)) {
        return { scope: "host", page: tab, hostKey: hostScopeKey() };
      }
      return { scope: "app", page: tab };
    },
    {
      equals: (prev, next) =>
        prev === next ||
        (prev !== null &&
          next !== null &&
          prev.page === next.page &&
          prev.scope === next.scope &&
          (prev.scope === "app" || (next.scope === "host" && prev.hostKey === next.hostKey))),
    },
  );
  const isRemoteHost = () => Boolean(props.hostScope?.isRemote);
  const remoteHostId = createMemo(() => (props.hostScope?.isRemote ? props.hostScope.value : null));
  const remoteHostLabel = createMemo(() => {
    const scope = props.hostScope;
    if (!scope?.isRemote) return null;
    return scope.options.find((opt) => opt.value === scope.value)?.label ?? null;
  });
  const hostUsageReports = createMemo(() => (isRemoteHost() ? [] : props.usageReports));
  const hostApiKeys = createMemo(() => (isRemoteHost() ? undefined : props.apiKeys));
  const hostInstructionsCatalog = createMemo(() =>
    isRemoteHost() ? undefined : props.primaryHarnessCatalog,
  );
  const hostSignInAccount = createMemo(() => (isRemoteHost() ? undefined : props.onSignInAccount));
  const appEntryPage = createMemo<AppSettingsEntryPage | null>(() => {
    const entry = props.entryPage;
    return entry && !isHostEntryPage(entry) ? entry : null;
  });
  const hostEntryPage = createMemo<HostSettingsEntryPage | null>(() => {
    const entry = props.entryPage;
    return entry && isHostEntryPage(entry) ? entry : null;
  });
  const schedulesStore = () => schedulesStores().get(hostScopeKey()) ?? null;
  let contentEl: HTMLDivElement | undefined;
  let headerEl: HTMLDivElement | undefined;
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

  bindSettingsDialogFocus({
    open: () => props.open,
    tab: () => props.tab,
    isMobile: () => props.isMobile,
    hostScopeKey,
    panel,
    header: () => headerEl,
    content: () => contentEl,
    cancelTrail: trail.cancel,
  });

  const keepSchedulesStore = (key: string, create: () => SchedulesStore) => {
    const kept = keptSchedules.get(key);
    if (kept) return kept;
    if (!schedulesOwner) throw new Error(t("settings.schedules.initStoreFailed"));
    const store = runWithOwner(schedulesOwner, create);
    keptSchedules.set(key, store);
    queueMicrotask(() => {
      if (keptSchedules.get(key) !== store) return;
      setSchedulesStores(new Map(keptSchedules));
    });
    return store;
  };

  const current = () => trail.steps().at(-1);
  const busy = () => (current() ?? trail.root())?.busy?.() ?? false;
  const title = () => current()?.label() ?? settingsTabLabel(props.tab);
  const rootCrumbLabel = () => {
    const scope = props.hostScope;
    if (!scope || !isHostSettingsTab(props.tab)) return t("settings.nav.settings");
    return (
      scope.options.find((option) => option.value === scope.value)?.label ??
      t("settings.nav.settings")
    );
  };
  const crumbs = createMemo<Crumb[]>(() => {
    const disabled = busy();
    const steps = trail.steps();
    const parents: Crumb[] = [];
    if (props.isMobile && props.tab !== "index") {
      parents.push({
        label: rootCrumbLabel(),
        noTranslate: Boolean(props.hostScope && isHostSettingsTab(props.tab)),
        disabled,
        onSelect: () => requestTab("index"),
      });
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
        live: schedules.some((schedule) => schedule.isRunning)
          ? t("settings.schedules.liveBadge")
          : null,
      },
    };
  });

  for (const preload of SETTINGS_PRELOADERS) preloadSoon(preload);
  preloadSoon(() => SettingsBody.preload());

  bindHostResource(
    () => props.open,
    () => {
      void preloadSettings().catch(() => {});
    },
  );

  bindHostResource(
    () => (props.primaryConnected ? props.primaryClient : null),
    (primary, isLive) =>
      schedulePreload(() =>
        loadSystem().then((mod) => {
          if (isLive()) mod.prime(primary);
        }),
      ),
  );

  const activeHostWarmTarget = createMemo(
    () =>
      props.open && props.connected && props.client
        ? { client: props.client, key: hostScopeKey(), remote: isRemoteHost() }
        : null,
    {
      equals: (a, b) =>
        a === b ||
        (a !== null &&
          b !== null &&
          a.client === b.client &&
          a.key === b.key &&
          a.remote === b.remote),
    },
  );
  bindHostResource(activeHostWarmTarget, ({ client, key, remote }, isLive) => {
    const releases: Array<() => void> = [];
    void loadHarnesses()
      .then((mod) => {
        if (isLive()) releases.push(mod.warm(client, { syncGlobalRegistry: !remote }));
      })
      .catch(() => {});
    void loadSchedules()
      .then((mod) => {
        if (isLive()) {
          const data = props.schedulesForHost(key);
          keepSchedulesStore(key, () =>
            mod.openSchedulesStore(data, () => props.open && hostScopeKey() === key),
          );
        }
      })
      .catch(() => {});
    return () => {
      for (const release of releases) release();
    };
  });

  bindHostResource(
    () => (props.open && props.primaryConnected ? props.primaryClient : null),
    (primary, isLive) => loadSystem().then((mod) => (isLive() ? mod.warm(primary) : undefined)),
  );

  const requestClose = (reason: "escape" | "close") => {
    const parent = reason === "escape" && props.isMobile && props.tab !== "index" ? "index" : null;
    if (props.onBeforeClose?.(reason, parent)) return;
    if (parent) props.onTabChange(parent);
    else props.onClose();
  };

  const requestTab = (tab: SettingsView | SettingsEntryPage) => {
    if (tab === props.tab || props.onBeforeClose?.("close", tab)) return;
    props.onTabChange(tab);
  };

  const dialogOpen = createMemo(() => props.open);
  const onShowUpdateInSidebar = createMemo(() => props.onShowUpdateInSidebar);
  const onWhatsNewViewed = createMemo(() => props.onWhatsNewViewed);
  const isDialogInteractive = () => {
    const panelEl = untrack(panel);
    return Boolean(
      untrack(dialogOpen) &&
      panelEl &&
      panelEl.dataset.catchable !== "true" &&
      !contentEl?.closest("[inert]"),
    );
  };
  const showUpdateInSidebar = () => {
    if (!isDialogInteractive()) return;
    untrack(onShowUpdateInSidebar)();
  };
  const markWhatsNewViewed = () => {
    if (!isDialogInteractive()) return;
    untrack(onWhatsNewViewed)?.();
  };

  return (
    <Dialog
      when={props.open}
      sheet={props.isMobile}
      surface={props.isMobile ? "opaque" : "split"}
      tone="canvas"
      motion={props.motion}
      data-settings-dialog=""
      expandForKeyboard
      returnFocus={props.getReturnFocusEl}
      restoreFocus={props.restoreFocus}
      class={`${styles.panel} ${props.isMobile ? styles.panelSheet : ""}`}
      aria-label={title()}
      onPanelChange={setPanel}
      onClick={(e) => props.onClick?.(e)}
      canDismiss={() => !busy()}
      requestDismiss={() => !props.onBeforeClose?.("close", null, true)}
      onClose={(reason) => requestClose(reason === "escape" ? "escape" : "close")}
    >
      {() => {
        const contentRef = ownedRef<HTMLDivElement>((el) => {
          contentEl = el;
          return () => {
            if (contentEl === el) contentEl = undefined;
          };
        });
        return (
          <DialogTrailContext value={trail}>
            <LazyBoundary
              title={t("settings.dialog.loadPageFailed", { page: t("settings.nav.settings") })}
              label={t("settings.dialog.loadingPage", { page: t("settings.nav.settings") })}
              header={
                <DialogHeader
                  title={title()}
                  closeLabel={t("settings.dialog.close")}
                  onClose={() => requestClose("close")}
                  class={props.isMobile ? undefined : split.paneOnly}
                />
              }
              stageClass={props.isMobile ? undefined : split.paneOnly}
            >
              <SettingsBody
                isMobile={props.isMobile}
                view={props.tab}
                badges={badges()}
                hostScope={props.hostScope}
                disabled={busy()}
                onSelect={requestTab}
                contentRef={contentRef}
                header={
                  <DialogHeader
                    ref={(el) => {
                      headerEl = el;
                      trail.setHeader(el);
                    }}
                    title={title()}
                    titleIcon={current()?.icon?.()}
                    meta={
                      <Show when={!props.isMobile && isHostSettingsTab(props.tab)}>
                        <HostTag label={remoteHostLabel()} />
                      </Show>
                    }
                    trail={crumbs()}
                    closeLabel={t("settings.dialog.close")}
                    closeDisabled={busy()}
                    action={(current() ?? trail.root())?.action?.()}
                    class={props.isMobile ? undefined : split.paneHeader}
                    onClose={() => requestClose("close")}
                  />
                }
              >
                <Show when={activePage()} keyed>
                  {(active) => {
                    const name = () => settingsPageLoadingName(active.page);
                    if (active.scope === "host") {
                      const descriptor = SETTINGS_PAGE_DESCRIPTORS[active.page];
                      const Page = descriptor.render;
                      const pageClient = createMemo<RenDaemonClient | null>((previous = null) => {
                        const client = props.client;
                        if (!previous || active.hostKey === PRIMARY_HOST_VALUE) return client;
                        if (active.page === "projects" && props.hostScope?.catalogLoaded === false)
                          return previous;
                        return client ?? previous;
                      });
                      const pageConnected = createMemo(
                        () => props.connected && pageClient() === props.client,
                      );
                      return (
                        <LazyBoundary
                          title={t("settings.dialog.loadPageFailed", { page: name() })}
                          label={t("settings.dialog.loadingPage", { page: name() })}
                        >
                          <Show when={props.hostScope?.offlineNotice}>
                            {(notice) => (
                              <Callout
                                class={parts.banner}
                                variant="banner"
                                tone="warn"
                                role="status"
                                action={
                                  <NoticeAction
                                    disabled={busy()}
                                    onClick={() => requestTab("hosts")}
                                  >
                                    {t("chrome.notice.openHosts")}
                                  </NoticeAction>
                                }
                              >
                                {notice()}
                              </Callout>
                            )}
                          </Show>
                          <Page
                            isActiveHost={props.open && hostScopeKey() === active.hostKey}
                            client={pageClient()}
                            connected={pageConnected()}
                            hostId={remoteHostId()}
                            isRemote={isRemoteHost()}
                            remoteHostLabel={remoteHostLabel()}
                            isMobile={props.isMobile}
                            panelEl={panel}
                            projectDefaults={props.projectDefaults}
                            harnessCatalog={props.harnessCatalog}
                            instructionsCatalog={hostInstructionsCatalog()}
                            alternateAccounts={props.alternateAccounts}
                            usageReports={hostUsageReports()}
                            apiKeys={hostApiKeys()}
                            profiles={props.profiles}
                            schedulesData={props.schedulesForHost(active.hostKey)}
                            keepSchedulesStore={(create) =>
                              keepSchedulesStore(active.hostKey, create)
                            }
                            entryPage={hostEntryPage()}
                            onEntryPageShown={props.onEntryPageShown}
                            onSignInAccount={hostSignInAccount()}
                            onAccountsChanged={props.onAccountsChanged}
                            onNavigateTab={requestTab}
                            onRegisterCloseGuard={props.onRegisterCloseGuard}
                            onRequestDialogClose={props.onRequestDialogClose}
                          />
                        </LazyBoundary>
                      );
                    }
                    const descriptor = SETTINGS_PAGE_DESCRIPTORS[active.page];
                    const Page = descriptor.render;
                    return (
                      <LazyBoundary
                        title={t("settings.dialog.loadPageFailed", { page: name() })}
                        label={t("settings.dialog.loadingPage", { page: name() })}
                      >
                        <Page
                          primaryClient={props.primaryClient}
                          primaryConnected={props.primaryConnected}
                          primaryHarnessCatalog={props.primaryHarnessCatalog}
                          isMobile={props.isMobile}
                          hosts={props.hosts}
                          appUpdates={props.appUpdates}
                          entryPage={appEntryPage()}
                          onEntryPageShown={props.onEntryPageShown}
                          onNavigateTab={requestTab}
                          onShowUpdateInSidebar={showUpdateInSidebar}
                          onWhatsNewViewed={markWhatsNewViewed}
                          onRegisterCloseGuard={props.onRegisterCloseGuard}
                          onRequestDialogClose={props.onRequestDialogClose}
                        />
                      </LazyBoundary>
                    );
                  }}
                </Show>
              </SettingsBody>
            </LazyBoundary>
          </DialogTrailContext>
        );
      }}
    </Dialog>
  );
}

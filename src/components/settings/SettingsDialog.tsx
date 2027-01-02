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
  useContext,
} from "solid-js";
import { decodeHostValue, PRIMARY_HOST_VALUE } from "../../lib/daemon/hostOptions";
import { describeHostStatus } from "../../lib/daemon/hostsAdmin";
import { createOfflineRetryClock } from "../../lib/harnesses/hostScope";
import { HostRuntimeContext } from "../../lib/hostRuntime";
import { ensureI18nNamespaces, t } from "../../lib/i18n/runtime";
import type { OverlayOfflineNotice } from "../../lib/interaction/overlay";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { isHostEntryPage } from "../../lib/settings/settingsData";
import { ownedRef } from "../../lib/ownedRef";
import { bindHostResource } from "../../lib/settings/hostResource";
import type { SchedulesStore } from "../../lib/settings/schedulesStore";
import {
  bindSettingsDialogFocus,
  warmSystemSettings,
} from "../../lib/settings/settingsDialogLifecycle";
import type { SchedulesSettingsData } from "./schedules/SchedulesSettings";
import { HostTag } from "../shared/EntityTags";
import { Dialog } from "../ui/Dialog";
import { DialogHeader, type Crumb } from "../ui/DialogHeader";
import { bindTrailSlide, createDialogTrail, DialogTrailContext } from "../ui/DialogTrail";
import { LazyBoundary } from "../shared/LazyBoundary";
import { SettingsOfflinePaneContext } from "./SettingsParts";
import split from "../ui/SplitDialog.module.css";
import styles from "./SettingsDialog.module.css";
import type { SettingsHostScope } from "./SettingsNav";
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
import type {
  AdminSettingsProps,
  AppSettingsEntryPage,
  AppSettingsInputs,
  AppSettingsPageDeps,
  GeneralEntryPage,
  HarnessesEntryPage,
  HostSettingsEntryPage,
  HostSettingsInputs,
  HostSettingsPageDeps,
  HostsEntryPage,
  ProfilesEntryPage,
  ProjectDefaults,
  SettingsEntryPage,
  SignInAccountRequest,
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

const SettingsBody = lazy(async () => {
  const [mod] = await Promise.all([
    import("./SettingsNav"),
    ensureI18nNamespaces(["settings", "whatsNew"]),
  ]);
  return mod;
});

type ActiveSettingsPage =
  | { readonly hostKey: null; readonly page: AppSettingsPage }
  | { readonly hostKey: string; readonly page: HostSettingsPage };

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
  offlineNotice?: OverlayOfflineNotice | null | undefined;
  onWhatsNewViewed?: AppSettingsPageDeps["onWhatsNewViewed"] | undefined;
  onClick?: (e: MouseEvent) => void;
}

export function SettingsDialog(props: SettingsDialogProps) {
  const hostRuntime = useContext(HostRuntimeContext);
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
  const [offlinePaneCount, setOfflinePaneCount] = createSignal(0);
  const registerOfflinePane = () => {
    setOfflinePaneCount((count) => count + 1);
    return () => setOfflinePaneCount((count) => Math.max(0, count - 1));
  };
  const [schedulesStores, setSchedulesStores] = createSignal<ReadonlyMap<string, SchedulesStore>>(
    new Map(),
  );
  const hostScopeKey = createMemo(() => props.hostScope?.value ?? PRIMARY_HOST_VALUE);
  const activePage = createMemo<ActiveSettingsPage | null>(
    () => {
      const tab = props.tab;
      if (tab === "index") return null;
      return isHostSettingsTab(tab)
        ? { page: tab, hostKey: hostScopeKey() }
        : { page: tab, hostKey: null };
    },
    { equals: (prev, next) => prev?.page === next?.page && prev?.hostKey === next?.hostKey },
  );
  const isRemoteHost = () => Boolean(props.hostScope?.isRemote);
  const remoteHostId = createMemo(() => (props.hostScope?.isRemote ? props.hostScope.value : null));
  const scopedHostOption = createMemo(() => {
    const scope = props.hostScope;
    if (!scope?.isRemote) return null;
    return scope.options.find((opt) => opt.value === scope.value) ?? null;
  });
  const remoteHostLabel = createMemo(() => scopedHostOption()?.label ?? null);
  const scopedHostSelection = createMemo(() => {
    const scope = props.hostScope;
    return scope?.isRemote ? decodeHostValue(scope.value) : null;
  });
  const scopedHostId = createMemo(() => {
    const selection = scopedHostSelection();
    return selection?.kind === "host" ? selection.hostId : null;
  });
  const scopedPeerNowMs = createOfflineRetryClock(() => scopedHostOption()?.peer ?? null);
  const scopedHostStatus = createMemo(() => {
    const selection = scopedHostSelection();
    if (!selection) return null;
    if (selection.kind === "host") {
      const live = hostRuntime.hostStatus(selection.hostId);
      if (live) return live;
    } else if (selection.kind === "unregistered") {
      const live = hostRuntime.registrationStatus(selection.registrationId);
      if (live) return live;
    }
    const option = scopedHostOption();
    if (!option) return null;
    if (option.peer?.enabled && option.peer.status === "online" && !option.online) {
      return { tone: "connecting" as const, label: t("locations.host.status.connecting") };
    }
    if (option.peer) return describeHostStatus(option.peer, scopedPeerNowMs());
    return option.online
      ? { tone: "online" as const, label: t("settings.nav.hostOnline") }
      : { tone: "offline" as const, label: t("settings.nav.hostOffline") };
  });
  const scopedHostDegraded = createMemo(() => {
    const status = scopedHostStatus();
    return Boolean(status && status.tone !== "online");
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
  const crumbs = createMemo<Crumb[]>(() => {
    const disabled = busy();
    const steps = trail.steps();
    const parents: Crumb[] = [];
    if (props.isMobile && props.tab !== "index") {
      parents.push({
        label: t("settings.nav.settings"),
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

  const schedulesRunning = createMemo(
    () =>
      schedulesStore()
        ?.schedules()
        ?.some((schedule) => schedule.isRunning) ?? false,
  );

  type HostWarmTarget = { client: RenDaemonClient; key: string; remote: boolean };
  const sameHostWarmTarget = (a: HostWarmTarget | null, b: HostWarmTarget | null) =>
    a === b ||
    (a !== null && b !== null && a.client === b.client && a.key === b.key && a.remote === b.remote);

  const activeHostWarmTarget = createMemo<HostWarmTarget | null>(
    () =>
      props.open && props.connected && props.client
        ? { client: props.client, key: hostScopeKey(), remote: isRemoteHost() }
        : null,
    { equals: sameHostWarmTarget },
  );
  let sessionHarnessesClients = new WeakSet<RenDaemonClient>();
  const harnessesWarmTarget = createMemo<HostWarmTarget | null>(
    (prev = null) => {
      if (!props.open) {
        sessionHarnessesClients = new WeakSet();
        return null;
      }
      const target = activeHostWarmTarget();
      if (!target) return null;
      if (props.tab === "harnesses") return target;
      return sameHostWarmTarget(prev, target) ? prev : null;
    },
    { equals: sameHostWarmTarget },
  );
  bindHostResource(harnessesWarmTarget, async ({ client, remote }, isLive) => {
    const { getHarnessesStore } = await import("../../lib/harnesses/harnessesStore");
    if (!isLive()) return undefined;
    const preserveDetails = sessionHarnessesClients.has(client);
    sessionHarnessesClients.add(client);
    return getHarnessesStore(client, { syncGlobalRegistry: !remote }).open(
      preserveDetails ? { preserveDetails: true } : undefined,
    );
  });
  bindHostResource(activeHostWarmTarget, async ({ key }, isLive) => {
    const [{ openSchedulesStore }] = await Promise.all([
      import("../../lib/settings/schedulesStore"),
      ensureI18nNamespaces(["settings"]),
    ]);
    if (!isLive()) return;
    const data = props.schedulesForHost(key);
    keepSchedulesStore(key, () =>
      openSchedulesStore(data, () => props.open && hostScopeKey() === key),
    );
  });

  bindHostResource(
    () => (props.open && props.primaryConnected ? props.primaryClient : null),
    warmSystemSettings,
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
      offline={{
        hostId: remoteHostId,
        notice: () => props.offlineNotice,
        suppressesHostNotice: () => !isHostSettingsTab(props.tab),
        hasOwnOfflinePane: () => offlinePaneCount() > 0,
      }}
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
          <SettingsOfflinePaneContext value={registerOfflinePane}>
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
                  schedulesRunning={schedulesRunning()}
                  hostUpdate={props.appUpdates.remoteHostUpdate()}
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
                        <Show
                          when={
                            isHostSettingsTab(props.tab) &&
                            isRemoteHost() &&
                            (props.isMobile || scopedHostDegraded())
                          }
                        >
                          <HostTag
                            size={props.isMobile ? "compact" : "default"}
                            hostId={scopedHostId() ?? undefined}
                            status={scopedHostStatus() ?? undefined}
                            label={remoteHostLabel()}
                          />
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
                  {(pages) => (
                    <Show when={activePage()} keyed>
                      {(active) => {
                        const name = () => settingsPageLoadingName(active.page);
                        if (active.hostKey !== null) {
                          const Page = pages[active.page].render;
                          const pageClient = createMemo<RenDaemonClient | null>(
                            (previous = null) => {
                              const client = props.client;
                              if (!previous || active.hostKey === PRIMARY_HOST_VALUE) return client;
                              if (
                                active.page === "projects" &&
                                props.hostScope?.catalogLoaded === false
                              )
                                return previous;
                              return client ?? previous;
                            },
                          );
                          const pageConnected = createMemo(
                            () => props.connected && pageClient() === props.client,
                          );
                          return (
                            <LazyBoundary
                              title={t("settings.dialog.loadPageFailed", { page: name() })}
                              label={t("settings.dialog.loadingPage", { page: name() })}
                            >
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
                        const Page = pages[active.page].render;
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
                  )}
                </SettingsBody>
              </LazyBoundary>
            </DialogTrailContext>
          </SettingsOfflinePaneContext>
        );
      }}
    </Dialog>
  );
}

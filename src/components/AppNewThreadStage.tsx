import { createMemo, ErrorBoundary, lazy, Show, Suspense, type Accessor } from "solid-js";
import { buildHostOptions, hostIdFromValue, hostValue } from "../lib/daemon/hostOptions";
import type { HostScope } from "../lib/harnesses/hostScope";
import { t } from "../lib/i18n/runtime";
import type { AppDaemonStore } from "../lib/shell/appDaemon";
import type { ShellLayout } from "../lib/shell/shellLayout";
import { isLoopbackHost } from "../lib/platform/devServer";
import { type LocationHost, offlineLocationHost } from "../lib/locations/locationFlow";
import type { createNewThreadStore } from "../lib/threads/newThreadStore";
import type { ComposerStageAnchor } from "../lib/composer/composerStage";
import { needsProjectCue } from "../lib/composer/firstRun";
import { createHostSetupDismissal } from "../lib/threads/hostSetup";
import type { StageSwitch } from "../lib/timeline/stageSwitch";
import type {
  createHarnessCatalogSync,
  SettingsController,
} from "../lib/settings/settingsController";
import { NewThreadCanvas } from "./composer/NewThreadCanvas";
import { LazyBoundary } from "./ui/LazyBoundary";
import { NewThreadLocationBar, type DraftHostPicker } from "./composer/NewThreadLocationBar";

const HarnessSetup = lazy(() => import("./firstRun/HarnessSetup"));
const HostSetupCard = lazy(() => import("./firstRun/HostSetupCard"));

type DaemonStore = AppDaemonStore;
type NewThreadStore = ReturnType<typeof createNewThreadStore>;
type HarnessCatalogSync = ReturnType<typeof createHarnessCatalogSync>;

interface AppNewThreadStageProps {
  daemon: DaemonStore;
  layout: ShellLayout;
  newThread: NewThreadStore;
  settings: SettingsController;
  harnessCatalog: HarnessCatalogSync;
  stage: StageSwitch;
  composerScope: Accessor<HostScope>;
  harnessBlocked: Accessor<boolean>;
  composerHeight: Accessor<number>;
  composerCentered: Accessor<boolean>;
  onAnchor: (anchor: ComposerStageAnchor | null) => void;
  exitRef: (exit: (() => void) | null) => void;
}

export function AppNewThreadStage(props: AppNewThreadStageProps) {
  const draftLocationConnected = createMemo(
    () => props.daemon.connState() === "connected" && props.newThread.draftHostOnline(),
  );
  const noHarnessHostLabel = createMemo(() => {
    const hostId = props.newThread.newThreadHostId();
    if (hostId) return props.daemon.hostPool.hostLabelFor(hostId);
    return (
      props.daemon.hostPool.primaryHost()?.label.trim() || t("chrome.firstRun.primaryHostFallback")
    );
  });
  const selectDraftLocation: NewThreadStore["selectLocation"] = (...args) => {
    if (!props.stage.holding()) props.newThread.selectLocation(...args);
  };
  const newThreadHostPicker = createMemo<DraftHostPicker | null>(() => {
    if (props.daemon.connState() !== "connected") return null;
    const onlineHosts = props.daemon.hostPool.onlinePeers();
    const activeHost = props.newThread.newThreadHostId();
    if (onlineHosts.length === 0 && !activeHost) return null;
    const offlineHost =
      activeHost && !onlineHosts.some((host) => host.serverId === activeHost)
        ? (props.daemon.hostPool.hostById().get(activeHost) ?? { serverId: activeHost })
        : null;
    return {
      value: hostValue(activeHost),
      label: props.daemon.hostPool.hostLabelFor(activeHost),
      isRemote: Boolean(activeHost),
      options: buildHostOptions({
        primaryLabel: props.daemon.hostPool.hostLabelFor(null),
        remoteHosts: offlineHost ? [...onlineHosts, offlineHost] : onlineHosts,
        isOnline: (host) => host !== offlineHost,
      }),
      onChange: (value) => {
        if (!props.stage.holding()) props.newThread.selectHost(hostIdFromValue(value));
      },
    };
  });
  const draftProjectsHost = createMemo<LocationHost>(() => {
    const hostId = props.newThread.newThreadHostId();
    if (!hostId) return props.daemon.projectsHost;
    return props.daemon.getHostContext(hostId).client?.projects ?? offlineLocationHost;
  });

  const noProject = createMemo(
    () =>
      props.daemon.initialLoaded() &&
      draftLocationConnected() &&
      needsProjectCue(props.newThread.catalog()) &&
      !props.newThread.location(),
  );
  const hostSetupDismissal = createHostSetupDismissal();
  const showHostSetup = createMemo(
    () =>
      isLoopbackHost(window.location.hostname) &&
      !hostSetupDismissal.dismissed() &&
      props.daemon.connState() === "connected" &&
      props.daemon.initialLoaded() &&
      props.daemon.threads().length === 0 &&
      !props.newThread.newThreadHostId() &&
      props.harnessCatalog.ready().length > 0,
  );
  const draftHarnessLabel = createMemo(() => {
    const ready = props.harnessCatalog.ready();
    const harnessId = props.newThread.composerDraft()?.provider;
    return (ready.find((entry) => entry.provider === harnessId) ?? ready.at(0))?.label ?? null;
  });

  const hostSetupCard = () => (
    <Show when={showHostSetup()}>
      <ErrorBoundary fallback={null}>
        <Suspense>
          <HostSetupCard
            client={props.daemon.getClient()}
            needsProject={noProject()}
            hostLabel={props.daemon.hostPool.primaryHost()?.label.trim() || null}
            harnessLabel={draftHarnessLabel()}
            onAddProject={(byKeyboard) =>
              props.newThread.composerDraft()?.onChooseLocation(byKeyboard)
            }
            onOpen={(item, opener) =>
              item === "dictation"
                ? props.settings.openSettings({ tab: "general", page: "dictation" }, opener)
                : props.settings.openSettings({ tab: "hosts", page: "remote-access" }, opener)
            }
            onDismiss={() => {
              hostSetupDismissal.dismiss();
              props.newThread.focusComposer();
            }}
          />
        </Suspense>
      </ErrorBoundary>
    </Show>
  );

  return (
    <NewThreadCanvas
      bottomInset={props.composerHeight()}
      held={props.stage.holding()}
      centered={props.composerCentered()}
      onAnchor={(anchor) => props.onAnchor(anchor)}
      exitRef={(exit) => props.exitRef(exit)}
      forkSourceTitle={props.newThread.forkSourceTitle()}
      noHarnesses={props.harnessBlocked()}
      harnessSetup={
        <LazyBoundary
          title={t("chrome.firstRun.loadHarnessesError")}
          label={t("chrome.firstRun.lookingForHarnesses")}
        >
          <HarnessSetup
            client={props.composerScope().client()}
            remote={Boolean(props.newThread.newThreadHostId())}
            hostLabel={newThreadHostPicker() ? noHarnessHostLabel() : null}
            onOpenHarnesses={(opener) =>
              props.settings.openSettings("harnesses", opener, props.composerScope().hostId())
            }
            onOpenHarness={(harnessId, opener) =>
              props.settings.openSettings(
                { tab: "harnesses", page: { harnessId } },
                opener,
                props.composerScope().hostId(),
              )
            }
            onReady={props.newThread.focusComposer}
          />
        </LazyBoundary>
      }
      hostSetup={hostSetupCard()}
      hostSwitchable={Boolean(newThreadHostPicker())}
      selector={
        <NewThreadLocationBar
          catalog={props.newThread.catalog()}
          location={props.newThread.location()}
          chosenLocation={props.newThread.chosenLocation()}
          worktreeOptions={props.newThread.worktreeOptions()}
          draftWorktreeOptions={props.newThread.draftWorktreeOptions()}
          defaultBaseBranch={props.newThread.defaultBaseBranch}
          host={draftProjectsHost()}
          hostPicker={newThreadHostPicker()}
          hostOnly={props.harnessBlocked()}
          quietProjectCue={showHostSetup()}
          connected={draftLocationConnected()}
          isMobile={props.layout.isMobile()}
          bottomInset={props.composerHeight()}
          unavailable={props.newThread.locationUnavailable()}
          openRequest={props.newThread.locationRequest()}
          folderName={props.newThread.folderName()}
          onClearFolder={() => {
            if (!props.stage.holding()) props.newThread.clearDraftFolder();
          }}
          onSelectLocation={selectDraftLocation}
          onDonePicker={props.newThread.focusComposer}
        />
      }
    />
  );
}

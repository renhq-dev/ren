import { createMemo, ErrorBoundary, lazy, Show, Suspense, type Accessor } from "solid-js";
import { buildHostOptions, hostIdFromValue, hostValue } from "../lib/daemon/hostOptions";
import { t } from "../lib/i18n/runtime";
import { isLoopbackHost } from "../lib/platform/devServer";
import { type LocationHost, offlineLocationHost } from "../lib/locations/locationFlow";
import type { createNewThreadStore } from "../lib/threads/newThreadStore";
import type { ComposerStageAnchor } from "../lib/composer/composerStage";
import { needsProjectCue } from "../lib/composer/firstRun";
import { createHostSetupDismissal } from "../lib/threads/hostSetup";
import { useAppContext } from "./AppContext";
import { NewThreadCanvas } from "./composer/NewThreadCanvas";
import { LazyBoundary } from "./ui/LazyBoundary";
import { NewThreadLocationBar, type DraftHostPicker } from "./composer/NewThreadLocationBar";

const HarnessSetup = lazy(() => import("./firstRun/HarnessSetup"));
const HostSetupCard = lazy(() => import("./firstRun/HostSetupCard"));

type NewThreadStore = ReturnType<typeof createNewThreadStore>;

interface AppNewThreadStageProps {
  composerHeight: Accessor<number>;
  composerCentered: Accessor<boolean>;
  onAnchor: (anchor: ComposerStageAnchor | null) => void;
  exitRef: (exit: (() => void) | null) => void;
}

export function AppNewThreadStage(props: AppNewThreadStageProps) {
  const app = useAppContext();
  const draftLocationConnected = createMemo(
    () => app.daemon.connState() === "connected" && app.newThread.draftHostOnline(),
  );
  const noHarnessHostLabel = createMemo(() => {
    const hostId = app.newThread.newThreadHostId();
    if (hostId) return app.daemon.hostPool.hostLabelFor(hostId);
    return (
      app.daemon.hostPool.primaryHost()?.label.trim() || t("chrome.firstRun.primaryHostFallback")
    );
  });
  const selectDraftLocation: NewThreadStore["selectLocation"] = (...args) => {
    if (!app.stage.holding()) app.newThread.selectLocation(...args);
  };
  const newThreadHostPicker = createMemo<DraftHostPicker | null>(() => {
    if (app.daemon.connState() !== "connected") return null;
    const onlineHosts = app.daemon.hostPool.onlinePeers();
    const activeHost = app.newThread.newThreadHostId();
    if (onlineHosts.length === 0 && !activeHost) return null;
    const offlineHost =
      activeHost && !onlineHosts.some((host) => host.serverId === activeHost)
        ? (app.daemon.hostPool.hostById().get(activeHost) ?? { serverId: activeHost })
        : null;
    return {
      value: hostValue(activeHost),
      label: app.daemon.hostPool.hostLabelFor(activeHost),
      isRemote: Boolean(activeHost),
      options: buildHostOptions({
        primaryLabel: app.daemon.hostPool.hostLabelFor(null),
        remoteHosts: offlineHost ? [...onlineHosts, offlineHost] : onlineHosts,
        isOnline: (host) => host !== offlineHost,
      }),
      onChange: (value) => {
        if (!app.stage.holding()) app.newThread.selectHost(hostIdFromValue(value));
      },
    };
  });
  const draftProjectsHost = createMemo<LocationHost>(() => {
    const hostId = app.newThread.newThreadHostId();
    if (!hostId) return app.daemon.projectsHost;
    return app.daemon.getHostContext(hostId).client?.projects ?? offlineLocationHost;
  });

  const noProject = createMemo(
    () =>
      app.daemon.initialLoaded() &&
      draftLocationConnected() &&
      needsProjectCue(app.newThread.catalog()) &&
      !app.newThread.location(),
  );
  const hostSetupDismissal = createHostSetupDismissal();
  const showHostSetup = createMemo(
    () =>
      isLoopbackHost(window.location.hostname) &&
      !hostSetupDismissal.dismissed() &&
      app.daemon.connState() === "connected" &&
      app.daemon.initialLoaded() &&
      app.daemon.threads().length === 0 &&
      !app.newThread.newThreadHostId() &&
      app.harnessCatalog.ready().length > 0,
  );
  const draftHarnessLabel = createMemo(() => {
    const ready = app.harnessCatalog.ready();
    const harnessId = app.newThread.composerDraft()?.provider;
    return (ready.find((entry) => entry.provider === harnessId) ?? ready.at(0))?.label ?? null;
  });

  const hostSetupCard = () => (
    <Show when={showHostSetup()}>
      <ErrorBoundary fallback={null}>
        <Suspense>
          <HostSetupCard
            client={app.daemon.getClient()}
            needsProject={noProject()}
            hostLabel={app.daemon.hostPool.primaryHost()?.label.trim() || null}
            harnessLabel={draftHarnessLabel()}
            onAddProject={(byKeyboard) =>
              app.newThread.composerDraft()?.onChooseLocation(byKeyboard)
            }
            onOpen={(item, opener) =>
              item === "dictation"
                ? app.settings.openSettings({ tab: "general", page: "dictation" }, opener)
                : app.settings.openSettings({ tab: "hosts", page: "remote-access" }, opener)
            }
            onDismiss={() => {
              hostSetupDismissal.dismiss();
              app.newThread.focusComposer();
            }}
          />
        </Suspense>
      </ErrorBoundary>
    </Show>
  );

  return (
    <NewThreadCanvas
      bottomInset={props.composerHeight()}
      held={app.stage.holding()}
      centered={props.composerCentered()}
      onAnchor={(anchor) => props.onAnchor(anchor)}
      exitRef={(exit) => props.exitRef(exit)}
      forkSourceTitle={app.newThread.forkSourceTitle()}
      forkContext={app.newThread.forkContext()}
      onRemoveFork={() => {
        if (!app.stage.holding()) app.newThread.clearForkContext();
      }}
      onRetryFork={() => {
        if (!app.stage.holding()) app.newThread.retryForkContext();
      }}
      hostId={app.newThread.newThreadHostId()}
      isMobile={app.layout.isMobile()}
      noHarnesses={app.harnessBlocked()}
      harnessSetup={
        <LazyBoundary
          title={t("chrome.firstRun.loadHarnessesError")}
          label={t("chrome.firstRun.lookingForHarnesses")}
        >
          <HarnessSetup
            client={app.composerScope().client()}
            remote={Boolean(app.newThread.newThreadHostId())}
            hostLabel={newThreadHostPicker() ? noHarnessHostLabel() : null}
            onOpenHarnesses={(opener) =>
              app.settings.openSettings("harnesses", opener, app.composerScope().hostId())
            }
            onOpenHarness={(harnessId, opener) =>
              app.settings.openSettings(
                { tab: "harnesses", page: { harnessId } },
                opener,
                app.composerScope().hostId(),
              )
            }
            onReady={app.newThread.focusComposer}
          />
        </LazyBoundary>
      }
      hostSetup={hostSetupCard()}
      hostSwitchable={Boolean(newThreadHostPicker())}
      selector={
        <NewThreadLocationBar
          catalog={app.newThread.catalog()}
          defaults={app.settings.projectDefaultsFor(app.newThread.catalog().hostId ?? null)}
          location={app.newThread.location()}
          chosenLocation={app.newThread.chosenLocation()}
          worktreeOptions={app.newThread.worktreeOptions()}
          draftWorktreeOptions={app.newThread.draftWorktreeOptions()}
          defaultBaseBranch={app.newThread.defaultBaseBranch}
          host={draftProjectsHost()}
          hostPicker={newThreadHostPicker()}
          hostOnly={app.harnessBlocked()}
          quietProjectCue={showHostSetup()}
          connected={draftLocationConnected()}
          isMobile={app.layout.isMobile()}
          bottomInset={props.composerHeight()}
          unavailable={app.newThread.locationUnavailable()}
          openRequest={app.newThread.locationRequest()}
          folderName={app.newThread.folderName()}
          onClearFolder={() => {
            if (!app.stage.holding()) app.newThread.clearDraftFolder();
          }}
          onSelectLocation={selectDraftLocation}
          onDonePicker={app.newThread.focusComposer}
        />
      }
    />
  );
}

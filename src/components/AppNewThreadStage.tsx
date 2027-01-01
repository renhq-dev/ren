import { createMemo, createSignal, Errored, lazy, Show, Loading, type Accessor } from "solid-js";
import { useBootGate } from "../lib/bootBarrier";
import { decodeHostValue, hostValue, poolHostOptions } from "../lib/daemon/hostOptions";
import { t } from "../lib/i18n/runtime";
import { createKeyedSignal } from "../lib/interaction/reactive";
import { isLoopbackHost } from "../lib/platform/devServer";
import { type LocationHost, offlineLocationHost } from "../lib/locations/locationFlow";
import { createFirstRunBootGate } from "../lib/threads/firstRunBoot";
import type { NewThreadStore } from "../lib/threads/newThreadStore";
import type { ComposerStageAnchor } from "../lib/composer/composerStage";
import { createProjectDefaultsFor } from "../lib/sidebar/sidebarStore";
import { createHostSetupDismissal } from "../lib/threads/hostSetup";
import { useAppContext } from "./AppContext";
import { NewThreadCanvas } from "./composer/NewThreadCanvas";
import { LazyBoundary } from "./shared/LazyBoundary";
import { NewThreadLocationBar, type DraftHostPicker } from "./composer/NewThreadLocationBar";

const PROJECT_SETUP_PENDING = "pending";
const HarnessSetup = lazy(() => import("./firstRun/HarnessSetup"));
const HostSetupCard = lazy(() => import("./firstRun/HostSetupCard"));

interface AppNewThreadStageProps {
  composerHeight: Accessor<number>;
  composerCentered: Accessor<boolean>;
  onAnchor: (anchor: ComposerStageAnchor | null) => void;
  exitRef: (exit: (() => void) | null) => void;
}

export function AppNewThreadStage(props: AppNewThreadStageProps) {
  const app = useAppContext();
  const defaultsForHost = createProjectDefaultsFor(
    app.sidebar,
    (id) => !!app.daemon.getClientForHost(id),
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
  const projectsHostFor = (hostId: string | null): LocationHost => {
    if (!hostId) return app.daemon.projectsHost;
    return app.daemon.getClientForHost(hostId)?.projects ?? offlineLocationHost;
  };
  const newThreadHostPicker = createMemo<DraftHostPicker | null>(() => {
    if (app.daemon.connState() !== "connected") return null;
    const pool = app.daemon.hostPool;
    const activeHost = app.newThread.newThreadHostId();
    const peers = pool.hosts().filter((host) => host.enabled);
    const options = poolHostOptions(pool, activeHost, true, peers);
    if (!options) return null;
    return {
      value: hostValue(activeHost),
      label: app.daemon.hostPool.hostLabelFor(activeHost),
      isRemote: Boolean(activeHost),
      options,
      catalogForHost: app.newThread.catalogForHost,
      defaultsForHost,
      projectsHostFor,
      onChange: (value) => {
        const selection = decodeHostValue(value);
        if (!app.stage.holding() && selection.kind !== "unregistered")
          app.newThread.selectHost(selection.hostId);
      },
    };
  });
  const noProject = createMemo(
    () => app.daemon.initialLoaded() && app.newThread.needsProject() && !app.newThread.location(),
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
  const [projectSetup, setProjectSetup] = createKeyedSignal(
    showHostSetup,
    (show): "pending" | HTMLButtonElement | undefined => (show ? PROJECT_SETUP_PENDING : undefined),
  );
  const draftHarnessLabel = createMemo(() => {
    const ready = app.harnessCatalog.ready();
    const harnessId = app.newThread.composerDraft()?.provider;
    return (ready.find((entry) => entry.provider === harnessId) ?? ready.at(0))?.label ?? null;
  });

  const [hostSetupMounted, setHostSetupMounted] = createSignal(false);
  const [harnessSetupMounted, setHarnessSetupMounted] = createSignal(false);
  const firstRunBoot = createFirstRunBootGate({
    active: app.overlays.splashMounted,
    showHostSetup,
    harnessBlocked: app.harnessBlocked,
    hostSetupMounted,
    harnessSetupMounted,
    preloadHostSetup: () => HostSetupCard.preload(),
    preloadHarnessSetup: () => HarnessSetup.preload(),
  });
  useBootGate("new-thread-stage", firstRunBoot.ready);

  const hostSetupCard = () => (
    <Show when={showHostSetup()}>
      <Errored
        fallback={() => {
          setProjectSetup(undefined);
          return null;
        }}
      >
        <Loading>
          <HostSetupCard
            needsProject={noProject()}
            onMounted={setHostSetupMounted}
            addProjectRef={setProjectSetup}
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
        </Loading>
      </Errored>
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
            client={app.daemon.getClientForHost(app.composerScope().hostId())}
            remote={Boolean(app.newThread.newThreadHostId())}
            onMounted={setHarnessSetupMounted}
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
          defaults={defaultsForHost(app.newThread.newThreadHostId())}
          location={app.newThread.location()}
          chosenLocation={app.newThread.chosenLocation()}
          worktreeOptions={app.newThread.worktreeOptions()}
          draftWorktreeOptions={app.newThread.draftWorktreeOptions()}
          defaultBaseBranch={app.newThread.defaultBaseBranch}
          host={projectsHostFor(app.newThread.newThreadHostId())}
          hostPicker={newThreadHostPicker()}
          hostOnly={app.harnessBlocked()}
          projectSetup={noProject() ? projectSetup() : undefined}
          connected={app.newThread.draftHostOnline()}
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

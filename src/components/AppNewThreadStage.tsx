import {
  onSettled,
  createMemo,
  createSignal,
  Errored,
  lazy,
  Show,
  Loading,
  type Accessor,
} from "solid-js";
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
import { useShell } from "../lib/shell/shellContext";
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
  const shell = useShell();
  const { core, workspace } = shell;
  onSettled(core.controls.mountDraft);
  const defaultsForHost = createProjectDefaultsFor(
    core.sidebar,
    (id) => !!core.daemon.getClientForHost(id),
  );
  const noHarnessHostLabel = createMemo(() => {
    const hostId = workspace.newThread.newThreadHostId();
    if (hostId) return core.daemon.hostPool.hostLabelFor(hostId);
    return (
      core.daemon.hostPool.primaryHost()?.label.trim() || t("chrome.firstRun.primaryHostFallback")
    );
  });
  const selectDraftLocation: NewThreadStore["selectLocation"] = (...args) => {
    if (!workspace.stage.holding()) workspace.newThread.selectLocation(...args);
  };
  const projectsHostFor = (hostId: string | null): LocationHost => {
    if (!hostId) return core.daemon.projectsHost;
    return core.daemon.getClientForHost(hostId)?.projects ?? offlineLocationHost;
  };
  const newThreadHostPicker = createMemo<DraftHostPicker | null>(() => {
    if (core.daemon.connState() !== "connected") return null;
    const pool = core.daemon.hostPool;
    const activeHost = workspace.newThread.newThreadHostId();
    const peers = pool.hosts().filter((host) => host.enabled);
    const options = poolHostOptions(pool, activeHost, true, peers);
    if (!options) return null;
    return {
      value: hostValue(activeHost),
      label: core.daemon.hostPool.hostLabelFor(activeHost),
      isRemote: Boolean(activeHost),
      options,
      catalogForHost: workspace.newThread.catalogForHost,
      defaultsForHost,
      projectsHostFor,
      onChange: (value) => {
        const selection = decodeHostValue(value);
        if (!workspace.stage.holding() && selection.kind !== "unregistered")
          workspace.newThread.selectHost(selection.hostId);
      },
    };
  });
  const noProject = createMemo(
    () =>
      core.daemon.initialLoaded() &&
      workspace.newThread.needsProject() &&
      !workspace.newThread.location(),
  );
  const hostSetupDismissal = createHostSetupDismissal();
  const showHostSetup = createMemo(
    () =>
      isLoopbackHost(window.location.hostname) &&
      !hostSetupDismissal.dismissed() &&
      core.daemon.connState() === "connected" &&
      core.daemon.initialLoaded() &&
      core.daemon.threads().length === 0 &&
      !workspace.newThread.newThreadHostId() &&
      core.harnessCatalog.ready().length > 0,
  );
  const [projectSetup, setProjectSetup] = createKeyedSignal(
    showHostSetup,
    (show): "pending" | HTMLButtonElement | undefined => (show ? PROJECT_SETUP_PENDING : undefined),
  );
  const draftHarnessLabel = createMemo(() => {
    const ready = core.harnessCatalog.ready();
    const harnessId = workspace.newThread.composerDraft()?.harnessId;
    return (ready.find((entry) => entry.harnessId === harnessId) ?? ready.at(0))?.label ?? null;
  });

  const [hostSetupMounted, setHostSetupMounted] = createSignal(false);
  const [harnessSetupMounted, setHarnessSetupMounted] = createSignal(false);
  const firstRunBoot = createFirstRunBootGate({
    active: shell.overlays.splashMounted,
    showHostSetup,
    harnessBlocked: workspace.harnessBlocked,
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
            hostLabel={core.daemon.hostPool.primaryHost()?.label.trim() || null}
            harnessLabel={draftHarnessLabel()}
            onAddProject={(byKeyboard) =>
              workspace.newThread.composerDraft()?.onChooseLocation(byKeyboard)
            }
            onOpen={(item, opener) =>
              item === "dictation"
                ? shell.settings.openSettings({ tab: "general", page: "dictation" }, opener)
                : shell.settings.openSettings({ tab: "hosts", page: "remote-access" }, opener)
            }
            onDismiss={() => {
              hostSetupDismissal.dismiss();
              workspace.newThread.focusComposer();
            }}
          />
        </Loading>
      </Errored>
    </Show>
  );

  return (
    <NewThreadCanvas
      bottomInset={props.composerHeight()}
      held={workspace.stage.holding()}
      centered={props.composerCentered()}
      onAnchor={(anchor) => props.onAnchor(anchor)}
      exitRef={(exit) => props.exitRef(exit)}
      forkSourceTitle={workspace.newThread.forkSourceTitle()}
      forkContext={workspace.newThread.forkContext()}
      onRemoveFork={() => {
        if (!workspace.stage.holding()) workspace.newThread.clearForkContext();
      }}
      onRetryFork={() => {
        if (!workspace.stage.holding()) workspace.newThread.retryForkContext();
      }}
      hostId={workspace.newThread.newThreadHostId()}
      isMobile={shell.layout.isMobile()}
      noHarnesses={workspace.harnessBlocked()}
      harnessSetup={
        <LazyBoundary
          title={t("chrome.firstRun.loadHarnessesError")}
          label={t("chrome.firstRun.lookingForHarnesses")}
        >
          <HarnessSetup
            client={core.daemon.getClientForHost(workspace.composerScope().hostId())}
            remote={Boolean(workspace.newThread.newThreadHostId())}
            onMounted={setHarnessSetupMounted}
            hostLabel={newThreadHostPicker() ? noHarnessHostLabel() : null}
            onOpenHarnesses={(opener) =>
              shell.settings.openSettings("harnesses", opener, workspace.composerScope().hostId())
            }
            onOpenHarness={(harnessId, opener) =>
              shell.settings.openSettings(
                { tab: "harnesses", page: { harnessId } },
                opener,
                workspace.composerScope().hostId(),
              )
            }
            onReady={workspace.newThread.focusComposer}
          />
        </LazyBoundary>
      }
      hostSetup={hostSetupCard()}
      hostSwitchable={Boolean(newThreadHostPicker())}
      selector={
        <NewThreadLocationBar
          catalog={workspace.newThread.catalog()}
          defaults={defaultsForHost(workspace.newThread.newThreadHostId())}
          location={workspace.newThread.location()}
          chosenLocation={workspace.newThread.chosenLocation()}
          worktreeOptions={workspace.newThread.worktreeOptions()}
          draftWorktreeOptions={workspace.newThread.draftWorktreeOptions()}
          defaultBaseBranch={workspace.newThread.defaultBaseBranch}
          host={projectsHostFor(workspace.newThread.newThreadHostId())}
          hostPicker={newThreadHostPicker()}
          hostOnly={workspace.harnessBlocked()}
          projectSetup={noProject() ? projectSetup() : undefined}
          connected={workspace.newThread.draftHostOnline()}
          isMobile={shell.layout.isMobile()}
          bottomInset={props.composerHeight()}
          unavailable={workspace.newThread.locationUnavailable()}
          openRequest={workspace.newThread.locationRequest()}
          folderName={workspace.newThread.folderName()}
          onClearFolder={() => {
            if (!workspace.stage.holding()) workspace.newThread.clearDraftFolder();
          }}
          onSelectLocation={selectDraftLocation}
          onDonePicker={workspace.newThread.focusComposer}
        />
      }
    />
  );
}

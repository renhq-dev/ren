import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { createAppOverlayStore } from "../lib/interaction/appOverlays";
import { buildNewThreadCatalog } from "../lib/locations/locationCatalog";
import * as quickSwitcher from "../lib/sidebar/quickSwitcher";
import { stubMatchMedia } from "../test/domStubs";
import { fakeDaemon } from "../test/fakeDaemon";
import { AppOverlays } from "./AppOverlays";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AppOverlays", () => {
  it("skips building Quick Switcher items while closed and rebuilds once opened", () => {
    const buildSpy = vi.spyOn(quickSwitcher, "buildQuickSwitcherItems");
    const [sections, setSections] = createSignal({ pinned: [], folders: [], inbox: [] });
    const [hasGit, setHasGit] = createSignal(false);
    const overlays = createAppOverlayStore();
    overlays.removeSplash();
    const emptyCatalog = buildNewThreadCatalog([], [], []);
    const daemon = fakeDaemon({ connState: () => "connected" });

    dispose = render(
      () => (
        <AppOverlays
          daemon={daemon as never}
          sidebar={{ expandFolder: () => {} }}
          layout={
            {
              isMobile: () => false,
              main: () => undefined,
              revealFolder: () => {},
              toggleLeftSidebar: () => {},
              toggleRightSidebar: () => {},
            } as never
          }
          navigation={
            {
              sidebarSections: sections,
              routeThreadId: () => null,
              selectThread: () => {},
              openLocation: () => {},
              openNewThread: () => {},
              nextAttentionThreadId: () => null,
              isSelectable: () => true,
            } as never
          }
          newThread={
            {
              effectiveSidebarState: () => DEFAULT_SIDEBAR_STATE,
              primaryCatalog: () => emptyCatalog,
              newThreadOpen: () => false,
              focusComposer: () => {},
              pendingThreadIds: () => new Set<string>(),
            } as never
          }
          locationGit={
            {
              draft: () => null,
              hasGit,
              location: () => null,
              changesView: () => null,
              changesMotion: () => undefined,
              locationDiff: {
                mode: () => "working",
                files: () => [],
                branch: () => null,
                baseBranch: () => null,
                selectedPath: () => null,
                selectFile: () => {},
                setMode: () => {},
                loading: () => false,
                error: () => null,
                refresh: () => {},
              } as never,
              gitHistory: {
                commits: () => [],
                selectedSha: () => null,
                selectedCommit: () => null,
                files: () => [],
                selectedPath: () => null,
                loading: () => false,
                error: () => null,
                selectCommit: () => {},
                selectFile: () => {},
                refresh: () => {},
              } as never,
              changesReturnFocus: () => null,
              setChangesView: () => {},
              closeChanges: () => {},
              openGit: () => {},
            } as never
          }
          threadDialogs={
            {
              terminals: {
                isOpen: () => false,
                activeId: () => null,
                quickCreateScope: () => null,
                list: () => [],
                groups: () => ({ local: [], other: [] }),
                summarizeLocation: () => null,
              },
              terminalMotion: () => undefined,
              pendingSignIn: () => null,
              retrySignIn: () => {},
              terminalReturnFocus: () => null,
              closeTerminal: () => {},
              openTerminal: () => {},
              subagentClient: () => null,
              subagentParentThreadId: () => "",
              selectedSubagent: () => null,
              subagentOpenedByKeyboard: () => false,
              subagentReturnFocus: () => null,
              subagentRestoreFocus: () => true,
              closeSubagent: () => {},
              startSignIn: () => {},
            } as never
          }
          settings={
            {
              open: () => false,
              motion: () => undefined,
              tab: () => "general",
              setTab: () => {},
              close: () => {},
              returnFocus: () => null,
              restoreFocus: () => true,
              guard: () => true,
              completeDiscard: () => {},
              harnessCatalog: () => [],
              alternateAccounts: () => [],
              hosts: {
                hosts: () => [],
                primaryHost: () => null,
                loaded: () => true,
              } as never,
              hostScope: () => null,
              primaryClient: () => null,
              entryPage: () => null,
              clearEntryPage: () => {},
              projectDefaults: {} as never,
              client: () => null,
              connected: () => true,
              registerCloseGuard: () => () => {},
              openSettings: () => {},
              schedulesForHost: () => ({}) as never,
              profiles: {} as never,
            } as never
          }
          attention={{ markThreadRead: () => {} } as never}
          peek={
            {
              open: () => false,
              entry: () => null,
              previousEntry: () => null,
              threadId: () => null,
              openedByKeyboard: () => false,
              depth: () => 0,
              previousThreadId: () => null,
              promoting: () => false,
              exitVariant: () => "dismiss",
              restoreFocus: () => true,
              returnFocusEl: () => null,
              setPanel: () => {},
              setAtBottom: () => {},
              setReadyThreadId: () => {},
              back: () => {},
              close: () => {},
              peek: () => {},
              peekHarness: () => {},
            } as never
          }
          peekScope={
            {
              catalog: () => [],
              alternateAccounts: () => [],
              hostInfo: () => null,
              hostId: () => null,
              offlineNotice: () => null,
            } as never
          }
          threadLookup={
            {
              get: () => null,
              byId: () => null,
              request: () => {},
            } as never
          }
          harnessSubagents={
            {
              subscription: () => null,
              recover: () => {},
              onTimeline: () => {},
            } as never
          }
          harnessCatalog={{ catalog: () => [], refresh: () => {} } as never}
          usage={{ reports: () => [], refreshAll: async () => {} } as never}
          apiKeys={{} as never}
          skillCache={{} as never}
          appUpdates={{} as never}
          whatsNew={null}
          onCheckForUpdates={() => {}}
          onShowUpdateInSidebar={() => {}}
          onWhatsNewViewed={() => {}}
          getWhatsNewReturnFocus={() => null}
          readyThread={() => null}
          selectedThread={() => null}
          overlays={overlays}
          bootPhase={() => "ready"}
          splashError={() => ({ title: null, command: null, hint: null })}
          summarizeThread={() => ({}) as never}
          onOpenPeekedThread={() => {}}
          onDialogClick={() => {}}
        />
      ),
      document.body,
    );

    expect(buildSpy).not.toHaveBeenCalled();

    setSections({ pinned: [], folders: [], inbox: [] });
    setHasGit(true);
    expect(buildSpy).not.toHaveBeenCalled();

    overlays.setQuickSwitcherOpen(true);
    expect(buildSpy).toHaveBeenCalledTimes(1);

    setHasGit(false);
    expect(buildSpy).toHaveBeenCalledTimes(2);

    overlays.setQuickSwitcherOpen(false);
    setSections({ pinned: [], folders: [], inbox: [] });
    setHasGit(true);
    expect(buildSpy).toHaveBeenCalledTimes(2);
  });
});

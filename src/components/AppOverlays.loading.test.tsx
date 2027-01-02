import { createRoot, createSignal, flush, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { actionFailure } from "../lib/actionFailure";
import { createSkills } from "../lib/composer/skills";
import { initI18n } from "../lib/i18n/runtime";
import {
  attachOverlay,
  dialogLayers,
  hasAbsorbingPopover,
  isModalOpen,
} from "../lib/interaction/overlay";
import { buildNewThreadCatalog } from "../lib/locations/locationCatalog";
import type { ReleaseMetadata } from "../lib/platform/changelog";
import { createAppNotices } from "../lib/shell/appNotices";
import { createAppOverlayStore } from "../lib/shell/appOverlays";
import { createAppShortcuts } from "../lib/shell/appShortcuts";
import { ShellContext, type ShellRuntime } from "../lib/shell/shellContext";
import { createTopOverlayStack } from "../lib/timeline/timelineEffects";
import { stubMatchMedia } from "../test/domStubs";
import { makeThread } from "../test/builders";
import { asHostId } from "../lib/daemon/hostRef";
import type { HostScope } from "../lib/harnesses/hostScope";
import type { HarnessCatalogEntry } from "../lib/harnesses/models";
import { PluginFeaturesContext, defaultPluginFeatures } from "../lib/pluginFeatures";
import { createSwarmStore } from "../lib/swarm/swarmStore";
import { fakeDaemon, fakeHostPool, fakePeer } from "../test/fakeDaemon";
import { fakePluginClient } from "../test/fakePluginClient";
import { ComposerInput } from "./composer/ComposerInput";
import { AppOverlays } from "./AppOverlays";
import { DialogBackdrop } from "./ui/DialogBackdrop";

const dialogsGate = vi.hoisted(() => {
  let release = () => {};
  return {
    ready: new Promise<void>((resolve) => {
      release = resolve;
    }),
    release: () => release(),
  };
});

vi.mock("./AppDialogs", async (importOriginal) => {
  await dialogsGate.ready;
  return importOriginal();
});

let dispose: (() => void) | null = null;
const rootDisposers: (() => void)[] = [];

beforeAll(async () => {
  await initI18n();
  if (typeof Element.prototype.scrollIntoView !== "function") {
    Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value() {} });
  }
});

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  while (rootDisposers.length) rootDisposers.pop()!();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createOwned<T>(build: () => T): T {
  return createRoot((stop) => {
    rootDisposers.push(stop);
    return build();
  });
}

function createRuntime(opts: {
  overlays: ReturnType<typeof createAppOverlayStore>;
  main: () => HTMLElement | undefined;
  whatsNew: ReleaseMetadata;
  onOpenWhatsNew: (returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  daemon?: ReturnType<typeof fakeDaemon>;
  swarmScope?: Pick<HostScope, "hostId" | "catalog">;
}) {
  const emptyCatalog = buildNewThreadCatalog([], [], []);
  const daemon = opts.daemon ?? fakeDaemon({ connState: () => "connected" });
  const defaultSwarmScope: Pick<HostScope, "hostId" | "catalog"> = {
    hostId: () => null,
    catalog: () => [],
  };
  const invokedSubagents: Pick<
    ShellRuntime["pluginFeatures"]["invokedSubagents"],
    "catalogForHost"
  > = {
    catalogForHost: () => [],
  };
  const notices = createOwned(() =>
    createAppNotices({
      hasBooted: () => true,
      connState: () => "connected",
      error: () => null,
      connect: () => {},
      reload: () => {},
      offlineNotice: () => null,
      timelineNotice: () => false,
      actionFailure,
    }),
  );
  const topOverlays = createOwned(() => createTopOverlayStack());

  return {
    core: {
      daemon: daemon as never,
      sidebar: { expandFolder: () => {} } as never,
      harnessCatalog: { catalog: () => [], refresh: () => {} } as never,
      usage: { primaryReports: () => [], refreshAll: async () => {} } as never,
      apiKeys: {} as never,
      skillCache: {} as never,
    } as never,
    workspace: {
      navigation: {
        sidebarSections: () => ({ pinned: [], folders: [], inbox: [] }),
        routeThreadId: () => "thread-1",
        selectThread: () => {},
        openLocation: () => {},
        openNewThread: () => {},
        nextAttentionThreadId: () => null,
        isSelectable: () => true,
      } as never,
      newThread: {
        effectiveSidebarState: () => DEFAULT_SIDEBAR_STATE,
        primaryCatalog: () => emptyCatalog,
        newThreadOpen: () => false,
        focusComposer: () => {},
        pendingThreadIds: () => new Set<string>(),
      } as never,
      locationGit: {
        draft: () => null,
        hasGit: () => false,
        location: () => null,
        host: () => null,
        changesView: () => null,
        changesMotion: () => undefined,
        locationDiff: {
          mode: () => "working",
          files: () => [],
          branch: () => null,
          baseBranch: () => null,
          hostId: () => null,
          offline: () => false,
          settled: () => true,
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
      } as never,
      attention: { markThreadRead: () => {} } as never,
      peek: {
        open: () => false,
        entry: () => null,
        previousEntry: () => null,
        threadId: () => null,
        presentedTargetId: () => null,
        openedByKeyboard: () => false,
        depth: () => 0,
        previousThreadId: () => null,
        promoting: () => false,
        exitVariant: () => "dismiss",
        restoreFocus: () => true,
        returnFocusEl: () => null,
        setPanel: () => {},
        setTimeline: () => {},
        setReadyThreadId: () => {},
        back: () => {},
        close: () => {},
        peek: () => {},
        peekHarness: () => {},
      } as never,
      peekScope: {
        catalog: () => [],
        alternateAccounts: () => [],
        hostInfo: () => null,
        hostId: () => null,
        offlineNotice: () => null,
        offlineBusy: () => false,
        offlineConnecting: () => false,
      } as never,
      swarmScope: opts.swarmScope ?? defaultSwarmScope,
      threadLookup: {
        get: () => null,
        byId: () => null,
        request: () => {},
      } as never,
      harnessSubagents: {
        forThread: () => [],
        subscription: () => null,
        switcherHydratedSubagents: () => new Map(),
        setAllThreadsRequired: () => {},
        recover: () => {},
        onTimeline: () => {},
      } as never,
      threadActivity: { bgItems: () => [] } as never,
      rightSidebar: { remote: () => false } as never,
      worktreeSetup: undefined as never,
      worktreeName: () => null,
      worktreeHostId: () => null,
      threadScope: { hostId: () => null, catalog: () => [] } as never,
      readyThread: () => null,
      selectedThread: () => null,
      presentedId: () => null,
    } as never,
    layout: {
      isMobile: () => false,
      mobileLeftSidebarOpen: () => false,
      aside: () => undefined,
      leftSidebarOpen: () => false,
      rightSidebarSlot: () => false,
      main: opts.main,
      rightAside: () => undefined,
      revealFolder: () => {},
      toggleLeftSidebar: () => {},
      toggleRightSidebar: () => {},
      rightSidebarAvailable: () => false,
    } as never,
    threadDialogs: {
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
      startSignIn: () => {},
    } as never,
    settings: {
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
      hosts: { hosts: () => [], primaryHost: () => null, loaded: () => true } as never,
      hostScope: () => null,
      scope: {
        offlineNotice: () => null,
        offlineBusy: () => false,
        offlineConnecting: () => false,
      } as never,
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
    } as never,
    overlays: opts.overlays,
    notices,
    inlineNotice: () => null,
    hasModal: () => false,
    suppressQuietConnection: () => false,
    topOverlays,
    noticeBelowBar: () => false,
    stageSearchOpen: () => false,
    stageHasStatusNotice: () => false,
    onOpenHosts: () => {},
    topBar: () => null,
    summarizeThread: () => ({}) as never,
    onOpenPeekedThread: () => {},
    updates: {
      appUpdates: {} as never,
      checkForUpdates: () => {},
      showUpdateInSidebar: () => {},
      openWhatsNew: opts.onOpenWhatsNew,
      markWhatsNewViewed: () => {},
      whatsNewReturnFocus: opts.overlays.whatsNewReturnFocus,
    } as never,
    whatsNew: opts.whatsNew,
    boot: {
      phase: () => "ready",
      splashError: () => ({ title: null, command: null, hint: null }),
    } as never,
    pluginFeatures: { invokedSubagents },
    onContentClick: () => {},
  } as unknown as ShellRuntime;
}

function typeIntoActive(text: string) {
  const active = document.activeElement;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
    active.value += text;
    active.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

describe("AppOverlays Quick Switcher while AppDialogs is pending", () => {
  it("focuses the switcher input immediately on Cmd/Ctrl+K, shields the focused composer from typing and Enter, and hands off the query when AppDialogs resolves", async () => {
    const overlays = createAppOverlayStore();
    overlays.removeSplash();
    flush();

    const onSubmit = vi.fn();
    const findInThread = vi.fn();
    const onOpenWhatsNew = vi.fn((returnFocusEl?: HTMLElement | null, byKeyboard = false) => {
      overlays.openWhatsNew(returnFocusEl ?? null, byKeyboard);
    });
    const [draft, setDraft] = createSignal("keep this draft");
    let mainEl: HTMLElement | undefined;

    const runtime = createRuntime({
      overlays,
      main: () => mainEl,
      whatsNew: {
        version: "0.3.0",
        date: "2026-12-25",
        itemCount: 1,
        sourceDigest: "digest-030",
      },
      onOpenWhatsNew,
    });

    createOwned(() =>
      createAppShortcuts({
        hasBooted: () => true,
        canDictate: () => false,
        workspace: {
          newThread: {
            newThreadOpen: () => false,
            hasContent: () => true,
            selectedPending: () => null,
            focusComposer: () => {},
          },
          navigation: {
            closeDraft: () => {},
            routeThreadId: () => "thread-1",
            sidebarNodeMap: () => new Map(),
            adjacentThreadId: () => null,
            nextAttentionThreadId: () => null,
            selectThread: () => {},
            goBack: () => false,
            goForward: () => false,
            openNewThread: () => {},
          },
          stage: {
            holding: () => false,
            afterSwitch: (run) => run(),
          },
          peek: {
            open: () => false,
            entry: () => null,
            panel: () => undefined,
            stepHarness: () => {},
            close: () => {},
          },
          harnessSubagents: { forThread: () => [] },
          threadActions: {
            runPower: async () => false,
            dismissFailed: () => {},
            powerState: () => null,
          },
          readyThread: () => makeThread("thread-1"),
          threadScope: { connected: () => true },
          stopThread: () => {},
          toggleDictation: () => {},
        },
        shell: {
          layout: {
            isMobile: () => false,
            mobileLeftSidebarOpen: () => false,
            main: () => mainEl,
            aside: () => undefined,
            closeMobileLeftSidebar: () => {},
            toggleLeftSidebar: () => {},
            toggleRightSidebar: () => {},
            runWhenMainInteractive: (fn) => fn(),
          },
          overlays: {
            quickSwitcherOpen: overlays.quickSwitcherOpen,
            setQuickSwitcherOpen: overlays.setQuickSwitcherOpen,
          },
          settings: {
            open: () => false,
            toggle: () => {},
          },
          threadDialogs: {
            terminals: { isOpen: () => false },
            openTerminal: () => {},
            closeTerminal: () => {},
          },
          findInThread,
        },
      }),
    );

    flush();

    dispose = render(() => {
      const skills = createSkills({
        client: () => ({ listSkills: async () => [] }),
        connState: () => "connected",
        session: () => "thread-1",
        source: () => ({ threadId: "thread-1", harnessId: "codex" }),
      });
      return (
        <ShellContext value={runtime}>
          <main
            id="root"
            ref={(el) => {
              mainEl = el;
            }}
          >
            <ComposerInput
              ref={() => {}}
              text={draft()}
              mentions={[]}
              sessionKey="thread-1"
              threadId="thread-1"
              draftMode={false}
              focusKey={0}
              locations={[]}
              unreadThreadIds={new Set()}
              workingThreadIds={new Set()}
              skills={skills}
              creating={false}
              recording={false}
              held={false}
              canQueue={false}
              placeholder="Message"
              prediction={null}
              predictionKey={null}
              preview={null}
              transcribing={false}
              listening={false}
              anchorRect={() => new DOMRect()}
              readSentPrompts={() => null}
              threads={[]}
              onCommit={setDraft}
              onFiles={() => {}}
              onSubmit={onSubmit}
            >
              {null}
            </ComposerInput>
          </main>
          <DialogBackdrop />
          <AppOverlays />
        </ShellContext>
      );
    }, document.body);

    const composer = mainEl!.querySelector<HTMLTextAreaElement>("textarea")!;
    composer.focus();
    expect(document.activeElement).toBe(composer);

    const openShortcut = () => {
      (document.activeElement ?? window).dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "k",
          code: "KeyK",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      flush();
    };

    const popover = document.createElement("button");
    document.body.append(popover);
    const removePopover = attachOverlay({
      modal: false,
      absorbs: true,
      contains: (target) => target === popover,
      opener: () => composer,
      onClose: () => {
        removePopover();
        popover.remove();
      },
    });
    rootDisposers.push(removePopover);
    popover.focus();
    flush();
    expect(hasAbsorbingPopover()).toBe(true);
    openShortcut();
    expect(popover.isConnected).toBe(false);
    expect(hasAbsorbingPopover()).toBe(false);
    expect(isModalOpen()).toBe(true);
    expect(dialogLayers()).toHaveLength(1);
    expect(mainEl?.getAttribute("aria-hidden")).toBe("true");
    expect(overlays.quickSwitcherOpen()).toBe(true);
    const firstLoadingInput = document.querySelector<HTMLInputElement>(
      '[data-quick-switcher-loading] input[role="combobox"]',
    )!;
    expect(firstLoadingInput).not.toBeNull();
    expect(document.activeElement).toBe(firstLoadingInput);
    firstLoadingInput.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "f",
        code: "KeyF",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    flush();
    expect(findInThread).not.toHaveBeenCalled();

    typeIntoActive("aborted");
    flush();
    expect(firstLoadingInput.value).toBe("aborted");
    expect(untrack(draft)).toBe("keep this draft");
    expect(composer.value).toBe("keep this draft");

    firstLoadingInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    flush();
    expect(overlays.quickSwitcherOpen()).toBe(false);
    expect(isModalOpen()).toBe(false);
    expect(mainEl?.hasAttribute("aria-hidden")).toBe(false);
    expect(document.activeElement).toBe(composer);

    openShortcut();
    const loadingInput = document.querySelector<HTMLInputElement>(
      '[data-quick-switcher-loading] input[role="combobox"]',
    )!;
    expect(loadingInput).not.toBeNull();
    expect(loadingInput.value).toBe("");
    expect(document.activeElement).toBe(loadingInput);

    typeIntoActive("changelog");
    flush();
    const enterWhileLoading = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    document.activeElement!.dispatchEvent(enterWhileLoading);
    flush();

    expect(enterWhileLoading.defaultPrevented).toBe(true);
    expect(untrack(draft)).toBe("keep this draft");
    expect(composer.value).toBe("keep this draft");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(overlays.quickSwitcherOpen()).toBe(true);
    expect(loadingInput.value).toBe("changelog");

    const scrim = document.querySelector('[data-dialog-backdrop][data-state="open"]');
    expect(scrim).not.toBeNull();
    dialogsGate.release();
    await import("./AppDialogs");
    await vi.waitFor(() => {
      expect(document.querySelector("[data-quick-switcher-loading]")).toBeNull();
      expect(document.querySelector('[role="option"]')).not.toBeNull();
    });

    const realInput = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(realInput).not.toBeNull();
    expect(realInput).not.toBe(loadingInput);
    expect(realInput.value).toBe("changelog");
    expect(realInput.selectionStart).toBe("changelog".length);
    expect(realInput.selectionEnd).toBe("changelog".length);
    expect(document.activeElement).toBe(realInput);
    expect(dialogLayers()).toHaveLength(1);
    expect(document.querySelector('[data-dialog-backdrop][data-state="open"]')).toBe(scrim);
    expect(mainEl?.getAttribute("aria-hidden")).toBe("true");
    expect(untrack(draft)).toBe("keep this draft");
    expect(composer.value).toBe("keep this draft");
    expect(onSubmit).not.toHaveBeenCalled();

    realInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    flush();
    expect(overlays.quickSwitcherOpen()).toBe(false);
    expect(onOpenWhatsNew).toHaveBeenCalledWith(null, true);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(untrack(draft)).toBe("keep this draft");

    overlays.closeWhatsNew();
    flush();
    composer.focus();
    openShortcut();
    const reopenedInput = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(reopenedInput).not.toBeNull();
    expect(reopenedInput.value).toBe("");
  });

  it("passes the execution host catalog from swarmScope to SwarmOverlay in AppDialogs", async () => {
    dialogsGate.release();
    await import("./AppDialogs");
    const peer = fakePluginClient(async (_plugin, method) => {
      if (method === "get-goal") return { goal: "Ship cross-host", worktreeAvailable: true };
      if (method === "get-messages") return { messages: [], nextCursor: null };
      return {};
    });
    const observeDiff = vi.fn(() => ({
      subscribe: () => () => {},
      release: () => Promise.resolve(),
    }));
    const peerClient = Object.assign(Object.create(peer.client), { observeDiff });
    const daemon = fakeDaemon({
      connState: () => "connected",
      getClient: () => peerClient,
      hostPool: fakeHostPool({
        connectedChannels: () => [fakePeer("mac", peerClient)],
      }),
    });
    const macCatalog: HarnessCatalogEntry[] = [
      {
        harnessId: "codex",
        label: "Codex",
        permissions: [],
        models: [{ id: "mac-only-model", label: "Mac Only Model", reasoningOptions: [] }],
      },
    ];
    const overlays = createAppOverlayStore();
    const swarms = createOwned(() =>
      createSwarmStore({
        hosts: () => [{ serverId: "mac", client: peer.client }],
        primaryHostId: () => "home",
      }),
    );
    const runtime = createRuntime({
      overlays,
      main: () => undefined,
      whatsNew: {
        version: "1.0.0",
        date: "2027-01-01",
        itemCount: 0,
        sourceDigest: "digest-100",
      },
      onOpenWhatsNew: () => {},
      daemon,
      swarmScope: {
        hostId: () => asHostId("mac"),
        catalog: () => macCatalog,
      },
    });
    dispose = render(
      () => (
        <PluginFeaturesContext value={{ ...defaultPluginFeatures, swarms }}>
          <ShellContext value={runtime}>
            <AppOverlays />
          </ShellContext>
        </PluginFeaturesContext>
      ),
      document.body,
    );
    flush();
    peer.push({
      runs: [
        {
          id: "r-mac",
          originAgentId: "owner",
          originServerId: "home",
          name: "remote-swarm",
          status: "active",
          worktree: "/repo",
          workspaceId: "ws-1",
          branch: "feat/remote",
          baseCommit: "abc",
          startedAt: new Date().toISOString(),
          peers: [
            {
              agentId: "p-mac",
              name: "opal",
              provider: "codex",
              model: "mac-only-model",
              status: "active",
              activity: "working",
              lastReadId: 0,
              lastReadAt: new Date().toISOString(),
              unreadCount: 0,
              commitCount: 0,
            },
          ],
          claims: [],
          signedOffCount: 0,
          messageCount: 0,
          commitCount: 0,
          recentCommits: [],
        },
      ],
    });
    flush();
    swarms.open(asHostId("mac"), "r-mac");
    flush();

    await vi.waitFor(() => {
      flush();
      const peerRow = document.querySelector<HTMLElement>("[data-peer-state]");
      expect(peerRow?.textContent).toContain("Mac Only Model");
    });
  });
});

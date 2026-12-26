import { createContext, useContext, type Accessor } from "solid-js";
import type { RenAgent } from "@ren/client";
import type { ApiKeyHarness } from "@ren/protocol/ren/credentials";
import type { BootPhase } from "../lib/boot";
import type { OptimisticStore } from "../lib/composer/optimistic";
import type { SkillCache } from "../lib/composer/skills";
import type { LocationGitStore } from "../lib/git/locationGitStore";
import type { HostScope } from "../lib/harnesses/hostScope";
import type { WorktreeSetupStore } from "../lib/locations/worktreeSetup";
import type { AppUpdatesStore } from "../lib/platform/appUpdates";
import type { ReleaseMetadata } from "../lib/platform/changelog";
import type { PromptPredictionsStore } from "../lib/settings/promptPredictionsStore";
import type {
  createHarnessCatalogSync,
  SettingsController,
} from "../lib/settings/settingsController";
import type { AppDaemonStore } from "../lib/shell/appDaemon";
import type { createAppNotices } from "../lib/shell/appNotices";
import type { AppOverlayStore } from "../lib/shell/appOverlays";
import type { resolveTopBar } from "../lib/shell/layout";
import type { ShellLayout } from "../lib/shell/shellLayout";
import type { SidebarNode } from "../lib/sidebar/sidebar";
import type { SidebarStore } from "../lib/sidebar/sidebarStore";
import type { HarnessSubagentStore } from "../lib/threads/harnessSubagents";
import type { createNewThreadStore } from "../lib/threads/newThreadStore";
import type { ReturnTarget } from "../lib/threads/returnTarget";
import type { RightSidebarState } from "../lib/threads/stageDetails";
import type { createThreadActionHandlers } from "../lib/threads/threadActionHandlers";
import type { ThreadActivityStore } from "../lib/threads/threadActivity";
import type { createThreadAttention } from "../lib/threads/threadAttention";
import type { ThreadDialogs } from "../lib/threads/threadDialogs";
import type { ThreadNavigation } from "../lib/threads/threadNavigation";
import type { ThreadLookup, ThreadPeek } from "../lib/threads/threadPeek";
import type { StageSwitch } from "../lib/timeline/stageSwitch";
import type { ApiKeyStore } from "../lib/usage/apiKeyStore";
import type { createUsageStore } from "../lib/usage/usageStore";
import type { ThreadPeekSummary } from "./thread/ThreadPeekDialog";
import type { createOutOfQuotaTail } from "./timeline/OutOfQuotaTail";

export interface AppContextValue {
  daemon: AppDaemonStore;
  sidebar: SidebarStore;
  layout: ShellLayout;
  navigation: ThreadNavigation;
  newThread: ReturnType<typeof createNewThreadStore>;
  locationGit: LocationGitStore;
  worktreeSetup?: WorktreeSetupStore;
  worktreeName?: Accessor<string | null>;
  worktreeHostId?: Accessor<string | undefined>;
  threadDialogs: ThreadDialogs;
  settings: SettingsController;
  attention: ReturnType<typeof createThreadAttention>;
  overlays: AppOverlayStore;
  notices: ReturnType<typeof createAppNotices>;
  peek: ThreadPeek;
  peekScope: HostScope;
  threadLookup: ThreadLookup;
  archivedThreads?: Accessor<readonly RenAgent[]>;
  harnessSubagents: HarnessSubagentStore;
  harnessCatalog: ReturnType<typeof createHarnessCatalogSync>;
  usage: ReturnType<typeof createUsageStore>;
  apiKeys: Record<ApiKeyHarness, ApiKeyStore>;
  skillCache: SkillCache;
  optimistic: OptimisticStore;
  promptPredictions: PromptPredictionsStore;
  threadActivity: ThreadActivityStore;
  outOfQuotaTail: ReturnType<typeof createOutOfQuotaTail>;
  threadScope: HostScope;
  presentedScope: HostScope;
  composerScope: Accessor<HostScope>;
  stage: StageSwitch;
  rightSidebar: RightSidebarState;
  hasBooted: Accessor<boolean>;
  selectedThread: Accessor<RenAgent | null>;
  readyThread: Accessor<RenAgent | null>;
  readyThreadId: Accessor<string | undefined>;
  hostOffline: Accessor<boolean>;
  draftPresented: Accessor<boolean>;
  presentedId: Accessor<string | null>;
  presentedThread: Accessor<RenAgent | null>;
  presentedNode: Accessor<SidebarNode | null>;
  presentedReturnTarget: Accessor<ReturnTarget | null>;
  harnessBlocked: Accessor<boolean>;
  hasRightSidebarContent: Accessor<boolean>;
  topBar: Accessor<ReturnType<typeof resolveTopBar>>;
  sameWorktreeThreads: Accessor<SidebarNode[]>;
  collapsedUpdateDot: Accessor<"accent" | "warn" | null>;
  unreadThreadIds: Accessor<ReadonlySet<string>>;
  workingThreadIds: Accessor<ReadonlySet<string>>;
  waitingThreadIds: Accessor<ReadonlySet<string>>;
  timelineRefresh: Accessor<{ threadId: string } | null>;
  divergedIds: Accessor<ReadonlySet<string>>;
  appUpdates: AppUpdatesStore;
  whatsNew: ReleaseMetadata | null;
  onCheckForUpdates: () => void;
  onShowUpdateInSidebar: () => void;
  onOpenWhatsNew: (returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  onWhatsNewViewed: () => void;
  getWhatsNewReturnFocus: () => HTMLElement | null;
  bootPhase: Accessor<BootPhase>;
  splashError: Accessor<{ title: string | null; command: string | null; hint: string | null }>;
  threadActions: ReturnType<typeof createThreadActionHandlers>["handlers"];
  setDiverged: (threadId: string, diverged: boolean) => void;
  onReadyTimelineChange: (id: string | null) => void;
  onOpenSubagent: (
    subagentId: string,
    returnFocusEl?: HTMLElement | null,
    byKeyboard?: boolean,
    parentThreadId?: string,
  ) => void;
  onSelectThread: (threadId: string, handOff?: boolean) => void;
  onOpenFiles: (path: string, returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  onOpenSetup: (returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  onOpenTerminals: (returnFocusEl: HTMLElement, byKeyboard?: boolean) => void;
  onMainClick: (e: MouseEvent) => void;
  onDialogClick: (e: MouseEvent) => void;
  summarizeThread: (thread: RenAgent) => ThreadPeekSummary;
  onOpenPeekedThread: (id: string) => void;
}

export const AppContext = createContext<AppContextValue>();

export function useAppContext(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new TypeError();
  return ctx;
}

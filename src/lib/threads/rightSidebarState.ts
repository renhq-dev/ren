import { createEffect, createMemo, untrack, type Accessor } from "solid-js";
import type { Thread } from "../daemon/domain";
import {
  hostIdFromKey,
  isRemoteHostKey,
  asHostKey,
  type HostKey,
  type HostKeyInput,
} from "../daemon/hostRef";
import {
  createRightSidebarView,
  isSettledLine,
  type LocationGitStore,
  type RightSidebarView,
} from "../git/locationGitStore";
import type { WorktreeSetupStore } from "../locations/worktreeSetup";
import { isPrWatchWork } from "../prWatch/prWatchDetails";
import type { PrWatchStore } from "../prWatch/prWatchStore";
import type { StageSwitch } from "../timeline/stageSwitch";
import type { ThreadActivityStore, ThreadRelations } from "./threadActivity";

interface StageInstructionsView {
  status: () => "idle" | "loading" | "ready" | "error";
  file: () => unknown;
  applied: (threadId: HostKeyInput) => unknown;
  loadApplied: (threadId: HostKeyInput) => Promise<void>;
}

interface RightSidebarStateOptions {
  thread: Accessor<Thread | null>;
  shown: Accessor<boolean>;
  locationGit: Pick<
    LocationGitStore,
    "location" | "locationDiff" | "draft" | "draftTarget" | "host" | "remote"
  >;
  activity: ThreadActivityStore;
  instructions: StageInstructionsView;
  prWatch: Accessor<Pick<PrWatchStore, "hostState"> | null>;
  worktreeSetup?: WorktreeSetupStore;
}

export interface RightSidebarState {
  selectedThreadId?: Accessor<HostKey | null> | undefined;
  view: RightSidebarView;
  activity: ThreadActivityStore;
  worktreeSetup?: WorktreeSetupStore | undefined;
  host: LocationGitStore["host"];
  remote: Accessor<boolean>;
  draft: LocationGitStore["draft"];
  draftTarget: LocationGitStore["draftTarget"];
}

export function createRightSidebarState(options: RightSidebarStateOptions) {
  const { locationGit, activity, instructions, worktreeSetup } = options;
  const next = createRightSidebarView({
    location: locationGit.location,
    diff: locationGit.locationDiff,
  });
  const threadId = createMemo(() => {
    const thread = options.thread();
    return thread ? asHostKey(thread.id) : null;
  });

  const instructionsKey = createMemo(() => {
    const thread = options.thread();
    if (!thread || !options.shown() || instructions.status() !== "ready") return null;
    if (locationGit.remote() || isRemoteHostKey(thread.id)) return null;
    return [thread.id, thread.provider, thread.model ?? "", thread.status].join("\n");
  });
  createEffect(
    () => [instructionsKey(), threadId(), instructions.file()] as const,
    ([key, id]) => {
      if (key && id) void untrack(() => instructions.loadApplied(id));
    },
  );

  const settled = createMemo(() => {
    const thread = options.thread();
    if (!thread || !options.shown()) return true;
    const { id } = thread;
    return (
      (!next.isGit() || isSettledLine(next.changes())) &&
      (!instructionsKey() || instructions.applied(id) !== undefined) &&
      (!thread.backgroundWork || activity.bgKnown()) &&
      (Boolean(options.prWatch()?.hostState(hostIdFromKey(id))) ||
        !activity.bgItems().some(isPrWatchWork))
    );
  });

  function present(
    { createHeld, holding }: Pick<StageSwitch, "createHeld" | "holding">,
    relations: ThreadRelations,
  ): RightSidebarState {
    const view: RightSidebarView = {
      location: createHeld(next.location),
      isGit: createHeld(next.isGit),
      baseRef: createHeld(next.baseRef),
      changes: createHeld(next.changes),
      error: createHeld(next.error),
      retry: next.retry,
    };
    const shownActivity: ThreadActivityStore = {
      ...relations,
      bgItems: createHeld(activity.bgItems),
      bgKnown: createHeld(activity.bgKnown),
      stoppingIds: createHeld(activity.stoppingIds),
      stopError: createHeld(activity.stopError),
      stopWork: activity.stopWork,
      clearStopError: activity.clearStopError,
    };
    const heldWorktreeSetup: WorktreeSetupStore | undefined = worktreeSetup
      ? {
          worktreeId: createHeld(worktreeSetup.worktreeId),
          state: createHeld(worktreeSetup.state),
          folded: createHeld(worktreeSetup.folded),
          blockedConfig: createHeld(worktreeSetup.blockedConfig),
          starting: createHeld(worktreeSetup.starting),
          rerunError: createHeld(worktreeSetup.rerunError),
          refreshBlockedConfig: worktreeSetup.refreshBlockedConfig,
          dismiss: () => {
            if (!holding()) worktreeSetup.dismiss();
          },
          rerun: async () => {
            if (!holding()) await worktreeSetup.rerun();
          },
        }
      : undefined;

    return {
      selectedThreadId: threadId,
      view,
      activity: shownActivity,
      worktreeSetup: heldWorktreeSetup,
      host: createHeld(locationGit.host),
      remote: createHeld(locationGit.remote),
      draft: createHeld(locationGit.draft),
      draftTarget: createHeld(locationGit.draftTarget),
    };
  }
  return { settled, present };
}

import { createEffect, createMemo, on, untrack, type Accessor } from "solid-js";
import type { RenAgent } from "@ren/client";
import { hostIdFromKey, isRemoteHostKey } from "../daemon/hostRef";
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
  applied: (threadId: string) => unknown;
  loadApplied: (threadId: string) => Promise<void>;
}

interface RightSidebarStateOptions {
  stage: Pick<StageSwitch, "createHeld"> & Partial<Pick<StageSwitch, "holding">>;
  thread: Accessor<RenAgent | null>;
  shown: Accessor<boolean>;
  locationGit: Pick<
    LocationGitStore,
    "location" | "locationDiff" | "draft" | "draftTarget" | "host" | "remote"
  >;
  activity: ThreadActivityStore;
  relations: ThreadRelations;
  instructions: StageInstructionsView;
  prWatch: Accessor<Pick<PrWatchStore, "hostState"> | null>;
  worktreeSetup?: WorktreeSetupStore;
}

export interface RightSidebarState {
  view: RightSidebarView;
  activity: ThreadActivityStore;
  worktreeSetup?: WorktreeSetupStore | undefined;
  host: ReturnType<LocationGitStore["host"]> extends infer H ? Accessor<H> : never;
  remote: Accessor<boolean>;
  draft: LocationGitStore["draft"];
  draftTarget: LocationGitStore["draftTarget"];
}

export function createRightSidebarState(options: RightSidebarStateOptions) {
  const { locationGit, activity, instructions } = options;
  const { createHeld } = options.stage;
  const holding = () => options.stage.holding?.() ?? false;
  const next = createRightSidebarView({
    location: locationGit.location,
    diff: locationGit.locationDiff,
  });
  const threadId = createMemo(() => options.thread()?.id ?? null);

  const instructionsKey = createMemo(() => {
    const thread = options.thread();
    if (!thread || !options.shown() || instructions.status() !== "ready") return null;
    if (locationGit.remote() || isRemoteHostKey(thread.id)) return null;
    return [thread.id, thread.provider, thread.model ?? "", thread.status].join("\n");
  });
  createEffect(
    on([instructionsKey, instructions.file], ([key]) => {
      const id = untrack(threadId);
      if (key && id) void instructions.loadApplied(id);
    }),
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

  const view: RightSidebarView = {
    location: createHeld(next.location),
    isGit: createHeld(next.isGit),
    baseRef: createHeld(next.baseRef),
    changes: createHeld(next.changes),
    error: createHeld(next.error),
    retry: next.retry,
  };
  const shownActivity: ThreadActivityStore = {
    ...options.relations,
    bgItems: createHeld(activity.bgItems),
    bgKnown: createHeld(activity.bgKnown),
    stoppingIds: createHeld(activity.stoppingIds),
    stopError: createHeld(activity.stopError),
    stopWork: activity.stopWork,
    clearStopError: activity.clearStopError,
  };
  const heldWorktreeSetup: WorktreeSetupStore | undefined = options.worktreeSetup
    ? {
        worktreeId: createHeld(options.worktreeSetup.worktreeId),
        state: createHeld(options.worktreeSetup.state),
        folded: createHeld(options.worktreeSetup.folded),
        blockedConfig: createHeld(options.worktreeSetup.blockedConfig),
        refreshBlockedConfig: options.worktreeSetup.refreshBlockedConfig,
        starting: createHeld(options.worktreeSetup.starting),
        rerunError: createHeld(options.worktreeSetup.rerunError),
        dismiss: () => {
          if (!holding()) options.worktreeSetup?.dismiss();
        },
        rerun: async () => {
          if (!holding()) await options.worktreeSetup?.rerun();
        },
      }
    : undefined;

  return {
    settled,
    rightSidebar: {
      view,
      activity: shownActivity,
      worktreeSetup: heldWorktreeSetup,
      host: createHeld(locationGit.host),
      remote: createHeld(locationGit.remote),
      draft: createHeld(locationGit.draft),
      draftTarget: createHeld(locationGit.draftTarget),
    },
  };
}

export {
  closable,
  observationResource,
  OwnedSubscriptions,
  type Own,
  type OwnedResource,
  type OwnedSubscription,
  type SubscriptionObserver,
} from "./owned.js";
import { CLIENT_CAPS, type ClientCapability } from "@ren/protocol/client-capabilities";

// Protocol support belongs to the installed client. Keep this exhaustive as the protocol evolves.
export const DEFAULT_CLIENT_CAPABILITIES = {
  [CLIENT_CAPS.agentActiveTurnBehaviors]: true,
  [CLIENT_CAPS.terminalChunkedReplay]: true,
  [CLIENT_CAPS.binaryChunkingV1]: true,
  [CLIENT_CAPS.helloRejection]: true,
  [CLIENT_CAPS.evolvableHelloRejection]: true,
  [CLIENT_CAPS.ownedSubscriptions]: true,
  [CLIENT_CAPS.selectiveAgentTimeline]: true,
  [CLIENT_CAPS.reasoningMergeEnum]: true,
  [CLIENT_CAPS.customModeIcons]: true,
  [CLIENT_CAPS.terminalReflowableSnapshot]: true,
  [CLIENT_CAPS.providerSubagents]: true,
  [CLIENT_CAPS.projectedSubagentTimeline]: true,
  [CLIENT_CAPS.projectUpdates]: true,
  [CLIENT_CAPS.compactProviderSnapshots]: true,
  [CLIENT_CAPS.providerSnapshotReferences]: true,
  [CLIENT_CAPS.timelineReplacementInvalidation]: true,
  [CLIENT_CAPS.timelineRewindOperations]: true,
  [CLIENT_CAPS.boundedTimelinePages]: true,
  [CLIENT_CAPS.timelineNotifications]: true,
  [CLIENT_CAPS.pluginTimelineItems]: true,
  [CLIENT_CAPS.timelineProviderSwitches]: true,
  [CLIENT_CAPS.workspaceSetupBlocked]: true,
  [CLIENT_CAPS.workspaceSetupObservation]: true,
  [CLIENT_CAPS.pluginBinaryPayloads]: true,
  [CLIENT_CAPS.backgroundAgents]: true,
  [CLIENT_CAPS.explicitEventSubscriptions]: true,
  [CLIENT_CAPS.workspaceWaitingStatus]: true,
  // A client sends the password it was given on every connection.
  [CLIENT_CAPS.keepsHostPassword]: true,
  // COMPAT(projectlessWorkspaces): opt-in per consumer, since a workspace may then have no project.
  // The app and CLI opt in; other SDK consumers keep receiving project-owned workspaces only.
  // COMPAT(workspaceArchiveWarnings): opt-in per consumer, since warned archives block with warnings.
  // The app, the CLI and the SDK (`SDK_CLIENT_CAPABILITIES`) opt in; a bare DaemonClient keeps
  // legacy non-blocking behavior until it opts in.
} satisfies Record<
  Exclude<
    ClientCapability,
    | typeof CLIENT_CAPS.frameCodecs
    | typeof CLIENT_CAPS.projectlessWorkspaces
    | typeof CLIENT_CAPS.workspaceArchiveWarnings
    | typeof CLIENT_CAPS.deviceAuth
  >,
  true
>;

/** What `createRenClient`, routed hosts and server plugins opt into. */
export const SDK_CLIENT_CAPABILITIES = {
  // COMPAT(workspaceArchiveWarnings): added in v0.22.0, remove after 2027-06-15.
  // The SDK's archive returns warnings and takes `force`, so it asks the daemon to check.
  [CLIENT_CAPS.workspaceArchiveWarnings]: true,
};

/** Calling releases demand; ready waits for membership, or local attachment on broadcast hosts. */
export type TimelineSubscription = (() => void) & {
  readonly ready: Promise<void>;
  readonly subscriptionId: string | null;
  release(): Promise<void>;
};

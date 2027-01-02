import type { AgentTimelineItem } from "@ren/server/sandbox";
import type { SidebarState } from "@ren/protocol/ren/sidebar";
import type { WorkflowBadge, WorkflowDisplay, WorkflowRun } from "@ren/protocol/ren/workflows";

export const PRESET_NAMES = ["empty", "default", "stress", "swarm", "live", "multi-host"] as const;

export type PresetName = (typeof PRESET_NAMES)[number];

export const ONBOARDING_STATES = [
  "no-cli",
  "cli-off",
  "no-project",
  "ready",
  "daemon-down",
] as const;

export type OnboardingState = (typeof ONBOARDING_STATES)[number];

export const TAILSCALE_STATES = ["missing", "stopped", "no-https", "ready", "active"] as const;

export type TailscaleState = (typeof TAILSCALE_STATES)[number];

export const SERVER_MODES = ["terminal", "service"] as const;

export type SandboxServerMode = (typeof SERVER_MODES)[number];

export type ProviderFixtureMode = "empty" | "disabled" | "single" | "standard";

type LiveScenario =
  | "swarm-permission"
  | "swarm-work"
  | "streaming"
  | "permission"
  | "subagent"
  | "queued"
  | "error"
  | "workflow";

export interface SeededThreadSpec {
  background?: boolean;
  alias: string;
  id: string;
  provider: string;
  model: string;
  thinkingOptionId?: string | null;
  modeId?: string;
  title: string;
  repoKey: string;
  createdAgoMin: number;
  updatedAgoMin: number;
  labels?: Record<string, string>;
  attention?: "finished" | "permission" | "error" | null;
  timeline?: AgentTimelineItem[];
  liveScenario?: LiveScenario;
  liveWakeMessageId?: string;
}

interface SeededWorkflowCallSpec {
  id: string;
  provider: string;
  model?: string;
  label?: string;
  callIndex: number;
  childThreadId?: string;
  status: WorkflowRun["status"];
  summaryBadge?: WorkflowBadge;
}

export interface SeededWorkflowSpec {
  id: string;
  originAgentId: string;
  name: string;
  title?: string;
  description: string;
  status: WorkflowRun["status"];
  startedAgoSec: number;
  finishedAgoSec?: number;
  phase?: string;
  phases: WorkflowRun["phases"];
  errorSummary?: string;
  completedCalls: number;
  totalCalls: number;
  calls: SeededWorkflowCallSpec[];
  display?: WorkflowDisplay;
  result?: unknown;
  script?: string;
}

export interface SeededVisualSpec {
  key: string;
  filename: string;
  mode: "static" | "interactive";
  html: string;
}

export interface SeededRepoSpec {
  key: string;
  kind: "horizon" | "atlas" | "stress" | "worker";
}

interface SeededScheduleSpec {
  id: string;
  name: string;
  prompt: string;
  cronExpression: string;
  timezone: string;
  provider: string;
  model: string;
  repoKey: string;
  status: "active" | "paused";
  lastRunStatus?: "succeeded" | "failed";
  lastRunOutput?: string | null;
  lastRunError?: string | null;
}

interface SeededPrWatchSpec {
  id: string;
  threadAlias: string;
  url: string;
  repo: string;
  number: number;
  title: string;
  headSha: string;
  checksTotal: number;
  checksPassed: number;
  reviewDecision: "APPROVED" | "REVIEW_REQUIRED" | "CHANGES_REQUESTED";
  mergeStateStatus: "CLEAN" | "BLOCKED" | "DIRTY";
}

export interface SeededSwarmSpec {
  id: string;
  name: string;
  goal: string;
  originAgentId: string;
  peers: SeededThreadSpec[];
  finished: boolean;
}

export interface HostSeedConfig {
  name: string;
  providerMode: ProviderFixtureMode;
  repos: SeededRepoSpec[];
  visuals: SeededVisualSpec[];
  threads: SeededThreadSpec[];
  sidebar: Partial<SidebarState>;
  schedules?: SeededScheduleSpec[];
  workflows?: SeededWorkflowSpec[];
  swarms?: SeededSwarmSpec[];
  prWatches?: SeededPrWatchSpec[];
}

export interface SandboxHostInfo {
  daemonUrl: string;
  serverId: string | null;
  label: string;
  status: "primary" | "online" | "offline";
}

export interface SandboxManifest {
  preset: PresetName;
  state: OnboardingState | null;
  tailscale: TailscaleState;
  serverMode: SandboxServerMode | "dev";
  url: string;
  daemonUrl: string;
  stateDir: string;
  rootDir: string;
  threads: Record<string, string>;
  workspaces: Record<string, string>;
  hosts: Partial<Record<string, SandboxHostInfo>>;
}

export interface StartSandboxOptions {
  preset: PresetName;
  built?: boolean;
  state?: OnboardingState;
  tailscale?: TailscaleState;
  serverMode?: SandboxServerMode;
  webServer?: boolean;
  host?: string;
  port?: number;
  maxLifetimeMs?: number | null;
  exitOnMaxLifetime?: boolean;
  onMaxLifetime?: () => void | Promise<void>;
}

export interface RunningSandbox {
  manifest: SandboxManifest;
  close: () => Promise<void>;
}

import { swarmBoardScenario } from "./swarmBoard.ts";
import { workflowOutcomeScenario } from "./workflowOutcome.ts";
import { composerDraftMentionQueueScenario } from "./composerDraftMentionQueue.ts";
import { domLeakCycleScenario } from "./domLeakCycle.ts";
import { hostSettingsIsolationScenario } from "./hostSettingsIsolation.ts";
import { layoutStabilityScenario } from "./layoutStability.ts";
import { localeOverflowScenario } from "./localeOverflow.ts";
import { multiHostProvenanceScenario } from "./multiHostProvenance.ts";
import { offlineReconnectRecoveryScenario } from "./offlineReconnectRecovery.ts";
import { sidebarAndKeyboardFlowScenario } from "./sidebarAndKeyboardFlow.ts";
import { threadSwitchStabilityScenario } from "./threadSwitchStability.ts";
import { timelinePreloadScenario } from "./timelinePreload.ts";
import { timelineScrollAndStreamScenario } from "./timelineScrollAndStream.ts";
import { toolStreamStabilityScenario } from "./toolStreamStability.ts";
import { uiMonkeyChaosScenario } from "./uiMonkeyChaos.ts";
import type { QaScenario } from "./types.ts";

export const QA_SCENARIOS: readonly QaScenario[] = [
  multiHostProvenanceScenario,
  hostSettingsIsolationScenario,
  layoutStabilityScenario,
  sidebarAndKeyboardFlowScenario,
  timelineScrollAndStreamScenario,
  threadSwitchStabilityScenario,
  timelinePreloadScenario,
  toolStreamStabilityScenario,
  workflowOutcomeScenario,
  swarmBoardScenario,
  composerDraftMentionQueueScenario,
  offlineReconnectRecoveryScenario,
  domLeakCycleScenario,
  localeOverflowScenario,
  uiMonkeyChaosScenario,
];

export const QA_SCENARIO_NAMES: readonly string[] = QA_SCENARIOS.map((scenario) => scenario.name);

export function getQaScenario(name: string): QaScenario | undefined {
  return QA_SCENARIOS.find((scenario) => scenario.name === name);
}

export function formatQaScenarioList(): string {
  const width = Math.max(...QA_SCENARIOS.map((scenario) => scenario.name.length));
  return QA_SCENARIOS.map(
    (scenario) =>
      `${scenario.name.padEnd(width)}  [preset: ${scenario.preset}]  ${scenario.description}`,
  ).join("\n");
}

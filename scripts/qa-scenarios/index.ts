import { hostSettingsIsolationScenario } from "./hostSettingsIsolation.ts";
import { multiHostProvenanceScenario } from "./multiHostProvenance.ts";
import { sidebarAndKeyboardFlowScenario } from "./sidebarAndKeyboardFlow.ts";
import type { QaScenario } from "./types.ts";

export const QA_SCENARIOS: readonly QaScenario[] = [
  multiHostProvenanceScenario,
  hostSettingsIsolationScenario,
  sidebarAndKeyboardFlowScenario,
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

import type { ToolStep } from "./toolCalls";
import type { StepIconKind } from "./toolDescription";

export function shortTooltip(text: string): string | undefined {
  const value = text.trim();
  return value && value.length <= 120 && !/[\r\n]/.test(value) ? value : undefined;
}

export function stepTargetTooltip(step: ToolStep, icon: StepIconKind): string | undefined {
  if (step.targetKind === "code") return undefined;
  const identifier =
    step.targetKind === "path" ||
    step.action === "fetch" ||
    ["worktree_setup", "thread", "message", "schedule", "watch"].includes(icon);
  return identifier ? shortTooltip(step.target) : undefined;
}

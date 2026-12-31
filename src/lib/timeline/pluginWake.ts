import { isPrWakeMessage } from "../prWatch/prWatchCore";
import { isWorkflowWake } from "../workflows/workflow";

export function isPluginWake(item: { type: string; messageId?: string }) {
  return isPrWakeMessage(item) || isWorkflowWake(item);
}

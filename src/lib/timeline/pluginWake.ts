import { isPrWakeMessage } from "../prWatch/prWatchCore";
import { swarmWakeId } from "../swarm/swarm";
import { isWorkflowWake } from "../workflows/workflow";

export function isPluginWake(item: { type: string; messageId?: string }) {
  return (
    isPrWakeMessage(item) ||
    isWorkflowWake(item) ||
    (item.type === "user_message" && Boolean(swarmWakeId(item.messageId)))
  );
}

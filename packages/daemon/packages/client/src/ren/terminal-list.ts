import type { SessionOutboundMessage } from "@ren/protocol/messages";
import type { OwnedSubscription } from "../connection/index.js";

type TerminalListPayload = Extract<
  SessionOutboundMessage,
  { type: "terminals_changed" }
>["payload"];

export interface TerminalListObservation extends Omit<
  OwnedSubscription<TerminalListPayload>,
  "subscribe"
> {
  subscribe(
    observer: Omit<Parameters<OwnedSubscription<TerminalListPayload>["subscribe"]>[0], "update"> & {
      update: (list: TerminalListPayload) => void;
    },
  ): () => void;
}

export function terminalList(
  observation: OwnedSubscription<TerminalListPayload>,
): TerminalListObservation {
  return {
    get subscriptionId() {
      return observation.subscriptionId;
    },
    ready: observation.ready,
    closed: observation.closed,
    subscribe: ({ update, ...observer }) =>
      observation.subscribe({
        ...observer,
        update: (message) => {
          if (message.type === "terminals_changed") update(message.payload);
        },
      }),
    release: () => observation.release(),
  };
}

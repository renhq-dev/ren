import type { SessionOutboundMessage } from "@ren/protocol/messages";
import type { SerializedJsonFrame } from "../session/owned-subscriptions/index.js";

export interface PreparedHostRouteTextFrame {
  readonly message: Extract<SessionOutboundMessage, { type: "hosts.route.frame" }>;
  readonly serialized: SerializedJsonFrame;
}

export function createHostRouteTextSerializer(
  subscriptionId: string,
): (data: string) => PreparedHostRouteTextFrame {
  const prefix = `{"type":"session","message":{"type":"hosts.route.frame","payload":{"subscriptionId":${JSON.stringify(subscriptionId)},"data":`;
  const suffix = `,"binary":false}}}`;
  const overheadBytes = Buffer.byteLength(prefix) + Buffer.byteLength(suffix);
  return (data: string) => {
    const encodedData = JSON.stringify(data);
    return {
      message: {
        type: "hosts.route.frame",
        payload: { subscriptionId, data, binary: false },
      },
      serialized: {
        payload: `${prefix}${encodedData}${suffix}`,
        bytes: overheadBytes + Buffer.byteLength(encodedData),
      },
    };
  };
}

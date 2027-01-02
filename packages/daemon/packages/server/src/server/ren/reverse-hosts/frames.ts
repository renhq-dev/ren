import { MAX_HOST_CHANNEL_FRAME_BYTES } from "@ren/protocol/binary-frames/index";
import {
  WSHelloMessageSchema,
  type SessionInboundMessage,
  type SessionOutboundMessage,
} from "@ren/protocol/messages";
import { safeParseSkippingUnknownVariants } from "@ren/protocol/validation/unknown-variants";
import type { SerializedJsonFrame } from "../../session/owned-subscriptions/index.js";
import {
  MAX_PHYSICAL_SOCKET_BUFFERED_BYTES,
  outboundFrameByteLength,
} from "../../websocket/physical-socket.js";

export const MAX_ROUTES = 32;
export const HANDSHAKE_TIMEOUT_MS = 15_000;

type ReverseHostFrameMessage = Extract<SessionOutboundMessage, { type: "ren.reverse_host.frame" }>;
type ReverseHostFrameRequestMessage = Extract<
  SessionInboundMessage,
  { type: "ren.reverse_host.frame.request" }
>;

export interface PreparedReverseHostFrame {
  readonly message: ReverseHostFrameMessage;
  readonly payload: ReverseHostFrameMessage["payload"];
  readonly serialized: SerializedJsonFrame;
  readonly bytes: number;
}

export interface PreparedReverseHostFrameRequest {
  readonly message: ReverseHostFrameRequestMessage;
  readonly payload: { readonly routeId: string; readonly binary: boolean; readonly data: string };
  readonly serialized: SerializedJsonFrame;
  readonly bytes: number;
}

export function parseHostHello(data: string | Uint8Array) {
  if (typeof data !== "string") throw new Error("Expected hello");
  const hello = safeParseSkippingUnknownVariants(WSHelloMessageSchema, JSON.parse(data));
  if (!hello.success) throw hello.error;
  return hello.data;
}

export class PendingFrames {
  private count = 0;
  bytes = 0;

  reserve(bytes: number) {
    if (this.count >= 4096 || this.bytes + bytes > 32 * 1024 * 1024) return null;
    this.count++;
    this.bytes += bytes;
    return () => {
      this.count--;
      this.bytes -= bytes;
    };
  }
}

function createEnvelopeSerializer(textPrefix: string, binaryPrefix: string, suffix: string) {
  const binarySuffix = `"${suffix}`;
  const textOverheadBytes = Buffer.byteLength(textPrefix) + Buffer.byteLength(suffix);
  const binaryOverheadBytes = Buffer.byteLength(binaryPrefix) + Buffer.byteLength(binarySuffix);
  return (data: string | Uint8Array, buffered: number) => {
    if (outboundFrameByteLength(data) > MAX_HOST_CHANNEL_FRAME_BYTES) return null;
    const binary = typeof data !== "string";
    let wireData: string;
    let serializedPayload: string;
    let bytes: number;
    if (binary) {
      const view = Buffer.isBuffer(data)
        ? data
        : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      wireData = view.toString("base64");
      serializedPayload = `${binaryPrefix}${wireData}${binarySuffix}`;
      bytes = binaryOverheadBytes + wireData.length;
    } else {
      wireData = data;
      const encodedData = JSON.stringify(data);
      serializedPayload = `${textPrefix}${encodedData}${suffix}`;
      bytes = textOverheadBytes + Buffer.byteLength(encodedData);
    }
    if (buffered + bytes > MAX_PHYSICAL_SOCKET_BUFFERED_BYTES - 65536) return null;
    return {
      binary,
      wireData,
      serialized: { payload: serializedPayload, bytes },
      bytes,
    };
  };
}

export function createReverseHostFrameSerializer(
  routeId: string,
  subscriptionId?: string,
): (data: string | Uint8Array, buffered: number) => PreparedReverseHostFrame | null {
  const encodedRouteId = JSON.stringify(routeId);
  const encode = createEnvelopeSerializer(
    `{"type":"session","message":{"type":"ren.reverse_host.frame","payload":{"routeId":${encodedRouteId},"binary":false,"data":`,
    `{"type":"session","message":{"type":"ren.reverse_host.frame","payload":{"routeId":${encodedRouteId},"binary":true,"data":"`,
    subscriptionId !== undefined ? `,"subscriptionId":${JSON.stringify(subscriptionId)}}}}` : `}}}`,
  );
  return (data: string | Uint8Array, buffered: number) => {
    const encoded = encode(data, buffered);
    if (!encoded) return null;
    const payload: ReverseHostFrameMessage["payload"] =
      subscriptionId !== undefined
        ? { routeId, binary: encoded.binary, data: encoded.wireData, subscriptionId }
        : { routeId, binary: encoded.binary, data: encoded.wireData };
    return {
      payload,
      message: { type: "ren.reverse_host.frame", payload },
      serialized: encoded.serialized,
      bytes: encoded.bytes,
    };
  };
}

export function createReverseHostFrameRequestSerializer(
  routeId: string,
): (data: string | Uint8Array, buffered: number) => PreparedReverseHostFrameRequest | null {
  const encodedRouteId = JSON.stringify(routeId);
  const encode = createEnvelopeSerializer(
    `{"type":"session","message":{"type":"ren.reverse_host.frame.request","routeId":${encodedRouteId},"binary":false,"data":`,
    `{"type":"session","message":{"type":"ren.reverse_host.frame.request","routeId":${encodedRouteId},"binary":true,"data":"`,
    `}}`,
  );
  return (data: string | Uint8Array, buffered: number) => {
    const encoded = encode(data, buffered);
    if (!encoded) return null;
    const payload = { routeId, binary: encoded.binary, data: encoded.wireData };
    return {
      payload,
      message: { type: "ren.reverse_host.frame.request", ...payload },
      serialized: encoded.serialized,
      bytes: encoded.bytes,
    };
  };
}

export function encodeFrame(routeId: string, data: string | Uint8Array, buffered: number) {
  const prepared = createReverseHostFrameRequestSerializer(routeId)(data, buffered);
  if (!prepared) return null;
  return {
    payload: prepared.payload,
    bytes: prepared.bytes,
    serialized: prepared.serialized,
  };
}

export function decodeFrame({ data, binary }: { data: string; binary: boolean }) {
  if (!binary) return Buffer.byteLength(data) <= MAX_HOST_CHANNEL_FRAME_BYTES ? data : null;
  if (data.length > Math.ceil(MAX_HOST_CHANNEL_FRAME_BYTES / 3) * 4) return null;
  const bytes = Buffer.from(data, "base64");
  return bytes.byteLength <= MAX_HOST_CHANNEL_FRAME_BYTES && bytes.toString("base64") === data
    ? bytes
    : null;
}

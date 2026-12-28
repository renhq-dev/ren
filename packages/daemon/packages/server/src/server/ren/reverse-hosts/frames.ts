import { MAX_HOST_CHANNEL_FRAME_BYTES } from "@ren/protocol/binary-frames/index";
import { WSHelloMessageSchema } from "@ren/protocol/messages";
import { safeParseSkippingUnknownVariants } from "@ren/protocol/validation/unknown-variants";
import {
  MAX_PHYSICAL_SOCKET_BUFFERED_BYTES,
  outboundFrameByteLength,
} from "../../websocket/physical-socket.js";

export const MAX_ROUTES = 32;
export const HANDSHAKE_TIMEOUT_MS = 15_000;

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

export function encodeFrame(routeId: string, data: string | Uint8Array, buffered: number) {
  if (outboundFrameByteLength(data) > MAX_HOST_CHANNEL_FRAME_BYTES) return null;
  const payload = {
    routeId,
    binary: typeof data !== "string",
    data: typeof data === "string" ? data : Buffer.from(data).toString("base64"),
  };
  const bytes = Buffer.byteLength(JSON.stringify(payload)) + 128;
  if (buffered + bytes > MAX_PHYSICAL_SOCKET_BUFFERED_BYTES - 65536) return null;
  return { payload, bytes };
}

export function decodeFrame({ data, binary }: { data: string; binary: boolean }) {
  if (!binary) return Buffer.byteLength(data) <= MAX_HOST_CHANNEL_FRAME_BYTES ? data : null;
  if (data.length > Math.ceil(MAX_HOST_CHANNEL_FRAME_BYTES / 3) * 4) return null;
  const bytes = Buffer.from(data, "base64");
  return bytes.byteLength <= MAX_HOST_CHANNEL_FRAME_BYTES && bytes.toString("base64") === data
    ? bytes
    : null;
}

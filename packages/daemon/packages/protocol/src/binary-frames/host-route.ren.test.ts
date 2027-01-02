import { describe, expect, it } from "vitest";
import {
  decodeBinaryFrame,
  decodeHostRouteFrame,
  encodeHostRouteFrame,
  HOST_ROUTE_OPCODE,
  MAX_HOST_ROUTE_ID_BYTES,
  MAX_ROUTED_PAYLOAD_BYTES,
} from "./index.js";
import { FrameTransport } from "../frame-transport.js";
import { createNodeDeflateRawCodec } from "../node-frame-codec.js";

describe("host-route binary frame reuse and bounds", () => {
  it("validates exact UTF-8 routeId byte boundaries across ASCII and multi-byte characters", () => {
    const payload = new Uint8Array([1, 2, 3, 4]);

    expect(() => encodeHostRouteFrame("", payload)).toThrow("Invalid host route ID");
    expect(() => encodeHostRouteFrame("a".repeat(MAX_HOST_ROUTE_ID_BYTES + 1), payload)).toThrow(
      "Invalid host route ID",
    );
    expect(() => encodeHostRouteFrame("界".repeat(86), payload)).toThrow("Invalid host route ID");
    expect(() => encodeHostRouteFrame(`${"😀".repeat(64)}a`, payload)).toThrow(
      "Invalid host route ID",
    );

    const exactCases = [
      "a".repeat(MAX_HOST_ROUTE_ID_BYTES),
      `${"界".repeat(85)}a`,
      "😀".repeat(64),
    ];
    for (const routeId of exactCases) {
      const encoded = encodeHostRouteFrame(routeId, payload);
      expect(encoded[0]).toBe(HOST_ROUTE_OPCODE);
      expect(((encoded[1] ?? 0) << 8) | (encoded[2] ?? 0)).toBe(MAX_HOST_ROUTE_ID_BYTES);
      const decoded = decodeHostRouteFrame(encoded);
      expect(decoded).toEqual({ routeId, payload });
      expect(decodeBinaryFrame(encoded)).toEqual({
        kind: "host_route",
        frame: { routeId, payload },
      });
    }
  });

  it("preserves routeId validation precedence over payload size checks", () => {
    const oversized = new Uint8Array(0);
    Object.defineProperty(oversized, "byteLength", {
      value: MAX_ROUTED_PAYLOAD_BYTES + 1,
    });
    expect(() => encodeHostRouteFrame("", oversized)).toThrow("Invalid host route ID");
    expect(() => encodeHostRouteFrame("valid-route", oversized)).toThrow("Host frame is too large");
  });

  it("keeps module-level decoder stateless after invalid UTF-8 and preserves leading U+FEFF", () => {
    const invalid = new Uint8Array([HOST_ROUTE_OPCODE, 0, 2, 0xc3, 0x28, 9]);
    expect(decodeHostRouteFrame(invalid)).toBeNull();
    expect(decodeHostRouteFrame(new Uint8Array(0))).toBeNull();

    const bomRouteId = "\ufeffroute-after-invalid";
    const payload = new Uint8Array([7, 8, 9]);
    const backing = new Uint8Array(64);
    const frame = encodeHostRouteFrame(bomRouteId, payload);
    backing.set(frame, 11);
    const slice = backing.subarray(11, 11 + frame.byteLength);

    const decoded = decodeHostRouteFrame(slice);
    expect(decoded).not.toBeNull();
    expect(decoded?.routeId).toBe(bomRouteId);
    expect(decoded?.payload).toEqual(payload);
  });

  it("FrameTransport forwards exact byteLength to io.send and skips re-compressing routed encoded frames", async () => {
    const codec = createNodeDeflateRawCodec();
    const recorded: Array<{ bytes: number; actual: number }> = [];
    let encodeCalls = 0;
    const transport = new FrameTransport({
      frameBytes: 64 * 1024,
      send: (frame, _waitForDrain, byteLength) => {
        recorded.push({
          bytes: byteLength,
          actual: typeof frame === "string" ? Buffer.byteLength(frame) : frame.byteLength,
        });
      },
      deliver: () => {},
    });
    transport.enabled = true;
    transport.codec = {
      id: codec.id,
      encode: (input) => {
        encodeCalls += 1;
        return codec.encode(input);
      },
      decode: (input, max) => codec.decode(input, max),
    };

    await transport.send("hello 界");
    const encodedInner = new Uint8Array(2048);
    encodedInner.set([0x31, 1, 0, 0x07]);
    const routedEncoded = encodeHostRouteFrame("route-1", encodedInner);
    await transport.send(routedEncoded);

    expect(encodeCalls).toBe(0);
    expect(recorded).toEqual([
      { bytes: Buffer.byteLength("hello 界"), actual: Buffer.byteLength("hello 界") },
      { bytes: routedEncoded.byteLength, actual: routedEncoded.byteLength },
    ]);
  });
});

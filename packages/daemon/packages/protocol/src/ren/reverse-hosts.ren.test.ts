import { expect, it } from "vitest";
import { MAX_HOST_CHANNEL_FRAME_BYTES } from "../binary-frames/host-route.js";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "../messages.js";

it("accepts daemon and custom IDs without normalizing invalid reverse identities", () => {
  const accepts = (serverId: string) =>
    SessionInboundMessageSchema.safeParse({
      type: "ren.reverse_host.register.request",
      requestId: "registration",
      serverId,
      label: "Host",
      version: null,
    }).success;
  for (const id of ["srv_0dJ-_dWcC2c6", "test-caller", "peer.example.com"])
    expect(accepts(id)).toBe(true);
  for (const id of [
    "",
    " peer",
    "p eer",
    "peer\n",
    "a:b",
    "a\0b",
    "a\u007fb",
    "a\u0085b",
    "a".repeat(257),
  ])
    expect(accepts(id)).toBe(false);
});

it("bounds both registration acknowledgements and both frame directions", () => {
  for (const type of [
    "ren.reverse_host.register.response",
    "ren.reverse_host.unregister.response",
  ]) {
    const accepts = (requestId: string) =>
      SessionOutboundMessageSchema.safeParse({ type, payload: { requestId } }).success;
    expect(accepts("")).toBe(false);
    expect(accepts("a".repeat(256))).toBe(true);
    expect(accepts("a".repeat(257))).toBe(false);
  }
  const base64 = "A".repeat(Math.ceil(MAX_HOST_CHANNEL_FRAME_BYTES / 3) * 4);
  for (const data of [base64, base64 + "A".repeat(1024)]) {
    const payload = { routeId: crypto.randomUUID(), binary: true, data };
    expect(
      SessionInboundMessageSchema.safeParse({ type: "ren.reverse_host.frame.request", ...payload })
        .success,
    ).toBe(data === base64);
    expect(
      SessionOutboundMessageSchema.safeParse({ type: "ren.reverse_host.frame", payload }).success,
    ).toBe(data === base64);
  }
});

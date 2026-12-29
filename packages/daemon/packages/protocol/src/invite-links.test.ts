import { describe, expect, it } from "vitest";
import { parseHostTarget } from "./host-target.js";
import { composeInviteLinks } from "./invite-links.js";

describe("composeInviteLinks", () => {
  it("offers a direct link for an address a teammate can reach", () => {
    const links = composeInviteLinks({
      token: "tok",
      directEndpoint: { hostPort: "100.64.0.7:6767", useTls: false },
    });

    expect(links).toEqual({ direct: "tcp://100.64.0.7:6767?invite=tok" });
    expect(parseHostTarget(links.direct!)).toMatchObject({ kind: "socket", invite: "tok" });
  });

  it("keeps TLS on the direct link", () => {
    const links = composeInviteLinks({
      token: "tok",
      directEndpoint: { hostPort: "daemon.example.org:443", useTls: true },
    });

    expect(links.direct).toBe("tcp://daemon.example.org:443?ssl=true&invite=tok");
    expect(parseHostTarget(links.direct!)).toMatchObject({
      url: "wss://daemon.example.org/ws",
      invite: "tok",
    });
  });

  it("writes an IPv6 address with one pair of brackets", () => {
    const links = composeInviteLinks({
      token: "tok",
      directEndpoint: { hostPort: "[2001:db8::7]:6767", useTls: false },
    });

    expect(parseHostTarget(links.direct!)).toMatchObject({
      url: "ws://[2001:db8::7]:6767/ws",
      invite: "tok",
    });
  });

  it.each([
    "127.0.0.1:6767",
    "localhost:6767",
    "[::1]:6767",
    "0.0.0.0:6767",
    "[::]:6767",
    "[0:0:0:0:0:0:0:0]:6767",
    "[::ffff:127.0.0.1]:6767",
    "[::ffff:0.0.0.0]:6767",
    "/run/ren.sock",
  ])("omits the direct link for %s", (hostPort) => {
    expect(
      composeInviteLinks({
        token: "tok",
        directEndpoint: { hostPort, useTls: false },
      }),
    ).toEqual({});
  });

  it("has no links when there is no address", () => {
    expect(
      composeInviteLinks({ token: "tok", directEndpoint: null }),
    ).toEqual({});
  });

  it("has no direct link for an unbracketed IPv6 address instead of throwing", () => {
    expect(
      composeInviteLinks({
        token: "tok",
        directEndpoint: { hostPort: "2001:db8::7:6767", useTls: false },
      }),
    ).toEqual({});
  });

});

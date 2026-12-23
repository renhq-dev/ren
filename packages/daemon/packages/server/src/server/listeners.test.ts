import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { once } from "node:events";
import { expect, test } from "vitest";
import type { NetworkInterfaceInfo } from "node:os";
import {
  createDaemonListeners,
  createExtraListeners,
  inspectTailscaleNetwork,
  splitListen,
} from "./listeners.js";

test.each([
  "/tmp/ren,qa.sock",
  "unix:///tmp/ren,127.0.0.1:12345",
  String.raw`\\.\pipe\ren,qa`,
  String.raw`pipe://\\.\pipe\ren,qa`,
])("preserves the legacy socket or pipe path %s", (listen) => {
  expect(splitListen(listen)).toEqual([listen]);
});

test("retries an occupied extra listener and serves the original HTTP handler", async () => {
  const blocker = createTcpServer().listen(0, "127.0.0.2");
  await once(blocker, "listening");
  const address = blocker.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP");
  const extra = `127.0.0.2:${address.port}`;
  const http = createServer((_req, res) => res.end("shared"));
  const listeners = createExtraListeners(http, 25);
  try {
    await listeners.apply([extra]);
    expect(listeners.status()).toEqual([{ address: extra, state: "waiting" }]);
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    await expect.poll(() => listeners.status()).toEqual([{ address: extra, state: "listening" }]);
    expect(await (await fetch(`http://${extra}`)).text()).toBe("shared");
    await listeners.apply([]);
    expect(listeners.status()).toEqual([]);
    await expect(fetch(`http://${extra}`)).rejects.toThrow();
  } finally {
    await listeners.apply([]);
    blocker.close();
  }
});

test("requires a Tailscale interface name or IPv6 prefix alongside the IPv4 address", () => {
  function ipv4(address: string): NetworkInterfaceInfo {
    return {
      address,
      family: "IPv4",
      netmask: "255.255.255.255",
      internal: false,
      cidr: null,
      mac: "",
    };
  }
  expect(inspectTailscaleNetwork(() => ({ eth0: [ipv4("100.101.102.103")] }))).toEqual({
    addresses: [],
    otherAddresses: new Set(["100.101.102.103"]),
  });
  expect(inspectTailscaleNetwork(() => ({ tailscale0: [ipv4("100.101.102.103")] }))).toEqual({
    addresses: ["100.101.102.103"],
    otherAddresses: new Set(),
  });
  expect(
    inspectTailscaleNetwork(() => ({
      eth0: [ipv4("100.101.102.103")],
      utun4: [
        ipv4("100.120.121.122"),
        {
          address: "fd7a:115c:a1e0::123",
          family: "IPv6",
          netmask: "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
          cidr: null,
          internal: false,
          mac: "",
          scopeid: 0,
        },
      ],
    })),
  ).toEqual({ addresses: ["100.120.121.122"], otherAddresses: new Set(["100.101.102.103"]) });
});

test("does not count an address on a non-Tailscale interface in the shared range", () => {
  const listeners = createDaemonListeners({
    http: createServer(),
    listen: "127.0.0.1:6767",
    overridden: false,
    getMain: () => ({ type: "tcp", host: "127.0.0.1", port: 6767 }),
    getTailscaleNetwork: () => ({
      addresses: ["100.101.102.103"],
      otherAddresses: new Set(["100.127.255.254"]),
    }),
  });
  expect(listeners.isTailscaleEndpoint("100.101.102.103:6767")).toBe(true);
  expect(listeners.isTailscaleEndpoint("100.127.255.254:6767")).toBe(false);
  expect(listeners.isTailscaleEndpoint("127.0.0.1:6767")).toBe(false);
});

test("re-probes a waiting extra listener immediately on refreshStatus", async () => {
  const blocker = createTcpServer().listen(0, "127.0.0.1");
  await once(blocker, "listening");
  const bound = blocker.address();
  if (!bound || typeof bound === "string") throw new Error("Expected TCP");
  const address = `127.0.0.1:${bound.port}`;
  const listen = `127.0.0.1:0,${address}`;
  const http = createServer((_req, res) => res.end("ok"));
  const listeners = createDaemonListeners({
    http,
    listen,
    overridden: false,
    retryMs: 60_000,
    getMain: () => ({ type: "tcp", host: "127.0.0.1", port: 0 }),
  });
  try {
    await listeners.apply(listen);
    expect(listeners.status()).toMatchObject({
      extraListeners: [{ address, state: "waiting" }],
    });

    await new Promise<void>((resolve) => blocker.close(() => resolve()));

    expect(await listeners.refreshStatus()).toMatchObject({
      extraListeners: [{ address, state: "listening" }],
    });
    expect(await (await fetch(`http://${address}`)).text()).toBe("ok");
  } finally {
    await listeners.stop();
    blocker.close();
  }
});

import { expect, test } from "vitest";
import { isLocalHostTarget, parseHostTarget } from "./host-target.js";

test.each([
  ["127.0.0.1:6767", "tcp://127.0.0.1:6767"],
  ["4321", "tcp://127.0.0.1:4321"],
  ["[::1]:4321", "tcp://[::1]:4321"],
  ["unix:///tmp/ren.sock", "unix:///tmp/ren.sock"],
  ["pipe://\\\\.\\pipe\\ren", "pipe://\\\\.\\pipe\\ren"],
  ["wss://example.com/custom?token=secret", "wss://example.com"],
  ["tcp://example.com:6767?password=secret", "tcp://example.com:6767"],
])(
  "the shared connector accepts %s and exposes only safe display text",
  (connection, description) => {
    expect(parseHostTarget(connection).description).toBe(description);
  },
);
test("SSH daemon credentials are separate from SSH authentication and excluded from display text", () => {
  expect(parseHostTarget("ssh://deploy@build-box:2222?daemonPort=7777&password=secret")).toEqual({
    kind: "ssh",
    ssh: { host: "deploy@build-box", sshPort: 2222, daemonPort: 7777 },
    password: "secret",
    description: "ssh://build-box:2222 (daemon port 7777)",
  });
});
test.each([
  "",
  "ssh://-bad",
  "ssh://user:secret@host",
  "ssh://host?unknown=secret",
  "unix://",
  "tcp://host:0",
  "C:\\Users\\socket",
  "alice:example-secret@localhost:6767",
  "not-a-scheme://localhost:6767",
  "localhost/path:6767",
  "localhost?password=example-secret:6767",
  "localhost#example-secret:6767",
  "tcp://localhost/path:6767",
  "relay://alice:example-secret@localhost:6767/server?key=private",
])("invalid target syntax is rejected without echoing %s", (connection) => {
  expect(() => parseHostTarget(connection)).toThrow("Invalid host connection");
});

test("SSH aliases and DNS names retain their connection semantics", () => {
  expect(parseHostTarget("build-box.example.:6767").description).toBe(
    "tcp://build-box.example.:6767",
  );
  expect(parseHostTarget("ssh://deploy@my_ssh-alias")).toMatchObject({
    kind: "ssh",
    ssh: { host: "deploy@my_ssh-alias" },
  });
});

test("encoded SSH usernames cannot leak into the target description", () => {
  expect(parseHostTarget("ssh://alice%3Aexample-secret@my-alias").description).toBe(
    "ssh://my-alias (daemon port 6767)",
  );
});

test("relay URIs and pairing links are not host connections", () => {
  const offer = Buffer.from(
    JSON.stringify({
      v: 2,
      serverId: "srv_test",
      daemonPublicKeyB64: "private-key",
      relay: { endpoint: "relay.example.com:443", useTls: true },
    }),
  ).toString("base64url");
  for (const connection of [
    "relay://relay.example.com:443/srv_test?key=private-key&ssl=true",
    `https://app.example.com/#offer=${offer}`,
    `https://app.example.com/#connect=${encodeURIComponent("relay://relay.example.com:443/srv_test?key=k")}`,
  ]) {
    expect(() => parseHostTarget(connection)).toThrow("Invalid host connection");
    expect(() => parseHostTarget(connection)).not.toThrow(/private-key|srv_test/);
  }
});

test("only targets whose bytes never leave this machine are local", () => {
  const local = (input: string) => isLocalHostTarget(parseHostTarget(input));
  expect(local("127.0.0.1:6767")).toBe(true);
  expect(local("6767")).toBe(true);
  expect(local("localhost:6767")).toBe(true);
  expect(local("ws://[::1]:6767/ws")).toBe(true);
  expect(local("unix:///tmp/ren.sock")).toBe(true);
  expect(local("pipe://ren")).toBe(true);
  expect(local("192.168.1.12:6767")).toBe(false);
  expect(local("wss://devbox.example.com/ws")).toBe(false);
  // The SSH tunnel endpoint is loopback, but the bytes cross the SSH connection.
  expect(local("ssh://devbox.example.com")).toBe(false);
});


import { parseHostTarget } from "@ren/protocol/host-target";
import { test, expect } from "vitest";
import { selectDaemonTarget, describeDaemonTarget } from "./daemon-target.js";
import {
  resolveDaemonPassword,
  resolveClientRenHome,
  buildDaemonConnectionCommandError,
  shouldAttachCliDeviceKeyStore,
} from "./client.js";
test("explicit selectors win over both environment selectors", () => {
  const env = { REN_DAEMON_HOME: "/tmp/a", REN_DAEMON_HOST: "unused:12345" };
  expect(selectDaemonTarget({ home: "/tmp/b" }, env)).toEqual({ kind: "instance", home: "/tmp/b" });
  expect(selectDaemonTarget({ host: "chosen:23456" }, env)).toEqual({
    kind: "endpoint",
    host: "chosen:23456",
  });
  expect(() => selectDaemonTarget({}, env)).toThrow();
  expect(() => selectDaemonTarget({ home: "/tmp/b", host: "chosen:23456" }, {})).toThrow();
});

test("endpoint connections resolve local credentials from REN_DAEMON_HOME", () => {
  expect(
    resolveClientRenHome(
      { kind: "endpoint", host: "localhost:6767" },
      { REN_DAEMON_HOME: "/tmp/custom-home" },
    ),
  ).toBe("/tmp/custom-home");
});

test("local operations ignore routing environment but reject an explicit endpoint", () => {
  expect(
    selectDaemonTarget({}, { REN_DAEMON_HOME: "/tmp/b", REN_DAEMON_HOST: "unused:12345" }, true),
  ).toEqual({ kind: "instance", home: "/tmp/b" });
  expect(() => selectDaemonTarget({ host: "chosen:23456" }, {}, true)).toThrow();
});

test("endpoint descriptions redact credentials and retired pairing links", () => {
  expect(
    describeDaemonTarget({
      kind: "endpoint",
      host: "tcp://user:private@example.test:23456?password=secret",
    }),
  ).not.toMatch(/private|secret/);
  expect(
    describeDaemonTarget({ kind: "endpoint", host: "https://ui.example.test/#offer=private" }),
  ).not.toContain("private");
  expect(
    describeDaemonTarget({
      kind: "endpoint",
      host: "wss://daemon.example.test/ws?serverId=srv_example&token=private",
    }),
  ).not.toContain("private");
});

test("malformed endpoint diagnostics never expose the supplied credential", () => {
  const target = { kind: "endpoint" as const, host: "alice:example-secret@localhost:6767" };
  expect(describeDaemonTarget(target)).not.toContain("example-secret");
  for (const message of [
    `Invalid connection ${target.host}`,
    `Cannot connect to daemon at ${target.host}`,
  ]) {
    const diagnostic = buildDaemonConnectionCommandError({ target, error: new Error(message) });
    expect(JSON.stringify(diagnostic)).not.toContain("example-secret");
  }
});

test("TLS guidance keeps port 80 from the bare endpoint", () => {
  const result = buildDaemonConnectionCommandError({
    target: { kind: "endpoint", host: "example.test:80" },
    error: new Error("Unexpected server response: 400"),
  });
  expect(result.details).toContain("wss://example.test:80/ws");
});

test("a refused connection points at the endpoint and credentials", () => {
  const result = buildDaemonConnectionCommandError({
    target: { kind: "endpoint", host: "example.test:12345" },
    error: new Error("connect ECONNREFUSED"),
  });
  expect(result.details).toContain("Check the selected endpoint and credentials");
});

test("explicit network targets use the supplied password", () => {
  expect(resolveDaemonPassword("tcp://localhost:6767?password=explicit")).toBe("explicit");
});
test.each(["/tmp/ren.sock", "\\\\.\\pipe\\ren", "localhost:6767", "[::1]:6767", "6767"])(
  "validated bare target %s keeps its spelling in command hints",
  (host) => {
    expect(describeDaemonTarget({ kind: "endpoint", host })).toBe(host);
  },
);

test("validated URI command hints preserve their transport address without credentials", () => {
  const ssh = describeDaemonTarget({
    kind: "endpoint",
    host: "ssh://deploy@build-box:2222?daemonPort=7777&password=example-secret",
  });
  expect(ssh).not.toContain("example-secret");
  expect(parseHostTarget(ssh)).toMatchObject({
    kind: "ssh",
    ssh: { host: "deploy@build-box", sshPort: 2222, daemonPort: 7777 },
  });
  const ws = describeDaemonTarget({
    kind: "endpoint",
    host: "wss://example.test/custom-ws?authorization=example-secret",
  });
  expect(ws).not.toContain("example-secret");
  expect(new URL(ws).pathname).toBe("/custom-ws");
  expect(
    describeDaemonTarget({
      kind: "endpoint",
      host: "tcp://localhost:6767?daemonPort=example-secret&ssl=example-secret",
    }),
  ).not.toContain("example-secret");
});

test("omits CLI deviceKeyStore on owner IPC and password-only commands, keeping it for invites and key auth", () => {
  expect(shouldAttachCliDeviceKeyStore({ hasOwnerEndpoint: true })).toBe(false);
  expect(shouldAttachCliDeviceKeyStore({ hasOwnerEndpoint: false, password: "secret" })).toBe(
    false,
  );
  expect(
    shouldAttachCliDeviceKeyStore({
      hasOwnerEndpoint: false,
      password: "secret",
      invite: "inv_123",
    }),
  ).toBe(true);
  expect(shouldAttachCliDeviceKeyStore({ hasOwnerEndpoint: false, invite: "inv_123" })).toBe(true);
  expect(shouldAttachCliDeviceKeyStore({ hasOwnerEndpoint: false })).toBe(true);
});

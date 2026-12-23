import { describe, expect, test } from "vitest";
import {
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
  type SessionInboundMessage,
  type SessionOutboundMessage,
} from "../messages.js";
import {
  DAEMON_PERMISSIONS,
  OWNER_PERMISSIONS,
  PermissionCeilingError,
  SessionAuthorization,
  assertPermissionsWithinCeiling,
  parseDaemonPermissions,
} from "./index.js";

function inboundOperationTypes(): SessionInboundMessage["type"][] {
  return SessionInboundMessageSchema.options.map((option) => option.shape.type.value);
}

function outboundOperationTypes(): SessionOutboundMessage["type"][] {
  return SessionOutboundMessageSchema.options.map((option) => option.shape.type.value);
}

function inboundMessage(type: SessionInboundMessage["type"]): SessionInboundMessage {
  return { type } as SessionInboundMessage;
}

function outboundMessage(type: SessionOutboundMessage["type"]): SessionOutboundMessage {
  if (type === "status")
    return {
      type,
      payload: { status: "agent_create_failed", error: "test", requestId: "test" },
    } as SessionOutboundMessage;
  return { type } as SessionOutboundMessage;
}

describe("SessionAuthorization", () => {
  test("owner authority covers every session operation", () => {
    const authorization = new SessionAuthorization(OWNER_PERMISSIONS);

    expect(
      inboundOperationTypes().every((type) => authorization.allowsInbound(inboundMessage(type))),
    ).toBe(true);
    expect(
      outboundOperationTypes().every((type) => authorization.allowsOutbound(outboundMessage(type))),
    ).toBe(true);
  });

  test("correlated authorization errors can always be emitted", () => {
    const authorization = new SessionAuthorization([]);

    expect(authorization.allowsOutbound(outboundMessage("rpc_error"))).toBe(true);
  });

  test("permission names are semantic", () => {
    expect(
      DAEMON_PERMISSIONS.every(
        (permission) => !permission.includes("*") && !permission.includes("request"),
      ),
    ).toBe(true);
  });

  test("permission parsing validates against the shared registry and removes duplicates", () => {
    expect(parseDaemonPermissions(["workspace.read", "workspace.read"])).toEqual(["workspace.read"]);
    expect(() => parseDaemonPermissions(["hub.execution.*"])).toThrow("Invalid daemon permission");
  });

  test("authorizes agent.queue operations with workspace.read and workspace.write", () => {
    const readOnly = new SessionAuthorization(["workspace.read"]);
    expect(readOnly.allowsInbound(inboundMessage("agent.queue.sync.request"))).toBe(true);
    expect(readOnly.allowsInbound(inboundMessage("agent.queue.withdraw.request"))).toBe(false);
    expect(readOnly.allowsInbound(inboundMessage("agent.queue.promote.request"))).toBe(false);
    expect(readOnly.allowsOutbound(outboundMessage("agent.queue.sync.response"))).toBe(true);
    expect(readOnly.allowsOutbound(outboundMessage("agent.queue.update"))).toBe(true);
    expect(readOnly.allowsOutbound(outboundMessage("agent.queue.withdraw.response"))).toBe(false);
    expect(readOnly.allowsOutbound(outboundMessage("agent.queue.promote.response"))).toBe(false);

    const writer = new SessionAuthorization(["workspace.write"]);
    expect(writer.allowsInbound(inboundMessage("agent.queue.withdraw.request"))).toBe(true);
    expect(writer.allowsInbound(inboundMessage("agent.queue.promote.request"))).toBe(true);
    expect(writer.allowsOutbound(outboundMessage("agent.queue.withdraw.response"))).toBe(true);
    expect(writer.allowsOutbound(outboundMessage("agent.queue.promote.response"))).toBe(true);
  });

  test("requires both daemon.manage and access.manage for daemon.auth.password.set", () => {
    const daemonOnly = new SessionAuthorization(["daemon.manage"]);
    expect(daemonOnly.allowsInbound(inboundMessage("daemon.auth.password.set.request"))).toBe(
      false,
    );
    expect(daemonOnly.allowsOutbound(outboundMessage("daemon.auth.password.set.response"))).toBe(
      false,
    );

    const accessOnly = new SessionAuthorization(["access.manage"]);
    expect(accessOnly.allowsInbound(inboundMessage("daemon.auth.password.set.request"))).toBe(
      false,
    );
    expect(accessOnly.allowsOutbound(outboundMessage("daemon.auth.password.set.response"))).toBe(
      false,
    );

    const both = new SessionAuthorization(["daemon.manage", "access.manage"]);
    expect(both.allowsInbound(inboundMessage("daemon.auth.password.set.request"))).toBe(true);
    expect(both.allowsOutbound(outboundMessage("daemon.auth.password.set.response"))).toBe(true);
  });

  test("assertPermissionsWithinCeiling permits subsets and rejects permissions outside the ceiling", () => {
    expect(() =>
      assertPermissionsWithinCeiling(["workspace.read"], ["access.manage", "workspace.read"]),
    ).not.toThrow();
    expect(() =>
      assertPermissionsWithinCeiling(OWNER_PERMISSIONS, OWNER_PERMISSIONS),
    ).not.toThrow();

    let caught: unknown;
    try {
      assertPermissionsWithinCeiling(
        ["workspace.read", "daemon.manage", "workspace.write", "daemon.manage"],
        ["access.manage", "workspace.read"],
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PermissionCeilingError);
    expect((caught as PermissionCeilingError).missingPermissions).toEqual([
      "daemon.manage",
      "workspace.write",
    ]);
  });
});

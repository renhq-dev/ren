import { expect, it } from "vitest";
import {
  MutableDaemonConfigSchema,
  parseServerInfoStatusPayload,
  SessionInboundMessageSchema,
} from "../messages.js";

it("list commands accepts a draft without an agent id", () => {
  expect(
    SessionInboundMessageSchema.parse({
      type: "list_commands_request",
      draftConfig: { provider: "codex", cwd: "/tmp/project" },
      requestId: "req-789",
    }),
  ).not.toHaveProperty("agentId");
});

it("server info from an older host keeps the permissions this build knows", () => {
  const payload = {
    status: "server_info",
    serverId: "srv_older",
    permissions: ["daemon.read", "hub.execute", "workspace.read"],
  };

  expect(parseServerInfoStatusPayload(payload)?.permissions).toEqual([
    "daemon.read",
    "workspace.read",
  ]);
  expect(parseServerInfoStatusPayload({ ...payload, serverId: "" })).toBeNull();
});

it("ren config reads require main checkout updates", () => {
  const withoutAutoUpdate = {
    threadTitles: { enabled: true },
    visuals: { enabled: true },
    promptPredictions: { enabled: true },
  };
  const ren = { ...withoutAutoUpdate, mainCheckoutAutoUpdate: { enabled: false } };
  const read = (value: object) =>
    MutableDaemonConfigSchema.parse({ mcp: { enabled: true }, ren: value }).ren;
  expect(() => read(withoutAutoUpdate)).toThrow(/mainCheckoutAutoUpdate/);
  expect(read(ren)).toEqual(ren);
});

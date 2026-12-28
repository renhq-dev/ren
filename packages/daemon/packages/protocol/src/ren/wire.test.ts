import { expect, it } from "vitest";
import {
  MutableDaemonConfigPatchSchema,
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

it("ren patches allow partial features while enforcing title and prediction limits", () => {
  const patch = (ren: object) => MutableDaemonConfigPatchSchema.parse({ ren }).ren;
  const updates = {
    threadTitles: { instructions: "x".repeat(4000) },
    promptPredictions: { model: null },
    visuals: {},
  };
  expect(patch(updates)).toEqual(updates);
  expect(() => patch({ threadTitles: { instructions: "x".repeat(4001) } })).toThrow(/instructions/);
  expect(() => patch({ promptPredictions: { model: "model" } })).toThrow(/model/);
  expect(() => patch({ promptPredictions: { model: "p/" + "x".repeat(199) } })).toThrow(/model/);
  expect(() => patch({ mainCheckoutAutoUpdate: { enabled: null } })).toThrow(/enabled/);
});

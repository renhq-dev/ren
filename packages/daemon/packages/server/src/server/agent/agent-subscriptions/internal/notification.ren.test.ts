import { assert, expect, it } from "vitest";
import { formatSubscriptionNotificationBody } from "./notification.js";

function permissionNotice(serverId?: string) {
  const request = { id: "req", name: "read", provider: "codex", kind: "tool" as const };
  const body = formatSubscriptionNotificationBody({
    targetAgentId: "child",
    ...(serverId ? { serverId } : {}),
    title: "Review",
    reason: "needs permission",
    lastAssistantMessage: null,
    permissionRequest: request,
  });
  const payload = /<permission-request>(.*?)<\/permission-request>/s.exec(body)?.[1];
  assert.isDefined(payload, "Missing permission-request payload");
  expect(JSON.parse(payload)).toStrictEqual({
    agentId: "child",
    ...(serverId ? { serverId } : {}),
    requestId: "req",
    request,
  });
  return body;
}

it("keeps the local permission response instruction", () => {
  expect(permissionNotice()).toContain(
    "Respond with `respond_to_permission` using the `agentId` and `requestId` below.",
  );
});

it("directs remote approval to the target host or ren UI", () => {
  const body = permissionNotice("srv_gpu");
  expect(body).not.toContain("Respond with `respond_to_permission`");
  expect(body).toMatch(/respond_to_permission.*local-only.*srv_gpu.*ren UI/s);
});

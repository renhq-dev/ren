import { agentPeerFields } from "@ren/protocol/messages";
import type { Logger } from "pino";
import { expect, it, vi } from "vitest";
import type { AgentRunController } from "../../agent/agent-prompt.js";
import { captureSupersededRequests } from "../superseded-requests.js";
import { seededPick } from "../test-utils/testkit.js";
import { parseGeneratedTitle } from "../thread-titles/title-generator.js";
import { toPeers } from "./peers.js";

it("projects titles only onto local thread links even when peer IDs overlap", () => {
  const pick = seededPick(0x2a45);
  for (let i = 0; i < 48; i++) {
    const agentId = `thread-${i}`;
    const serverId = pick(["srv_123", "peer-2"]);
    const raw = pick([
      "A\tTitle",
      "z".repeat(23) + "🌿",
      "界".repeat(26),
      "One two three four",
      "a\u0000b",
    ]);
    const title = parseGeneratedTitle(JSON.stringify({ title: raw }));
    if (!title) throw new Error("Missing title");
    expect(title.length).toBeLessThanOrEqual(24);
    expect(title.split(" ").length).toBeLessThanOrEqual(3);
    expect(Buffer.from(title).toString()).toBe(title);
    expect(title).not.toContain("\0");
    const cachedTitle = vi.fn(() => title);
    const peers = toPeers([{ agentId, serverId }, { agentId }], { cachedTitle });
    expect(agentPeerFields.subscribedTo.parse(peers)).toEqual([
      { agentId, serverId, title: null },
      { agentId, title },
    ]);
    expect(cachedTitle).toHaveBeenCalledExactlyOnceWith(agentId);
  }
});

it("denies only surviving requests from the original steer, continuing after provider errors", async () => {
  const pick = seededPick(0x2a46);
  for (let i = 0; i < 48; i++) {
    const ids = ["first", "second", "third", "fourth"];
    const pendingPermissions = new Map(ids.map((id) => [id, {}]));
    const resolved = pick(ids);
    const failed = pick(ids);
    const warn = vi.fn();
    const respondToPermission = vi.fn(async (_agent: string, id: string, _response: unknown) => {
      if (id === failed) throw new Error("provider unavailable");
      pendingPermissions.delete(id);
    });
    const manager = {
      getAgent: () => ({ pendingPermissions }),
      respondToPermission,
    } as unknown as AgentRunController;
    const clearPendingPermissions = pick([true, false]);
    const activeTurnBehavior = pick(["steer", "interrupt"] as const);
    const settle = captureSupersededRequests(
      manager,
      "agent",
      { clearPendingPermissions, activeTurnBehavior },
      { warn } as unknown as Logger,
    );
    pendingPermissions.delete(resolved);
    pendingPermissions.set("next", {});
    await settle();
    const expected =
      clearPendingPermissions && activeTurnBehavior === "steer"
        ? ids.filter((id) => id !== resolved)
        : [];
    expect(respondToPermission.mock.calls).toEqual(
      expected.map((id) => ["agent", id, expect.objectContaining({ behavior: "deny" })]),
    );
    expect(warn).toHaveBeenCalledTimes(Number(expected.includes(failed)));
    expect(pendingPermissions.has("next")).toBe(true);
  }
});

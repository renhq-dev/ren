import { describe, expect, it, vi } from "vitest";
import { createInstructionsApi } from "./instructionsApi";

const host = (reply: (method: string, input: unknown) => unknown) => {
  const invokePluginRpc = vi.fn(async (_pluginId: string, method: string, input: unknown) =>
    reply(method, input),
  );
  return { api: createInstructionsApi(() => ({ invokePluginRpc })), invokePluginRpc };
};

describe("createInstructionsApi", () => {
  it("reads, changes, and traces instructions through the daemon", async () => {
    const entry = { text: "Be terse", updatedAt: "2026-12-19T10:00:00.000Z" };
    const open = { provider: "claude", at: "2026-12-19T10:00:00.000Z" };
    const { api, invokePluginRpc } = host((method, input) =>
      method === "applied"
        ? (input as { threadId: string }).threadId === "a/b"
          ? open
          : null
        : { harnesses: { claude: entry }, families: {}, models: {} },
    );
    await expect(api.load()).resolves.toMatchObject({ harnesses: { claude: entry } });
    const change = { scope: "harness", key: "claude", text: "Be terse" } as const;
    await expect(api.save(change)).resolves.toMatchObject({ harnesses: { claude: entry } });
    await expect(api.applied("a/b")).resolves.toEqual(open);
    await expect(api.applied("thread-1")).resolves.toBeNull();
    expect(invokePluginRpc.mock.calls.slice(0, 3)).toEqual([
      ["ren-instructions", "get", {}],
      ["ren-instructions", "update", change],
      ["ren-instructions", "applied", { threadId: "a/b" }],
    ]);
  });

  it("reports a failure as it came", async () => {
    const broken = host(() => {
      throw new Error("Unexpected token");
    });
    await expect(broken.api.load()).rejects.toThrow("Unexpected token");
    await expect(createInstructionsApi(() => null).load()).rejects.toThrow("Not connected");
  });

  it("never sends text past the cap", async () => {
    const { api, invokePluginRpc } = host(() => null);
    await expect(
      api.save({ scope: "harness", key: "claude", text: "x".repeat(4001) }),
    ).rejects.toThrow("Keep instructions under 4,000 characters.");
    expect(invokePluginRpc).not.toHaveBeenCalled();
  });
});

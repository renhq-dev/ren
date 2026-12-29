import { expect, it, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager } from "../agent/agent-manager.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";

it("retries a reported provider error after the same ten seconds as a thrown error", async () => {
  vi.useFakeTimers();
  try {
    const client = createTestAgentClient("claude");
    let healthy = false;
    client.checkAvailability = async () =>
      healthy ? { status: "available" } : { status: "error", message: "temporary" };
    const manager = new AgentManager({ clients: { claude: client }, logger: createTestLogger() });
    expect(await manager.getProviderAvailability("claude")).toMatchObject({ error: "temporary" });
    healthy = true;
    vi.advanceTimersByTime(9_999);
    expect(await manager.getProviderAvailability("claude")).toMatchObject({ error: "temporary" });
    vi.advanceTimersByTime(1);
    expect(await manager.getProviderAvailability("claude")).toMatchObject({
      available: true,
      error: null,
    });
  } finally {
    vi.useRealTimers();
  }
});

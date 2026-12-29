import { expect, it } from "vitest";
import { parseStoredAgentRecord } from "../../agent/agent-storage.js";

it("reads legacy ren capabilities without overriding a newer session snapshot", () => {
  const capabilities = {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: true,
    supportsMcpServers: false,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
    supportsRewindConversation: true,
  };
  const record = {
    id: "legacy-agent",
    provider: "claude",
    cwd: "/tmp/legacy",
    createdAt: "2025-01-01T00:00:00.000Z",
    updatedAt: "2025-01-01T00:00:00.000Z",
    config: null,
    capabilities,
  };
  const upgraded = parseStoredAgentRecord(record);
  expect(upgraded.lastCapabilities).toEqual(capabilities);
  expect(upgraded).not.toHaveProperty("capabilities");
  const lastCapabilities = { ...capabilities, supportsRewindConversation: false };
  expect(parseStoredAgentRecord({ ...record, lastCapabilities }).lastCapabilities).toEqual(
    lastCapabilities,
  );
});

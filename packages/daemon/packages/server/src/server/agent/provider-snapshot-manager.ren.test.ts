import { expect, it } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { ProviderSnapshotManager } from "./provider-snapshot-manager.js";

it("names the provider an extra account extends, and nothing for an ACP provider", () => {
  const manager = new ProviderSnapshotManager({
    logger: createTestLogger(),
    providerOverrides: {
      "claude-work": { extends: "claude", label: "Work" },
      "my-acp": { extends: "acp", label: "My ACP", command: ["my-acp"] },
    },
  });
  try {
    const parents = Object.fromEntries(
      manager
        .getSnapshot("/tmp/project")
        .records.map(({ entry }) => [
          entry.provider,
          "extends" in entry ? entry.extends : undefined,
        ]),
    );
    expect(parents).toMatchObject({
      "claude-work": "claude",
      claude: undefined,
      "my-acp": undefined,
    });
  } finally {
    manager.destroy();
  }
});

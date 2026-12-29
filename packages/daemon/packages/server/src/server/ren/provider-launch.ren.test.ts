import { openProviderInstanceTestDatabase } from "../test-utils/provider-instance.js";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createAgentProviderRuntime } from "../agent/provider-runtime.js";

it("built-in accounts discover host logins once and probe managed homes for sign-in", async () => {
  const renHome = await createTempDir("ren-provider-launch-");
  const cli = join(renHome, "claude");
  await writeFile(
    cli,
    `#!/bin/sh
if [ "$1" = auth ]; then
  echo '{"loggedIn":false}'
else
  echo '2.1.0 (Claude Code)'
fi
`,
    { mode: 0o755 },
  );
  const runtime = await createAgentProviderRuntime({
    renHome,
    database: openProviderInstanceTestDatabase(),
    logger: createTestLogger(),
    snapshotManager: {
      providerOverrides: {
        work: {
          extends: "claude",
          label: "Work",
          command: [cli],
          instanceSettings: { configDir: { mode: "managed" } },
        },
      },
    },
  });
  const manager = runtime.snapshotManager;
  try {
    const { environments, hostProviders } = await manager.listUsageProviders();
    expect(hostProviders.map(({ id }) => id)).toEqual(expect.arrayContaining(["claude", "codex"]));
    expect(environments.map(({ id }) => id)).toEqual(["work"]);
    await manager.refreshSettingsSnapshot({ providers: ["work"] });
    expect(await manager.getProvider({ provider: "work" })).toMatchObject({
      status: "unavailable",
      authStatus: "not_signed_in",
    });
  } finally {
    await runtime.shutdown();
  }
});

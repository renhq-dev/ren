import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createProviderInstanceStorage } from "../agent/provider-instances/index.js";
import { ProviderSnapshotManager } from "../agent/provider-snapshot-manager.js";
import { createClaudeInstanceHooks } from "../agent/providers/claude/instance-hooks.js";
import { codexInstanceHooks } from "../agent/providers/codex/instance-hooks.js";

test("built-in accounts discover host logins once and probe managed homes for sign-in", async () => {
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
  const manager = new ProviderSnapshotManager({
    logger: createTestLogger(),
    instanceStorage: createProviderInstanceStorage({ renHome }),
    builtinInstanceHooks: {
      claude: createClaudeInstanceHooks({ runSecurity: async () => {} }),
      codex: codexInstanceHooks,
    },
    providerOverrides: {
      work: { extends: "claude", label: "Work", command: [cli], instanceDir: true },
    },
  });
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
    await manager.shutdown();
    manager.destroy();
  }
});

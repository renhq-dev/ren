import { expect, test } from "vitest";
import { createTempDir } from "../../../packages/server/src/test-utils/temp-dir.js";
import { discoverWithStatus } from "./usage.js";

test("Codex diagnostics respect removed launch variables and explicit environment-key providers", async () => {
  const home = await createTempDir("codex-diagnostics-");
  const launch = { command: "codex", args: [], env: { HOME: home } };
  const signedOut = await discoverWithStatus(
    { kind: "global", launch },
    { home, env: { CODEX_API_KEY: "ambient" } },
  );
  expect(signedOut.unresolved?.[0]?.reason).toBe("no_login");
  const keyed = await discoverWithStatus({
    kind: "session",
    provider: "codex",
    env: {},
    launch: {
      ...launch,
      args: [
        "-c",
        'model_provider="paseo:work"',
        "-c",
        'model_providers.paseo:work.env_key="OPENAI_API_KEY"',
      ],
      env: { HOME: home, OPENAI_API_KEY: "configured" },
    },
  });
  expect(keyed.unresolved?.[0]?.reason).toBe("api_key");
});

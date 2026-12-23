import { describe, expect, test } from "vitest";
import type { ProviderRenToolsPolicy } from "@ren/protocol/provider-config";

import { isRenToolEnabled, resolveRenToolPolicy } from "./ren-tool-policy.js";

describe("ren tool policy", () => {
  test("defaults to all ren tools and resolves only the exact provider ID", () => {
    const customPolicy = {
      enabled: true,
      disabledTools: ["list_agents"],
    } satisfies ProviderRenToolsPolicy;

    expect(
      resolveRenToolPolicy("custom-claude", {
        claude: { renTools: { enabled: false } },
        "custom-claude": { renTools: customPolicy },
      }),
    ).toBe(customPolicy);
    expect(resolveRenToolPolicy("other-custom", { claude: { renTools: customPolicy } })).toBe(
      undefined,
    );
    expect(isRenToolEnabled(undefined, "list_agents")).toBe(true);
  });

  test("applies the provider gate and sparse disabled tools", () => {
    expect(isRenToolEnabled({ enabled: false }, "list_agents")).toBe(false);
    expect(
      isRenToolEnabled({ enabled: true, disabledTools: ["list_agents"] }, "list_agents"),
    ).toBe(false);
    expect(
      isRenToolEnabled({ enabled: true, disabledTools: ["list_agents"] }, "create_agent"),
    ).toBe(true);
  });
});

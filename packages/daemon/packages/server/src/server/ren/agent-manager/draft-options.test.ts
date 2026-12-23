import { describe, expect, test } from "vitest";
import { resolveDraftControls, splitDraftOptions } from "./draft-options.js";

describe("draft options turned off", () => {
  const choices = (...values: string[]) => values.map((value) => ({ value, label: value }));
  const controls = [
    { type: "toggle" as const, key: "web", label: "Web" },
    { type: "select" as const, key: "effort", label: "Effort", choices: choices("off", "high") },
    {
      type: "select" as const,
      key: "tier",
      label: "Tier",
      defaultValue: "normal",
      choices: choices("normal", "priority"),
    },
  ];
  const host = { web: true, effort: "high", tier: "priority", sandbox: "strict" };

  test("keeps null and off away from the provider", () => {
    const draft = splitDraftOptions({ web: null, effort: "off", tier: "priority", plan: false });
    expect(draft.enabled).toEqual({ tier: "priority", plan: false });
    expect([...draft.disabled]).toEqual([
      ["web", null],
      ["effort", "off"],
    ]);
    expect(splitDraftOptions({ web: null }).enabled).toBeUndefined();
  });

  test.each([null, "off"])("%j reads as each control's off value, never the host's", (off) => {
    const draft = splitDraftOptions({ web: off, effort: off, tier: off });
    expect(
      resolveDraftControls({ found: { controls, options: host }, draft, hostDefaults: host }),
    ).toEqual({
      controls,
      options: { web: false, effort: "off", tier: "normal", sandbox: "strict" },
      defaults: host,
    });
  });

  test("an option with no control stays off", () => {
    const draft = splitDraftOptions({ sandbox: null, search: "off" });
    expect(
      resolveDraftControls({ found: { controls, options: host }, draft, hostDefaults: host })
        .options,
    ).toEqual({ web: true, effort: "high", tier: "priority", search: "off" });
  });

  test("defaults leave out what the draft set itself", () => {
    const draft = splitDraftOptions({ web: false, plan: true });
    const options = { ...host, web: false, plan: true };
    expect(
      resolveDraftControls({ found: { controls, options }, draft, hostDefaults: host }).defaults,
    ).toEqual(host);
  });
});

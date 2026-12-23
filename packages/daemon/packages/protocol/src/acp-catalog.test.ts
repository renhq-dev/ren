import { describe, expect, test } from "vitest";
import { ACP_CATALOG, findAcpCatalogEntry } from "./acp-catalog.js";

describe("ACP catalog", () => {
  test("lists each addable agent once, without the ones the host bundles", () => {
    const ids = ACP_CATALOG.map((entry) => entry.id);
    expect(ids).toHaveLength(34);
    expect(new Set(ids).size).toBe(ids.length);
    for (const bundled of ["fx", "goose", "hermes", "hoplite"]) expect(ids).not.toContain(bundled);
  });

  test.each(ACP_CATALOG.map((entry) => [entry.id, entry] as const))(
    "%s can be added as a custom provider",
    (id, entry) => {
      expect(id).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(entry.title.trim()).not.toBe("");
      expect(entry.description.trim()).not.toBe("");
      expect(entry.installLink).toMatch(/^https?:\/\//);
      expect(entry.command.length).toBeGreaterThan(0);
      expect(entry.command.every((part) => part.trim())).toBe(true);
      if (entry.iconSvg !== undefined) {
        expect(entry.iconSvg).toMatch(/^<svg/);
        expect(entry.iconSvg).not.toMatch(/<script|\son\w+=|href=/i);
      }
    },
  );

  test("keeps the env and params some agents need", () => {
    expect(findAcpCatalogEntry("vtcode")?.env).toEqual({
      VT_ACP_ENABLED: "1",
      VT_ACP_ZED_ENABLED: "1",
    });
    expect(findAcpCatalogEntry("factory-droid")?.params).toEqual({ supportsMcpServers: false });
  });

  test("ships an icon for every agent that has one upstream", () => {
    const withoutIcon = ACP_CATALOG.filter((entry) => !entry.iconSvg).map((entry) => entry.id);
    expect(withoutIcon).toEqual(["sigit"]);
  });
});

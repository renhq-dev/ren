import { describe, expect, it } from "vitest";
import { assertPluginCompatibility, validatePluginRequirements } from "./plugin-requirements.js";

describe("plugin requirements", () => {
  it("rejects legacy manifests on the first breaking release with migration instructions", () => {
    expect(() => assertPluginCompatibility({ id: "legacy", version: "0.8.0" })).toThrow(
      /legacy.*<0\.8\.0.*0\.8\.0.*https:\/\/paseo.sh\/docs\/plugins\/migration/,
    );
  });

  it.each([
    [undefined, "0.7.2"],
    [">=0.8.0", "0.8.0"],
    [">=0.8.0", "0.8.0-beta.1"],
    [">=0.8.0", "1.0.0"],
    ["^0.8.0", "0.8.4"],
    [">=0.8.0-beta.1", "0.8.0-beta.2"],
    [">=0.8.0-beta.1", "0.8.0-beta.1"],
    [">=0.8.0-beta.1", "0.8.0"],
    ["^0.8.0 || ^0.9.0", "0.9.2+build.42"],
    [">=0.21.3", "0.21.4-nightly.20261215.1"],
    ["^0.21.0", "0.21.4-nightly.20261215.1"],
  ])("accepts %s on %s", (ren, version) => {
    expect(() =>
      assertPluginCompatibility({ id: "test", requirements: { ren }, version }),
    ).not.toThrow();
  });

  it.each([
    [undefined, "0.8.0-beta.1"],
    [undefined, "0.9.0"],
    [">=0.8.0", "0.7.2"],
    ["^0.8.0", "0.9.0"],
    ["<0.8.0", "0.8.0-beta.1"],
  ])("rejects %s on %s", (ren, version) => {
    expect(() =>
      assertPluginCompatibility({ id: "test", requirements: { ren }, version }),
    ).toThrow(`Your daemon is ${version}`);
  });

  it.each(["", "   ", "latest", ">=potato", "0.8.0 nonsense"])(
    "rejects malformed range %s",
    (ren) => {
      expect(() => validatePluginRequirements({ ren })).toThrow("Invalid requirements.ren");
    },
  );

  it.each([null, "unknown"])("fails closed when the runtime version is %s", (version) => {
    expect(() =>
      assertPluginCompatibility({
        id: "test",
        requirements: { ren: "*" },
        version,
      }),
    ).toThrow("ren daemon version is unknown");
  });

  it("ignores requirements.app even when malformed so dual plugins still load on the server", () => {
    expect(() => validatePluginRequirements({ ren: ">=0.18.2", app: "latest" })).not.toThrow();
    expect(() =>
      assertPluginCompatibility({
        id: "test",
        requirements: { ren: ">=0.18.2", app: "latest" },
        version: "0.18.2",
      }),
    ).not.toThrow();
    expect(() =>
      assertPluginCompatibility({
        id: "test",
        requirements: { ren: ">=0.18.2", app: ">=0.10.0" },
        version: "0.10.0",
      }),
    ).toThrow("requires ren >=0.18.2");
  });
});

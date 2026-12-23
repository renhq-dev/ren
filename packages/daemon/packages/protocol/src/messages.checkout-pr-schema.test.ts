import { describe, expect, test } from "vitest";

import { ServerInfoStatusPayloadSchema } from "./messages.js";

describe("checkout PR schemas", () => {

  test("accepts the project removal server_info feature flag", () => {
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "srv_test",
        features: {
          projectRemove: true,
        },
      }).features,
    ).toEqual({
      projectRemove: true,
    });
  });

  test("accepts the project add server_info feature flag", () => {
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "srv_test",
        features: {
          projectAdd: true,
        },
      }).features,
    ).toEqual({
      projectAdd: true,
    });
  });

  test("accepts the provider removal server_info feature flag", () => {
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "srv_test",
        features: {
          providerRemoval: true,
        },
      }).features,
    ).toEqual({
      providerRemoval: true,
    });
  });
});

test.each(
  ["hopliteProvider", "fxProvider", "gooseProvider", "hermesProvider"].flatMap((name) =>
    [undefined, false, true].map((value) => [name, value] as const),
  ),
)("accepts optional bundled provider capability (%s: %s)", (name, value) => {
  const features = value === undefined ? {} : { [name]: value };
  expect(
    ServerInfoStatusPayloadSchema.parse({ status: "server_info", serverId: "test", features })
      .features,
  ).toEqual(features);
});

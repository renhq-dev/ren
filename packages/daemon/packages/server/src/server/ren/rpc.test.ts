import type { PluginRpcContract } from "@ren/plugin";
import type { PluginHandlerContext, PluginServerContext } from "@ren/plugin/server";
import { REN_PLUGIN_RPC_SCHEMAS } from "@ren/protocol/ren/plugin-rpc-schemas";
import { describe, expect, it, vi } from "vitest";
import { handleRenRpcs } from "./rpc.js";

describe("typed ren daemon RPC registration", () => {
  it("registers protocol schemas and validates inputs and outputs at runtime", async () => {
    const registered = new Map<
      string,
      {
        contract: PluginRpcContract;
        handler: (input: unknown, ctx: PluginHandlerContext) => unknown;
      }
    >();
    const server = {
      handle: vi.fn(
        (
          contract: PluginRpcContract,
          handler: (input: unknown, ctx: PluginHandlerContext) => unknown,
        ) => {
          registered.set(contract.name, { contract, handler });
        },
      ),
    } as unknown as PluginServerContext;

    handleRenRpcs(server, "ren-pr-watch", {
      stop: async () => null,
    });

    const stop = registered.get("stop");
    expect(stop?.contract.input).toBe(REN_PLUGIN_RPC_SCHEMAS["ren-pr-watch"].stop.input);
    expect(stop?.contract.output).toBe(REN_PLUGIN_RPC_SCHEMAS["ren-pr-watch"].stop.output);
    expect(() => stop?.contract.input.parse({ watchId: "" })).toThrow(/watchId|>=1|too_small/i);
    expect(stop?.contract.input.parse({ watchId: "pw_1" })).toEqual({ watchId: "pw_1" });
    expect(await stop?.handler({ watchId: "pw_1" }, {} as PluginHandlerContext)).toBeNull();

    handleRenRpcs(server, "ren-auto-model", {
      auto: () => ({ kind: "invalid" }) as never,
    });
    const auto = registered.get("auto");
    await expect(auto?.handler({}, {} as PluginHandlerContext)).rejects.toThrow(
      /invalid|kind|option/i,
    );
  });

  it("rejects unknown plugins, missing methods, and mismatched outputs at compile time", () => {
    const check = (server: PluginServerContext) => {
      // @ts-expect-error unknown native plugin ID
      handleRenRpcs(server, "ren-unknown", {});

      // @ts-expect-error incomplete handler map for ren-skills must fail
      handleRenRpcs(server, "ren-skills", {
        list: () => ({ builtIn: [], personal: [] }),
      });

      handleRenRpcs(server, "ren-pr-watch", {
        // @ts-expect-error handler return type must satisfy output schema
        stop: () => ({ invalid: true }),
      });

      handleRenRpcs(server, "ren-auto-model", {
        auto: () => ({ kind: "none" as const }),
        // @ts-expect-error unknown method name for ren-auto-model
        extra: () => null,
      });
    };

    expect(typeof check).toBe("function");
  });
});

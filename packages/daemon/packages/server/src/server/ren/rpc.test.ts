import type { PluginServerContext } from "@ren/plugin/server";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineRenRpc, handleRenRpcs, renRpc } from "./rpc.js";

describe("typed ren daemon RPC registration", () => {
  it("registers every handler binding onto server.handle with its contract", () => {
    const handle = vi.fn();
    const server = { handle } as unknown as PluginServerContext;

    const stopContract = defineRenRpc("ren-pr-watch", {
      name: "stop",
      input: z.object({ watchId: z.string().min(1), pr: z.string().min(1).optional() }),
      output: z.unknown(),
    });
    const handler = () => null;

    handleRenRpcs(server, "ren-pr-watch", {
      stop: renRpc(stopContract, handler),
    });

    expect(handle).toHaveBeenCalledOnce();
    expect(handle).toHaveBeenCalledWith(stopContract, handler);
  });

  it("rejects mismatched method names, schemas, outputs, and incomplete handler maps at compile time", () => {
    const check = (server: PluginServerContext) => {
      const stopContract = defineRenRpc("ren-pr-watch", {
        name: "stop",
        input: z.object({ watchId: z.string().min(1), pr: z.string().min(1).optional() }),
        output: z.unknown(),
      });

      defineRenRpc("ren-pr-watch", {
        // @ts-expect-error unknown method name for ren-pr-watch
        name: "cancel",
        input: z.object({ watchId: z.string(), pr: z.string().optional() }),
        output: z.unknown(),
      });

      defineRenRpc("ren-pr-watch", {
        name: "stop",
        // @ts-expect-error renamed required input field fails compatibility check
        input: z.object({ id: z.string(), pr: z.string().optional() }),
        output: z.unknown(),
      });

      defineRenRpc("ren-pr-watch", {
        name: "stop",
        // @ts-expect-error renamed optional input field fails strict key check
        input: z.object({ watchId: z.string(), prUrl: z.string().optional() }),
        output: z.unknown(),
      });

      defineRenRpc("ren-skills", {
        name: "read",
        input: z.object({ name: z.string() }),
        // @ts-expect-error mismatched output schema fails output compatibility check
        output: z.object({ text: z.string() }),
      });

      // @ts-expect-error handler return type must satisfy RenPluginRpcMap output
      renRpc(stopContract, () => ({ invalid: true }));

      // @ts-expect-error incomplete handler map for ren-skills must fail
      handleRenRpcs(server, "ren-skills", {
        list: renRpc(
          defineRenRpc("ren-skills", {
            name: "list",
            input: z.object({}),
            output: z.unknown(),
          }),
          () => ({ builtIn: [], personal: [] }),
        ),
      });
    };

    expect(typeof check).toBe("function");
  });
});

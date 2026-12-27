import { describe, expect, it, vi } from "vitest";
import type { AutoPick } from "@ren/protocol/ren/auto-model";
import type { HarnessKeyChange, HarnessKeyView } from "@ren/protocol/ren/credentials";
import type { AppliedOpen, InstructionsFile } from "@ren/protocol/ren/instructions";
import type { WatchView } from "@ren/protocol/ren/pr-watch";
import type { RenPluginRpcOutput } from "@ren/protocol/ren/plugin-rpc";
import type { SidebarState } from "@ren/protocol/ren/sidebar";
import type { HostSkills, HostSkillsChange } from "@ren/protocol/ren/skills";
import { daemonErrorText, invokeRenRpc, type DaemonRpcClient } from "./daemonRpc";

describe("daemonRpc", () => {
  it("forwards typed RPC calls directly and through admin", async () => {
    const invokePluginRpc = vi.fn<DaemonRpcClient["invokePluginRpc"]>(async () => ({
      kind: "none",
    }));
    const client = {
      invokePluginRpc,
      admin: { invokePluginRpc: vi.fn<DaemonRpcClient["invokePluginRpc"]>() },
    };

    const pick: AutoPick = await invokeRenRpc(client, "ren-auto-model", "auto", {});
    expect(pick).toEqual({ kind: "none" });
    expect(invokePluginRpc).toHaveBeenLastCalledWith("ren-auto-model", "auto", {});

    client.admin.invokePluginRpc.mockResolvedValueOnce({ body: "# ren" });
    const skill: { body: string } = await invokeRenRpc(client.admin, "ren-skills", "read", {
      name: "ren",
    });
    expect(skill).toEqual({ body: "# ren" });
    expect(client.admin.invokePluginRpc.mock.contexts[0]).toBe(client.admin);
    expect(client.admin.invokePluginRpc).toHaveBeenLastCalledWith("ren-skills", "read", {
      name: "ren",
    });
  });

  it("strips the Request failed prefix from daemon errors", () => {
    expect(daemonErrorText(new Error("Request failed: disk full"))).toBe("disk full");
    expect(daemonErrorText(new Error("plain error"))).toBe("plain error");
  });

  it("type-checks plugin IDs, method names, inputs, and outputs against RenPluginRpcMap", () => {
    const check = (client: DaemonRpcClient & { admin: DaemonRpcClient }, sidebar: SidebarState) => {
      const stopResult: Promise<WatchView | null> = invokeRenRpc(client, "ren-pr-watch", "stop", {
        watchId: "pw_1",
      });
      const autoResult: Promise<AutoPick> = invokeRenRpc(client, "ren-auto-model", "auto", {});
      const skillsResult: Promise<HostSkills> = invokeRenRpc(client, "ren-skills", "list", {});
      const setSkillsResult: Promise<HostSkillsChange> = invokeRenRpc(
        client.admin,
        "ren-skills",
        "set",
        { names: ["ren"], on: true, confirmed: [] },
      );
      const instructionsResult: Promise<InstructionsFile> = invokeRenRpc(
        client,
        "ren-instructions",
        "get",
        {},
      );
      const appliedResult: Promise<AppliedOpen | null> = invokeRenRpc(
        client,
        "ren-instructions",
        "applied",
        { threadId: "t1" },
      );
      const sidebarResult: Promise<RenPluginRpcOutput<"ren-sidebar", "save">> = invokeRenRpc(
        client,
        "ren-sidebar",
        "save",
        sidebar,
      );
      const keyViewResult: Promise<HarnessKeyView> = invokeRenRpc(
        client.admin,
        "ren-credentials",
        "view",
        { harness: "claude" },
      );
      const keyModeResult: Promise<HarnessKeyChange> = invokeRenRpc(
        client.admin,
        "ren-credentials",
        "mode",
        { harness: "antigravity", mode: "key" },
      );

      // @ts-expect-error unknown native plugin ID
      void invokeRenRpc(client, "ren-unknown", "auto", {});

      // @ts-expect-error unknown RPC method on ren-pr-watch
      void invokeRenRpc(client, "ren-pr-watch", "cancel", { watchId: "pw_1" });

      // @ts-expect-error mismatched input property on ren-skills read
      void invokeRenRpc(client, "ren-skills", "read", { skill: "ren" });

      void invokeRenRpc(client.admin, "ren-credentials", "mode", {
        // @ts-expect-error invalid harness literal on ren-credentials mode
        harness: "codex",
        mode: "key",
      });

      // @ts-expect-error unexpected input field on empty-input RPC
      void invokeRenRpc(client, "ren-skills", "list", { extra: true });

      const renamedOptionalPayload = {
        watchId: "pw_1",
        prUrl: "https://github.com/acme/app/pull/1",
      };
      // @ts-expect-error renamed optional field in variable payload must fail exact input check
      void invokeRenRpc(client, "ren-pr-watch", "stop", renamedOptionalPayload);

      const malformedUnionPayload: { watchId: string } | { watchId: string; prUrl: string } =
        Math.random() > 0.5
          ? { watchId: "pw_1" }
          : { watchId: "pw_1", prUrl: "https://github.com/acme/app/pull/1" };
      // @ts-expect-error union payload containing a malformed branch must fail exact input check
      void invokeRenRpc(client.admin, "ren-pr-watch", "stop", malformedUnionPayload);

      // @ts-expect-error mismatched output type on ren-skills list
      const wrongOutput: Promise<string> = invokeRenRpc(client, "ren-skills", "list", {});

      return [
        stopResult,
        autoResult,
        skillsResult,
        setSkillsResult,
        instructionsResult,
        appliedResult,
        sidebarResult,
        keyViewResult,
        keyModeResult,
        wrongOutput,
      ];
    };

    expect(typeof check).toBe("function");
  });
});

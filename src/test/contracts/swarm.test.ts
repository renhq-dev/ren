import { wakeMessageId } from "@ren/protocol/ren/swarm";
import { expect, it } from "vitest";
import { arrivalMotion } from "../../lib/timeline/arrivals";
import { swarmLaunch } from "../../lib/timeline/daemonTools";
import { isPluginWake } from "../../lib/timeline/pluginWake";
import { timelineStep } from "../../lib/timeline/turns";
import { makeToolItem } from "../builders";

it("reserves only terminal swarm wake IDs for daemon receipts", () => {
  const wake = {
    type: "user_message" as const,
    key: "k",
    messageId: wakeMessageId("run"),
    text: "terminal",
  };
  expect(isPluginWake(wake)).toBe(true);
  expect(arrivalMotion(wake)).toBe("settle");
  for (const messageId of [
    "swarm::terminal",
    "swarm:r:terminal:other",
    "swarm:r:pending",
    "swarm:two words:terminal",
  ]) {
    expect(isPluginWake({ ...wake, messageId })).toBe(false);
  }
  expect(isPluginWake({ ...wake, type: "assistant_message" })).toBe(false);
});

it("promotes successful ren swarm launches from Steps for native and MCP outputs", () => {
  const launch = (name: string, output: unknown) =>
    makeToolItem("launch", {
      name,
      status: "completed",
      detail: { type: "unknown", input: { name: "review" }, output },
    });
  for (const item of [
    launch("ren_start_swarm", { structuredContent: { runId: "r" } }),
    launch("mcp__ren__start_swarm", { content: [{ type: "text", text: '{"runId":"r"}' }] }),
  ]) {
    expect(swarmLaunch(item)).toEqual({ runId: "r", name: "review" });
    expect(timelineStep(item)).toBeNull();
  }
  for (const item of [
    launch("mcp__other__start_swarm", { runId: "r" }),
    launch("ren_start_swarm", { runId: " " }),
    launch("ren_start_swarm", null),
  ])
    expect(timelineStep(item)).toBe(item);
});

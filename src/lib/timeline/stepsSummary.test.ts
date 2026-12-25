import { expect, it, vi } from "vitest";
import { summarizeFinishedSteps } from "./stepsSummary";
import type { TimelineItem } from "./timeline";
import { describeStep } from "./toolCalls";
import type * as ToolCallsModule from "./toolCalls";

vi.mock("./toolCalls", async (importOriginal) => {
  const original = await importOriginal<typeof ToolCallsModule>();
  return {
    ...original,
    describeStep: (...args: Parameters<typeof original.describeStep>) => ({
      ...original.describeStep(...args),
      verb: "Reworded",
    }),
  };
});

const call = (
  name: string,
  detail: Record<string, unknown>,
  status = "completed",
): TimelineItem => ({ key: name, type: "tool_call", name, status, detail });

it.each([
  ["Edited a.ts", call("Edit", { type: "edit", filePath: "/w/a.ts" })],
  ["Edited b.ts", call("Write", { type: "write", filePath: "/w/b.ts" })],
  ["Read c.ts", call("Read", { type: "read", filePath: "/w/c.ts" })],
  ["Ran 1 command", call("Bash", { type: "shell", command: "git status" }, "failed")],
  ["Ran 1 command", call("Bash", { type: "shell", command: "cd /missing && pnpm test" }, "failed")],
  ["Ran tests", call("Bash", { type: "shell", command: "cd /w && pnpm test" }, "completed")],
  ["Ran tests", call("terminal", { type: "plain_text", label: "pnpm test" })],
  ["Searched codebase", call("Glob", { type: "search", toolName: "glob", query: "*.ts" })],
  ["Searched the web", call("web_search", { type: "search", query: "solid" })],
  ["Fetched 1 page", call("WebFetch", { type: "fetch", url: "https://a.dev" })],
  ["Started 1 subagent", call("Task", { type: "sub_agent" })],
  ["Started 1 subagent", call("mcp__ren__create_agent", { type: "unknown", input: {} })],
])("summarizes %s whatever the row label says", (label, item) => {
  expect(describeStep(item).verb).toBe("Reworded");
  expect(summarizeFinishedSteps([item])?.label).toBe(label);
});

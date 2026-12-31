import { makeToolItem } from "../../test/builders";
import { describe, expect, it } from "vitest";
import { describeKnownTool } from "./knownTools";
import type { ToolItem } from "./timeline";
import { describeStep, describeStepSections, stepIconKind } from "./toolCalls";

const UUID = "0b7c2f7e-3c55-4c0e-9a51-6f1f7f0f8a11";
const call = (
  name = "",
  detail: ToolItem["detail"] = { type: "unknown", input: null, output: null },
  rest: Partial<ToolItem> = {},
) => makeToolItem("k", { name, detail, ...rest });
const unknown = (name: string, input: Record<string, unknown> = {}) =>
  call(name, { type: "unknown", input, output: null });
const text = (name: string, detail: Record<string, unknown>) =>
  call(name, { type: "plain_text", ...detail });

describe("knownTools", () => {
  it("strips timeout/cd wrappers on background tasks and summarizes checklists, management, ToolSearch, skills, and heartbeats", () => {
    expect(
      describeStep(
        text("task_notification", {
          label: 'cd "/Users/sam/My Project" && timeout -k 5s 60s pnpm test\npnpm build',
        }),
      ),
    ).toMatchObject({ verb: "Background task", target: "pnpm test", targetKind: "code" });
    expect(
      describeStep(
        unknown("update_steps", {
          steps: [
            { status: "done", title: "A" },
            { status: "in_progress", title: "B" },
          ],
        }),
      ),
    ).toMatchObject({ verb: "Updated checklist", target: "B (1/2)" });
    expect(describeStep(unknown("manage_task", { Action: "kill", TaskId: UUID })).verb).toBe(
      "Stopped task",
    );
    expect(
      describeStep(unknown("manage_subagents", { Action: "kill", ConversationIds: [UUID] })).verb,
    ).toBe("Stopped subagent");
    expect(describeStep(unknown("manage_subagents", { Action: "kill_all" })).verb).toBe(
      "Stopped subagents",
    );
    expect(
      describeStep(
        unknown("ToolSearch", { query: "select:mcp__browser__click,mcp__browser__fill,WebFetch" }),
      ).target,
    ).toBe("browser (2 tools), WebFetch");
    expect(describeStep(text("Skill", { label: "verify-ren", text: "# Verify" }))).toMatchObject({
      verb: "Loaded skill",
      target: "verify-ren",
    });
    expect(
      describeStep(text("heartbeat", { text: 'Schedule "prod watch" fired at 09:00.' })),
    ).toMatchObject({ verb: "Heartbeat", target: "prod watch" });
    expect(
      describeStep(unknown("invoke_subagent", { Role: "Reviewer", Prompt: "secret prompt" }))
        .target,
    ).toBe("Reviewer");
  });

  it("strips unsafe URL schemes on web fetch and names web searches", () => {
    expect(describeStep(unknown("webfetch", { url: "javascript:run()" })).target).toBe("");
    expect(
      describeStep(unknown("webfetch", { url: "https://www.example.com/docs?q=1" })).target,
    ).toBe("example.com");
    expect(
      describeStep({
        ...unknown("WebSearch", { query: "solid signals" }),
        status: "running",
      }),
    ).toMatchObject({ verb: "Searching the web", target: "solid signals" });
  });

  it("leaves unrelated MCP servers and mismatched shapes alone while keeping raw details in opened sections", () => {
    const linear = unknown("mcp__linear__click", { query: "x" });
    expect([describeKnownTool(linear), stepIconKind(linear)]).toEqual([null, "mcp"]);
    expect(describeKnownTool(call("terminal", { type: "shell", command: "ls" }))).toBeNull();
    expect(describeKnownTool(unknown("ren_set_task_eta"))).toBeNull();
    expect(
      describeStepSections(
        call("mcp__browser__evaluate_script", {
          type: "unknown",
          input: { function: "() => 1" },
          output: { content: [{ type: "text", text: "ren" }] },
        }),
      ),
    ).toEqual([
      { kind: "fields", fields: [["function", "() => 1"]] },
      { kind: "text", text: "ren" },
    ]);
  });
});

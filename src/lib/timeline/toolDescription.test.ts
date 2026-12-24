import { describe, expect, it } from "vitest";
import type { TimelineItem } from "./timeline";
import { describeStep, stepIconKind } from "./toolCalls";
import { stepsGroupSummary } from "./turns";
import { describeTool, formatLiveLabel } from "./toolDescription";

const call = (
  name: string | undefined,
  detail?: Record<string, unknown>,
  rest: Partial<TimelineItem> = {},
): TimelineItem => ({
  key: "k",
  type: "tool_call",
  name,
  status: "completed",
  detail,
  ...rest,
});
const unknown = (name: string, input: Record<string, unknown> = {}) =>
  call(name, { type: "unknown", input, output: null });
const linear = { mcp: { server: "linear", tool: "get_issue" } };

type Expected = [row: string, running: string, live: string, summary: string];

const TOOLS: [label: string, item: TimelineItem, expected: Expected][] = [
  [
    "shell",
    call("Bash", { type: "shell", command: "cd /w && git status\nls" }),
    ["Ran|git status", "Running|git status", "Running git status…", "Ran 1 command"],
  ],
  [
    "shell with semicolon and timeout",
    call("Bash", {
      type: "shell",
      command: 'cd "/Users/sam/My Project"; timeout -k 5s 1500 pnpm run test:daemon --all',
    }),
    [
      "Ran|pnpm run test:daemon --all",
      "Running|pnpm run test:daemon --all",
      "Running pnpm run test:daemon --all…",
      "Ran tests",
    ],
  ],
  [
    "shell with cd newline",
    call("Bash", {
      type: "shell",
      command: "cd /Users/sam/work\npnpm run verify",
    }),
    ["Ran|pnpm run verify", "Running|pnpm run verify", "Running pnpm run verify…", "Ran 1 command"],
  ],
  [
    "empty shell",
    call("Bash", { type: "shell", command: "" }),
    ["Ran|", "Running|", "Running command…", "Ran 1 command"],
  ],
  [
    "proxied MCP shell",
    call("Bash", { type: "shell", command: "MCP Tool browser" }),
    ["Used|browser", "Using|browser", "Running MCP Tool browser…", "1 tool call"],
  ],
  [
    "shell with a carriage return",
    call("Bash", { type: "shell", command: "printf 'a\rb'" }),
    ["Ran|b'", "Running|b'", "Running b'…", "Ran 1 command"],
  ],
  [
    "terminal",
    call("terminal", { type: "plain_text", label: "pnpm test" }),
    ["Ran|pnpm test", "Running|pnpm test", "Running pnpm test…", "Ran tests"],
  ],
  [
    "read",
    call("Read", { type: "read", filePath: "/w/a.ts" }),
    ["Read|a.ts", "Reading|a.ts", "Reading a.ts…", "Read a.ts"],
  ],
  [
    "read without a path yet",
    call("Read", { type: "read", filePath: "" }),
    ["Read|", "Reading|", "Running Read…", "Read 1 file"],
  ],
  [
    "edit",
    call("Edit", { type: "edit", filePath: "/w/a.ts" }),
    ["Edited|a.ts", "Editing|a.ts", "Editing a.ts…", "Edited a.ts"],
  ],
  [
    "write",
    call("Write", { type: "write", filePath: "/w/a.ts" }),
    ["Wrote|a.ts", "Writing|a.ts", "Writing a.ts…", "Edited a.ts"],
  ],
  [
    "search",
    call("Grep", { type: "search", query: "solid" }),
    ["Searched|solid", "Searching|solid", "Searching “solid”…", "Searched codebase"],
  ],
  [
    "glob",
    call("Glob", { type: "search", toolName: "glob", query: "*.ts" }),
    ["Found files|*.ts", "Finding files|*.ts", "Searching “*.ts”…", "Searched codebase"],
  ],
  [
    "empty search",
    call("Grep", { type: "search", query: "" }),
    ["Searched|", "Searching|", "Searching files…", "Searched codebase"],
  ],
  [
    "search with a carriage return",
    call("Grep", { type: "search", query: "foo\rbar" }),
    ["Searched|bar", "Searching|bar", "Searching “foo bar”…", "Searched codebase"],
  ],
  [
    "web search",
    call("search", { type: "search", toolName: "web_search", query: "solid" }),
    [
      "Searched the web|solid",
      "Searching the web|solid",
      "Searching web for “solid”…",
      "Searched the web",
    ],
  ],
  [
    "fetch",
    call("WebFetch", { type: "fetch", url: "https://www.a.dev/x" }),
    [
      "Fetched|https://www.a.dev/x",
      "Fetching|https://www.a.dev/x",
      "Fetching a.dev…",
      "Fetched 1 page",
    ],
  ],
  [
    "unparsed web fetch",
    unknown("webfetch", { url: "https://www.a.dev/x" }),
    ["Fetched|a.dev", "Fetching|a.dev", "Fetching a.dev…", "Fetched 1 page"],
  ],
  [
    "subagent",
    call("Task", { type: "sub_agent", subAgentType: "Explore", description: "Audit" }),
    ["Subagent|Audit", "Subagent|Audit", "Waiting on Audit…", "Started 1 subagent"],
  ],
  [
    "subagent by kind",
    call("Task", { type: "sub_agent", subAgentType: "Explore" }),
    ["Subagent|", "Subagent|", "Running Explore…", "Started 1 subagent"],
  ],
  [
    "unparsed Agent",
    unknown("Agent", { description: "Audit" }),
    ["Subagent|Audit", "Running subagent|Audit", "Running subagent Audit…", "Started 1 subagent"],
  ],
  [
    "unmapped subagent tool",
    unknown("subagent", { task: "Audit" }),
    ["Subagent|Audit", "Subagent|Audit", "Running subagent…", "Started 1 subagent"],
  ],
  [
    "another tool that spells it subAgent",
    unknown("subAgent", { task: "Audit" }),
    ["Sub agent|Audit", "Sub agent|Audit", "Running subAgent…", "1 tool call"],
  ],
  [
    "create_agent",
    unknown("mcp__ren__create_agent", { title: "review" }),
    [
      "Started subagent|review",
      "Starting subagent|review",
      "Starting subagent review…",
      "Started 1 subagent",
    ],
  ],
  [
    "detached create_agent",
    unknown("mcp__ren__create_agent", { title: "review", detached: true }),
    ["Started thread|review", "Starting thread|review", "Starting thread review…", "1 tool call"],
  ],
  [
    "render_visual",
    unknown("mcp__ren__render_visual", { title: "Plan" }),
    ["Rendered visual|Plan", "Rendering visual|Plan", "Rendering visual…", "1 tool call"],
  ],
  [
    "worktree setup",
    call("setup", { type: "worktree_setup", branchName: "fix" }),
    ["Set up worktree|fix", "Setting up worktree|fix", "Setting up fix…", "1 tool call"],
  ],
  [
    "plan",
    call("plan", { type: "plan", text: "Ship it" }),
    ["Planned|Ship it", "Planning|Ship it", "Planning…", "1 tool call"],
  ],
  [
    "plain text",
    call("think", { type: "plain_text", label: "Weigh it" }),
    ["Think|Weigh it", "Think|Weigh it", "Weigh it…", "1 tool call"],
  ],
  [
    "image generation",
    unknown("image_generation", { prompt: "A cat" }),
    ["Image generation|A cat", "Generating image|A cat", "Generating image…", "1 tool call"],
  ],
  [
    "MCP tool",
    unknown("mcp__linear__get_issue", { id: "1" }),
    ["Get issue|1", "Get issue|1", "Get issue 1…", "1 tool call"],
  ],
  [
    "MCP tool with a mapped detail",
    call("fetch", { type: "fetch", url: "https://linear.app/x" }, linear),
    ["Get issue|", "Get issue|", "Get issue…", "1 tool call"],
  ],
  ["unnamed tool", call(undefined), ["Tool|", "Tool|", "Running tool…", "1 tool call"]],
];

describe("tool descriptions", () => {
  it.each(TOOLS)(
    "derives the row, live label, icon, and summary of %s from one description",
    (_label, item, expected) => {
      const running = { ...item, status: "running" };
      const row = (step: { verb: string; target: string }) => `${step.verb}|${step.target}`;
      const description = describeTool(item);
      expect([
        row(describeStep(item)),
        row(describeStep(running)),
        formatLiveLabel(describeTool(running)),
        stepsGroupSummary([item]).label,
      ]).toEqual(expected);
      expect(stepsGroupSummary([running]).runningCount).toBe(1);
      expect([describeStep(item).action, describeStep(running).action, stepIconKind(item)]).toEqual(
        [description.action, description.action, description.icon],
      );
    },
  );

  it("shows no file outcome on an MCP call that reports a file detail", () => {
    const item = call("read", { type: "read", filePath: "/w/a.ts", offset: 1, limit: 5 }, linear);
    expect(describeStep(item)).toMatchObject({ verb: "Get issue", tag: "linear", result: null });
  });

  it("doesn't mistake an MCP server for an action it shares a word with", () => {
    const item = unknown("mcp__Read__fetch_page");
    expect([
      describeStep(item).verb,
      describeStep(item).action,
      stepsGroupSummary([item]).label,
    ]).toEqual(["Fetch page", undefined, "1 tool call"]);
  });

  it.each([
    ["a URL's host", { url: "https://www.example.com/docs" }, "example.com"],
    [
      "the argument after an ID",
      { sessionId: "0b7c2f7e-3c55-4c0e-9a51-6f1f7f0f8a11", key: "Tab" },
      "Tab",
    ],
    ["nothing for an inline URL", { url: "data:text/html,<script>run()</script>" }, ""],
    ["nothing for a long argument", { body: "x".repeat(81) }, ""],
  ])("targets an MCP call with %s", (_label, input, target) => {
    expect(describeStep(unknown("mcp__browser__press_key", input))).toMatchObject({
      verb: "Press key",
      tag: "browser",
      target,
    });
  });
});

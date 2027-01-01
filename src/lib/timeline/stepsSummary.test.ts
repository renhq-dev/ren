import { makeToolItem } from "../../test/builders";
import { expect, it, vi } from "vitest";
import { catalog as pseudoCatalog } from "virtual:ren-i18n/en-XA";
import { createTranslator } from "../i18n/messages.ts";
import {
  formatStepsSecondaryHeader,
  formatStepsSecondaryTooltip,
  formatStepsSummaryLabel,
  summarizeFinishedSteps,
} from "./stepsSummary";
import type { ToolItem } from "./timeline";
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

const call = (name: string, detail: ToolItem["detail"], status: ToolItem["status"] = "completed") =>
  makeToolItem(name, { name, detail, status });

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
  [
    "Started 1 subagent",
    call("mcp__ren__create_agent", { type: "unknown", input: {}, output: null }),
  ],
])("summarizes %s whatever the row label says", (label, item) => {
  expect(describeStep(item).verb).toBe("Reworded");
  const summary = summarizeFinishedSteps([item]);
  expect(summary).not.toBeNull();
  expect(formatStepsSummaryLabel(summary!)).toBe(label);
});

it("skips unfinished and canceled tools without reading their streaming detail", () => {
  const streaming = (status: "running" | "canceled"): ToolItem => ({
    ...call("Bash", { type: "shell", command: "pnpm test" }, status),
    get detail(): ToolItem["detail"] {
      throw new Error("unexpected detail read");
    },
  });
  const skipped = [streaming("running"), streaming("canceled")];
  expect(summarizeFinishedSteps(skipped)).toBeNull();
  const read = call("Read", { type: "read", filePath: "/w/a.ts" });
  expect(summarizeFinishedSteps([read, ...skipped])).toEqual(summarizeFinishedSteps([read]));
});

it("counts calls beyond the two highlights even when several touch the same file", () => {
  const edit = call("Edit", { type: "edit", filePath: "/w/a.ts" });
  const read = call("Read", { type: "read", filePath: "/w/b.ts" });
  const test = call("Bash", { type: "shell", command: "pnpm test" });
  const command = call("Bash", { type: "shell", command: "git status" });
  expect(summarizeFinishedSteps([read, edit, command, test, edit, read, test])).toEqual({
    primary: { kind: "edited", count: 1, fileName: "a.ts" },
    secondary: { kind: "ran_tests" },
    omittedCount: 3,
  });
});

it("counts unclassified and failed non-command calls only alongside a highlight", () => {
  const unknown = { type: "unknown", input: {}, output: null } as const;
  const other = [
    call("mcp__browser__evaluate_script", unknown),
    call("manage_task", unknown),
    call("Edit", { type: "edit", filePath: "/w/a.ts" }, "failed"),
  ];
  expect(summarizeFinishedSteps(other)).toBeNull();
  expect(
    summarizeFinishedSteps([...other, call("Bash", { type: "shell", command: "ls" })]),
  ).toEqual({
    primary: { kind: "ran_commands", count: 1 },
    omittedCount: 3,
  });
});

it("emits structured facts and formats header suffix and tooltip independently without punctuation slicing", () => {
  const summary = summarizeFinishedSteps([
    call("Edit", {
      type: "edit",
      filePath: "/w/src/app.ts",
      unifiedDiff: "@@ -1 +1,2 @@\n-old\n+new\n+more\n",
    }),
    call("Bash", { type: "shell", command: "git status" }),
    call("Bash", { type: "shell", command: "git diff" }),
  ]);
  expect(summary).toEqual({
    primary: { kind: "edited", count: 1, fileName: "app.ts" },
    secondary: { kind: "ran_commands", count: 2 },
    diff: { added: 2, removed: 1 },
  });
  expect(formatStepsSummaryLabel(summary!)).toBe("Edited app.ts");
  expect(formatStepsSecondaryHeader(summary!.secondary!)).toBe(", ran 2 commands");
  expect(formatStepsSecondaryTooltip(summary!.secondary!)).toBe("Ran 2 commands");

  const pseudo = createTranslator({ locale: "en-XA", catalog: pseudoCatalog });
  expect(formatStepsSummaryLabel(summary!, pseudo)).toBe(
    pseudo.t("format.steps.lead.editedFile", { fileName: "app.ts" }),
  );
  expect(formatStepsSecondaryHeader(summary!.secondary!, pseudo)).toBe(
    pseudo.t("format.steps.secondaryHeader", {
      secondary: pseudo.t("format.steps.cont.ranCommands", { count: 2 }),
    }),
  );
  expect(formatStepsSummaryLabel({ primary: { kind: "ran_commands", count: 1_000_000 } })).toBe(
    "Ran 1,000,000 commands",
  );
});

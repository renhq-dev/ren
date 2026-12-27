import { describe, expect, it } from "vitest";
import fixtures from "./prompts.fixtures.json";
import {
  buildAnswerResponse,
  canSubmitAnswers,
  composerPlaceholder,
  describePrompt,
  formatPromptOperationTitle,
  promptActions,
  promptStatusLabel,
  readPlanText,
  readPromptOperation,
  readQuestions,
  type PromptRequest,
} from "./prompts";
import { must } from "../../test/assert";

const bash: PromptRequest = {
  id: "p1",
  provider: "claude",
  name: "Bash",
  kind: "tool",
  input: { command: "touch probe.txt", description: "Create empty probe.txt" },
  detail: { type: "shell", command: "touch probe.txt" },
  suggestions: [
    {
      type: "addRules",
      rules: [{ toolName: "Bash", ruleContent: "touch probe.txt" }],
      behavior: "allow",
      destination: "localSettings",
    },
    { type: "setMode", mode: "acceptEdits", destination: "session" },
  ],
};
const plan: PromptRequest = {
  id: "p2",
  provider: "claude",
  name: "ExitPlanMode",
  kind: "plan",
  input: { plan: "# Plan" },
  metadata: { planText: "# Plan" },
  actions: [
    {
      id: "implement",
      label: "Implement",
      behavior: "allow",
      variant: "primary",
      intent: "implement",
    },
    { id: "reject", label: "Reject", behavior: "deny", variant: "danger", intent: "dismiss" },
  ],
};
const q = (questions: unknown[], provider = "claude"): PromptRequest => ({
  id: "p3",
  provider,
  name: "AskUserQuestion",
  kind: "question",
  input: { questions },
});
const fixture = (name: keyof typeof fixtures) => fixtures[name] as unknown as PromptRequest;
const omit = (src: unknown, keys: readonly string[]) =>
  Object.fromEntries(Object.entries(src ?? {}).filter(([k]) => !keys.includes(k)));
const leaves = (val: unknown, key = ""): [string, string | number | boolean | null][] =>
  val === undefined
    ? []
    : typeof val !== "object" || val === null
      ? [[key, val as string | number | boolean | null]]
      : Object.entries(val).flatMap(([k, v]) => leaves(v, Array.isArray(val) ? key : k));

describe("prompts contract", () => {
  it("only offers queueing when no prompt or input lock takes precedence", () => {
    const queued = composerPlaceholder(undefined, false, null, true);
    expect(queued).not.toBe(composerPlaceholder(undefined));
    expect(composerPlaceholder(plan, false, null, true)).toBe(composerPlaceholder(plan));
    expect(composerPlaceholder(undefined, true, null, true)).toBe(
      composerPlaceholder(undefined, true),
    );
    expect(composerPlaceholder(plan, true, "offline", true)).toBe("offline");
  });

  it.each(Object.entries(fixtures as unknown as Record<string, PromptRequest>))(
    "hides nothing from %s",
    (_name, req) => {
      const tc = (req.metadata?.rawRequest as { toolCall: Record<string, unknown> } | undefined)
        ?.toolCall;
      const filler = req.provider === "opencode" ? ["tool"] : req.mcp ? [] : ["timeout"];
      const parsed =
        req.detail?.type === "unknown"
          ? req.detail.input
          : omit(req.detail, ["type", "icon", "toolName"]);
      const content = ((tc?.content ?? []) as { type: string; content?: { text: string } }[]).map(
        (item) => (item.type === "diff" ? omit(item, ["type"]) : item.content?.text),
      );
      const shown = Object.values(describePrompt(req)).join("\n");
      const missing = [
        req.mcp,
        omit(req.input, filler),
        omit(parsed, filler),
        tc?.rawInput,
        tc?.locations,
        content,
      ]
        .flatMap((src) => leaves(src))
        .filter(
          ([k, v]) =>
            !(v === null && (req.provider === "codex" || k === "oldText")) &&
            (typeof v === "string"
              ? !v.split("\n").every((line) => shown.includes(line))
              : !new RegExp(`\\b${k}"?: ${v}`).test(shown)),
        );
      expect(missing).toEqual([]);
    },
  );

  it("formats edits, MCP titles, foreign cwd, duplicate values, and flags", () => {
    expect(describePrompt(fixture("acp two files, other order")).body).toContain("/b\n- b1\n+ b2");
    expect(describePrompt(fixture("opencode mcp with a command")).title).toBe("example: run");
    expect(describePrompt(fixture("codex bash"), "/repo").body).toBe("git push\n\ncwd: /elsewhere");
    expect(describePrompt(fixture("codex bash"), "/elsewhere").body).toBe("git push");
    const shellOp = readPromptOperation(fixture("codex bash"));
    expect(shellOp).toMatchObject({ kind: "shell", target: "git push" });
    expect("title" in shellOp!).toBe(false);
    expect(formatPromptOperationTitle(shellOp!)).toBe("Run command");
    const readWithCwd: PromptRequest = {
      id: "p-read-cwd",
      provider: "claude",
      name: "Read",
      title: "Run command",
      kind: "tool",
      input: { file_path: "/repo/a.ts", cwd: "/repo" },
      detail: { type: "read", filePath: "/repo/a.ts" },
    };
    expect(readPromptOperation(readWithCwd)).toMatchObject({ kind: "read", target: "/repo/a.ts" });
    expect(describePrompt(readWithCwd, "/repo").body).toContain("cwd: /repo");
    expect(describePrompt(fixture("acp move")).body).toContain("src: /a\ndst: /a");
    expect(
      describePrompt({
        ...bash,
        input: { command: "touch probe.txt", timeout: 5000, dangerouslyDisableSandbox: true },
      }).body,
    ).toBe("touch probe.txt\n\ndangerouslyDisableSandbox: true");
  });

  it("builds actions, questions, answers, and empty-answer contracts", () => {
    expect(promptActions(bash).map((a) => a.id)).toEqual(["always", "deny", "allow"]);
    expect(promptActions(plan).map((a) => a.id)).toEqual(["reject", "implement"]);
    const qs = readQuestions(
      q([
        { header: "Color", question: "Which color?", options: [{ label: "Red" }] },
        {
          header: "Sizes",
          question: "Which sizes?",
          options: [{ label: "S" }, { label: "M" }],
          multiSelect: true,
          allowOther: true,
        },
      ]),
    );
    expect(
      canSubmitAnswers(qs, [
        { selected: ["Red"], other: "" },
        { selected: [], other: " " },
      ]),
    ).toBe(false);
    expect(
      buildAnswerResponse(q([]), qs, [
        { selected: ["Red"], other: "" },
        { selected: ["S"], other: " XL " },
      ]),
    ).toEqual({
      behavior: "allow",
      updatedInput: { answers: { "Which color?": "Red", "Which sizes?": "S, XL" } },
    });
    expect(
      buildAnswerResponse(
        q([], "codex"),
        readQuestions(
          q([
            { header: "Scope", question: "Tests?" },
            { header: "Scope", question: "Docs?" },
          ]),
        ),
        [
          { selected: ["Yes"], other: "" },
          { selected: ["No"], other: "" },
        ],
      ),
    ).toEqual({
      behavior: "allow",
      updatedInput: { answers: { Scope: "Tests?: Yes\nDocs?: No" } },
    });
    expect(
      buildAnswerResponse(
        q([], "codex"),
        readQuestions(q([{ header: "R", question: "N?", allowEmpty: true }])),
        [{ selected: [], other: "" }],
      ),
    ).toEqual({ behavior: "allow", updatedInput: { answers: { R: "" } } });
    expect(
      buildAnswerResponse(q([], "codex"), [must(qs[0])], [{ selected: [], other: "" }]),
    ).toEqual({
      behavior: "allow",
      updatedInput: { answers: {} },
    });
    expect(readPlanText(plan)).toBe("# Plan");
    expect(readPlanText(bash)).toBeNull();
    expect(promptStatusLabel([])).toBeNull();
    expect(promptStatusLabel([bash])).toMatch(/approval/i);
    expect(composerPlaceholder(plan)).not.toBe(composerPlaceholder(undefined));
  });
});

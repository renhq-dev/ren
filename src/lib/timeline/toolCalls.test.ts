import { describe, expect, it } from "vitest";
import { setLocale } from "../i18n/runtime";
import { describeDaemonTool } from "./daemonTools";
import { buildThreadNameMap, sameThreadNames } from "../daemon/threads";
import type { TimelineItem } from "./timeline";
import {
  describeStep,
  describeStepSections,
  reconcileToolSections,
  sameStepSlot,
  STEP_TIMER_MIN_MS,
  stepCompletedDurationMs,
  stepStartMs,
  stripImagePlaceholders,
  sameToolStep,
  stepIconKind,
  stepSlot,
  toolSectionKeys,
} from "./toolCalls";
import { must } from "../../test/assert";

const CWD = "/Users/sam/work/app";
const call = (detail: Record<string, unknown>, rest: Partial<TimelineItem> = {}): TimelineItem => ({
  key: "k",
  type: "tool_call",
  status: "completed",
  detail,
  ...rest,
});
const row = (item: TimelineItem, threadNames?: ReadonlyMap<string, string>) => {
  const { verb, target, result } = describeStep(item, threadNames);
  const outcome =
    result && (result.kind === "diff" ? `+${result.added} -${result.removed}` : result.text);
  return [verb, target, outcome];
};

describe("describeStep & stepSlot", () => {
  it("formats file targets basename-first, hides missing write/edit counts, and reports running/exit codes across harnesses", () => {
    const filePath = `${CWD}/src/a.ts`;
    expect(row(call({ type: "read", filePath }))).toEqual(["Read", "a.ts", null]);
    expect(row(call({ type: "read", filePath, offset: 10, limit: 5 }))[2]).toBe("Lines 10–14");
    expect(row(call({ type: "read", filePath, offset: 1000, limit: 20 }))[2]).toBe(
      "Lines 1000–1019",
    );
    expect(row(call({ type: "read", filePath, offset: 1200 }))[2]).toBe("From line 1200");
    expect(row(call({ type: "write", filePath, content: "a\nb\n" }))).toEqual([
      "Wrote",
      "a.ts",
      "2 lines",
    ]);
    expect(row(call({ type: "write", filePath: "a.ts" }))[2]).toBeNull();
    expect(row(call({ type: "write", filePath: "a.ts", content: "" }))[2]).toBe("0 lines");
    expect(row(call({ type: "edit", filePath, oldString: "a", newString: "b\nc" }))).toEqual([
      "Edited",
      "a.ts",
      "+2 -1",
    ]);
    expect(
      row(call({ type: "write", filePath: "a.ts", content: "a" }, { status: "running" })),
    ).toEqual(["Writing", "a.ts", null]);

    const shell = { type: "shell", command: "pnpm test\necho done" };
    expect(row(call({ ...shell, exitCode: 2 }, { status: "failed" }))).toEqual([
      "Ran",
      "pnpm test",
      "Exit 2",
    ]);
    expect(
      row(
        call(shell, {
          status: "failed",
          error: { type: "tool_result", content: "Exit code 1\nboom" },
        }),
      )[2],
    ).toBe("Exit 1");
    expect(
      row(call(shell, { status: "failed", error: { message: "Command exited with code 4" } }))[2],
    ).toBe("Exit 4");
    expect(row(call(shell, { status: "failed", error: { output: "", exit_code: 127 } }))[2]).toBe(
      "Exit 127",
    );
    expect(row(call(shell, { status: "failed", error: { message: "spawn failed" } }))[2]).toBe(
      "Failed",
    );
    expect(row(call(shell, { status: "canceled" }))[2]).toBe("Canceled");
    expect(describeStep(call({ ...shell, exitCode: 1 })).result).toMatchObject({
      text: "Exit 1",
      failed: false,
    });
  });

  it("keeps raw line numbers ungrouped across format locales", async () => {
    const filePath = `${CWD}/src/a.ts`;
    try {
      await setLocale("en", "de-DE");
      expect(row(call({ type: "read", filePath, offset: 1000, limit: 20 }))[2]).toBe(
        "Lines 1000–1019",
      );
      expect(row(call({ type: "read", filePath, offset: 1200 }))[2]).toBe("From line 1200");
    } finally {
      await setLocale("en");
    }
  });

  it("handles ren MCP thread-name resolution, ambiguous prefixes, and unknown UUID omission", () => {
    const captainId = "f84e0ba7-38ff-460e-b5e6-c3814fab8bd3";
    const unknownId = "99999999-aaaa-bbbb-cccc-dddddddddddd";
    const names = buildThreadNameMap([{ id: captainId, title: "captain" }]);
    const daemon = (
      tool: string,
      input: Record<string, unknown>,
      status = "completed",
      structured = false,
    ) =>
      call(
        { type: "unknown", input, output: null },
        structured
          ? { name: tool, mcp: { server: "ren", tool }, status }
          : { name: `mcp__ren__${tool}`, status },
      );

    expect(
      row(daemon("send_agent_prompt", { agentId: captainId, prompt: "Status?" }), names),
    ).toEqual(["Messaged", "captain", null]);
    expect(
      row(daemon("send_agent_prompt", { agentId: captainId }, "running", true), names),
    ).toEqual(["Messaging", "captain", null]);
    expect(row(daemon("send_agent_prompt", { agentId: unknownId }), names)).toEqual([
      "Messaged",
      "",
      null,
    ]);
    expect(row(daemon("get_agent_status", { agentId: "F84E0BA7" }), names)).toEqual([
      "Checked",
      "captain",
      null,
    ]);

    const ambiguous = buildThreadNameMap([
      { id: "1111aaaa-0000-0000-0000-000000000001", title: "first" },
      { id: "1111bbbb-0000-0000-0000-000000000002", title: "second" },
    ]);
    expect(row(daemon("get_agent_status", { agentId: "1111" }), ambiguous)).toEqual([
      "Checked",
      "",
      null,
    ]);
    expect(row(daemon("get_agent_status", { agentId: "1111aaaa" }), ambiguous)).toEqual([
      "Checked",
      "first",
      null,
    ]);
    expect(
      describeDaemonTool(call({ type: "unknown", input: {} }, { name: "mcp__browser__click" })),
    ).toBeNull();
    expect(
      row(call({ type: "unknown", input: { uid: "1" } }, { name: "mcp__linear__get_issue" })),
    ).toEqual(["Get issue", "1", null]);
    expect(
      row(call({ type: "unknown", input: { title: "Plan" } }, { name: "mcp__ren__render_visual" })),
    ).toEqual(["Rendered visual", "Plan", null]);
    expect(sameThreadNames(names, buildThreadNameMap([{ id: captainId, title: "captain" }]))).toBe(
      true,
    );
    expect(sameThreadNames(names, buildThreadNameMap([{ id: captainId, title: "other" }]))).toBe(
      false,
    );
  });

  it("classifies stepSlot, stepIconKind, and compares steps/slots stably", () => {
    expect(stepSlot(call({ type: "shell", command: "ls" }, { status: "running" }))).toEqual({
      status: "running",
      icon: "terminal",
    });
    expect(
      stepSlot(call({ type: "fetch", url: "https://example.com" }, { status: "canceled" })),
    ).toEqual({ status: "canceled", icon: "web" });
    expect(stepIconKind(call({ type: "search", toolName: "web_search", query: "x" }))).toBe("web");
    expect(
      stepIconKind(call({ type: "unknown", input: {} }, { name: "mcp__ren__send_agent_prompt" })),
    ).toBe("message");
    expect(
      stepIconKind(call({ type: "unknown", input: {} }, { name: "mcp__ren__future_tool" })),
    ).toBe("mcp");
    expect(
      sameStepSlot(
        { status: "running", icon: "terminal" },
        { status: "completed", icon: "terminal" },
      ),
    ).toBe(false);

    const running = (output: string) =>
      describeStep(call({ type: "shell", command: "pnpm test", output }, { status: "running" }));
    expect(sameToolStep(running("RUN v3"), running("RUN v3\nok"))).toBe(true);
    expect(
      sameToolStep(
        running("ok"),
        describeStep(call({ type: "shell", command: "pnpm test", output: "ok" })),
      ),
    ).toBe(false);
  });

  it("computes per-step start and slow completed durations only for commands and subagents >= 5s", () => {
    const t0 = "2026-12-24T10:00:00.000Z";
    const t3 = "2026-12-24T10:00:03.000Z";
    const t14 = "2026-12-24T10:00:14.000Z";
    const runningCmd = call(
      { type: "shell", command: "cd /w && pnpm test" },
      { status: "running", startTimestamp: t0, timestamp: t14 },
    );
    expect(stepStartMs(runningCmd)).toBe(Date.parse(t0));
    expect(stepCompletedDurationMs(runningCmd, "command")).toBeNull();
    expect(
      stepCompletedDurationMs(
        call({ type: "shell", command: "pnpm test" }, { startTimestamp: t0, timestamp: t14 }),
        "command",
      ),
    ).toBe(14_000);
    expect(
      stepCompletedDurationMs(
        call(
          { type: "shell", command: "pnpm test" },
          { status: "failed", startTimestamp: t0, timestamp: t14 },
        ),
        "command",
      ),
    ).toBe(14_000);
    expect(
      stepCompletedDurationMs(
        call({ type: "sub_agent", description: "Audit" }, { startTimestamp: t0, timestamp: t14 }),
        "subagent",
      ),
    ).toBe(14_000);
    expect(
      stepCompletedDurationMs(
        call({ type: "shell", command: "ls" }, { startTimestamp: t0, timestamp: t3 }),
        "command",
      ),
    ).toBeNull();
    expect(
      stepCompletedDurationMs(
        call({ type: "read", filePath: "/w/a.ts" }, { startTimestamp: t0, timestamp: t14 }),
        "read",
      ),
    ).toBeNull();
    expect(
      stepCompletedDurationMs(
        call({ type: "shell", command: "pnpm test" }, { timestamp: t14 }),
        "command",
      ),
    ).toBeNull();
    expect(STEP_TIMER_MIN_MS).toBe(5_000);
  });

  it("preserves full unstripped shell command in detailCard heading while stripping clutter in step row", () => {
    const raw = 'cd "/Users/sam/My Project" && timeout -k 5s 1500 pnpm run test:daemon --all';
    const item = call({ type: "shell", command: raw });
    expect(describeStep(item).target).toBe("pnpm run test:daemon --all");
    expect(describeStepSections(item)).toEqual([{ kind: "heading", text: raw }]);
  });
});

describe("describeStepSections & reconcileToolSections", () => {
  it("deduplicates shell/edit/JSON errors, unwraps JSON output, handles CR redraws, and cleans 400KB lines quickly", () => {
    const shell = { type: "shell", command: "make" };
    expect(
      describeStepSections(
        call(shell, {
          status: "failed",
          error: { type: "tool_result", content: "Exit code 2\nno rule" },
        }),
      ),
    ).toEqual([
      { kind: "heading", text: "make" },
      { kind: "text", text: "no rule" },
    ]);
    expect(describeStepSections(call({ ...shell, cwd: CWD }), CWD)).toEqual([
      { kind: "heading", text: "make" },
    ]);
    expect(describeStepSections(call({ ...shell, cwd: "/srv" }), CWD)).toEqual([
      { kind: "heading", text: "make" },
      { kind: "fields", fields: [["cwd", "/srv"]] },
    ]);

    expect(
      describeStepSections(
        call(
          { type: "edit", filePath: "a.ts", unifiedDiff: "no edits" },
          { status: "failed", error: "no edits" },
        ),
      ),
    ).toEqual([
      { kind: "heading", text: "a.ts" },
      { kind: "error", text: "no edits" },
    ]);
    expect(
      describeStepSections(
        call({
          type: "unknown",
          input: { id: 7 },
          output: { content: [{ type: "text", text: '{"ok":true}' }] },
        }),
      ),
    ).toEqual([
      { kind: "fields", fields: [["id", "7"]] },
      { kind: "fields", fields: [["ok", "true"]] },
    ]);
    expect(
      describeStepSections(
        call(
          { type: "unknown", input: null, output: { output: '{"code":404}' } },
          { status: "failed", error: { content: '{"code":404}' } },
        ),
      ),
    ).toEqual([{ kind: "error", text: '{"code":404}' }]);
    expect(
      describeStepSections(
        call({ type: "shell", command: "dl", output: "10%\r50%\r100%\r\ndone\r\n" }),
      )[1],
    ).toEqual({ kind: "text", text: "100%\ndone" });
    expect(describeStepSections(call({ type: "unknown", input: null, output: null }))).toEqual([]);

    const start = performance.now();
    describeStepSections(
      call({ type: "shell", command: "cat", output: `${"x".repeat(400_000)}\r\ndone` }),
    );
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("preserves unchanged section, diff line, and field references across updates", () => {
    const shell = { type: "shell", command: "make" };
    const running = describeStepSections(call(shell, { status: "running" }));
    expect(
      reconcileToolSections(running, describeStepSections(call(shell, { status: "running" }))),
    ).toBe(running);
    const done = reconcileToolSections(
      running,
      describeStepSections(call({ ...shell, output: "ok" })),
    );
    expect([done[0] === running[0], done[1]]).toEqual([true, { kind: "text", text: "ok" }]);
    expect(
      toolSectionKeys([
        { kind: "heading", text: "ls" },
        { kind: "text", text: "a" },
        { kind: "fields", fields: [] },
        { kind: "text", text: "b" },
      ]),
    ).toEqual(["heading:0", "text:0", "fields:0", "text:1"]);

    const prevDiff = reconcileToolSections(
      [],
      [
        {
          kind: "diff",
          lines: [
            { kind: "context", text: "a" },
            { kind: "remove", text: "b" },
          ],
        },
      ],
    );
    const nextDiff = reconcileToolSections(prevDiff, [
      {
        kind: "diff",
        lines: [
          { kind: "context", text: "a" },
          { kind: "add", text: "c" },
          { kind: "remove", text: "b" },
        ],
      },
    ]);
    const prevFirst = must(prevDiff[0]);
    const nextFirst = must(nextDiff[0]);
    if (prevFirst.kind !== "diff" || nextFirst.kind !== "diff") throw new Error("expected diff");
    expect([
      nextFirst.lines[0] === prevFirst.lines[0],
      nextFirst.lines[2] === prevFirst.lines[1],
    ]).toEqual([true, true]);
  });

  it("strips one image placeholder per shown image and keeps surrounding text", () => {
    const heading = { kind: "heading", text: "/tmp/a.png" } as const;
    expect(stripImagePlaceholders([heading, { kind: "text", text: "[image][image]" }], 2)).toEqual([
      heading,
    ]);
    expect(
      stripImagePlaceholders(
        [{ kind: "text", text: "Took a screenshot.[image][Image: source: /tmp/s.png]" }],
        1,
      ),
    ).toEqual([{ kind: "text", text: "Took a screenshot.[Image: source: /tmp/s.png]" }]);
    expect(stripImagePlaceholders([{ kind: "text", text: "[image] then [image]" }], 1)).toEqual([
      { kind: "text", text: " then [image]" },
    ]);
    const untouched = { kind: "text", text: "[image]" } as const;
    expect(stripImagePlaceholders([untouched], 0)[0]).toBe(untouched);
  });
});

describe("PR watch steps", () => {
  const done = {
    watchId: "pw_a",
    prs: ["https://github.com/acme/app/pull/12", "https://github.com/acme/app/pull/13"],
    wakeOn: ["check_failed"],
  };
  const watchCall = (
    output: Record<string, unknown> | null,
    name = "mcp__ren__watch_pull_request",
  ) =>
    call(
      {
        type: "unknown",
        input: {
          prs: ["acme/app#12", "acme/app#13"],
          wakeOn: ["check_failed", "merged_or_closed"],
        },
        ...(output ? { output: { output } } : {}),
      },
      { name },
    );

  it("tracks active vs ended watch state, formats descriptions, and handles ren_ alias", () => {
    const view = (status: "active" | "ended") => ({
      status,
      endReason: status === "ended" ? "merged" : null,
      endDetail: null,
      prs: ["https://github.com/acme/app/pull/12"],
      wakeOn: ["check_failed", "checks_finished", "merged_or_closed"],
      workflow: null,
      ignore: ["dependabot"],
      afterMerge: null,
    });
    expect(describeStep(watchCall(done), undefined, () => view("active"))).toMatchObject({
      verb: "Watching",
      target: "#12",
    });
    expect(describeStep(watchCall(done), undefined, () => view("ended"))).toMatchObject({
      verb: "Watched",
      target: "#12",
    });
    expect(stepIconKind(watchCall(done))).toBe("watch");
    expect(describeStepSections(watchCall(done), CWD, () => view("ended"))).toContainEqual({
      kind: "text",
      text: "Watch ended, merged",
    });
    expect(describeStep(watchCall(done, "ren_watch_pull_request"))).toMatchObject({
      verb: "Watching",
    });
  });
});

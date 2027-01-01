import { describe, expect, it } from "vitest";
import { parseWakeMessageId, wakeMessageId } from "@ren/protocol/ren/pr-watch";
import { catalog as pseudoCatalog } from "virtual:ren-i18n/en-XA";
import { createTranslator } from "../i18n/messages.ts";
import { isPrWakeMessage, readPrWatchCall, watchEndedLabel, watchSummary } from "./prWatchCore";

describe("wake message IDs", () => {
  it("rejects other IDs and malformed sequence numbers", () => {
    expect(parseWakeMessageId(wakeMessageId("pw:odd", 3))).toEqual({ watchId: "pw:odd", seq: 3 });
    expect(parseWakeMessageId("msg_123")).toBeNull();
    expect(parseWakeMessageId(undefined)).toBeNull();
    expect(parseWakeMessageId("pr-watch:pw_abc")).toBeNull();
    expect(parseWakeMessageId("pr-watch:pw_abc:0")).toBeNull();
    expect(parseWakeMessageId("pr-watch::2")).toBeNull();
  });

  it("marks only user messages as wakes", () => {
    expect(isPrWakeMessage({ type: "user_message", messageId: "pr-watch:pw_a:1" })).toBe(true);
    expect(isPrWakeMessage({ type: "assistant_message", messageId: "pr-watch:pw_a:1" })).toBe(
      false,
    );
    expect(isPrWakeMessage({ type: "user_message", messageId: "m1" })).toBe(false);
  });
});

describe("PR tool calls", () => {
  const watchCall = {
    type: "tool_call",
    name: "mcp__ren__watch_pull_request",
    mcp: { server: "ren", tool: "watch_pull_request" },
    detail: {
      type: "unknown",
      input: { prs: ["12"] },
      output: {
        output: {
          watchId: "pw_a",
          prs: ["https://github.com/acme/app/pull/12"],
          wakeOn: ["check_failed"],
          workflow: null,
          ignore: ["bot"],
        },
      },
    },
  };

  it("reads the watch from structured output", () => {
    expect(readPrWatchCall(watchCall)).toMatchObject({
      watchId: "pw_a",
      prs: ["https://github.com/acme/app/pull/12"],
      wakeOn: ["check_failed"],
      ignore: ["bot"],
      afterMerge: null,
    });
  });

  it("reads an MCP result whose structured content sits beside its content", () => {
    const codex = {
      ...watchCall,
      detail: {
        type: "unknown",
        input: {},
        output: {
          content: [],
          structuredContent: { watchId: "pw_b", prs: ["https://github.com/acme/app/pull/9"] },
        },
      },
    };
    expect(readPrWatchCall(codex)).toMatchObject({
      watchId: "pw_b",
      prs: ["https://github.com/acme/app/pull/9"],
    });
  });

  it("falls back to the input while the call runs", () => {
    const running = {
      ...watchCall,
      detail: { type: "unknown", input: { prs: ["acme/app#12"], wakeOn: ["merged_or_closed"] } },
    };
    expect(readPrWatchCall(running)).toMatchObject({
      watchId: null,
      prs: ["acme/app#12"],
      wakeOn: ["merged_or_closed"],
    });
  });
});

describe("watch summary", () => {
  const rules = (extra: Partial<Parameters<typeof watchSummary>[0]>) => ({
    wakeOn: [],
    workflow: null,
    ignore: [],
    afterMerge: null,
    ...extra,
  });

  it("says in plain words what wakes the thread and how the watch ends", () => {
    expect(
      watchSummary(rules({ wakeOn: ["check_failed", "review_or_comment", "conflicts"] })),
    ).toEqual([
      "Wakes on failures, reviews, comments and conflicts",
      "Stops on merge, wakes on close",
    ]);
    expect(
      watchSummary(
        rules({ wakeOn: ["check_failed", "merged_or_closed"], ignore: ["bot-review", "codecov"] }),
      ),
    ).toEqual([
      "Wakes on failures",
      "Wakes and stops on merge or close",
      "Ignores bot-review and codecov",
    ]);
    expect(watchSummary(rules({ wakeOn: ["workflow_finished"], workflow: "deploy" }))).toEqual([
      "Waits for deploy after merge",
    ]);
  });

  it("summarizes ignored targets without listing every name", () => {
    const ignore = Array.from({ length: 128 }, (_, i) => `check-${i}`);
    const line = watchSummary(rules({ ignore })).at(-1);
    expect(line).toContain(ignore[0]);
    expect(line).toContain("127");
    expect(line).not.toContain(ignore[1]);
  });

  it("names what it waits for after merge, or says no post-merge checks were found", () => {
    expect(watchSummary(rules({ wakeOn: ["after_merge"], afterMerge: ["deploy"] }))).toEqual([
      "Waits for deploy after merge",
    ]);
    expect(
      watchSummary(rules({ wakeOn: ["after_merge"], afterMerge: ["deploy", "docs", "pages"] })),
    ).toEqual(["Waits for deploy and 2 more after merge"]);
    expect(watchSummary(rules({ wakeOn: ["after_merge"], afterMerge: [] }))).toEqual([
      "Stops on merge, wakes on close",
      "No post-merge checks found",
    ]);
    expect(
      watchSummary(rules({ wakeOn: ["merged_or_closed", "after_merge"], afterMerge: [] })),
    ).toEqual(["Wakes and stops on merge or close", "No post-merge checks found"]);
    expect(watchSummary(rules({ wakeOn: ["after_merge"] }))).toEqual([
      "Waits for post-merge checks",
    ]);
  });

  it("names why a watch ended", () => {
    expect(watchEndedLabel("merged")).toBe("Watch ended, merged");
    expect(watchEndedLabel("replaced")).toBe("Watch ended, replaced by a newer watch");
    expect(watchEndedLabel("error", "gh is signed out")).toBe(
      "Watch ended, error: gh is signed out",
    );

    const pseudo = createTranslator({ locale: "en-XA", catalog: pseudoCatalog });
    const pseudoSummary = watchSummary(
      rules({ wakeOn: ["check_failed"], ignore: ["bot"] }),
      pseudo,
    );
    expect(pseudoSummary[0]).not.toBe("Wakes on failures");
    expect(watchEndedLabel("merged", null, pseudo)).not.toBe("Watch ended, merged");
  });
});

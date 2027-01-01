import { describe, expect, test } from "vitest";

import {
  resolveCreateAgentTitles,
  resolveFirstAgentPromptTitle,
} from "./agent/create-agent-title.js";

describe("resolveCreateAgentTitles", () => {
  test("derives a provisional title from prompt when explicit title is absent", () => {
    const resolved = resolveCreateAgentTitles({
      configTitle: undefined,
      initialPrompt: "Implement auth retries with backoff\n\ninclude tests",
    });

    expect(resolved.explicitTitle).toBeNull();
    expect(resolved.provisionalTitle).toBe("Implement auth retries with backoff");
  });

  test("preserves explicit title and does not treat it as provisional", () => {
    const resolved = resolveCreateAgentTitles({
      configTitle: "  Keep This Title  ",
      initialPrompt: "Ignored prompt title",
    });

    expect(resolved.explicitTitle).toBe("Keep This Title");
    expect(resolved.provisionalTitle).toBe("Keep This Title");
  });

  test("returns null values when prompt and title are empty", () => {
    const resolved = resolveCreateAgentTitles({
      configTitle: "   ",
      initialPrompt: "   ",
    });

    expect(resolved.explicitTitle).toBeNull();
    expect(resolved.provisionalTitle).toBeNull();
  });

  test("skips leading blank lines, collapses whitespace, and slices at 60 chars without ellipsis", () => {
    const leadingBlank = resolveCreateAgentTitles({
      initialPrompt: "\n\n   First\t\tline  here\nsecond line",
    });
    expect(leadingBlank.provisionalTitle).toBe("First line here");

    const over60 = resolveCreateAgentTitles({
      initialPrompt: `${"a".repeat(59)} bcdef`,
    });
    expect(over60.provisionalTitle).toBe("a".repeat(59));

    const exact60 = resolveCreateAgentTitles({
      initialPrompt: "x".repeat(80),
    });
    expect(exact60.provisionalTitle).toBe("x".repeat(60));

    const mention = resolveCreateAgentTitles({
      initialPrompt:
        "Ask [@Old](thread://abcdef01-2345-4000-8000-000000000009) to check every change to the composer since the previous release",
    });
    expect(mention.provisionalTitle).toBe(
      "Ask @Old to check every change to the composer since the pre",
    );
  });

  test("uses local and remote mention labels in both agent and workspace titles", () => {
    const prompt = "Ask [@One](thread://local-id) and [@Team  Two](thread://dev.box:thread_2/)";
    const title = "Ask @One and @Team Two";
    expect(resolveCreateAgentTitles({ initialPrompt: prompt }).provisionalTitle).toBe(title);
    expect(resolveFirstAgentPromptTitle({ prompt })).toBe(title);
  });

  test.each([
    "[@](thread://id)",
    "[@ ](thread://id)",
    "[@A](thread://bad..host:id)",
    "[A](thread://id)",
  ])("leaves %s untouched", (initialPrompt) => {
    expect(resolveCreateAgentTitles({ initialPrompt }).provisionalTitle).toBe(initialPrompt);
  });
});

import { describe, expect, it } from "vitest";
import { remoteInput } from "./host-operation-inputs.js";
import {
  AGENT_LABEL_KEY_PATTERN,
  AgentLabelsInputSchema,
  formatInvalidLabelKeyMessage,
  isValidAgentLabelKey,
} from "./label-keys.js";

describe("label-keys", () => {
  it("accepts valid label keys", () => {
    const valid = [
      "a",
      "role",
      "hh.role",
      "hh_role",
      "hh-role",
      "ren.parent-agent-id",
      "A9._-z",
      "k".repeat(128),
    ];
    for (const key of valid) {
      expect(isValidAgentLabelKey(key)).toBe(true);
    }
    const record = Object.fromEntries(valid.map((key) => [key, "value"]));
    expect(AgentLabelsInputSchema.parse(record)).toEqual(record);
    expect(remoteInput.listAgents({ labels: { hh_role: "captain" } }).labels).toEqual({
      hh_role: "captain",
    });
  });

  it("rejects quoted, whitespace, empty, leading-punctuation, and oversized label keys with actionable errors", () => {
    const invalid = [
      '"hh.role"',
      "'hh.role'",
      " hh.role",
      "hh.role ",
      "hh role",
      "",
      ".leading",
      "-leading",
      "_leading",
      "key:value",
      "k".repeat(129),
    ];
    for (const key of invalid) {
      expect(isValidAgentLabelKey(key)).toBe(false);
      const parsed = AgentLabelsInputSchema.safeParse({ [key]: "captain" });
      expect(parsed.success).toBe(false);
      const message = parsed.success ? "" : (parsed.error.issues[0]?.message ?? "");
      expect(message).toBe(formatInvalidLabelKeyMessage(key));
      expect(message).toContain(AGENT_LABEL_KEY_PATTERN.source);
      expect(message).toMatch(/quotes or whitespace/i);
      expect(message).toMatch(/underscores or hyphens/i);
      expect(() => remoteInput.listAgents({ labels: { [key]: "captain" } })).toThrow(
        /quotes or whitespace/i,
      );
    }
  });
});

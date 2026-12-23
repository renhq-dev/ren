import { describe, expect, it } from "vitest";
import { parseVoiceLiveServerMessage } from "./voiceLiveProtocol";

describe("parseVoiceLiveServerMessage", () => {
  it("keeps a known failure code on an error and drops anything else", () => {
    expect(
      parseVoiceLiveServerMessage(
        JSON.stringify({ type: "error", message: "No credit", code: "quota" }),
      ),
    ).toEqual({
      type: "error",
      message: "No credit",
      code: "quota",
    });
    expect(
      parseVoiceLiveServerMessage(
        JSON.stringify({ type: "error", message: "Slow down", code: "rate-limit" }),
      ),
    ).toEqual({ type: "error", message: "Slow down", code: "rate-limit" });
    expect(
      parseVoiceLiveServerMessage(
        JSON.stringify({ type: "error", message: "Odd", code: "billing" }),
      ),
    ).toEqual({
      type: "error",
      message: "Odd",
    });
  });
});

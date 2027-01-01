import { describe, expect, it } from "vitest";
import { parseDictationLiveServerMessage } from "./dictationLiveProtocol";

describe("parseDictationLiveServerMessage", () => {
  it("keeps a known failure code on an error, parses additive reason/params, and drops unknown values", () => {
    expect(
      parseDictationLiveServerMessage(
        JSON.stringify({
          type: "error",
          message: "No credit",
          code: "quota",
          reason: "voice.gemini_quota",
        }),
      ),
    ).toEqual({
      type: "error",
      message: "No credit",
      code: "quota",
      reason: "voice.gemini_quota",
    });
    expect(
      parseDictationLiveServerMessage(
        JSON.stringify({
          type: "error",
          message: "Slow down",
          code: "rate-limit",
          reason: "voice.gemini_rate_limit",
        }),
      ),
    ).toEqual({
      type: "error",
      message: "Slow down",
      code: "rate-limit",
      reason: "voice.gemini_rate_limit",
    });
    expect(
      parseDictationLiveServerMessage(
        JSON.stringify({
          type: "error",
          message: "Model refused",
          reason: "voice.model_cannot_stream",
          params: { model: "gemini-x", fallbackModel: "gemini-transcribe-live-1", ignored: null },
        }),
      ),
    ).toEqual({
      type: "error",
      message: "Model refused",
      reason: "voice.model_cannot_stream",
      params: { model: "gemini-x", fallbackModel: "gemini-transcribe-live-1" },
    });
    expect(
      parseDictationLiveServerMessage(
        JSON.stringify({
          type: "error",
          message: "Odd",
          code: "billing",
          reason: "voice.not_a_real_reason",
          params: { model: "ignored" },
        }),
      ),
    ).toEqual({
      type: "error",
      message: "Odd",
    });
  });
});

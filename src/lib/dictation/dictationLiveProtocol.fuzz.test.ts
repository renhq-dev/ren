import { expect, it } from "vitest";
import { runSeeded } from "../../test/prng";
import {
  normalizeStoredDictationConfig,
  parseDictationConfigView,
  redactDictationConfig,
} from "./dictationConfig";
import {
  joinTranscript,
  parseDictationLiveClientMessage,
  parseDictationLiveServerMessage,
} from "./dictationLiveProtocol";

it("normalizes voice state and bounds partial, final and malformed frames", () =>
  runSeeded("voice", 0xc410, (rng) => {
    const atom = () =>
      rng.pick([
        null,
        0,
        false,
        {},
        ["text"],
        "__proto__",
        "host",
        "gemini",
        "\0",
        "👋",
        " word\n",
        ",",
        "model-1",
      ]);
    for (let i = 0; i < 200; i++) {
      const stored = normalizeStoredDictationConfig({
        engine: atom(),
        gemini: { model: atom(), apiKey: atom() },
      });
      expect(normalizeStoredDictationConfig(stored)).toEqual(stored);
      const view = redactDictationConfig(stored);
      expect(parseDictationConfigView(view)).toEqual(view);
      expect(view.gemini).not.toHaveProperty("apiKey");
      const type = rng.pick(["ready", "finish", "cancel", "partial", "final", "error", "toString"]);
      const text = rng.bool(0.03) ? "z".repeat(100010) : atom();
      const raw = JSON.stringify({ type, text, message: text, reason: atom(), params: atom() });
      const truncated = rng.bool();
      const frame = truncated ? raw.slice(0, rng.int(raw.length)) : raw;
      const message = parseDictationLiveServerMessage(frame);
      expect(parseDictationLiveClientMessage(frame)).toEqual(
        !truncated && (type === "finish" || type === "cancel") ? { type } : null,
      );
      let expected = null;
      if (type === "ready") expected = { type };
      if (type === "error" && typeof text === "string")
        expected = { type, message: text.slice(0, 300) };
      if ((type === "partial" || type === "final") && typeof text === "string")
        expected = { type, text: text.slice(0, 100000) };
      expect(message).toEqual(truncated ? null : expected);
      const transcript = joinTranscript(
        Array.from({ length: 8 }, () => rng.pick([" ", " word\n", "👋", ",", "\t", "はい"])),
      );
      expect(transcript).toBe(transcript.trim().replace(/\s+/g, " "));
    }
  }));

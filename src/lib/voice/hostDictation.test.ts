import { afterEach, describe, expect, it, vi } from "vitest";
import { dictationAvailable, dictationOff, setHostDictationEnabled } from "./hostDictation";

const voice = vi.hoisted(() => ({ engine: "host" as "host" | "gemini", engineKnown: true }));

vi.mock("./dictationAudio", () => ({ canDictate: () => true }));
vi.mock("./voiceConfigStore", () => ({
  getVoiceConfigStore: () => ({
    engineKnown: () => voice.engineKnown,
    config: () => ({ engine: voice.engine }),
  }),
}));

afterEach(() => {
  setHostDictationEnabled(null);
  voice.engine = "host";
  voice.engineKnown = true;
});

describe("dictationAvailable", () => {
  it("hides the mic only for the host engine with the daemon's dictation off", () => {
    setHostDictationEnabled(false);
    expect(dictationOff()).toBe(true);
    expect(dictationAvailable()).toBe(false);
    setHostDictationEnabled(true);
    expect(dictationAvailable()).toBe(true);
  });

  it("keeps the mic for Gemini Live whatever the daemon flag says", () => {
    voice.engine = "gemini";
    setHostDictationEnabled(false);
    expect(dictationAvailable()).toBe(true);
  });

  it("keeps the mic until both the flag and the voice settings are known", () => {
    expect(dictationAvailable()).toBe(true);
    voice.engineKnown = false;
    setHostDictationEnabled(false);
    expect(dictationAvailable()).toBe(true);
  });
});

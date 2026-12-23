import { createSignal } from "solid-js";
import { canDictate } from "./dictationAudio";
import { voiceChoice } from "./voiceConfig";
import { getVoiceConfigStore } from "./voiceConfigStore";

const [hostDictation, setHostDictation] = createSignal<boolean | null>(null);

export function setHostDictationEnabled(enabled: boolean | null): void {
  setHostDictation(enabled);
}

export function dictationOff(): boolean {
  const voice = getVoiceConfigStore();
  return voice.engineKnown() && voiceChoice(voice.config().engine, hostDictation()) === "off";
}

export function dictationAvailable(): boolean {
  return canDictate() && !dictationOff();
}

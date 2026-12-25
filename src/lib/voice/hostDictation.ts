import { primaryHostConfig } from "../daemon/hostConfigStore";
import { canDictate } from "./dictationAudio";
import { voiceChoice } from "./voiceConfig";
import { getVoiceConfigStore } from "./voiceConfigStore";

export function dictationOff(): boolean {
  const voice = getVoiceConfigStore();
  const hostDictation = primaryHostConfig()?.features?.dictation.enabled ?? null;
  return voice.engineKnown() && voiceChoice(voice.config().engine, hostDictation) === "off";
}

export function dictationAvailable(): boolean {
  return canDictate() && !dictationOff();
}

import { primaryHostConfig } from "../daemon/hostConfigStore";
import { canDictate } from "./dictationSupport";
import { dictationChoice } from "./dictationConfig";
import { getDictationConfigStore } from "./dictationConfigStore";

export function dictationOff(): boolean {
  const dictationConfig = getDictationConfigStore();
  const hostDictation = primaryHostConfig()?.features?.dictation.enabled ?? null;
  return (
    dictationConfig.engineKnown() &&
    dictationChoice(dictationConfig.config().engine, hostDictation) === "off"
  );
}

export function dictationAvailable(): boolean {
  return canDictate() && !dictationOff();
}

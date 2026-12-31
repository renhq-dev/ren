import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";
import {
  PROMPT_PREDICTIONS_PLUGIN_ID,
  type PromptPredictionEntry,
  type PromptPredictions,
  type PromptPredictionsEvent,
} from "@ren/protocol/ren/prompt-predictions";
import { primaryHostConfig } from "../daemon/hostConfigStore";
import { subscribePlugin, type PluginRpcClient } from "../daemon/pluginSubscription";
import { arePromptPredictionsOn } from "./promptPredictions";

export interface PromptPredictionsStore {
  forThread(threadId: string | null): PromptPredictionEntry | undefined;
}

export function arePromptPredictionsEnabled(): boolean {
  const config = primaryHostConfig();
  return config ? arePromptPredictionsOn(config) : false;
}

function applyPredictionEvent(
  prev: PromptPredictions,
  event: PromptPredictionsEvent,
): PromptPredictions {
  if (event.type === "snapshot") return { ...event.entries };
  const next = { ...prev };
  for (const [id, value] of Object.entries(event.changes)) {
    if (value === null) delete next[id];
    else next[id] = value;
  }
  return next;
}

export function createPromptPredictionsStore(
  client: Accessor<PluginRpcClient | null>,
): PromptPredictionsStore {
  const [entries, setEntries] = createSignal<PromptPredictions>({});
  const enabled = createMemo(arePromptPredictionsEnabled);

  createEffect(
    () => ({ current: client(), isEnabled: enabled() }),
    ({ current, isEnabled }) => {
      if (!current || !isEnabled) return undefined;
      return subscribePlugin(current, PROMPT_PREDICTIONS_PLUGIN_ID, {
        onEvent: (event) => setEntries((prev) => applyPredictionEvent(prev, event)),
      });
    },
  );

  return { forThread: (threadId) => (threadId ? entries()[threadId] : undefined) };
}

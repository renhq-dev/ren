import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";
import {
  PROMPT_PREDICTIONS_PLUGIN_ID,
  type PromptPredictionEntry,
  type PromptPredictions,
  type PromptPredictionsEvent,
} from "@ren/protocol/ren/prompt-predictions";
import { subscribePlugin, type PluginRpcClient } from "../daemon/pluginSubscription";

export interface PromptPredictionsStore {
  forThread(threadId: string | null): PromptPredictionEntry | undefined;
}

const [predictionsEnabled, setPredictionsEnabledSignal] = createSignal(false);

export function arePromptPredictionsEnabled(): boolean {
  return predictionsEnabled();
}

export function setPromptPredictionsEnabled(enabled: boolean): void {
  setPredictionsEnabledSignal(enabled);
}

function applyPredictionEvent(prev: PromptPredictions, raw: unknown): PromptPredictions {
  const event = raw as PromptPredictionsEvent | undefined;
  if (!event || typeof event !== "object") return prev;
  if (event.type === "snapshot") return { ...event.entries };
  if (event.type === "update") {
    const next: PromptPredictions = { ...prev };
    for (const [id, value] of Object.entries(event.changes)) {
      if (value === null) delete next[id];
      else next[id] = value;
    }
    return next;
  }
  return prev;
}

export function createPromptPredictionsStore(
  client: Accessor<PluginRpcClient | null>,
): PromptPredictionsStore {
  const [entries, setEntries] = createSignal<PromptPredictions>({});

  createEffect(() => {
    const current = client();
    if (!current || !predictionsEnabled()) return;
    onCleanup(
      subscribePlugin(current, PROMPT_PREDICTIONS_PLUGIN_ID, {
        onEvent: (event) => setEntries((prev) => applyPredictionEvent(prev, event)),
      }),
    );
  });

  return { forThread: (threadId) => (threadId ? entries()[threadId] : undefined) };
}

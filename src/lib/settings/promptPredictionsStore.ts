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

function applyPredictionEvent(prev: PromptPredictions, raw: unknown): PromptPredictions {
  if (!raw || typeof raw !== "object" || !("type" in raw)) return prev;
  const { type } = raw;
  if (type === "snapshot") {
    const event = raw as Extract<PromptPredictionsEvent, { type: "snapshot" }>;
    return { ...event.entries };
  }
  if (type === "update") {
    const event = raw as Extract<PromptPredictionsEvent, { type: "update" }>;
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

import { createSignal } from "solid-js";
import { errorText } from "../errorText";

export interface LiveSettings {
  modelId?: string;
  reasoningId?: string;
  permissionId?: string;
  options?: Record<string, unknown>;
}

interface PendingSettings {
  harness: string;
  settings: LiveSettings;
}

function mergeSettings(older: LiveSettings, newer: LiveSettings): LiveSettings {
  const merged = { ...older, ...newer };
  if (older.options && newer.options) merged.options = { ...older.options, ...newer.options };
  return merged;
}

export function createLiveSettings(onError: (threadId: string, message: string) => void) {
  const [inFlight, setInFlight] = createSignal<Readonly<Record<string, PendingSettings[]>>>({});

  const update = (threadId: string, updater: (list: PendingSettings[]) => PendingSettings[]) =>
    setInFlight((prev) => ({ ...prev, [threadId]: updater(prev[threadId] ?? []) }));

  return {
    latest: (threadId: string, harnessId: string): LiveSettings =>
      (inFlight()[threadId] ?? [])
        .filter((pending) => pending.harness === harnessId)
        .map((pending) => pending.settings)
        .reduce(mergeSettings, {}),
    async apply(
      threadId: string,
      harnessId: string,
      settings: LiveSettings,
      send: () => Promise<void>,
    ) {
      const pending = { harness: harnessId, settings };
      update(threadId, (list) => [...list, pending]);
      try {
        await send();
      } catch (err) {
        onError(threadId, errorText(err));
      }
      update(threadId, (list) => list.filter((p) => p !== pending));
    },
  };
}

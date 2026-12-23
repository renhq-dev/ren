import { createEffect, onCleanup, untrack } from "solid-js";
import type { createDaemonStore } from "../daemon/daemon";
import { setHostDictationEnabled } from "../voice/hostDictation";
import type { InstructionsStore } from "./instructionsStore";
import { arePromptPredictionsOn } from "./promptPredictions";
import { setPromptPredictionsEnabled } from "./promptPredictionsStore";

export function createConnectionConfigSync(options: {
  daemon: Pick<
    ReturnType<typeof createDaemonStore>,
    "connState" | "getClient" | "getClientForHost"
  >;
  instructions: Pick<InstructionsStore, "loadThreadPrompt" | "reload" | "threadPrompt">;
}): void {
  const { daemon, instructions } = options;
  createEffect(() => {
    const client = daemon.getClient();
    const primary = daemon.getClientForHost(null);
    const connState = daemon.connState();
    if (client && connState === "reconnecting") {
      if (untrack(instructions.threadPrompt) === null) void instructions.loadThreadPrompt(null);
      return;
    }
    if (!client || connState !== "connected") {
      setPromptPredictionsEnabled(false);
      void instructions.loadThreadPrompt(null);
      return;
    }
    void instructions.loadThreadPrompt(primary);
    void untrack(instructions.reload);
    let live = true;
    void client.config
      .get()
      .then(({ config }) => {
        if (!live) return;
        setHostDictationEnabled(config.features?.dictation?.enabled ?? null);
        setPromptPredictionsEnabled(arePromptPredictionsOn(config));
      })
      .catch(() => {
        if (live) setPromptPredictionsEnabled(false);
      });
    onCleanup(() => {
      live = false;
    });
  });
}

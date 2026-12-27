import type { PluginServerContext } from "@ren/plugin/server";

export function createThreadTasks(server: PluginServerContext, logPrefix: string) {
  const inFlight = new Map<string, AbortController>();

  const cancel = (threadId: string) => {
    inFlight.get(threadId)?.abort();
    inFlight.delete(threadId);
  };
  const stop = async ({ agent }: { agent: { id: string } }) => cancel(agent.id);
  const removeClose = server.addHook("agent.close.after", stop);
  const removeArchive = server.addHook("agent.archive.after", stop);

  return {
    cancel,
    run(threadId: string, task: (signal: AbortSignal) => Promise<void>) {
      if (inFlight.has(threadId)) return;
      const controller = new AbortController();
      inFlight.set(threadId, controller);
      void task(controller.signal)
        .catch((error: unknown) => {
          if (!controller.signal.aborted) {
            console.error(`${logPrefix} Failed for thread ${threadId}:`, error);
          }
        })
        .finally(() => {
          if (inFlight.get(threadId) === controller) inFlight.delete(threadId);
        });
    },
    dispose() {
      removeClose();
      removeArchive();
      for (const controller of inFlight.values()) controller.abort();
      inFlight.clear();
    },
  };
}

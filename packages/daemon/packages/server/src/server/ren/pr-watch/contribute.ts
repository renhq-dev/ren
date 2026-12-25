import { defineSubscription } from "@ren/plugin";
import type { PluginServerContext, PluginServerContribution } from "@ren/plugin/server";
import { PR_WATCH_PLUGIN_ID, prWatchWorkId, type WatchView } from "@ren/protocol/ren/pr-watch";
import { z } from "zod";
import type {
  DaemonBackgroundWorkInput,
  DaemonBackgroundWorkKey,
} from "../../agent/background-work/index.js";
import { handleRenRpcs } from "../rpc.js";
import type { RenTool } from "../tools.js";
import { defaultRunner } from "./gh.js";
import { parsePrInput, prLabel, prUrl, refFromUrl, samePr } from "./pr-ref.js";
import { createWatchService, fileStorage, type WatchService } from "./service.js";
import { defaultStateFile } from "./store.js";
import { createPrWatchTools } from "./tools.js";

const stateSubscription = defineSubscription({
  name: "state",
  input: z.object({ agentId: z.string().min(1).optional() }),
  event: z.unknown(),
});

export interface PrWatchHost {
  threadCwd(threadId: string): string | null;
  isThreadActive(threadId: string): Promise<boolean>;
  onThreadDeleted(listener: (threadId: string) => void): () => void;
  setBackgroundWork(work: DaemonBackgroundWorkInput): void;
  removeBackgroundWork(key: DaemonBackgroundWorkKey): void;
}

export interface PrWatch {
  contribute: PluginServerContribution;
  tools: RenTool[];
  restored(): Promise<void>;
}

function watchedPrs(watch: WatchView): string[] {
  if (watch.status !== "active") return [];
  return watch.prs.filter(
    (url) => watch.statuses.find((status) => samePr(status.url, url))?.watching !== false,
  );
}

function trackBackgroundWork(
  host: PrWatchHost,
  service: WatchService,
  stop: (watchId: string, pr: string) => Promise<unknown>,
): { sync: () => void; untrack: () => void } {
  const tracked = new Map<string, DaemonBackgroundWorkKey>();
  const sync = () => {
    const ended = new Set(tracked.keys());
    for (const watch of service.snapshot().watches) {
      for (const url of watchedPrs(watch)) {
        const id = prWatchWorkId(watch.id, url);
        if (ended.delete(id)) continue;
        const key = { agentId: watch.agentId, namespace: "change-request-watch", id } as const;
        const ref = refFromUrl(url);
        tracked.set(id, key);
        host.setBackgroundWork({
          ...key,
          kind: "monitor",
          description: ref ? prLabel(ref) : url,
          startedAt: watch.startedAt,
          countsAsRunning: true,
          stop: async () => {
            await stop(watch.id, url);
          },
        });
      }
    }
    for (const id of ended) {
      const key = tracked.get(id);
      tracked.delete(id);
      if (key) host.removeBackgroundWork(key);
    }
  };
  const unsubscribe = service.subscribe(sync);
  return {
    sync,
    untrack: () => {
      unsubscribe();
      for (const key of tracked.values()) host.removeBackgroundWork(key);
      tracked.clear();
    },
  };
}

export function createPrWatch(host: PrWatchHost): PrWatch {
  let running: (() => Promise<WatchService>) | null = null;

  const contribute = (server: PluginServerContext) => {
    let disposed = false;
    const service = createWatchService({
      storage: fileStorage(defaultStateFile()),
      run: defaultRunner,
      isThreadActive: (threadId) => host.isThreadActive(threadId),
      send: async (agentId, text, messageId) => {
        await server.ren.agents.ref(agentId).send(text, { activeTurnBehavior: "queue", messageId });
      },
    });
    const stop = async (watchId: string, pr: string | null) => {
      await started;
      return service.stop(watchId, "stopped", pr);
    };
    const tracker = trackBackgroundWork(host, service, stop);
    const started = service.start().then(() => {
      if (!disposed) tracker.sync();
    });
    started.catch((error) => {
      if (!disposed) console.error("[ren-pr-watch] Couldn't load watches", error);
    });
    running = async () => {
      await started;
      return service;
    };

    const removeArchiveHook = server.addHook("agent.archive.after", async ({ agent }) => {
      await started;
      await service.stopForAgent(agent.id, "archived");
    });

    const stopListeningForDeletes = host.onThreadDeleted((threadId) => {
      started
        .then(() => service.deleteForAgent(threadId))
        .catch((error) => {
          if (!disposed) console.error("[ren-pr-watch] Couldn't delete a thread's watches", error);
        });
    });

    handleRenRpcs(server, PR_WATCH_PLUGIN_ID, {
      stop: async (input) => {
        if (!input.pr) return stop(input.watchId, null);
        const parsed = parsePrInput(input.pr);
        if (parsed.kind !== "ref") {
          throw new Error(`"${input.pr}" isn't a pull request URL or owner/repo#N.`);
        }
        return stop(input.watchId, prUrl(parsed.ref));
      },
    });

    server.handle(stateSubscription, async (input, ctx) => {
      await started;
      const emit = () => void ctx.push(service.snapshot(input.agentId)).catch(() => undefined);
      const unsubscribe = service.subscribe(emit);
      emit();
      return () => {
        unsubscribe();
      };
    });

    return () => {
      disposed = true;
      tracker.untrack();
      removeArchiveHook();
      stopListeningForDeletes();
      return service.dispose();
    };
  };

  return {
    contribute,
    restored: async () => {
      await running?.().catch(() => undefined);
    },
    tools: createPrWatchTools({
      service: async () => {
        if (!running) throw new Error("Pull request watches aren't running on this host.");
        return running();
      },
      run: defaultRunner,
      threadCwd: (threadId) => host.threadCwd(threadId),
    }),
  };
}

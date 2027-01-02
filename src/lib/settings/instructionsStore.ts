import { PluginFeaturesContext } from "../pluginFeatures";
import { createEffect, createSignal, untrack, useContext, type Accessor } from "solid-js";
import type { StoreAccessors } from "../storeAccessors";
import {
  INSTRUCTIONS_PLUGIN_ID,
  parseInstructionsFile,
  type AppliedOpen,
  type InstructionsChange,
  type InstructionsFile,
} from "@ren/protocol/ren/instructions";
import { primaryHostConfigStore, type HostConfigStore } from "../daemon/hostConfigStore";
import { subscribePlugin, type PluginRpcClient } from "../daemon/pluginSubscription";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import type { InstructionsTarget } from "./instructions";
import type { InstructionsApi } from "./instructionsApi";

type InstructionsStatus = "idle" | "loading" | "ready" | "error";

export interface InstructionsTargetRequest extends InstructionsTarget {
  edit: boolean;
}

type OpenInstructions = (
  target: InstructionsTargetRequest,
  opener?: HTMLElement | null,
  byKeyboard?: boolean,
) => void;

export type InstructionsStore = StoreAccessors<ReturnType<typeof createInstructionsStore>>;

export function createInstructionsStore(options: {
  api: InstructionsApi;
  client?: Accessor<PluginRpcClient | null>;
  hostConfig?: Accessor<HostConfigStore | null>;
  open?: OpenInstructions;
}) {
  const { api } = options;
  const hostConfig = options.hostConfig ?? primaryHostConfigStore;
  const [file, setFile] = createSignal<InstructionsFile | null>(null);
  const [status, setStatus] = createSignal<InstructionsStatus>("idle");
  const [error, setError] = createSignal<string | null>(null);
  const [live, setLive] = createSignal(false);
  const [applied, setApplied] = createSignal<ReadonlyMap<string, AppliedOpen | null>>(new Map());
  const appliedRequests = new Map<string, number>();
  let generation = 0;
  let inFlight: { gen: number; promise: Promise<void> } | null = null;

  const threadPrompt = () => hostConfig()?.config()?.appendSystemPrompt ?? null;
  const threadPromptError = () => {
    const err = hostConfig()?.error() ?? null;
    return err ? t("settings.instructions.loadEveryThreadFailed", { error: err }) : null;
  };

  const forceRefresh = async () => {
    const mine = ++generation;
    if (untrack(status) !== "ready") setStatus("loading");
    const run = (async () => {
      try {
        const next = await api.load();
        if (mine !== generation) return;
        setFile(next);
        setError(null);
        setStatus("ready");
      } catch (err) {
        if (mine !== generation) return;
        setError(errorText(err));
        if (!file()) setStatus("error");
      } finally {
        if (inFlight?.gen === mine) inFlight = null;
      }
    })();
    inFlight = { gen: mine, promise: run };
    return run;
  };

  if (options.client) {
    createEffect(options.client, (current) => {
      setLive(false);
      if (!current) return undefined;
      let active = true;
      const offStatus = current.subscribeConnectionStatus(({ status: conn }) => {
        if (active && conn !== "connected") setLive(false);
      });
      const stopPlugin = subscribePlugin(current, INSTRUCTIONS_PLUGIN_ID, {
        onStart: () => {
          if (active) setLive(false);
        },
        onEvent: (event) => {
          if (!active) return;
          const next = parseInstructionsFile(event);
          generation++;
          inFlight = null;
          setLive(true);
          setFile(next);
          setError(null);
          setStatus("ready");
        },
        onUnavailable: () => {
          if (!active) return;
          setLive(false);
          if (untrack(status) === "idle") void forceRefresh();
        },
      });
      return () => {
        active = false;
        setLive(false);
        offStatus();
        stopPlugin();
      };
    });
  }

  const isLive = () => live() && status() === "ready" && file() !== null;

  const ensureLoaded = async () => {
    if (inFlight?.gen === generation) return inFlight.promise;
    if (untrack(isLive)) return;
    return forceRefresh();
  };

  const save = async (change: InstructionsChange) => {
    const next = await api.save(change);
    generation++;
    inFlight = null;
    setFile(next);
    setError(null);
    setStatus("ready");
    return next;
  };

  const loadApplied = async (threadId: string) => {
    const mine = (appliedRequests.get(threadId) ?? 0) + 1;
    appliedRequests.set(threadId, mine);
    const open = await api.applied(threadId).catch(() => untrack(applied).get(threadId) ?? null);
    if (appliedRequests.get(threadId) !== mine) return;
    setApplied((prev) => new Map(prev).set(threadId, open));
  };

  const open: OpenInstructions = (target, opener, byKeyboard) =>
    options.open?.(target, opener, byKeyboard);

  return {
    file,
    status,
    error,
    isLive,
    threadPrompt,
    threadPromptError,
    ensureLoaded,
    forceRefresh,
    save,
    applied: (threadId: string) => applied().get(threadId),
    loadApplied,
    open,
  };
}

export const useInstructions = () => useContext(PluginFeaturesContext).instructions;

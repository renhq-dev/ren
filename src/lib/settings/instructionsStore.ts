import { batch, createContext, createSignal, untrack, useContext } from "solid-js";
import type {
  AppliedOpen,
  InstructionsChange,
  InstructionsFile,
} from "@ren/protocol/ren/instructions";
import { errorText } from "../errorText";
import type { InstructionsApi } from "./instructionsApi";
import type { RenDaemonClient } from "../daemon/daemon";

type InstructionsStatus = "idle" | "loading" | "ready" | "error";

export interface InstructionsTargetRequest {
  scope: "thread" | "harness" | "family" | "model";
  key: string;
  edit: boolean;
}

export interface InstructionsStore {
  file: () => InstructionsFile | null;
  status: () => InstructionsStatus;
  error: () => string | null;
  threadPrompt: () => string | null;
  threadPromptError: () => string | null;
  reload: () => Promise<void>;
  loadThreadPrompt: (client: RenDaemonClient | null) => Promise<void>;
  setThreadPrompt: (text: string) => void;
  save: (change: InstructionsChange) => Promise<InstructionsFile>;
  applied: (threadId: string) => AppliedOpen | null | undefined;
  loadApplied: (threadId: string) => Promise<void>;
  open: (target: InstructionsTargetRequest, opener?: HTMLElement | null) => void;
}

export function createInstructionsStore(options: {
  api: InstructionsApi;
  open?: (target: InstructionsTargetRequest, opener?: HTMLElement | null) => void;
}): InstructionsStore {
  const { api } = options;
  const [file, setFile] = createSignal<InstructionsFile | null>(null);
  const [status, setStatus] = createSignal<InstructionsStatus>("idle");
  const [error, setError] = createSignal<string | null>(null);
  const [threadPrompt, setThreadPromptSignal] = createSignal<string | null>(null);
  const [threadPromptError, setThreadPromptError] = createSignal<string | null>(null);
  const [applied, setApplied] = createSignal<ReadonlyMap<string, AppliedOpen | null>>(new Map());
  const appliedRequests = new Map<string, number>();
  let generation = 0;
  let threadPromptClient: RenDaemonClient | null = null;
  let threadPromptGeneration = 0;

  const reload = async () => {
    const mine = ++generation;
    if (status() !== "ready") setStatus("loading");
    try {
      const next = await api.load();
      if (mine !== generation) return;
      batch(() => {
        setFile(next);
        setError(null);
        setStatus("ready");
      });
    } catch (err) {
      if (mine !== generation) return;
      batch(() => {
        setError(errorText(err));
        if (!file()) setStatus("error");
      });
    }
  };

  const loadThreadPrompt = async (client: RenDaemonClient | null) => {
    if (client !== threadPromptClient) {
      threadPromptClient = client;
      threadPromptGeneration++;
      batch(() => {
        setThreadPromptSignal(null);
        setThreadPromptError(null);
      });
    }
    if (!client) return;
    const mine = ++threadPromptGeneration;
    try {
      const { config } = await client.config.get();
      if (mine !== threadPromptGeneration) return;
      batch(() => {
        setThreadPromptSignal(config.appendSystemPrompt ?? "");
        setThreadPromptError(null);
      });
    } catch (err) {
      if (mine !== threadPromptGeneration) return;
      setThreadPromptError(`Couldn't load the instructions for every thread. ${errorText(err)}`);
    }
  };

  const setThreadPrompt = (text: string) => {
    threadPromptGeneration++;
    batch(() => {
      setThreadPromptSignal(text);
      setThreadPromptError(null);
    });
  };

  const save = async (change: InstructionsChange) => {
    const next = await api.save(change);
    generation++;
    batch(() => {
      setFile(next);
      setError(null);
      setStatus("ready");
    });
    return next;
  };

  const loadApplied = async (threadId: string) => {
    const mine = (appliedRequests.get(threadId) ?? 0) + 1;
    appliedRequests.set(threadId, mine);
    const open = await api.applied(threadId).catch(() => untrack(applied).get(threadId) ?? null);
    if (appliedRequests.get(threadId) !== mine) return;
    setApplied((prev) => new Map(prev).set(threadId, open));
  };

  return {
    file,
    status,
    error,
    threadPrompt,
    threadPromptError,
    reload,
    loadThreadPrompt,
    setThreadPrompt,
    save,
    applied: (threadId) => applied().get(threadId),
    loadApplied,
    open: (target, opener) => options.open?.(target, opener),
  };
}

export const InstructionsContext = createContext<InstructionsStore | null>(null);

export const useInstructions = () => useContext(InstructionsContext);

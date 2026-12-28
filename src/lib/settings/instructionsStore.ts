import { batch, createContext, createSignal, untrack, useContext, type Accessor } from "solid-js";
import type {
  AppliedOpen,
  InstructionsChange,
  InstructionsFile,
} from "@ren/protocol/ren/instructions";
import { primaryHostConfigStore, type HostConfigStore } from "../daemon/hostConfigStore";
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

export type InstructionsStore = ReturnType<typeof createInstructionsStore>;

export function createInstructionsStore(options: {
  api: InstructionsApi;
  hostConfig?: Accessor<HostConfigStore | null>;
  open?: OpenInstructions;
}) {
  const { api } = options;
  const hostConfig = options.hostConfig ?? primaryHostConfigStore;
  const [file, setFile] = createSignal<InstructionsFile | null>(null);
  const [status, setStatus] = createSignal<InstructionsStatus>("idle");
  const [error, setError] = createSignal<string | null>(null);
  const [applied, setApplied] = createSignal<ReadonlyMap<string, AppliedOpen | null>>(new Map());
  const appliedRequests = new Map<string, number>();
  let generation = 0;

  const threadPrompt = () => hostConfig()?.config()?.appendSystemPrompt ?? null;
  const threadPromptError = () => {
    const err = hostConfig()?.error() ?? null;
    return err ? t("settings.instructions.loadEveryThreadFailed", { error: err }) : null;
  };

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

  const open: OpenInstructions = (target, opener, byKeyboard) =>
    options.open?.(target, opener, byKeyboard);

  return {
    file,
    status,
    error,
    threadPrompt,
    threadPromptError,
    reload,
    save,
    applied: (threadId: string) => applied().get(threadId),
    loadApplied,
    open,
  };
}

export const InstructionsContext = createContext<InstructionsStore | null>(null);

export const useInstructions = () => useContext(InstructionsContext);

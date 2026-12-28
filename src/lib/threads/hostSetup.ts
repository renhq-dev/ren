import { createSignal } from "solid-js";
import { isRecord } from "@ren/protocol/ren/records";
import type { RemoteAccessStatus } from "../platform/remoteAccess";
import { readStoredJson, writeStoredJson } from "../platform/browserStorage";

const STORAGE_KEY = "ren.hostSetupCard.v1";

export type HostSetupItem = "remote-access" | "service" | "dictation";

export interface HostSetupStep {
  id: "harness" | "project" | HostSetupItem;
  done: boolean;
}

function loadHostSetupDismissed(): boolean {
  const stored = readStoredJson(STORAGE_KEY);
  return isRecord(stored) && stored.dismissed === true;
}

function saveHostSetupDismissed(dismissed: boolean): void {
  writeStoredJson(STORAGE_KEY, { dismissed });
}

export function createHostSetupDismissal() {
  const [dismissed, setDismissed] = createSignal(loadHostSetupDismissed());
  return {
    dismissed,
    dismiss: () => {
      setDismissed(true);
      saveHostSetupDismissed(true);
    },
  };
}

export function hostSetupSteps(input: {
  needsProject: boolean;
  access: RemoteAccessStatus | null;
  dictationOff: boolean | null;
}): HostSetupStep[] {
  const { access, dictationOff, needsProject } = input;
  const steps: HostSetupStep[] = [
    { id: "harness", done: true },
    { id: "project", done: !needsProject },
  ];
  if (needsProject || (access && !access.canManage)) return steps;
  if (access) steps.push({ id: "remote-access", done: access.state === "active" });
  if (
    access?.serverMode === "service" ||
    (access?.serverMode === "terminal" && access.serviceInstalled)
  ) {
    steps.push({ id: "service", done: true });
  } else if (access?.serverMode === "terminal" && access.serviceCommand) {
    steps.push({ id: "service", done: false });
  }
  if (dictationOff !== null) steps.push({ id: "dictation", done: !dictationOff });
  return steps;
}

export function hostSetupFinished(steps: readonly HostSetupStep[]): boolean {
  return steps.every((step) => step.done);
}

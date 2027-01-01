import { createRoot, createSignal } from "solid-js";
import type { ArchiveConfirmRequest } from "./archiveWarnings";

export interface PendingArchiveConfirm {
  request: ArchiveConfirmRequest;
  settle: (confirmed: boolean) => void;
}

const [queue, setQueue] = createRoot(() => createSignal<readonly PendingArchiveConfirm[]>([]));

export const pendingArchiveConfirm = (): PendingArchiveConfirm | null => queue()[0] ?? null;

export function requestArchiveConfirm(request: ArchiveConfirmRequest): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const entry: PendingArchiveConfirm = {
      request,
      settle: (confirmed) => {
        if (settled) return;
        settled = true;
        setQueue((current) => current.filter((other) => other !== entry));
        resolve(confirmed);
      },
    };
    setQueue((current) => [...current, entry]);
  });
}

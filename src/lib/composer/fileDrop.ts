import { createEffect, createSignal, type Accessor } from "solid-js";
import { dragCarriesFiles, readPastedFiles } from "./fileAttachments";

type ListenerTarget = Pick<EventTarget, "addEventListener" | "removeEventListener">;

type FileDragEvent = Event & { dataTransfer?: DataTransfer | null };

interface FileDropOptions {
  blocked: () => boolean;
  onFiles: (files: File[]) => void;
  resetKey?: Accessor<unknown>;
}

interface FileDrop {
  active: () => boolean;
  bind: (zone: ListenerTarget, win: ListenerTarget) => () => void;
}

function listen(target: ListenerTarget, handlers: Record<string, (e: FileDragEvent) => void>) {
  for (const [type, handler] of Object.entries(handlers)) target.addEventListener(type, handler);
  return () => {
    for (const [type, handler] of Object.entries(handlers))
      target.removeEventListener(type, handler);
  };
}

const carriesFiles = (e: FileDragEvent) => dragCarriesFiles(e.dataTransfer ?? null);

export function createFileDrop(options: FileDropOptions): FileDrop {
  const entered = new Set<EventTarget>();
  const [depth, setDepth] = createSignal(0);
  const [accepting, setAccepting] = createSignal(false);
  const sync = () => {
    for (const target of entered) {
      if ((target as Partial<Node>).isConnected === false) entered.delete(target);
    }
    setDepth(entered.size);
  };
  const reset = () => {
    entered.clear();
    setDepth(0);
  };
  if (options.resetKey) {
    createEffect(
      options.resetKey,
      () => {
        reset();
      },
      { defer: true },
    );
  }

  const accept = (e: FileDragEvent) => {
    const open = !options.blocked();
    setAccepting(open);
    if (!open) return false;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    return true;
  };

  const bind = (zone: ListenerTarget, win: ListenerTarget) => {
    const offZone = listen(zone, {
      dragenter: (e) => {
        if (!carriesFiles(e)) return;
        if (e.target) entered.add(e.target);
        sync();
        accept(e);
      },
      dragover: (e) => {
        if (!carriesFiles(e)) return;
        sync();
        accept(e);
      },
      dragleave: (e) => {
        if (!carriesFiles(e)) return;
        if (e.target) entered.delete(e.target);
        sync();
      },
      drop: (e) => {
        reset();
        if (!carriesFiles(e) || !accept(e)) return;
        const files = readPastedFiles(e.dataTransfer ?? null);
        if (files.length > 0) options.onFiles(files);
      },
    });
    const offWindow = listen(win, { drop: reset, dragend: reset, blur: reset });
    return () => {
      offZone();
      offWindow();
      reset();
    };
  };

  return { active: () => depth() > 0 && accepting(), bind };
}

export function guardFileDrops(win: ListenerTarget): () => void {
  const refuse = (e: FileDragEvent) => {
    if (!carriesFiles(e) || e.defaultPrevented) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
  };
  return listen(win, { dragover: refuse, drop: refuse });
}

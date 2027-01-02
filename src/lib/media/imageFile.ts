import { createEffect, createMemo, createSignal, onSettled, untrack } from "solid-js";
import type { RenDaemonClient } from "../daemon/daemon";
import { errorText } from "../errorText";
import { classifyReadError, type PreviewFailure } from "./filePreview";
import type { ImageFileTarget } from "./mediaViewerGallery";
import { MAX_REMOTE_IMAGE_BYTES, mediaBlob, readPreviewFile } from "./remoteMedia";

export interface ImageFileFailure {
  reason: PreviewFailure | "unreadable" | "offline";
  message: string;
}

type ImageFileState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; url: string; blob: Blob }
  | { status: "failed"; failure: ImageFileFailure };

interface ImageFileInput {
  file: () => ImageFileTarget | null;
  readFile: () => RenDaemonClient["readFile"] | null;
}

export function createImageFile(input: ImageFileInput) {
  const [state, setState] = createSignal<ImageFileState>({ status: "idle" });
  let token = 0;
  let activeController: AbortController | null = null;

  const cancelActive = () => {
    activeController?.abort();
    activeController = null;
  };

  const replace = (next: ImageFileState) => {
    setState((current) => {
      if (current.status === "ready") URL.revokeObjectURL(current.url);
      return next;
    });
  };

  const fail = (reason: ImageFileFailure["reason"], message = "") => {
    token++;
    cancelActive();
    replace({ status: "failed", failure: { reason, message } });
  };

  const load = async () => {
    const file = untrack(input.file);
    if (!file) return;
    const readFile = untrack(input.readFile);
    if (!readFile) {
      fail("offline");
      return;
    }
    const current = ++token;
    cancelActive();
    const controller = new AbortController();
    activeController = controller;
    replace({ status: "loading" });
    try {
      const result = await readPreviewFile(readFile, file.path, MAX_REMOTE_IMAGE_BYTES, {
        signal: controller.signal,
      });
      if (current !== token) return;
      if (result.kind !== "image") {
        fail("unreadable");
        return;
      }
      const blob = mediaBlob(result);
      replace({ status: "ready", url: URL.createObjectURL(blob), blob });
    } catch (err) {
      if (current !== token || controller.signal.aborted) return;
      fail(untrack(input.readFile) ? classifyReadError(err) : "offline", errorText(err));
    } finally {
      if (activeController === controller) activeController = null;
    }
  };

  const file = createMemo(input.file);
  const online = createMemo(() => input.readFile() !== null);

  createEffect(
    () => [file(), online()] as const,
    ([target, isOnline], previous) => {
      if (!target) {
        token++;
        cancelActive();
        replace({ status: "idle" });
        return;
      }
      if (previous?.[0] !== target) {
        void load();
        return;
      }
      const current = untrack(state);
      const waits =
        current.status === "failed" &&
        (current.failure.reason === "offline" || current.failure.reason === "error");
      if (isOnline && waits) void load();
    },
  );

  onSettled(() => () => {
    token++;
    cancelActive();
    replace({ status: "idle" });
  });

  return {
    url: () => {
      const current = state();
      return current.status === "ready" ? current.url : null;
    },
    blob: () => {
      const current = state();
      return current.status === "ready" ? current.blob : null;
    },
    failure: () => {
      const current = state();
      return current.status === "failed" ? current.failure : null;
    },
    retry: () => void load(),
    markUnreadable: () => fail("unreadable"),
  };
}

import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTION_PENDING_DELAY_MS } from "../../lib/pending";
import { ComposerAttachments } from "./ComposerAttachments";

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.innerHTML = "";
});

describe("ComposerAttachments instructions chip", () => {
  it("shows the instructions chip on its own, opens it from itself, and hides it when cleared", () => {
    const onOpen = vi.fn();
    const [instructions, setInstructions] = createSignal<{
      label: string;
      onOpen: (opener: HTMLElement) => void;
    } | null>(null);
    const container = document.createElement("div");
    document.body.append(container);
    dispose = render(
      () => (
        <ComposerAttachments
          images={[]}
          imageAttachments={[]}
          fileAttachments={[]}
          uploads={[]}
          systemPrompt={null}
          systemPromptSource={null}
          instructions={instructions()}
          removable
          onRemoveImage={() => {}}
          onRemoveAttachment={() => {}}
          onCancelUpload={() => {}}
          onClearSystemPrompt={() => {}}
        />
      ),
      container,
    );
    const chip = () => container.querySelector<HTMLButtonElement>("[data-instructions-chip]");

    expect(chip()).toBeNull();
    setInstructions({ label: "Instructions: Opus", onOpen });
    expect(chip()?.textContent).toBe("Instructions: Opus");
    chip()?.click();
    expect(onOpen).toHaveBeenCalledWith(chip());
    setInstructions(null);
    expect(chip()).toBeNull();
  });
});

describe("ComposerAttachments uploads", () => {
  it.each([1024, 5 * 1024 * 1024])("waits before calling a %i-byte upload slow", (size) => {
    vi.useFakeTimers();
    dispose = render(
      () => (
        <ComposerAttachments
          images={[]}
          imageAttachments={[]}
          fileAttachments={[]}
          uploads={[{ id: "f1", fileName: "clip.mov", mimeType: "video/quicktime", size }]}
          systemPrompt={null}
          systemPromptSource={null}
          instructions={null}
          removable
          onRemoveImage={() => {}}
          onRemoveAttachment={() => {}}
          onCancelUpload={() => {}}
          onClearSystemPrompt={() => {}}
        />
      ),
      document.body,
    );
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
    expect(document.body.textContent).not.toContain("Uploading…");
    vi.advanceTimersByTime(1);
    expect(document.body.textContent).toContain("Uploading…");
    vi.useRealTimers();
  });
});

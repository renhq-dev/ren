import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  settleUpload,
  startUploads,
  type FileDraft,
  type PendingFileUpload,
} from "../../lib/composer/fileAttachments";
import { LOCAL_FILE_ORIGIN } from "../../lib/media/filePreview";
import { collectMediaViewerGallery } from "../../lib/media/mediaViewerGallery";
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
          attachments={[]}
          profileInstructions={null}
          profileInstructionsSource={null}
          instructions={instructions()}
          removable
          onRemoveImage={() => {}}
          onRemoveAttachment={() => {}}
          onClearProfileInstructions={() => {}}
        />
      ),
      container,
    );
    const chip = () => container.querySelector<HTMLButtonElement>("[data-instructions-chip]");

    expect(chip()).toBeNull();
    setInstructions({ label: "Instructions: Opus", onOpen });
    flush();
    expect(chip()?.textContent).toBe("Instructions: Opus");
    chip()?.click();
    expect(onOpen).toHaveBeenCalledWith(chip());
    setInstructions(null);
    flush();
    expect(chip()).toBeNull();
  });
});

describe("ComposerAttachments uploads", () => {
  it.each([1024, 5 * 1024 * 1024])("waits before calling a %i-byte file upload slow", (size) => {
    vi.useFakeTimers();
    dispose = render(
      () => (
        <ComposerAttachments
          images={[]}
          attachments={[
            { type: "upload", id: "f1", fileName: "report.pdf", mimeType: "application/pdf", size },
          ]}
          profileInstructions={null}
          profileInstructionsSource={null}
          instructions={null}
          removable
          onRemoveImage={() => {}}
          onRemoveAttachment={() => {}}
          onClearProfileInstructions={() => {}}
        />
      ),
      document.body,
    );
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
    flush();
    expect(document.body.textContent).not.toContain("Uploading…");
    vi.advanceTimersByTime(1);
    flush();
    expect(document.body.textContent).toContain("Uploading…");
    vi.useRealTimers();
  });

  it("renders uploading videos in the preview gallery before and after settle without mounting previews late", () => {
    vi.useFakeTimers();
    const pendingVideo: PendingFileUpload = {
      type: "upload",
      id: "v1",
      fileName: "clip.mov",
      mimeType: "video/quicktime",
      size: 2 * 1024 * 1024,
    };
    const pendingNote: PendingFileUpload = {
      type: "upload",
      id: "n1",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 512,
    };
    let currentDraft = startUploads({ images: [], attachments: [], error: null }, [
      pendingVideo,
      pendingNote,
    ]);
    const [draft, setDraft] = createSignal<FileDraft>(currentDraft);

    dispose = render(
      () => (
        <ComposerAttachments
          images={draft().images}
          attachments={draft().attachments}
          profileInstructions={null}
          profileInstructionsSource={null}
          instructions={null}
          removable
          onRemoveImage={() => {}}
          onRemoveAttachment={() => {}}
          onClearProfileInstructions={() => {}}
        />
      ),
      document.body,
    );

    const gallery = document.body.querySelector("[data-media-viewer-gallery]")!;
    expect(gallery).not.toBeNull();
    const cancelVideo = gallery.querySelector<HTMLButtonElement>(
      'button[aria-label="Cancel upload of clip.mov"]',
    )!;
    expect(cancelVideo).not.toBeNull();
    const placeholder = cancelVideo.parentElement!.querySelector<HTMLElement>('[role="img"]')!;
    placeholder.focus();
    expect(document.activeElement).toBe(placeholder);
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
    flush();
    expect(placeholder.getAttribute("data-tooltip")).toBe("clip.mov");
    vi.advanceTimersByTime(1);
    flush();
    expect(placeholder.getAttribute("data-tooltip")).toBe("Uploading…");

    const cancelNote = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Cancel upload of notes.txt"]',
    )!;
    expect(cancelNote.closest("[data-media-viewer-gallery]")).toBeNull();

    currentDraft = settleUpload(currentDraft, "v1", {
      attachment: {
        type: "uploaded_file",
        id: "att-v1",
        fileName: "clip.mov",
        mimeType: "video/quicktime",
        size: 2 * 1024 * 1024,
        path: "/Users/me/clip.mov",
      },
    });
    setDraft(currentDraft);
    flush();

    expect(document.body.querySelector("[data-media-viewer-gallery]")).toBe(gallery);
    const play = gallery.querySelector<HTMLButtonElement>("[data-media-viewer-video-src]")!;
    expect(play.dataset.tooltip).toBe(pendingVideo.fileName);
    expect(play.dataset.tooltipDetail).toBe("2.0 MB");
    expect(document.body.querySelector('button[aria-label="Cancel upload of notes.txt"]')).toBe(
      cancelNote,
    );
    vi.useRealTimers();
  });

  it("keeps file chip insertion order when a later upload settles before an earlier upload", () => {
    let currentDraft = startUploads({ images: [], attachments: [], error: null }, [
      { type: "upload", id: "u-a", fileName: "alpha.txt", mimeType: "text/plain", size: 100 },
      { type: "upload", id: "u-b", fileName: "beta.txt", mimeType: "text/plain", size: 200 },
    ]);
    const [draft, setDraft] = createSignal<FileDraft>(currentDraft);

    dispose = render(
      () => (
        <ComposerAttachments
          images={draft().images}
          attachments={draft().attachments}
          profileInstructions={null}
          profileInstructionsSource={null}
          instructions={null}
          removable
          onRemoveImage={() => {}}
          onRemoveAttachment={() => {}}
          onClearProfileInstructions={() => {}}
        />
      ),
      document.body,
    );

    const chipNames = () =>
      [...document.body.querySelectorAll<HTMLElement>("[data-flip-key]")].map(
        (el) => el.textContent?.split(" ")[0],
      );
    expect(chipNames()).toEqual(["alpha.txt", "beta.txt"]);

    const cancelAlpha = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Cancel upload of alpha.txt"]',
    )!;
    cancelAlpha.focus();

    currentDraft = settleUpload(currentDraft, "u-b", {
      attachment: {
        type: "uploaded_file",
        id: "att-b",
        fileName: "beta.txt",
        mimeType: "text/plain",
        size: 200,
        path: "/tmp/beta.txt",
      },
    });
    setDraft(currentDraft);
    flush();

    expect(chipNames()).toEqual(["alpha.txt", "beta.txt"]);
    expect(document.body.querySelector('button[aria-label="Cancel upload of alpha.txt"]')).toBe(
      cancelAlpha,
    );
    expect(document.activeElement).toBe(cancelAlpha);

    currentDraft = settleUpload(currentDraft, "u-a", {
      attachment: {
        type: "uploaded_file",
        id: "att-a",
        fileName: "alpha.txt",
        mimeType: "text/plain",
        size: 100,
        path: "/tmp/alpha.txt",
      },
    });
    setDraft(currentDraft);
    flush();
    expect(chipNames()).toEqual(["alpha.txt", "beta.txt"]);
  });

  it("exposes slow upload status on the focusable zoom trigger", () => {
    vi.useFakeTimers();
    dispose = render(
      () => (
        <ComposerAttachments
          images={[
            {
              id: "img1",
              name: "shot.png",
              mimeType: "image/png",
              size: 1024,
              previewUrl: "blob:shot",
              uploaded: null,
            },
          ]}
          attachments={[]}
          profileInstructions={null}
          profileInstructionsSource={null}
          instructions={null}
          removable
          onRemoveImage={() => {}}
          onRemoveAttachment={() => {}}
          onClearProfileInstructions={() => {}}
        />
      ),
      document.body,
    );
    const img = document.body.querySelector("img")!;
    const trigger = img.closest<HTMLButtonElement>('button[data-zoom-trigger="true"]')!;
    expect(trigger).not.toBeNull();
    expect(trigger.getAttribute("aria-label")).toBe("View shot.png");
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
    flush();
    expect(trigger.dataset.tooltip).toBeUndefined();
    vi.advanceTimersByTime(1);
    flush();
    expect(trigger.dataset.tooltip).toBeTruthy();
    expect(trigger.dataset.tooltipDetail).toBe(img.alt);
    expect(trigger.parentElement!.dataset.tooltip).toBeUndefined();
    vi.useRealTimers();
  });
});

describe("ComposerAttachments remote reactivity", () => {
  it("reactively gates local image previews when props.remote toggles on mounted attachments", () => {
    const [remote, setRemote] = createSignal(false);
    const imageAtt = {
      type: "uploaded_file" as const,
      id: "att-img",
      fileName: "shot.png",
      mimeType: "image/png",
      size: 2048,
      path: "/Users/me/shot.png",
      role: "image" as const,
    };
    const fileAtt = {
      type: "uploaded_file" as const,
      id: "att-file",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 512,
      path: "/Users/me/notes.txt",
    };
    dispose = render(
      () => (
        <ComposerAttachments
          remote={remote()}
          images={[]}
          attachments={[imageAtt, fileAtt]}
          profileInstructions={null}
          profileInstructionsSource={null}
          instructions={null}
          removable
          onRemoveImage={() => {}}
          onRemoveAttachment={() => {}}
          onClearProfileInstructions={() => {}}
        />
      ),
      document.body,
    );

    const zoom = document.body.querySelector<HTMLButtonElement>("[data-zoom-trigger]")!;
    expect(zoom.dataset.tooltip).toBe(imageAtt.fileName);
    expect(zoom.dataset.tooltipDetail).toBe("2 KB");
    const thumbWrap = zoom.parentElement!;
    expect(thumbWrap).not.toBeNull();
    expect(thumbWrap.querySelector("img")?.getAttribute("src")).toContain("/local-image?path=");
    const filename = document.body.querySelector<HTMLElement>('[data-tooltip="notes.txt"]')!;
    expect(filename.dataset.tooltipOverflow).toBe("true");
    expect(filename.parentElement!.dataset.tooltip).toBeUndefined();
    expect(filename.parentElement!.textContent).toContain("512 B");

    setRemote(true);
    flush();
    expect(thumbWrap.querySelector("img")).toBeNull();
    expect(thumbWrap.querySelector("svg")).not.toBeNull();

    setRemote(false);
    flush();
    expect(thumbWrap.querySelector("img")?.getAttribute("src")).toContain("/local-image?path=");
  });
});

describe("ComposerAttachments keyboard removal and labels", () => {
  it("names image remove buttons by filename and moves focus across remaining chips to the composer", async () => {
    const [images, setImages] = createSignal([
      {
        id: "img1",
        name: "chart.png",
        mimeType: "image/png",
        size: 1024,
        previewUrl: "blob:chart",
        uploaded: {
          type: "uploaded_file" as const,
          id: "u1",
          fileName: "chart.png",
          mimeType: "image/png",
          size: 1024,
          path: "/tmp/chart.png",
        },
      },
      {
        id: "img2",
        name: "photo.jpg",
        mimeType: "image/jpeg",
        size: 2048,
        previewUrl: "blob:photo",
        uploaded: null,
      },
    ]);
    const main = document.createElement("main");
    const slot = document.createElement("div");
    const composer = document.createElement("textarea");
    main.append(slot, composer);
    document.body.append(main);

    dispose = render(
      () => (
        <ComposerAttachments
          images={images()}
          attachments={[]}
          profileInstructions={null}
          profileInstructionsSource={null}
          instructions={null}
          removable
          onRemoveImage={(id) => setImages((prev) => prev.filter((img) => img.id !== id))}
          onRemoveAttachment={() => {}}
          onClearProfileInstructions={() => {}}
        />
      ),
      slot,
    );

    const removeFirst = slot.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove chart.png"]',
    )!;
    const cancelSecond = slot.querySelector<HTMLButtonElement>(
      'button[aria-label="Cancel upload of photo.jpg"]',
    )!;
    expect(removeFirst).not.toBeNull();
    expect(cancelSecond).not.toBeNull();

    removeFirst.focus();
    removeFirst.click();
    await Promise.resolve();
    expect(document.activeElement).toBe(cancelSecond);

    cancelSecond.click();
    await Promise.resolve();
    expect(document.activeElement).toBe(composer);
  });
});

describe("ComposerAttachments video tiles", () => {
  it("renders uploaded videos in the 56px preview gallery with play trigger, remove button, and remote gating", () => {
    const [remote, setRemote] = createSignal(false);
    const onRemoveAttachment = vi.fn();
    const imageAtt = {
      type: "uploaded_file" as const,
      id: "att-img",
      fileName: "dialog.png",
      mimeType: "image/png",
      size: 2048,
      path: "/Users/me/dialog.png",
      role: "image" as const,
    };
    const videoAtt = {
      type: "uploaded_file" as const,
      id: "att-vid",
      fileName: "clip.mp4",
      mimeType: "video/mp4",
      size: 1_572_864,
      path: "/Users/me/clip.mp4",
    };

    dispose = render(
      () => (
        <div data-host-id="">
          <ComposerAttachments
            remote={remote()}
            images={[]}
            attachments={[imageAtt, videoAtt]}
            profileInstructions={null}
            profileInstructionsSource={null}
            instructions={null}
            removable
            onRemoveImage={() => {}}
            onRemoveAttachment={onRemoveAttachment}
            onClearProfileInstructions={() => {}}
          />
        </div>
      ),
      document.body,
    );

    const playBtn = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Play clip.mp4"]',
    )!;
    expect(playBtn).not.toBeNull();
    expect(playBtn.dataset.mediaViewerVideoSrc).toBe("/local-video?path=%2FUsers%2Fme%2Fclip.mp4");
    expect(playBtn.dataset.mediaViewerVideoPath).toBe("/Users/me/clip.mp4");
    expect(playBtn.closest("[data-media-viewer-gallery]")).not.toBeNull();

    const gallery = collectMediaViewerGallery(playBtn);
    expect(gallery.index).toBe(1);
    expect(gallery.items).toHaveLength(2);
    expect(gallery.items[0]?.kind).toBe("image");
    expect(gallery.items[1]).toMatchObject({
      kind: "video",
      src: "/local-video?path=%2FUsers%2Fme%2Fclip.mp4",
      alt: "clip.mp4",
      file: { path: "/Users/me/clip.mp4", origin: LOCAL_FILE_ORIGIN },
    });

    setRemote(true);
    flush();
    expect(document.body.querySelector('button[aria-label="Play clip.mp4"]')).toBeNull();

    setRemote(false);
    flush();
    expect(document.body.querySelector('button[aria-label="Play clip.mp4"]')).not.toBeNull();

    document.body.querySelector<HTMLButtonElement>('button[aria-label="Remove clip.mp4"]')!.click();
    expect(onRemoveAttachment).toHaveBeenCalledWith(videoAtt);
  });
});

describe("ComposerAttachments FileChip FLIP removal", () => {
  it("runs FLIP on remaining FileChips after user removal and skips FLIP on external sync updates", () => {
    const fileA = {
      type: "uploaded_file" as const,
      id: "f-a",
      fileName: "alpha.txt",
      mimeType: "text/plain",
      size: 120,
      path: "/tmp/alpha.txt",
    };
    const fileB = {
      type: "uploaded_file" as const,
      id: "f-b",
      fileName: "beta.txt",
      mimeType: "text/plain",
      size: 240,
      path: "/tmp/beta.txt",
    };
    const fileC = {
      type: "uploaded_file" as const,
      id: "f-c",
      fileName: "gamma.txt",
      mimeType: "text/plain",
      size: 360,
      path: "/tmp/gamma.txt",
    };
    const [files, setFiles] = createSignal([fileA, fileB, fileC]);
    const origAnimate = Element.prototype.animate;
    const animated: Element[] = [];
    Element.prototype.animate = function (this: Element) {
      animated.push(this);
      return { currentTime: 0, onfinish: null, cancel() {} } as unknown as Animation;
    };
    const rectSpy = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        if (!this.hasAttribute("data-flip-key")) return new DOMRect();
        const siblings = [...(this.parentElement?.querySelectorAll("[data-flip-key]") ?? [])];
        const idx = siblings.indexOf(this);
        return idx < 0 ? new DOMRect() : new DOMRect(idx * 100, 0, 90, 28);
      });

    try {
      dispose = render(
        () => (
          <ComposerAttachments
            images={[]}
            attachments={files()}
            profileInstructions={null}
            profileInstructionsSource={null}
            instructions={null}
            removable
            onRemoveImage={() => {}}
            onRemoveAttachment={(att) => setFiles((prev) => prev.filter((item) => item !== att))}
            onClearProfileInstructions={() => {}}
          />
        ),
        document.body,
      );

      setFiles([fileA, fileB, fileC]);
      flush();
      expect(animated).toHaveLength(0);

      document.body
        .querySelector<HTMLButtonElement>('button[aria-label="Remove alpha.txt"]')!
        .click();
      expect(animated).toHaveLength(2);
      expect(animated.map((el) => el.textContent)).toEqual(["beta.txt 240 B", "gamma.txt 360 B"]);

      animated.length = 0;
      setFiles([fileC]);
      flush();
      expect(animated).toHaveLength(0);
    } finally {
      rectSpy.mockRestore();
      Element.prototype.animate = origAnimate;
    }
  });

  it("keeps imageAttachment nodes and focus across cloned updates via Keyed", () => {
    const makeImage = (fileName: string) => ({
      type: "uploaded_file" as const,
      id: "att-img-stable",
      fileName,
      mimeType: "image/png",
      size: 2048,
      path: "/Users/me/shot.png",
      role: "image" as const,
    });
    const [imageAttachments, setImageAttachments] = createSignal([makeImage("shot.png")]);

    dispose = render(
      () => (
        <ComposerAttachments
          images={[]}
          attachments={imageAttachments()}
          profileInstructions={null}
          profileInstructionsSource={null}
          instructions={null}
          removable
          onRemoveImage={() => {}}
          onRemoveAttachment={() => {}}
          onClearProfileInstructions={() => {}}
        />
      ),
      document.body,
    );

    const removeBtn = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove shot.png"]',
    )!;
    removeBtn.focus();
    expect(document.activeElement).toBe(removeBtn);

    setImageAttachments([makeImage("shot-renamed.png")]);
    flush();
    expect(
      document.body.querySelector<HTMLButtonElement>(
        'button[aria-label="Remove shot-renamed.png"]',
      ),
    ).toBe(removeBtn);
    expect(document.activeElement).toBe(removeBtn);
  });

  it("omits fork chat_history transcripts only when hideForkTranscript is enabled and keeps restored transcripts removable otherwise", () => {
    const forkAtt = {
      type: "text" as const,
      mimeType: "text/plain" as const,
      contextKind: "chat_history",
      title: "Chat history",
      text: "User: hi\nAssistant: hello",
    };
    const pastedAtt = {
      type: "text" as const,
      mimeType: "text/plain" as const,
      title: "Pasted notes",
      text: "Important details",
    };
    const uploadedAtt = {
      type: "uploaded_file" as const,
      id: "doc-1",
      fileName: "spec.md",
      mimeType: "text/markdown",
      size: 2048,
      path: "/tmp/spec.md",
    };

    const [hideForkTranscript, setHideForkTranscript] = createSignal(true);
    const [attachments, setAttachments] = createSignal<
      Array<typeof forkAtt | typeof pastedAtt | typeof uploadedAtt>
    >([forkAtt]);
    const onRemoveAttachment = vi.fn();

    dispose = render(
      () => (
        <ComposerAttachments
          hideForkTranscript={hideForkTranscript()}
          images={[]}
          attachments={attachments()}
          profileInstructions={null}
          profileInstructionsSource={null}
          instructions={null}
          removable
          onRemoveImage={() => {}}
          onRemoveAttachment={onRemoveAttachment}
          onClearProfileInstructions={() => {}}
        />
      ),
      document.body,
    );

    expect(document.body.textContent).toBe("");
    expect(document.body.querySelector("[data-flip-key]")).toBeNull();

    setAttachments([forkAtt, pastedAtt, uploadedAtt]);
    flush();
    expect(document.body.textContent).not.toContain("Transcript");
    expect(document.body.textContent).not.toContain("Chat history");
    expect(document.body.textContent).toContain("Pasted notes");
    expect(document.body.textContent).toContain("spec.md");

    const removeFile = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove spec.md"]',
    )!;
    removeFile.focus();
    const updated = { ...uploadedAtt, fileName: "updated.md" };
    setAttachments([forkAtt, pastedAtt, updated]);
    flush();
    expect(document.activeElement).toBe(removeFile);
    expect(removeFile.getAttribute("aria-label")).toBe("Remove updated.md");
    removeFile.click();
    expect(onRemoveAttachment).toHaveBeenCalledWith(updated);

    setHideForkTranscript(false);
    flush();
    expect(document.body.textContent).toContain("Transcript");
    const removeTranscript = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove Transcript"]',
    )!;
    expect(removeTranscript).not.toBeNull();
    removeTranscript.click();
    expect(onRemoveAttachment).toHaveBeenCalledWith(forkAtt);
  });
});

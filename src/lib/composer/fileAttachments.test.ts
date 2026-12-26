import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n/runtime";
import {
  attachFiles,
  attachImages,
  cancelUpload,
  describeFileRejection,
  dragCarriesFiles,
  hasPendingUploads,
  isFileNameListing,
  isUploadPending,
  MAX_UPLOAD_FILE_BYTES,
  orderFileEntries,
  partitionFiles,
  readPastedFiles,
  removeAttachment,
  removeImage,
  type FileDraft,
} from "./fileAttachments";
import { describeQueueAttachment } from "./queue";
import type { RenDaemonClient } from "../daemon/daemon";
import { must } from "../../test/assert";

type UploadResult = Awaited<ReturnType<RenDaemonClient["uploadFile"]>>;
type UploadInput = Parameters<RenDaemonClient["uploadFile"]>[0];

const file = (name: string, type = "text/plain", body = "data") =>
  new File([body], name, { type, lastModified: Date.UTC(2026, 11, 14) });
const oversized = (name: string) => ({ name, type: "", size: MAX_UPLOAD_FILE_BYTES + 1 }) as File;
const uploaded = (id: string, fileName: string, mimeType = "text/plain"): UploadResult => ({
  requestId: id,
  error: null,
  file: {
    type: "uploaded_file",
    id,
    fileName,
    mimeType,
    size: 4,
    path: `/uploads/${id}/${fileName}`,
  },
});
const started = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const drafts: Record<string, FileDraft> = {};
  const read = (id: string) =>
    drafts[id] ?? { images: [], attachments: [], uploads: [], error: null };
  const target = (id: string) => ({
    update: (fn: (d: FileDraft) => FileDraft) => {
      drafts[id] = fn(read(id));
    },
    isPending: (uploadId: string) => isUploadPending(read(id), uploadId),
  });
  const calls: Array<{
    input: UploadInput;
    resolve: (r: UploadResult) => void;
    reject: (e: Error) => void;
  }> = [];
  const client = {
    uploadFile: (input: UploadInput) =>
      new Promise<UploadResult>((resolve, reject) => calls.push({ input, resolve, reject })),
  };
  const names = (id: string) =>
    read(id).attachments.map((a) => (a.type === "uploaded_file" ? a.fileName : a.type));
  return { read, target, calls, client, names };
}

describe("fileAttachments", () => {
  it("partitions files, enforces 25 MB limit, and detects file drags/pastes/Finder name listings", () => {
    const { images, others } = partitionFiles([
      file("shot.png", "image/png"),
      file("spec.pdf", "application/pdf"),
      file("Makefile", ""),
    ]);
    expect([images.map((f) => f.name), others.map((f) => f.name)]).toEqual([
      ["shot.png"],
      ["spec.pdf", "Makefile"],
    ]);
    expect([
      describeFileRejection({ name: "empty.txt", size: 0 }),
      describeFileRejection({ name: "big.zip", size: MAX_UPLOAD_FILE_BYTES + 1 }),
    ]).toEqual([null, "big.zip exceeds the 25 MB limit"]);
    expect([
      dragCarriesFiles({ types: ["Files"] }),
      dragCarriesFiles({ types: ["text/plain"] }),
      dragCarriesFiles({ types: [], items: [{ kind: "file" }] as unknown as DataTransferItemList }),
    ]).toEqual([true, false, true]);
    const pdf = file("spec.pdf", "application/pdf");
    expect(
      readPastedFiles({
        files: [] as unknown as FileList,
        items: [{ kind: "file", getAsFile: () => pdf }] as unknown as DataTransferItemList,
      }),
    ).toEqual([pdf]);
    expect([
      isFileNameListing("spec.pdf\r\nnotes.md", [pdf, file("notes.md")]),
      isFileNameListing("See assets/image.png", [file("image.png", "image/png")]),
    ]).toEqual([true, false]);
  });

  it("uploads per thread, handles remove/cancel mid-flight and mid-read, and reports failed uploads", async () => {
    const { read, target, calls, client, names } = setup();
    const slowReads: Array<(b: ArrayBuffer) => void> = [];
    const slow = (n: string) =>
      Object.assign(file(n), {
        arrayBuffer: () => new Promise<ArrayBuffer>((r) => slowReads.push(r)),
      });
    const d1 = attachFiles(client, [slow("a.log"), slow("b.log")], target("a"));
    target("a").update((d) => cancelUpload(d, must(read("a").uploads[0]).id));
    slowReads.forEach((r) => r(new ArrayBuffer(1)));
    await started();
    expect(calls.map((c) => c.input.fileName)).toEqual(["b.log"]);
    must(calls[0]).resolve(uploaded("u-b", "b.log"));
    await d1;
    expect(names("a")).toEqual(["b.log"]);
    target("a").update((d) => removeAttachment(d, must(d.attachments[0])));
    expect(names("a")).toEqual([]);

    const d2 = attachFiles(
      client,
      [oversized("big.zip"), file("x.log"), file("y.log")],
      target("a"),
    );
    await started();
    must(calls[1]).reject(new Error("boom"));
    must(calls[2]).resolve({ requestId: "r", file: null, error: "Disk full" });
    await d2;
    expect(hasPendingUploads(read("a"))).toBe(false);
    expect(read("a").error?.split("; ").sort()).toEqual([
      "Couldn't upload x.log: boom",
      "Couldn't upload y.log: Disk full",
      "big.zip exceeds the 25 MB limit",
    ]);
  });

  describe("images", () => {
    class InstantFileReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL(blob: File) {
        void blob.text().then((text) => {
          if (text === "unreadable") {
            this.onerror?.();
            return;
          }
          this.result = `data:${blob.type};base64,${btoa(text)}`;
          this.onload?.();
        });
      }
    }
    beforeEach(() => vi.stubGlobal("FileReader", InstantFileReader));
    afterEach(() => vi.unstubAllGlobals());

    it("previews images, drops removed in-flight uploads, and reports unreadable/oversized/disconnected errors", async () => {
      const { read, target, calls, client } = setup();
      const png = (n: string, body = "png") => file(n, "image/png", body);
      const done = attachImages(
        client,
        [png("a.png"), png("b.png"), png("bad.png", "unreadable")],
        target("t"),
      );
      await started();
      target("t").update((d) => removeImage(d, must(d.images[0]).id));
      must(calls[0]).resolve(uploaded("u1", "a.png", "image/png"));
      must(calls[1]).resolve(uploaded("u2", "b.png", "image/png"));
      await done;
      expect([read("t").images.map((i) => i.uploaded?.id), read("t").error]).toEqual([
        ["u2"],
        "Couldn't read bad.png.",
      ]);

      await attachImages(null, [png("off.png")], target("t2"));
      expect(read("t2")).toMatchObject({
        images: [],
        error: "Couldn't upload off.png: Not connected",
      });
    });
  });

  it("keeps unnamed file upload metadata language-independent across locales", async () => {
    const { read, target, calls, client } = setup();
    try {
      const switched = await setLocale("en-XA");
      expect(switched.ok).toBe(true);
      const pending = attachFiles(client, [file("", "text/plain", "hello")], target("unnamed"));
      expect(read("unnamed").uploads[0]?.fileName).toBe("");
      await started();
      expect(calls[0]?.input.fileName).toBe("attachment");
      must(calls[0]).resolve(uploaded("u-empty", "attachment"));
      await pending;
      const settled = must(read("unnamed").attachments[0]);
      expect(settled.type === "uploaded_file" ? settled.fileName : null).toBe("");
      const pseudoLabel = describeQueueAttachment(settled).label;
      expect(pseudoLabel).not.toBe("attachment");
      expect(pseudoLabel).not.toBe("Attached file");
      await setLocale("en");
      expect(describeQueueAttachment(settled).label).toBe("Attached file");
    } finally {
      await setLocale("en");
    }
  });

  it("preserves original insertion order across out-of-order concurrent upload settlement", async () => {
    const { read, target, calls, client, names } = setup();
    const pending = attachFiles(client, [file("first.txt"), file("second.txt")], target("t"));
    await started();
    expect(calls.map((c) => c.input.fileName)).toEqual(["first.txt", "second.txt"]);

    must(calls[1]).resolve(uploaded("u2", "second.txt"));
    await started();

    const mid = orderFileEntries(read("t").attachments, read("t").uploads).map((entry) =>
      entry.kind === "upload"
        ? `upload:${entry.upload.fileName}`
        : `att:${entry.attachment.type === "uploaded_file" ? entry.attachment.fileName : ""}`,
    );
    expect(mid).toEqual(["upload:first.txt", "att:second.txt"]);

    must(calls[0]).resolve(uploaded("u1", "first.txt"));
    await pending;
    expect(names("t")).toEqual(["first.txt", "second.txt"]);
  });
});

import { describe, expect, it } from "vitest";
import { imageAttachment, pdfUpload } from "../../test/attachments.fixtures";
import { messageSendOptions } from "./images";
import { parseUserFiles } from "../timeline/timeline";

describe("message send options", () => {
  it("sends a direct message's images as image uploads ahead of its files, never inline", () => {
    const shot = imageAttachment();
    const pdf = pdfUpload();
    const options = messageSendOptions("m1", false, [shot], [pdf]);
    expect(options).toEqual({ messageId: "m1", attachments: [shot.uploaded, pdf] });
    expect(options).not.toHaveProperty("images");
    expect(parseUserFiles(options.attachments)).toEqual([
      {
        id: "f1",
        path: pdf.path,
        fileName: "spec.pdf",
        mimeType: "application/pdf",
        size: 10,
        kind: "file",
      },
    ]);
  });

  it("queues a message with the same image uploads", () => {
    const shot = imageAttachment();
    expect(messageSendOptions("m2", true, [shot], [])).toEqual({
      messageId: "m2",
      activeTurnBehavior: "queue",
      attachments: [shot.uploaded],
    });
  });

  it("leaves out an image still uploading and sends nothing extra for a text-only message", () => {
    expect(messageSendOptions("m4", false, [{ ...imageAttachment(), uploaded: null }], [])).toEqual(
      {
        messageId: "m4",
      },
    );
  });
});

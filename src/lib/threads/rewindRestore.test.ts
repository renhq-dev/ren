import { describe, expect, it } from "vitest";
import { EMPTY_DRAFT, mergeSentMessage, type ThreadDraft } from "../composer/composerDrafts";
import { readyFiles } from "../composer/fileAttachments";
import { messageSendOptions } from "../composer/images";
import type { QueueAttachment } from "../composer/queue";
import { rewoundMessage } from "./threadActions";
import { toTimelineItem } from "../timeline/timeline";

const alpha = { id: "agent-alpha" };
const wireText = "Ask [@Alpha](thread://agent-alpha) to check the chart";
const shot = {
  type: "uploaded_file",
  id: "img-1",
  fileName: "chart.png",
  mimeType: "image/png",
  size: 2048,
  path: "/uploads/img-1.png",
  role: "image",
};
const report = {
  type: "uploaded_file",
  id: "file-1",
  fileName: "report.pdf",
  mimeType: "application/pdf",
  size: 4096,
  path: "/uploads/file-1.pdf",
};
const pasted = { type: "text", mimeType: "text/plain", title: "Logs", text: "boom" };
const issue = {
  type: "forge_issue",
  mimeType: "application/ren-forge-issue",
  forge: "github",
  number: 7,
  title: "Crash",
  url: "https://github.com/o/r/issues/7",
};

const sentRow = (fields: Record<string, unknown>) =>
  toTimelineItem(
    { type: "user_message", text: wireText, messageId: "m1", ...fields },
    "k1",
    undefined,
    { epoch: "e", seqStart: 3 },
  );

const restore = (
  draft: ThreadDraft,
  fields: Record<string, unknown>,
  mode: "conversation" | "both" | "files" = "conversation",
) => {
  const message = rewoundMessage(sentRow(fields), mode);
  return message && mergeSentMessage(draft, message, [alpha]);
};

describe("rewind restore", () => {
  it("puts the rewound text, mention, and every sent attachment into an empty draft that resends them unchanged", () => {
    const sent = [shot, report, pasted, issue];
    const restored = restore(EMPTY_DRAFT, { attachments: sent });

    expect(restored?.selectFrom).toBeNull();
    expect(restored?.draft.text).toBe("Ask @Alpha to check the chart");
    expect(restored?.draft.mentions).toEqual([
      expect.objectContaining({ start: 4, end: 10, label: "Alpha", threadId: "agent-alpha" }),
    ]);
    expect(restored?.draft.attachments).toEqual(sent);
    const files = restored && readyFiles(restored.draft);
    if (!files) throw new Error("Rewound files must be ready to send");
    const { images, attachments } = files;
    expect(messageSendOptions("resend", false, images, attachments).attachments).toEqual(sent);
  });

  it("restores the same message for thread-and-files rewinds", () => {
    expect(restore(EMPTY_DRAFT, { attachments: [report] }, "both")?.draft.attachments).toEqual([
      report,
    ]);
  });

  it("appends after an existing draft without dropping its text or attachments", () => {
    const draft: ThreadDraft = {
      ...EMPTY_DRAFT,
      text: "Keep this  ",
      attachments: [report as QueueAttachment],
    };
    const restored = restore(draft, { attachments: [shot, report] });

    expect(restored?.draft.text).toBe("Keep this\n\nAsk @Alpha to check the chart");
    expect(restored?.draft.mentions).toEqual([
      expect.objectContaining({ start: 15, end: 21, threadId: "agent-alpha" }),
    ]);
    expect(restored?.draft.attachments).toEqual([report, shot]);
    expect(restored?.selectFrom).toBe("Keep this\n\n".length);
  });

  it("leaves the composer alone for files-only rewinds", () => {
    expect(
      restore({ ...EMPTY_DRAFT, text: "Keep this" }, { attachments: [shot] }, "files"),
    ).toBeNull();
  });
});

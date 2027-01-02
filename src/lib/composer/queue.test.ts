import { describe, expect, it } from "vitest";
import type { ThreadQueueItem } from "../daemon/domain";
import {
  buildOptimisticQueueAttachments,
  canRoundTripEdit,
  describeQueueAttachment,
  extractUploadedImageRefs,
  formatBytes,
  isVideoQueueAttachment,
  landsAsUserMessage,
  mergeQueueAttachments,
  queuedThreadMessage,
  sameQueue,
  type QueueAttachment,
} from "./queue";
import { threadMessagePreview, threadSenderName } from "../timeline/turnCards";

const mkItem = (overrides: Partial<ThreadQueueItem> = {}): ThreadQueueItem => ({
  id: "q1",
  seq: 1,
  enqueuedAt: "2026-12-14T00:00:00.000Z",
  text: "follow up",
  sender: { kind: "user" },
  held: false,
  state: "queued",
  ...overrides,
});
const IMG: QueueAttachment = {
  type: "uploaded_file",
  id: "f-img",
  fileName: "screenshot.png",
  mimeType: "image/png",
  size: 24_576,
  path: "/Users/dev/.ren-daemon/uploads/screenshot.png",
  role: "image",
};
const PDF: QueueAttachment = {
  type: "uploaded_file",
  id: "f-pdf",
  fileName: "spec.pdf",
  mimeType: "application/pdf",
  size: 1_572_864,
  path: "/Users/dev/.ren-daemon/uploads/spec.pdf",
};
const VID: QueueAttachment = {
  type: "uploaded_file",
  id: "f-vid",
  fileName: "recording.mp4",
  mimeType: "video/mp4",
  size: 2_097_152,
  path: "/Users/dev/.ren-daemon/uploads/recording.mp4",
};
const SENDER = "f84e0ba7-38ff-460e-b5e6-c3814fab8bd3";

describe("queue helpers", () => {
  it("gates round-trip editing and compares attachments, held, and providerSwitch in sameQueue", () => {
    expect([
      canRoundTripEdit(mkItem()),
      canRoundTripEdit(mkItem({ text: "", attachments: [PDF] })),
      canRoundTripEdit(mkItem({ text: "   ", attachments: [] })),
      canRoundTripEdit(mkItem({ state: "dispatching" })),
      canRoundTripEdit(mkItem({ sender: { kind: "agent_message", agentId: "x" } })),
      canRoundTripEdit(mkItem({ providerSwitch: { provider: "claude" } })),
    ]).toEqual([true, true, false, false, false, false]);
    expect([
      sameQueue([mkItem({ attachments: [IMG] })], [mkItem({ attachments: [IMG] })]),
      sameQueue([mkItem({ attachments: [IMG] })], [mkItem({ attachments: [IMG, PDF] })]),
      sameQueue(
        [mkItem({ providerSwitch: { provider: "codex", modeId: "auto" } })],
        [mkItem({ providerSwitch: { provider: "codex", modeId: "full-access" } })],
      ),
    ]).toEqual([true, false, false]);
  });

  it("describes attachments, blocks remote image paths from hitting /local-image, and merges/extracts images", () => {
    expect(describeQueueAttachment(IMG)).toMatchObject({
      kind: "image",
      imageSrc: "/local-image?path=%2FUsers%2Fdev%2F.ren-daemon%2Fuploads%2Fscreenshot.png",
    });
    expect(describeQueueAttachment(IMG, true)).toEqual({
      kind: "image",
      label: "screenshot.png",
      sizeLabel: "24 KB",
    });
    expect([
      isVideoQueueAttachment(VID),
      isVideoQueueAttachment(IMG),
      isVideoQueueAttachment(PDF),
    ]).toEqual([true, false, false]);
    expect(describeQueueAttachment(VID)).toMatchObject({
      kind: "video",
      label: "recording.mp4",
      sizeLabel: "2.0 MB",
      videoSrc: "/local-video?path=%2FUsers%2Fdev%2F.ren-daemon%2Fuploads%2Frecording.mp4",
    });
    expect(describeQueueAttachment(VID, true)).toEqual({
      kind: "video",
      label: "recording.mp4",
      sizeLabel: "2.0 MB",
    });
    expect(describeQueueAttachment(PDF)).toEqual({
      kind: "file",
      label: "spec.pdf",
      sizeLabel: "1.5 MB",
    });
    expect([formatBytes(0), formatBytes(-1)]).toEqual(["0 B", undefined]);
    expect(
      describeQueueAttachment({
        type: "text",
        mimeType: "text/plain",
        contextKind: "chat_history",
        title: "Chat",
        text: "x".repeat(14 * 1024),
      }),
    ).toMatchObject({ kind: "text", label: "Transcript", sizeLabel: "14 KB" });

    expect(mergeQueueAttachments([IMG], [IMG, PDF])).toHaveLength(2);
    const opt = buildOptimisticQueueAttachments(
      [
        {
          id: "local-1",
          path: "data:image/png;base64,abc",
          fileName: "shot.png",
          mimeType: "image/png",
        },
      ],
      [IMG, PDF],
    );
    expect(extractUploadedImageRefs(opt).map((r) => r.id)).toEqual(["local-1", "f-img"]);
  });

  it("reads agent notices from their structured fields, scopes sender IDs to owning host, and leaves user messages editable", () => {
    type Notice = Extract<NonNullable<ThreadQueueItem["sender"]>, { kind: "agent_notification" }>;
    const notice = (sender: Omit<Notice, "kind" | "agentId">) =>
      queuedThreadMessage(
        mkItem({
          text: "Agent text for the model",
          sender: { kind: "agent_notification", agentId: SENDER, ...sender },
        }),
      );
    const finished = notice({
      serverId: "srv_1",
      title: "captain",
      event: "finished",
      body: "**Folded** ok.",
    })!;
    expect([finished.event, finished.senderTitle, threadMessagePreview(finished.text)]).toEqual([
      "finished",
      "captain",
      "Folded ok.",
    ]);
    expect(notice({ event: "errored", canceled: true, body: "" })).toMatchObject({
      event: "canceled",
      text: "",
    });
    expect(notice({ event: "permission-required", body: "Allow?" })).toMatchObject({
      event: "needs_input",
      text: "Allow?",
    });
    expect(notice({ event: "finished" })?.text).toBe("Agent text for the model");
    const archived = notice({ title: SENDER, event: "closed", body: "Archived." })!;
    expect([archived.event, threadSenderName(archived)]).toEqual(["closed", "Another thread"]);

    const from = (serverId?: string) =>
      mkItem({
        text: "Done",
        sender: { kind: "agent_message", agentId: SENDER, serverId, title: "ops" },
      });
    expect([
      queuedThreadMessage(from("srv_self"), "srv_gpu", null)?.senderId,
      queuedThreadMessage(from("srv_self"), "srv_gpu", "srv_self")?.senderId,
      queuedThreadMessage(from("srv_ci"), "srv_gpu", "srv_self")?.senderId,
      queuedThreadMessage(from(), "srv_gpu", "srv_self")?.senderId,
    ]).toEqual([null, SENDER, `srv_ci:${SENDER}`, `srv_gpu:${SENDER}`]);
    expect(sameQueue([from("srv_ci")], [from("srv_gpu")])).toBe(false);

    expect(queuedThreadMessage(mkItem({ text: `Agent ${SENDER} (ops) finished.` }))).toBeNull();
    expect([
      landsAsUserMessage(mkItem()),
      landsAsUserMessage(
        mkItem({ sender: { kind: "agent_message", agentId: SENDER, title: "ops" } }),
      ),
    ]).toEqual([true, false]);
  });
});

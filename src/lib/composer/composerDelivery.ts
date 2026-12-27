import { batch, createSignal, useContext } from "solid-js";
import { hostIdFromKey, PrimaryHostContext } from "../daemon/hostRef";
import { rebaseThreadLinksForHost } from "../daemon/threadLinks";
import { restoreRejectedSend, trimWithMentions, type ThreadDraft } from "./composerDrafts";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { hasPendingUploads } from "./fileAttachments";
import { imagePreviewRefs, messageSendOptions } from "./images";
import { serializeMentionsForWire } from "./mentions";
import type { HarnessSelection } from "../harnesses/models";
import type { OptimisticStore } from "./optimistic";
import {
  isAgentProviderSwitchError,
  isDaemonConnectionError,
  type RenDaemonClient,
} from "../daemon/client";
import type { PromptRequest } from "./prompts";
import { extractUploadedImageRefs } from "./queue";
import type { HarnessDraftPref } from "../sidebar/sidebar";
import {
  buildSwitchPayload,
  describePlanProblem,
  type SendState,
  type TransferPlan,
} from "./pendingHarnessSwitch";
import { parseUserFiles } from "../timeline/timeline";

export type DeliveryMode = "send" | "queue";

export interface DeliveryRequest {
  client: Pick<RenDaemonClient, "switchAgentProvider" | "sendAgentMessage">;
  threadId: string;
  mode: DeliveryMode;
  draft: ThreadDraft;
  reading: boolean;
  plan: TransferPlan | null;
  pendingHarnessSwitch: () => HarnessSelection | null;
  prompts: readonly PromptRequest[];
  running: boolean;
}

interface DeliveryOps {
  optimistic: Pick<
    OptimisticStore,
    | "startSend"
    | "ackSend"
    | "rejectSend"
    | "confirmMessages"
    | "startQueue"
    | "ackQueue"
    | "dismissQueue"
    | "rejectQueue"
  >;
  updateDraft: (id: string, updater: (cur: ThreadDraft) => ThreadDraft) => void;
  setError: (id: string, message: string | null) => void;
  clearCarriedOptions: () => void;
  clearPendingHarnessSwitch: (id: string, expected: HarnessSelection) => void;
  onHarnessSwitched: (harnessId: string, pref: HarnessDraftPref) => void;
  onEngage: (id: string) => void;
  onAccepted: (id: string) => void;
  onRejected: (id: string) => void;
}

export function deliveryPlan(
  plan: TransferPlan | null,
  prompts: readonly PromptRequest[],
): TransferPlan | null {
  return prompts.length > 0 ? null : plan;
}

export function createComposerDelivery(ops: DeliveryOps) {
  const primaryHostId = useContext(PrimaryHostContext);
  const [sendingByThread, setSendingByThread] = createSignal<Record<string, SendState>>({});
  const sendState = (id: string | null): SendState => sendingByThread()[id ?? ""] ?? "idle";

  const send = async (
    client: DeliveryRequest["client"],
    targetId: string,
    text: string,
    options?: {
      mode: DeliveryMode;
      running: boolean;
      steersPrompt: boolean;
      images: ThreadDraft["images"];
      attachments: ThreadDraft["attachments"];
      switchPayload: ReturnType<typeof buildSwitchPayload> | undefined;
    },
  ) => {
    const messageId = crypto.randomUUID();
    const {
      mode = "send",
      running,
      steersPrompt,
      images: attached = [],
      attachments: attachedFiles = [],
      switchPayload,
    } = options ?? {};
    const uploadedPreviewImages = imagePreviewRefs(attached);
    const combinedPreviewImages = [
      ...(uploadedPreviewImages ?? []),
      ...extractUploadedImageRefs(attachedFiles),
    ];

    const queuedMessage = {
      id: messageId,
      threadId: targetId,
      text,
      images: uploadedPreviewImages,
      attachments: attachedFiles.length > 0 ? attachedFiles : undefined,
      ...(switchPayload ? { providerSwitch: switchPayload } : {}),
    };

    if (mode === "send") {
      const files = parseUserFiles(attachedFiles);
      ops.optimistic.startSend({
        id: messageId,
        threadId: targetId,
        item: {
          key: `user:${messageId}`,
          type: "user_message",
          messageId,
          clientMessageId: messageId,
          timestamp: new Date().toISOString(),
          text,
          ...(combinedPreviewImages.length > 0 ? { images: combinedPreviewImages } : {}),
          ...(files ? { files } : {}),
        },
        startWorking: !running,
      });
    } else {
      ops.optimistic.startQueue(queuedMessage);
    }

    const sharedSendOptions = messageSendOptions(
      messageId,
      mode === "queue",
      attached,
      attachedFiles,
    );

    try {
      const wireText = rebaseThreadLinksForHost(text, primaryHostId(), hostIdFromKey(targetId));
      const receipt = switchPayload
        ? await client.switchAgentProvider(targetId, {
            ...switchPayload,
            text: wireText,
            ...sharedSendOptions,
          })
        : await client.sendAgentMessage(targetId, wireText, {
            ...sharedSendOptions,
            ...(mode === "send" || steersPrompt ? { activeTurnBehavior: "steer" as const } : {}),
          });
      const queued = receipt.deliveryStatus === "queued";

      if (mode === "send") {
        if (queued) {
          batch(() => {
            ops.optimistic.confirmMessages(targetId, [messageId]);
            ops.optimistic.startQueue(queuedMessage);
            ops.optimistic.ackQueue(targetId, messageId);
          });
        } else {
          ops.optimistic.ackSend(targetId, messageId);
        }
      } else if (queued) {
        ops.optimistic.ackQueue(targetId, messageId);
      } else {
        ops.optimistic.dismissQueue(targetId, messageId);
      }

      return null;
    } catch (err) {
      if (mode === "send") {
        ops.optimistic.rejectSend(targetId, messageId);
      } else {
        ops.optimistic.rejectQueue(targetId, messageId);
      }
      return {
        err,
        messageId,
        message: errorText(err, { fallback: t("composer.error.sendFailed") }),
      };
    }
  };

  const deliver = async (req: DeliveryRequest): Promise<void> => {
    const { client, threadId: targetId, draft: snapshot } = req;
    if (sendState(targetId) !== "idle" || req.reading) return;
    if (hasPendingUploads(snapshot)) return;
    const shown = trimWithMentions(snapshot.text, snapshot.mentions);
    const text = serializeMentionsForWire(shown.text, shown.mentions).trim();
    const attached = snapshot.images;
    const attachedFiles = snapshot.attachments;
    if (!text && attached.length === 0 && attachedFiles.length === 0) return;

    const pending = req.prompts;
    const steersPrompt = pending.length > 0;
    const plan = deliveryPlan(req.plan, pending);
    const problem = plan && describePlanProblem(plan);
    if (problem) {
      ops.setError(targetId, problem);
      return;
    }
    ops.onEngage(targetId);

    const switchPayload = plan ? buildSwitchPayload(plan.target) : undefined;
    if (plan?.target.carriesOptions) ops.clearCarriedOptions();
    const pendingHarnessSwitch = req.pendingHarnessSwitch();
    const mode = plan?.delivery === "queue" ? "queue" : req.mode;

    ops.onAccepted(targetId);
    setSendingByThread((prev) => ({ ...prev, [targetId]: switchPayload ? "switch" : "ordinary" }));
    ops.updateDraft(targetId, (cur) => ({
      ...cur,
      text: "",
      mentions: [],
      images: [],
      attachments: [],
      error: null,
      rejectedSend: null,
    }));

    try {
      const failure = await send(client, targetId, text, {
        mode,
        running: req.running,
        steersPrompt,
        images: attached,
        attachments: attachedFiles,
        switchPayload,
      });
      if (failure) {
        const { err, messageId, message } = failure;
        if (
          pendingHarnessSwitch &&
          isAgentProviderSwitchError(err) &&
          err.agent &&
          err.agent.provider === pendingHarnessSwitch.provider
        ) {
          ops.clearPendingHarnessSwitch(targetId, pendingHarnessSwitch);
        }
        const sent = {
          text: shown.text,
          mentions: shown.mentions,
          images: attached,
          attachments: attachedFiles,
          ...(isDaemonConnectionError(err) ? { messageId } : {}),
        };
        ops.updateDraft(targetId, (cur) => restoreRejectedSend(cur, sent, message));
        ops.onRejected(targetId);
        return;
      }

      if (pendingHarnessSwitch && switchPayload) {
        ops.clearPendingHarnessSwitch(targetId, pendingHarnessSwitch);
        const {
          provider: harnessId,
          model,
          thinkingOptionId: reasoningId,
          modeId: permissionId,
        } = switchPayload;
        ops.onHarnessSwitched(harnessId, {
          ...(model ? { modelId: model } : {}),
          thinkingOptionId: reasoningId,
          modeId: permissionId,
        });
      }
    } finally {
      setSendingByThread((prev) => ({ ...prev, [targetId]: "idle" }));
    }
  };

  const sendingText = new Set<string>();
  const sendText = async (client: DeliveryRequest["client"], threadId: string, text: string) => {
    if (sendingText.has(threadId)) throw new Error(t("composer.error.alreadySending"));
    const trimmed = text.trim();
    if (!trimmed) return;
    sendingText.add(threadId);
    try {
      ops.onEngage(threadId);
      const failure = await send(client, threadId, trimmed);
      if (failure) throw new Error(failure.message);
    } finally {
      sendingText.delete(threadId);
    }
  };

  return { sendState, deliver, sendText };
}

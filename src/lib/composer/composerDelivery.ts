import { batch, createSignal, useContext } from "solid-js";
import { hostIdFromKey, PrimaryHostContext } from "../daemon/hostRef";
import { rebaseThreadLinksForHost } from "../daemon/threadLinks";
import {
  EMPTY_DRAFT,
  restoreRejectedSend,
  trimWithMentions,
  type ThreadDraft,
} from "./composerDrafts";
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

  const deliver = async (req: DeliveryRequest): Promise<void> => {
    const { client, threadId: targetId, draft: snapshot } = req;
    if (sendState(targetId) !== "idle" || req.reading) return;
    if (hasPendingUploads(snapshot)) return;
    const shown = trimWithMentions(snapshot.text, snapshot.mentions);
    const text = serializeMentionsForWire(shown.text, shown.mentions).trim();
    const attached = snapshot.images;
    const attachedFiles = snapshot.attachments;
    if (!text && attached.length === 0 && attachedFiles.length === 0) return;

    const messageId = crypto.randomUUID();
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
        startWorking: !req.running,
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
      let deliveryStatus: "queued" | undefined;
      if (switchPayload) {
        const res = await client.switchAgentProvider(targetId, {
          ...switchPayload,
          text: wireText,
          ...sharedSendOptions,
        });
        deliveryStatus = res.deliveryStatus;
      } else {
        const receipt = await client.sendAgentMessage(targetId, wireText, {
          ...sharedSendOptions,
          ...(mode === "send" || steersPrompt ? { activeTurnBehavior: "steer" as const } : {}),
        });
        deliveryStatus = receipt.deliveryStatus === "queued" ? "queued" : undefined;
      }

      if (mode === "send") {
        if (deliveryStatus === "queued") {
          batch(() => {
            ops.optimistic.confirmMessages(targetId, [messageId]);
            ops.optimistic.startQueue(queuedMessage);
            ops.optimistic.ackQueue(targetId, messageId);
          });
        } else {
          ops.optimistic.ackSend(targetId, messageId);
        }
      } else if (deliveryStatus === "queued") {
        ops.optimistic.ackQueue(targetId, messageId);
      } else {
        ops.optimistic.dismissQueue(targetId, messageId);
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
    } catch (err) {
      if (mode === "send") {
        ops.optimistic.rejectSend(targetId, messageId);
      } else {
        ops.optimistic.rejectQueue(targetId, messageId);
      }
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
      const msg = errorText(err, { fallback: t("composer.error.sendFailed") });
      ops.updateDraft(targetId, (cur) => restoreRejectedSend(cur, sent, msg));
      ops.onRejected(targetId);
    } finally {
      setSendingByThread((prev) => ({ ...prev, [targetId]: "idle" }));
    }
  };

  return { sendState, deliver };
}

type TextSenderOps = Pick<DeliveryOps, "optimistic" | "onEngage">;

export function createTextSender(ops: TextSenderOps) {
  const failures = new Map<string, string>();
  const fail = (id: string, message: string | null) => {
    if (message) failures.set(id, message);
  };
  const delivery = createComposerDelivery({
    get optimistic() {
      return ops.optimistic;
    },
    updateDraft: (id, update) => fail(id, update(EMPTY_DRAFT).error ?? null),
    setError: fail,
    clearCarriedOptions: () => {},
    clearPendingHarnessSwitch: () => {},
    onHarnessSwitched: () => {},
    onEngage: (id) => ops.onEngage(id),
    onAccepted: () => {},
    onRejected: () => {},
  });

  return async (
    client: DeliveryRequest["client"],
    threadId: string,
    text: string,
  ): Promise<void> => {
    if (delivery.sendState(threadId) !== "idle")
      throw new Error(t("composer.error.alreadySending"));
    failures.delete(threadId);
    await delivery.deliver({
      client,
      threadId,
      mode: "send",
      draft: { ...EMPTY_DRAFT, text },
      reading: false,
      plan: null,
      pendingHarnessSwitch: () => null,
      prompts: [],
      running: false,
    });
    const failure = failures.get(threadId);
    failures.delete(threadId);
    if (failure) throw new Error(failure);
  };
}

import type { PromptPredictionEntry } from "@ren/protocol/ren/prompt-predictions";

export interface LatestReply {
  threadId: string;
  turnKey: string;
}

interface ReplyItem {
  type: string;
  text?: string;
  epoch?: string;
  seqEnd?: number;
  seqStart?: number;
}

export function predictionTurnKey(
  epoch: string | undefined,
  seqEnd: number | undefined,
): string | null {
  if (!epoch || typeof seqEnd !== "number" || !Number.isFinite(seqEnd)) return null;
  return `${epoch}:${seqEnd}`;
}

export function findLatestReply(threadId: string, items: readonly ReplyItem[]): LatestReply | null {
  const reply = items.findLast(
    (item) =>
      item.type === "user_message" || (item.type === "assistant_message" && item.text?.trim()),
  );
  if (reply?.type !== "assistant_message") return null;
  const turnKey = predictionTurnKey(reply.epoch, reply.seqEnd ?? reply.seqStart);
  return turnKey ? { threadId, turnKey } : null;
}

export function predictionFor(
  reply: LatestReply | null,
  entry: PromptPredictionEntry | undefined,
): string | null {
  return reply && entry?.turnKey === reply.turnKey ? (entry.predictions[0] ?? null) : null;
}

export function arePromptPredictionsOn(config: {
  ren?: { promptPredictions?: { enabled?: boolean } };
}): boolean {
  return config.ren?.promptPredictions?.enabled === true;
}

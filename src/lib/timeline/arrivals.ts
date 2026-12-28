import { isPrWakeMessage } from "../prWatch/prWatchCore";
import type { TimelineItem } from "./timeline";
import { isChapterItem, isNoticeItem, type TimelineBlock } from "./turns";

export type ArrivalMotion = "lift" | "handoff" | "settle" | "materialize";

type ArrivalItem = Pick<
  TimelineItem,
  "key" | "type" | "clientMessageId" | "messageId" | "threadMessage"
>;

const FRESH_SEND_MS = 1_000;

export function arrivalMotion(
  item: Pick<TimelineItem, "type" | "messageId" | "threadMessage">,
): ArrivalMotion | null {
  if (isPrWakeMessage(item)) return "settle";
  if (item.type === "user_message") return "lift";
  if (item.type === "tool_call" && item.threadMessage) return "lift";
  return null;
}

function isUserSend(item: Pick<TimelineItem, "type" | "messageId">): boolean {
  return item.type === "user_message" && !isPrWakeMessage(item);
}

export function liveBlockMotion(block: TimelineBlock): ArrivalMotion | null {
  if (block.kind === "steps" || block.item.type === "assistant_message") return "materialize";
  return isChapterItem(block.item) || isNoticeItem(block.item) ? "settle" : null;
}

export function createLiveCommit() {
  let open = false;
  return {
    begin: () => {
      open = true;
    },
    end: () => {
      open = false;
    },
    motionFor: (block: TimelineBlock): ArrivalMotion | null =>
      open ? liveBlockMotion(block) : null,
  };
}

function identities(item: ArrivalItem): string[] {
  const ids = [item.key];
  if (item.type !== "user_message") return ids;
  for (const id of [item.clientMessageId, item.messageId]) {
    if (id) ids.push(`user:${id}`);
  }
  return ids;
}

export function findArrivals<T extends ArrivalItem>(
  known: Iterable<ArrivalItem>,
  incoming: readonly T[],
): T[] {
  if (!incoming.some((item) => arrivalMotion(item))) return [];
  const seen = new Set<string>();
  for (const item of known) for (const id of identities(item)) seen.add(id);
  const arrivals: T[] = [];
  for (const item of incoming) {
    if (!arrivalMotion(item)) continue;
    const ids = identities(item);
    if (ids.some((id) => seen.has(id))) continue;
    for (const id of ids) seen.add(id);
    arrivals.push(item);
  }
  return arrivals;
}

type LiveLanding<T> = { kind: "scroll"; item: T } | { kind: "glide" } | { kind: "follow" };

interface PromotedLanding<T> {
  landed: T | null;
  replacedKeys: ReadonlySet<string>;
}

export function planLiveLanding<T extends ArrivalItem>(
  arrivals: readonly T[],
  view: { atLatest: boolean; stuck: boolean },
  matchPromoted: (sent: readonly T[]) => PromotedLanding<T> | null,
): LiveLanding<T> {
  const sentItems = arrivals.filter(isUserSend);
  const match = sentItems.length > 0 ? matchPromoted(sentItems) : null;
  if (match?.landed) return { kind: "scroll", item: match.landed };
  const sent = sentItems.findLast((item) => !match?.replacedKeys.has(item.key));
  if (sent && view.atLatest) return { kind: "scroll", item: sent };
  const incoming = arrivals.some((item) => !isUserSend(item) && arrivalMotion(item) !== null);
  if (incoming && view.stuck) return { kind: "glide" };
  return { kind: "follow" };
}

export function createFreshKeys(
  ttlMs = FRESH_SEND_MS,
  now: () => number = () => performance.now(),
) {
  const fresh = new Map<string, number>();
  return {
    add(key: string) {
      const time = now();
      for (const [id, until] of fresh) {
        if (until < time) fresh.delete(id);
      }
      fresh.set(key, time + ttlMs);
    },
    take(key: string): boolean {
      const until = fresh.get(key);
      if (until === undefined) return false;
      fresh.delete(key);
      return now() <= until;
    },
  };
}

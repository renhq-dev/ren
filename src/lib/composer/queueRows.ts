export type QueueExit = "launch" | "withdraw" | "remove";

interface QueueDeckCard<T> {
  item: T;
  index: number;
  depth: 0 | 1 | 2;
  isFront: boolean;
  isPeek: boolean;
}

interface QueueDeckState<T> {
  total: number;
  expanded: boolean;
  collapsed: boolean;
  peekCount: 0 | 1 | 2;
  peekPaddingPx: 0 | 6 | 12;
  cards: QueueDeckCard<T>[];
}

export interface QueueItemExit<T> {
  id: string;
  item: T;
  exit: QueueExit;
}

interface QueueIntents {
  intend: (id: string, exit: QueueExit) => void;
  forget: (id: string) => void;
  clear: () => void;
  map: Map<string, QueueExit>;
}

export function classifyQueueExit(
  id: string,
  leadId: string | null,
  intent: QueueExit | undefined,
): QueueExit {
  return intent ?? (id === leadId ? "launch" : "remove");
}

export function resolveQueueDeck<T>(items: readonly T[], expanded: boolean): QueueDeckState<T> {
  const total = items.length;
  if (total === 0) {
    return {
      total: 0,
      expanded: false,
      collapsed: false,
      peekCount: 0,
      peekPaddingPx: 0,
      cards: [],
    };
  }
  if (total === 1) {
    return {
      total: 1,
      expanded: false,
      collapsed: false,
      peekCount: 0,
      peekPaddingPx: 0,
      cards: items[0] ? [{ item: items[0], index: 0, depth: 0, isFront: true, isPeek: false }] : [],
    };
  }
  if (!expanded) {
    const peekCount = total >= 3 ? 2 : 1;
    const peekPaddingPx = peekCount === 2 ? 12 : 6;
    const visible = items.slice(0, peekCount + 1);
    return {
      total,
      expanded: false,
      collapsed: true,
      peekCount,
      peekPaddingPx,
      cards: visible.map((item, index) => ({
        item,
        index,
        depth: index as 0 | 1 | 2,
        isFront: index === 0,
        isPeek: index > 0,
      })),
    };
  }
  return {
    total,
    expanded: true,
    collapsed: false,
    peekCount: 0,
    peekPaddingPx: 0,
    cards: items.map((item, index) => ({
      item,
      index,
      depth: 0,
      isFront: index === 0,
      isPeek: false,
    })),
  };
}

export function diffQueueItems<T extends { id: string }>(
  prev: readonly T[],
  next: readonly T[],
  intents: Map<string, QueueExit>,
): { enteredIds: Set<string>; exited: QueueItemExit<T>[] } {
  const prevIds = new Set(prev.map((item) => item.id));
  const nextIds = new Set(next.map((item) => item.id));
  const leadId = prev[0]?.id ?? null;
  const enteredIds = new Set<string>();
  const exited: QueueItemExit<T>[] = [];
  for (const item of next) {
    if (!prevIds.has(item.id)) enteredIds.add(item.id);
  }
  for (const item of prev) {
    if (!nextIds.has(item.id)) {
      exited.push({
        id: item.id,
        item,
        exit: classifyQueueExit(item.id, leadId, intents.get(item.id)),
      });
      intents.delete(item.id);
    }
  }
  return { enteredIds, exited };
}

export function createQueueIntents(): QueueIntents {
  const map = new Map<string, QueueExit>();
  return {
    intend: (id, exit) => {
      map.set(id, exit);
    },
    forget: (id) => {
      map.delete(id);
    },
    clear: () => {
      map.clear();
    },
    map,
  };
}

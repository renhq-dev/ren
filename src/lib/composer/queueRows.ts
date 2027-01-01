export type QueueExit = "launch" | "withdraw" | "remove";

export function resolveQueueDeck<T>(items: readonly T[], expanded: boolean) {
  const total = items.length;
  const mode = total < 2 ? "flat" : expanded ? "expanded" : "collapsed";
  return { total, mode, cards: mode === "collapsed" ? items.slice(0, 3) : items } as const;
}

export function diffQueueItems(
  prev: readonly { id: string }[],
  next: readonly { id: string }[],
  intents: Map<string, QueueExit>,
) {
  const prevIds = new Set(prev.map((item) => item.id));
  const nextIds = new Set(next.map((item) => item.id));
  const enteredIds = new Set<string>();
  for (const id of nextIds) {
    if (!prevIds.has(id)) enteredIds.add(id);
  }
  const exited: { id: string; exit: QueueExit }[] = [];
  for (const { id } of prev) {
    if (nextIds.has(id)) continue;
    const exit = intents.get(id) ?? (id === prev[0]?.id ? "launch" : "remove");
    exited.push({ id, exit });
    intents.delete(id);
  }
  return { enteredIds, exited };
}

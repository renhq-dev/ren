import { createSignal, flush } from "solid-js";
import { expect, it, vi } from "vitest";
import { rowText, makeTimelineEntry, makeTimelinePage } from "./builders";
import { runSeeded, type SeededPrng } from "./prng";
import { disposers, drain, EPOCH, mount } from "./timelineSession";
import { createOptimisticStore } from "../lib/composer/optimistic";
import type { DaemonConnState } from "../lib/daemon/daemon";
import type { TimelineRetirement } from "../lib/timeline/timeline";
import { readCachedTimeline } from "../lib/timeline/timelineCache";

function history(id: string) {
  const rows = Array.from({ length: 180 }, (_, i) =>
    makeTimelineEntry(i + 1, { type: "user_message", text: `${id}-${i + 1}` }),
  );
  return { id, rows, seq: rows.length, retirements: [] as TimelineRetirement[] };
}

async function exercise(rng: SeededPrng) {
  const threads = [history(`${rng.seed}-a`), history(`${rng.seed}-b`)];
  let current = threads[0]!;
  const optimistic = createOptimisticStore();
  disposers.push(optimistic.dispose);
  const [connState, setConnState] = createSignal<DaemonConnState>("connected");
  const t = mount(current.id, { connState, optimistic });
  const { session } = t;
  const pending: (() => void)[] = [];
  const snapshot = async () => {
    await drain();
    for (const request of t.requests.splice(0)) {
      const { rows, seq, retirements } = threads.find((h) => h.id === request.threadId)!;
      const { cursor, limit } = request.opts;
      const before = cursor ? rows.filter((r) => r.seqStart < cursor.seq) : rows;
      const entries = before.slice(-limit);
      const page = makeTimelinePage(entries, {
        agent: { status: "idle" },
        startCursor: entries.length ? { epoch: EPOCH, seq: entries[0]!.seqStart } : null,
        hasOlder: before.length > entries.length,
        window: { maxSeq: seq },
        retirements: [...retirements],
      });
      pending.push(() => request.respond(page));
    }
  };
  const respond = () => pending.splice(rng.int(pending.length), 1)[0]!();
  const settle = async () => {
    for (const sub of t.subs) sub.ready.resolve();
    await snapshot();
    while (pending.length) {
      respond();
      await snapshot();
    }
    t.flushFrames();
  };
  const sub = () => t.subs.at(-1)!;
  const prompt = (queued: boolean) => {
    const { id: threadId, rows } = current;
    const seq = ++current.seq;
    const id = `${threadId}-${seq}`;
    if (queued) {
      optimistic.startQueue({ threadId, id, text: id });
      flush();
      const item = optimistic.queueFor(threadId).at(-1)!;
      const send = optimistic.startSendNow({ threadId, item, delayMs: 0, startWorking: false });
      send.settle({
        kind: "result",
        result: { promoted: true, dispatchedIds: [id] },
        serverItemState: "queued",
      });
      optimistic.syncQueueSnapshot(threadId, []);
      optimistic.confirmQueueIds(threadId, [id]);
    }
    const item = { type: "user_message" as const, text: id, clientMessageId: id };
    rows.push(makeTimelineEntry(seq, item));
    t.live(seq, item);
    sub().emit({ type: "turn_started" });
  };
  const stream = (online = true) => {
    const { rows, id } = current;
    const last = rows.at(-1);
    const seq = ++current.seq;
    const start =
      last?.item.type === "assistant_message" && last.seqEnd === seq - 1 ? last.seqStart : seq;
    const item = {
      type: "assistant_message" as const,
      text: `${id}-${seq}`,
      messageId: String(start),
    };
    if (last?.item.type === "assistant_message" && start !== seq) {
      rows[rows.length - 1] = makeTimelineEntry(
        start,
        { ...item, text: last.item.text + item.text },
        seq,
      );
    } else {
      rows.push(makeTimelineEntry(start, item));
    }
    if (online) t.live(seq, item, start);
  };
  const rewind = () => {
    const { rows, retirements } = current;
    if (!rows.length) return;
    const target =
      rows.length - 1 - rng.int(rng.bool(0.125) ? rows.length : Math.min(rows.length, 12));
    const cut = rows.findLastIndex((r, i) => i <= target && r.item.type === "user_message");
    if (cut < 0) return;
    const retireFromSeq = rows.splice(cut)[0]!.seqStart;
    const retirement = { seq: ++current.seq, retireFromSeq };
    retirements.push(retirement);
    sub().emit({ type: "rewind", ...retirement });
  };
  const check = (step: number) => {
    const anchors = new Set(current.rows.map((row) => row.seqStart));
    const cache = readCachedTimeline(current.id);
    expect(
      cache?.items.every((item) => anchors.has(item.seqStart!)) ?? true,
      `cached rows at step ${step}`,
    ).toBe(true);
    const items = session.items();
    const id = session.renderedThreadId();
    expect(new Set(items.map((i) => i.key)).size, `unique keys at step ${step}`).toBe(items.length);
    expect(
      items.every(
        (row, i) =>
          rowText(row)?.startsWith(id + "-") && (!i || row.seqStart! > items[i - 1]!.seqEnd!),
      ),
      `thread and sequence order at step ${step}`,
    ).toBe(true);
    const echoes = new Set(
      items.map((item) => item.type === "user_message" && item.clientMessageId),
    );
    const pendingMessages =
      session.ready() && !session.switching() ? optimistic.messagesFor(id) : [];
    expect(
      pendingMessages.some((m) => echoes.has(m.id)),
      `echo confirmation at step ${step}`,
    ).toBe(false);
  };
  const older = () => {
    void session.loadOlder();
  };
  const actions: Array<() => void | Promise<void>> = [
    () => {
      current = rng.pick(threads);
      t.setThreadId(current.id);
    },
    () => {
      t.reconnect();
    },
    () => {
      setConnState("reconnecting");
      flush();
      stream(false);
      setConnState("connected");
      flush();
      sub().emit({ type: "subscription_restored" });
    },
    () => {
      t.resync();
    },
    () => sub().emit({ type: "turn_completed", nextTurnPending: rng.bool() }),
    rewind,
    older,
    older,
    () => prompt(true),
    () => prompt(false),
    stream,
    stream,
    stream,
    () => {
      if (pending.length) respond();
    },
    settle,
  ];
  await settle();
  for (let step = 0; step < 120; step++) {
    await rng.pick(actions)();
    if (rng.bool(0.75)) sub().ready.resolve();
    await snapshot();
    if (pending.length && rng.bool()) respond();
    await snapshot();
    if (rng.bool()) t.flushFrames();
    check(step);
  }
  await settle();
  for (let i = 0; i < 20 && session.hasOlder(); i++) {
    void session.loadOlder();
    await settle();
  }
  expect([
    session.renderedThreadId(),
    session.ready(),
    session.hasOlder(),
    session.behind(),
    session.loadingOlder(),
  ]).toEqual([current.id, true, false, false, false]);
  expect(session.items().map((row) => [row.seqStart, row.seqEnd, row.type, rowText(row)])).toEqual(
    current.rows.map(({ seqStart, seqEnd, item }) => [
      seqStart,
      seqEnd,
      item.type,
      "text" in item ? item.text : undefined,
    ]),
  );
}

it.each(Array.from({ length: 8 }, (_, i) => 12001 + i))(
  "reconciles session interleavings for seed %i",
  async (seed) => {
    vi.useFakeTimers();
    await runSeeded("timelineSession", seed, exercise);
  },
);

import { describe, expect, it } from "vitest";
import type { AgentTimelineItem } from "@ren/protocol/agent-types";
import { makeToolCall } from "../../test/builders";
import { runSeeded, type SeededPrng } from "../../test/prng";
import {
  toTimelineItem,
  type TimelineItem,
  type TimelineRetirement,
  type UserImageRef,
} from "./timeline";
import {
  collectConfirmedMessageIds,
  filterTimelineOlderPrefix,
  findMatchedOptimisticIds,
  mergeOptimisticItems,
  mergeTimelineItem,
  mergeTimelineTailPage,
  pruneRetiredTimelineItems,
  reconcileTimelineItems,
  stripReplacedTimelineKeys,
} from "./timelineReconcile";
import {
  buildRowOffsets,
  computeLineRangeScrollTop,
  computeUniformVirtualWindow,
  computeVirtualWindow,
  DIFF_META_HEIGHT_PX,
  LINE_HEIGHT_PX,
  VIRTUAL_OVERSCAN_LINES,
} from "./virtualLines";

const ORACLE_SEEDS = Array.from({ length: 12 }, (_, i) => 0x51a0_0001 + i * 7919);
const RECONCILE_SEEDS = Array.from({ length: 12 }, (_, i) => 0x62b0_0001 + i * 6151);

function pickMaybe<T>(rng: SeededPrng, items: readonly (T | undefined)[]): T | undefined {
  return items[rng.int(items.length)];
}

function assertFuzz(condition: boolean, ctx: string, detail: string): void {
  if (!condition) {
    throw new Error(`Invariant failed (${ctx}): ${detail}`);
  }
}

interface OracleWindow {
  start: number;
  end: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  totalHeightPx: number;
  firstVisible: number;
  lastVisibleExclusive: number;
  clampedScroll: number;
  safeViewport: number;
  effectiveOverscan: number;
}

function naiveOffsetsOracle(heights: readonly number[]): number[] {
  const out = [0];
  let sum = 0;
  for (let i = 0; i < heights.length; i++) {
    sum += heights[i] ?? 0;
    out.push(sum);
  }
  return out;
}

function naiveVirtualWindowOracle(
  heights: readonly number[],
  scrollTop: number,
  viewportHeight: number,
  overscan?: number,
): OracleWindow {
  const count = heights.length;
  const rawOverscan = overscan ?? VIRTUAL_OVERSCAN_LINES;
  const effectiveOverscan = Math.max(0, Math.floor(rawOverscan));
  if (count === 0) {
    return {
      start: 0,
      end: 0,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: 0,
      firstVisible: 0,
      lastVisibleExclusive: 0,
      clampedScroll: 0,
      safeViewport: 0,
      effectiveOverscan,
    };
  }
  const offsets = naiveOffsetsOracle(heights);
  const totalHeightPx = offsets[count] ?? 0;
  const safeViewport = viewportHeight <= 0 ? 0 : viewportHeight;
  const maxTop = Math.max(0, totalHeightPx - safeViewport);
  const clampedScroll = scrollTop <= 0 ? 0 : Math.min(scrollTop, maxTop);

  let firstVisible = count;
  if (clampedScroll <= 0) {
    firstVisible = 0;
  } else if (clampedScroll < totalHeightPx) {
    for (let i = 0; i < count; i++) {
      if ((offsets[i + 1] ?? 0) > clampedScroll) {
        firstVisible = i;
        break;
      }
    }
  }

  let lastVisibleExclusive = count;
  if (firstVisible >= count) {
    lastVisibleExclusive = count;
  } else if (safeViewport <= 0) {
    lastVisibleExclusive = firstVisible + 1;
  } else {
    const bottomEdge = clampedScroll + safeViewport;
    lastVisibleExclusive = firstVisible + 1;
    for (let j = firstVisible + 1; j < count; j++) {
      if ((offsets[j] ?? 0) < bottomEdge) {
        lastVisibleExclusive = j + 1;
      } else {
        break;
      }
    }
  }

  const start = Math.max(0, firstVisible - effectiveOverscan);
  const end = Math.min(count, lastVisibleExclusive + effectiveOverscan);
  const topSpacerPx = offsets[start] ?? 0;
  const bottomSpacerPx = totalHeightPx - (offsets[end] ?? 0);

  return {
    start,
    end,
    topSpacerPx,
    bottomSpacerPx,
    totalHeightPx,
    firstVisible,
    lastVisibleExclusive,
    clampedScroll,
    safeViewport,
    effectiveOverscan,
  };
}

function assertNoDuplicateKeys(items: readonly TimelineItem[], ctx: string): void {
  const seen = new Set<string>();
  for (const [idx, item] of items.entries()) {
    assertFuzz(
      !seen.has(item.key),
      ctx,
      `duplicate key "${item.key}" at index=${idx} (total=${items.length})`,
    );
    seen.add(item.key);
  }
}

function makeSwitchRaw(): AgentTimelineItem {
  return {
    type: "provider_switch",
    fromProvider: "claude",
    toProvider: "codex",
    fromModel: "claude-opus-4-7",
    toModel: "gpt-6.3-astra",
    context: { includedItems: 4, truncated: false, charCount: 40, budgetChars: 400 },
  };
}

function randomTimelineItem(
  rng: SeededPrng,
  opts: {
    epoch: string;
    seq: number;
    callIds: readonly string[];
    userIds: readonly string[];
    msgIds: readonly string[];
    keyPool: readonly string[];
  },
): TimelineItem {
  const roll = rng.int(100);
  const seqStart = opts.seq;
  const seqEnd = seqStart + rng.int(3);
  const ts = `2026-12-26T00:${String(Math.floor(seqStart / 60) % 60).padStart(2, "0")}:${String(seqStart % 60).padStart(2, "0")}.000Z`;
  const fallbackKey =
    rng.bool(0.25) && opts.keyPool.length > 0
      ? rng.pick(opts.keyPool)
      : `${opts.epoch}:${seqStart}`;

  if (roll < 26) {
    const callId = rng.pick(opts.callIds);
    const status = rng.pick(["running", "completed", "failed"]);
    const detail = rng.bool(0.3)
      ? { type: "unknown", raw: seqStart }
      : { type: "shell", command: `cmd-${seqStart}` };
    const raw = makeToolCall(callId, {
      name: rng.pick(["Bash", "Read", "Edit"]),
      status,
      detail,
    });
    return toTimelineItem(raw, fallbackKey, ts, { epoch: opts.epoch, seqStart, seqEnd });
  }
  if (roll < 46) {
    const useStable = rng.bool(0.65);
    const cid = useStable ? rng.pick(opts.userIds) : undefined;
    const raw: AgentTimelineItem = {
      type: "user_message",
      text: `user-${seqStart}`,
      ...(cid ? { clientMessageId: cid, messageId: cid } : {}),
    };
    return toTimelineItem(raw, fallbackKey, ts, {
      epoch: opts.epoch,
      seqStart,
      seqEnd,
      rejected: rng.bool(0.15),
    });
  }
  if (roll < 66) {
    const raw: AgentTimelineItem = {
      type: "assistant_message",
      text: rng.bool(0.1) ? `[System Error] err-${seqStart}` : `reply-${seqStart}`,
      ...(rng.bool(0.6) ? { messageId: rng.pick(opts.msgIds) } : {}),
    };
    return toTimelineItem(raw, fallbackKey, ts, { epoch: opts.epoch, seqStart, seqEnd });
  }
  if (roll < 76) {
    return toTimelineItem({ type: "reasoning", text: `think-${seqStart}` }, fallbackKey, ts, {
      epoch: opts.epoch,
      seqStart,
      seqEnd,
    });
  }
  if (roll < 84) {
    return toTimelineItem(makeSwitchRaw(), fallbackKey, ts, {
      epoch: opts.epoch,
      seqStart,
      seqEnd: seqStart,
    });
  }
  if (roll < 92) {
    return toTimelineItem({ type: "error", message: `boom-${seqStart}` }, fallbackKey, ts, {
      epoch: opts.epoch,
      seqStart,
      seqEnd: seqStart,
    });
  }
  return toTimelineItem(
    { type: "notification", level: "info", message: `note-${seqStart}` },
    fallbackKey,
    ts,
    { epoch: opts.epoch, seqStart, seqEnd: seqStart },
  );
}

describe("virtualLines differential-oracle fuzz", () => {
  it("matches naive linear-scan oracle across randomized finite heights, scrollTops, viewports, and overscans", async () => {
    let totalChecks = 0;

    for (const seed of ORACLE_SEEDS) {
      await runSeeded("virtualLines-oracle", seed, (rng) => {
        const count = rng.pick([0, 1, 2, 3, 17, 64, 128, 250, rng.int(251)]);
        const heights = Array.from({ length: count }, () =>
          rng.bool(0.2) ? DIFF_META_HEIGHT_PX : rng.bool(0.65) ? LINE_HEIGHT_PX : 1 + rng.int(96),
        );
        const offsets = buildRowOffsets(heights);
        const expectedOffsets = naiveOffsetsOracle(heights);
        const expectedTotal = expectedOffsets[count] ?? 0;
        const baseCtx = `seed=${seed} count=${count}`;

        assertFuzz(
          offsets.length === expectedOffsets.length,
          baseCtx,
          `offset length ${offsets.length} != ${expectedOffsets.length}`,
        );
        for (let i = 0; i < expectedOffsets.length; i++) {
          assertFuzz(
            offsets[i] === expectedOffsets[i],
            baseCtx,
            `offsets[${i}]=${offsets[i]} != ${expectedOffsets[i]}`,
          );
          if (i > 0) {
            assertFuzz(
              (offsets[i] ?? 0) > (offsets[i - 1] ?? 0),
              baseCtx,
              `offsets not strictly monotonic at i=${i}`,
            );
          }
        }

        const specialScrolls = [0, -1, -500, expectedTotal, expectedTotal + 1, expectedTotal + 400];
        const randomScrolls = Array.from({ length: 10 }, () => {
          if (count === 0) return rng.next() * 200;
          const idx = rng.int(count);
          const rowStart = expectedOffsets[idx] ?? 0;
          const rowHeight = heights[idx] ?? LINE_HEIGHT_PX;
          return rng.bool(0.4) ? rowStart : rowStart + rng.next() * rowHeight;
        });

        for (const scrollTop of [...specialScrolls, ...randomScrolls]) {
          const viewportHeight = rng.pick([0, -20, 1, 19, 20, 185, 600, 1440, expectedTotal + 200]);
          const overscan = pickMaybe(rng, [undefined, 0, 1, 5, VIRTUAL_OVERSCAN_LINES, -3]);
          const ctx = `${baseCtx} scrollTop=${String(scrollTop)} vh=${String(viewportHeight)} overscan=${String(overscan)}`;
          totalChecks++;

          const actual = computeVirtualWindow({
            offsets,
            scrollTop,
            viewportHeight,
            ...(overscan !== undefined ? { overscan } : {}),
          });
          const oracle = naiveVirtualWindowOracle(heights, scrollTop, viewportHeight, overscan);

          assertFuzz(
            actual.start === oracle.start &&
              actual.end === oracle.end &&
              actual.topSpacerPx === oracle.topSpacerPx &&
              actual.bottomSpacerPx === oracle.bottomSpacerPx &&
              actual.totalHeightPx === oracle.totalHeightPx,
            ctx,
            `window mismatch actual=${JSON.stringify(actual)} oracle=${JSON.stringify(oracle)}`,
          );
          assertFuzz(
            0 <= actual.start && actual.start <= actual.end && actual.end <= count,
            ctx,
            `invalid bounds [${actual.start}, ${actual.end}) for count=${count}`,
          );
          assertFuzz(
            oracle.firstVisible - actual.start <= oracle.effectiveOverscan &&
              actual.end - oracle.lastVisibleExclusive <= oracle.effectiveOverscan,
            ctx,
            `overscan bound exceeded`,
          );

          if (count > 0 && oracle.safeViewport > 0 && oracle.clampedScroll < expectedTotal) {
            const bottom = oracle.clampedScroll + oracle.safeViewport;
            for (let row = 0; row < count; row++) {
              const rowTop = expectedOffsets[row] ?? 0;
              const rowBottom = expectedOffsets[row + 1] ?? 0;
              const visible = rowBottom > oracle.clampedScroll && rowTop < bottom;
              if (visible) {
                assertFuzz(
                  row >= actual.start && row < actual.end,
                  ctx,
                  `visible row ${row} [${rowTop},${rowBottom}) outside [${actual.start},${actual.end})`,
                );
              }
            }
          }
        }

        for (let s = 0; s < 8; s++) {
          const startLine = rng.pick([-5, 0, 1, 2, 1 + rng.int(Math.max(1, count + 50))]);
          const endLine = rng.pick([startLine - 3, startLine, startLine + rng.int(80)]);
          const viewportHeight = rng.pick([0, -10, 80, 600, 1400]);
          const rowHeight = pickMaybe(rng, [undefined, 16, LINE_HEIGHT_PX, DIFF_META_HEIGHT_PX]);
          const paddingTop = pickMaybe(rng, [undefined, 0, 12, 32]);
          const effRowHeight = rowHeight ?? LINE_HEIGHT_PX;
          const effPaddingTop = paddingTop ?? 0;
          const input = {
            startLine,
            endLine,
            viewportHeight,
            ...(rowHeight !== undefined ? { rowHeight } : {}),
            ...(paddingTop !== undefined ? { paddingTop } : {}),
          };
          const rangeCtx = `${baseCtx} range=(${startLine},${endLine}) vh=${String(viewportHeight)} rh=${effRowHeight} pt=${effPaddingTop}`;
          const got = computeLineRangeScrollTop(input);

          assertFuzz(
            Number.isFinite(got) && got >= 0,
            rangeCtx,
            `computeLineRangeScrollTop returned invalid ${got}`,
          );

          const clampedFirst = Math.max(0, startLine - 1);
          const clampedLast = Math.max(clampedFirst, endLine - 1);
          const targetTop = effPaddingTop + clampedFirst * effRowHeight;
          const targetSpan = (clampedLast - clampedFirst + 1) * effRowHeight;

          assertFuzz(
            got <= targetTop + 1e-9,
            rangeCtx,
            `scrollTop=${got} scrolled past targetTop=${targetTop}`,
          );

          if (endLine < startLine) {
            const single = computeLineRangeScrollTop({ ...input, endLine: startLine });
            assertFuzz(
              got === single,
              rangeCtx,
              `inverted range (${startLine},${endLine})=${got} != single-line=${single}`,
            );
          }

          const shifted = computeLineRangeScrollTop({
            ...input,
            startLine: startLine + 5,
            endLine: Math.max(startLine, endLine) + 5,
          });
          assertFuzz(
            shifted + 1e-9 >= got,
            rangeCtx,
            `non-monotonic scrollTop on shifted range: ${got} -> ${shifted}`,
          );

          const effViewport = Math.max(0, viewportHeight);
          if (effViewport >= effRowHeight) {
            assertFuzz(
              targetTop <= got + effViewport + 1e-9,
              rangeCtx,
              `targetTop=${targetTop} below viewport [${got}, ${got + effViewport}]`,
            );
            if (targetSpan < effViewport * 0.6 && got > 0) {
              assertFuzz(
                targetTop >= got - 1e-9 && targetTop + targetSpan <= got + effViewport + 1e-9,
                rangeCtx,
                `short range [${targetTop}, ${targetTop + targetSpan}] not contained in [${got}, ${got + effViewport}]`,
              );
            }
          }

          if (count > 0 && startLine >= 1 && startLine <= count && effViewport >= effRowHeight) {
            const uniformHeights = Array.from({ length: count }, () => effRowHeight);
            const uniformOffsets = buildRowOffsets(uniformHeights);
            const scroll = Math.max(0, got - effPaddingTop);
            const win = computeVirtualWindow({
              offsets: uniformOffsets,
              scrollTop: scroll,
              viewportHeight: effViewport,
              overscan: 0,
            });
            const uniformWin = computeUniformVirtualWindow({
              totalCount: count,
              scrollTop: scroll,
              viewportHeight: effViewport,
              rowHeight: effRowHeight,
              overscan: 0,
            });
            assertFuzz(
              uniformWin.start === win.start &&
                uniformWin.end === win.end &&
                uniformWin.topSpacerPx === win.topSpacerPx &&
                uniformWin.bottomSpacerPx === win.bottomSpacerPx &&
                uniformWin.totalHeightPx === win.totalHeightPx,
              rangeCtx,
              `uniform window ${JSON.stringify(uniformWin)} != offset window ${JSON.stringify(win)}`,
            );
            assertFuzz(
              clampedFirst >= win.start && clampedFirst < win.end,
              rangeCtx,
              `target row ${clampedFirst} not inside virtual window [${win.start}, ${win.end})`,
            );
          }
        }
      });
    }

    expect(totalChecks).toBe(ORACLE_SEEDS.length * 16);
  });
});

describe("timelineReconcile randomized fuzz", () => {
  it("preserves key uniqueness, provider-segment isolation, idempotence, and optimistic/confirmed invariants across seeded streams", async () => {
    let totalSteps = 0;

    for (const seed of RECONCILE_SEEDS) {
      await runSeeded("timelineReconcile", seed, (rng) => {
        const callIds = ["c1", "c2", "c3", "c4"];
        const userIds = ["u1", "u2", "u3", "u4"];
        const msgIds = ["m1", "m2", "m3"];
        const trace: string[] = [];

        let live: TimelineItem[] = [];
        let seq = 1;
        const keyPool: string[] = [];

        for (let step = 0; step < 30; step++) {
          totalSteps++;
          const epoch = rng.bool(0.9) ? "e1" : "e2";
          const incoming = randomTimelineItem(rng, {
            epoch,
            seq,
            callIds,
            userIds,
            msgIds,
            keyPool,
          });
          seq += rng.bool(0.2) ? 0 : 1 + rng.int(2);
          if (keyPool.length < 12) keyPool.push(incoming.key);

          const allowAppend = rng.bool(0.8);
          trace.push(`merge(${incoming.type},${incoming.key},${allowAppend})`);
          const ctx = `seed=${seed} step=${step} trace=${trace.slice(-6).join(",")}`;

          const next = mergeTimelineItem(live, incoming, allowAppend);
          assertNoDuplicateKeys(next, ctx);
          assertFuzz(
            next.length >= live.length && next.length <= live.length + 1,
            ctx,
            `unexpected length transition ${live.length} -> ${next.length}`,
          );

          if (incoming.type === "tool_call" && incoming.callId) {
            const remerged = mergeTimelineItem(next, incoming, allowAppend);
            assertNoDuplicateKeys(remerged, `${ctx} remerge-tool`);
            assertFuzz(
              JSON.stringify(remerged) === JSON.stringify(next),
              `${ctx} remerge-tool`,
              `re-merging identical tool_call diverged from first merge`,
            );
          }
          if (incoming.type === "user_message" && incoming.key.startsWith("user:")) {
            const remerged = mergeTimelineItem(next, incoming, allowAppend);
            assertNoDuplicateKeys(remerged, `${ctx} remerge-user`);
            assertFuzz(
              JSON.stringify(remerged) === JSON.stringify(next),
              `${ctx} remerge-user`,
              `re-merging identical user_message diverged from first merge`,
            );
          }

          live = next;
        }

        const traceSuffix = () => `trace=${trace.slice(-10).join(",")}`;
        trace.push("reconcile-self");
        const reconcileCtx = `seed=${seed} reconcile ${traceSuffix()}`;
        const reconciledSelf = reconcileTimelineItems(live, live);
        assertNoDuplicateKeys(reconciledSelf, reconcileCtx);
        assertFuzz(
          reconciledSelf.length === live.length,
          reconcileCtx,
          `self-reconcile length mismatch`,
        );
        for (let i = 0; i < live.length; i++) {
          assertFuzz(
            reconciledSelf[i] === live[i],
            reconcileCtx,
            `self-reconcile broke ref identity at i=${i}`,
          );
        }

        trace.push("reconcile-dupNext");
        const dupNext: TimelineItem[] = [];
        for (let i = 0; i < 20; i++) {
          const item = randomTimelineItem(rng, {
            epoch: rng.bool(0.85) ? "e1" : "e2",
            seq: 1 + rng.int(12),
            callIds,
            userIds,
            msgIds,
            keyPool,
          });
          dupNext.push(item);
          if (rng.bool(0.25)) dupNext.push({ ...item });
        }
        const once = reconcileTimelineItems(live, dupNext);
        assertNoDuplicateKeys(once, `seed=${seed} dupNext ${traceSuffix()}`);
        assertFuzz(
          once.length === dupNext.length,
          `seed=${seed} dupNext ${traceSuffix()}`,
          `length mismatch`,
        );
        const twice = reconcileTimelineItems(once, once);
        for (let i = 0; i < once.length; i++) {
          assertFuzz(
            twice[i] === once[i],
            `seed=${seed} idempotent ${traceSuffix()}`,
            `second reconcile not idempotent at i=${i}`,
          );
        }

        const pageMinSeq = rng.pick([0, 1, 5, 15, 30, 60]);
        const reset = rng.bool(0.2);
        const retirements: TimelineRetirement[] = rng.bool(0.5)
          ? [{ retireFromSeq: 3 + rng.int(10), seq: 20 + rng.int(30) }]
          : [];
        const tailCount = rng.int(15);
        const tailIncoming: TimelineItem[] = [];
        let tailSeq = Math.max(1, pageMinSeq);
        for (let idx = 0; idx < tailCount; idx++) {
          const item = randomTimelineItem(rng, {
            epoch: "e1",
            seq: tailSeq,
            callIds,
            userIds,
            msgIds,
            keyPool,
          });
          const adjusted: TimelineItem =
            item.type === "tool_call" && pageMinSeq > 2 && rng.bool(0.3)
              ? {
                  ...item,
                  seqStart: Math.max(1, pageMinSeq - 2),
                  seqEnd: Math.max(pageMinSeq, tailSeq),
                }
              : { ...item, seqEnd: Math.max(pageMinSeq, item.seqEnd ?? tailSeq) };
          tailIncoming.push(adjusted);
          tailSeq += 1 + rng.int(2);
        }
        trace.push(`tail(min=${pageMinSeq},reset=${reset ? 1 : 0},n=${tailCount})`);
        const tailCtx = `seed=${seed} tail pageMinSeq=${pageMinSeq} reset=${reset} ${traceSuffix()}`;
        const olderPrefix = filterTimelineOlderPrefix(
          live,
          tailIncoming,
          "e1",
          pageMinSeq,
          reset,
          retirements,
        );
        if (reset || pageMinSeq <= 0) {
          assertFuzz(olderPrefix.length === 0, tailCtx, `expected empty olderPrefix`);
        } else {
          const olderInEpoch = live.filter((item) => {
            if (
              item.epoch !== "e1" ||
              typeof item.seqEnd !== "number" ||
              item.seqEnd >= pageMinSeq
            ) {
              return false;
            }
            const anchor = typeof item.seqStart === "number" ? item.seqStart : item.seqEnd;
            return !(
              typeof anchor === "number" &&
              retirements.some((r) => anchor >= r.retireFromSeq && anchor < r.seq)
            );
          });
          let lastOlderSwitchIdx = -1;
          for (let i = 0; i < olderInEpoch.length; i++) {
            if (olderInEpoch[i]?.type === "provider_switch") lastOlderSwitchIdx = i;
          }
          const preSwitchOlderTools = olderInEpoch
            .slice(0, Math.max(0, lastOlderSwitchIdx))
            .filter((it) => it.type === "tool_call");
          for (const preTool of preSwitchOlderTools) {
            assertFuzz(
              olderPrefix.includes(preTool),
              tailCtx,
              `pre-switch older tool ${preTool.key} was wrongly dropped`,
            );
          }
          for (const item of olderPrefix) {
            assertFuzz(
              item.epoch === "e1" && typeof item.seqEnd === "number" && item.seqEnd < pageMinSeq,
              tailCtx,
              `olderPrefix leaked item ${item.key} epoch=${item.epoch} seqEnd=${item.seqEnd}`,
            );
            const anchor = typeof item.seqStart === "number" ? item.seqStart : item.seqEnd;
            for (const r of retirements) {
              assertFuzz(
                !(typeof anchor === "number" && anchor >= r.retireFromSeq && anchor < r.seq),
                tailCtx,
                `olderPrefix leaked retired item ${item.key} anchor=${anchor}`,
              );
            }
          }
        }

        const pruned = pruneRetiredTimelineItems(live, retirements);
        for (const item of pruned) {
          const anchor = typeof item.seqStart === "number" ? item.seqStart : item.seqEnd;
          for (const r of retirements) {
            assertFuzz(
              !(typeof anchor === "number" && anchor >= r.retireFromSeq && anchor < r.seq),
              `seed=${seed} prune ${traceSuffix()}`,
              `pruned kept retired item ${item.key}`,
            );
          }
        }

        const mergedTail = mergeTimelineTailPage(
          live,
          tailIncoming,
          "e1",
          pageMinSeq,
          reset,
          retirements,
        );
        assertNoDuplicateKeys(mergedTail, `${tailCtx} mergedTail`);
        const replayedTail = mergeTimelineTailPage(
          mergedTail,
          tailIncoming,
          "e1",
          pageMinSeq,
          reset,
          retirements,
        );
        assertNoDuplicateKeys(replayedTail, `${tailCtx} replayTail`);
        assertFuzz(
          replayedTail.length === mergedTail.length &&
            JSON.stringify(replayedTail) === JSON.stringify(mergedTail),
          `${tailCtx} replayTail`,
          `replaying mergeTimelineTailPage diverged: ${mergedTail.length} -> ${replayedTail.length}`,
        );

        trace.push("strip");
        const stripCtx = `seed=${seed} strip ${traceSuffix()}`;
        const olderChunk = live.slice(0, Math.floor(live.length / 2));
        const newerChunk = live.slice(Math.floor(live.length / 2));
        const stripped = stripReplacedTimelineKeys(olderChunk, newerChunk);
        const combined = reconcileTimelineItems(newerChunk, [...stripped, ...newerChunk]);
        assertNoDuplicateKeys(combined, `${stripCtx} combine`);
        assertFuzz(stripped.length <= olderChunk.length, stripCtx, `strip grew olderChunk`);

        const newerEpochsByCallId = new Map<string, Set<string | undefined>>();
        let sawNewerSwitch = false;
        for (const it of newerChunk) {
          if (it.type === "provider_switch") {
            sawNewerSwitch = true;
            continue;
          }
          if (!sawNewerSwitch && it.type === "tool_call" && it.callId) {
            const set = newerEpochsByCallId.get(it.callId) ?? new Set<string | undefined>();
            set.add(it.epoch);
            newerEpochsByCallId.set(it.callId, set);
          }
        }
        for (const it of olderChunk) {
          if (it.type === "tool_call" && it.callId && it.epoch) {
            const newerEpochs = newerEpochsByCallId.get(it.callId);
            const sameEpochMatch =
              newerEpochs !== undefined &&
              Array.from(newerEpochs).some((ep) => !ep || ep === it.epoch);
            if (!sameEpochMatch) {
              assertFuzz(
                stripped.includes(it),
                stripCtx,
                `tool ${it.key} (epoch=${it.epoch}) was wrongly stripped by another epoch`,
              );
            }
          }
        }

        trace.push("optimistic");
        const serverItems: TimelineItem[] = [];
        const usedServerUserIds = new Set<string>();
        for (let i = 0; i < 12; i++) {
          const kind = rng.int(4);
          if (kind === 0) {
            const id = `opt-${rng.int(6)}`;
            const attachClientId = !usedServerUserIds.has(id) && rng.bool(0.7);
            if (attachClientId) usedServerUserIds.add(id);
            const attachMsgId =
              !attachClientId && rng.bool(0.6) ? id : attachClientId ? id : `srv-${i}`;
            const images: UserImageRef[] | undefined = rng.bool(0.4)
              ? [{ id: `img-${i}`, path: `/server/${i}.png` }]
              : undefined;
            serverItems.push({
              key: attachClientId ? `user:${id}` : `e1:u:${i}`,
              type: "user_message",
              text: `msg-${i}`,
              ...(attachClientId ? { clientMessageId: id } : {}),
              messageId: attachMsgId,
              ...(rng.bool(0.25) ? { rejected: true } : {}),
              ...(images ? { images } : {}),
            });
          } else if (kind === 1) {
            serverItems.push({
              key: `e1:err:${i}`,
              type: "error",
              text: `err-${i}`,
            });
          } else if (kind === 2) {
            serverItems.push({
              key: `e1:asst:${i}`,
              type: "assistant_message",
              text: rng.bool(0.35) ? `[System Error] fail-${i}` : `ok-${i}`,
            });
          } else {
            serverItems.push({
              key: `call:c${i}`,
              type: "tool_call",
              callId: `c${i}`,
              name: "Bash",
              detail: { type: "shell", command: "ls" },
              status: "completed",
            });
          }
        }
        const pendingIds = ["opt-0", "opt-1", "opt-2", "opt-3", "opt-4", "opt-5", "opt-6"];
        const pending = pendingIds
          .filter(() => rng.bool(0.6))
          .map((id) => ({
            id,
            item: {
              key: `user:${id}`,
              type: "user_message",
              text: `pending-${id}`,
              clientMessageId: id,
            } satisfies TimelineItem,
          }));
        const previewMap = new Map<string, readonly UserImageRef[]>();
        for (const it of serverItems) {
          if (
            it.type === "user_message" &&
            it.images?.[0] &&
            (it.clientMessageId || it.messageId)
          ) {
            const pid = (it.clientMessageId ?? it.messageId)!;
            previewMap.set(pid, [{ id: it.images[0].id, path: `blob:local-${pid}` }]);
          }
        }
        const previewsFor = (id: string) => previewMap.get(id);

        const optCtx = `seed=${seed} optimistic ${traceSuffix()}`;
        assertNoDuplicateKeys(serverItems, `${optCtx} serverItems`);
        const matched = findMatchedOptimisticIds(serverItems, pending);
        const expectedMatched = pending
          .filter(({ id }) =>
            serverItems.some(
              (s) => s.type === "user_message" && (s.clientMessageId === id || s.messageId === id),
            ),
          )
          .map(({ id }) => id);
        assertFuzz(
          JSON.stringify(matched) === JSON.stringify(expectedMatched),
          optCtx,
          `matched=${JSON.stringify(matched)} != ${JSON.stringify(expectedMatched)}`,
        );

        const mergedOpt1 = mergeOptimisticItems(serverItems, pending, previewsFor);
        const mergedOpt2 = mergeOptimisticItems(serverItems, pending, previewsFor);
        assertNoDuplicateKeys(mergedOpt1, `${optCtx} mergedOpt`);
        const expectedUnmatched = pending.filter((p) => !expectedMatched.includes(p.id));
        assertFuzz(
          mergedOpt1.length === serverItems.length + expectedUnmatched.length,
          optCtx,
          `mergedOpt length ${mergedOpt1.length} != ${serverItems.length + expectedUnmatched.length}`,
        );
        for (let i = 0; i < expectedUnmatched.length; i++) {
          assertFuzz(
            mergedOpt1[serverItems.length + i] === expectedUnmatched[i]?.item,
            optCtx,
            `unmatched optimistic ordering broken at i=${i}`,
          );
        }
        for (let i = 0; i < serverItems.length; i++) {
          assertFuzz(
            mergedOpt1[i] === mergedOpt2[i],
            optCtx,
            `preview hydration broke ref stability at i=${i}`,
          );
        }

        const confirmed = collectConfirmedMessageIds(serverItems);
        const expectedConfirmed: string[] = [];
        for (let i = 0; i < serverItems.length; i++) {
          const item = serverItems[i]!;
          if (item.type !== "user_message" || item.rejected) continue;
          const nextItem = serverItems[i + 1];
          const rejectedFollowup =
            nextItem?.type === "error" ||
            (nextItem?.type === "assistant_message" && nextItem.text.startsWith("[System Error]"));
          if (rejectedFollowup) continue;
          if (item.clientMessageId) expectedConfirmed.push(item.clientMessageId);
          if (item.messageId && item.messageId !== item.clientMessageId) {
            expectedConfirmed.push(item.messageId);
          }
        }
        assertFuzz(
          JSON.stringify(confirmed) === JSON.stringify(expectedConfirmed),
          optCtx,
          `confirmed=${JSON.stringify(confirmed)} != ${JSON.stringify(expectedConfirmed)}`,
        );
      });
    }

    expect(totalSteps).toBe(RECONCILE_SEEDS.length * 30);
  });
});

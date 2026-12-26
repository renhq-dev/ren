import { describe, expect, it } from "vitest";
import { makeToolCall } from "../../test/builders";
import { runSeeded, type SeededPrng } from "../../test/prng";
import { isToolRunning, toTimelineItem, type TimelineItem } from "./timeline";
import {
  applyRenderedCounts,
  buildSearchPattern,
  collectSearchResults,
  findLocationItem,
  findTextMatches,
  nearestMatch,
  retainMatch,
  retryStep,
  stepMatch,
  type SearchLocation,
  type SearchMatch,
} from "./timelineSearch";
import { describeTool } from "./toolDescription";
import {
  deriveWorkingStatus,
  extractReasoningHeading,
  hasLoadingCompactionInTurn,
  isStreamingAssistantProse,
  runningTurnCommands,
  stepsGroupSummary,
  trailingAssistantProse,
} from "./turnStatus";
import { readToolImage, type TurnBoundary } from "./turns";

const SEARCH_SEEDS = Array.from({ length: 40 }, (_, i) => 0x8100_0001 + i * 7919);
const NAV_SEEDS = Array.from({ length: 35 }, (_, i) => 0x8200_0001 + i * 6271);
const TURN_SEEDS = Array.from({ length: 45 }, (_, i) => 0x8300_0001 + i * 5381);

const ADVERSARIAL_QUERIES = [
  "",
  "   ",
  "\t\n\r\u00a0\u2003\u3000\ufeff",
  ".",
  ".*",
  ".*+?^${}()|[]\\",
  "(((",
  ")))",
  "[[[",
  "\\",
  "\\\\",
  "$1",
  "$&",
  "$$",
  "^$",
  "(?:)",
  "a*",
  "a?",
  "😀",
  "🎉 🚀",
  "𠮷野家",
  "👨‍👩‍👧‍👦",
  "café\u0301",
  "a".repeat(64),
  "foo   bar\tbaz\nqux",
  "cost $5.00 [ok] (v2)",
  "foo/bar\\baz|qux",
  "\ud800",
] as const;

const TEXT_TOKENS = [
  "hello",
  "world",
  "deploy",
  "cost $5.00 [ok] (v2)",
  "foo/bar\\baz|qux",
  ".*+?^${}()|[]\\",
  "😀",
  "🎉",
  "🚀",
  "𠮷野家",
  "👨‍👩‍👧‍👦",
  "café\u0301",
  " ",
  "  ",
  "\n",
  "\t",
  "\u00a0",
  "",
  "aaa",
  "(((",
  "$1 $& $$",
] as const;

const ADVERSARIAL_PATTERNS: readonly RegExp[] = [
  /(?:)/g,
  /a*/g,
  /^/gm,
  /(?=a)/g,
  /foo/i,
  /deploy/,
  /\s*/gu,
];

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`searchAndTurnStatus fuzz invariant failed (${context}): ${detail}`);
  }
}

function isWellFormedUtf16(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
        continue;
      }
      return false;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

function generateChunks(rng: SeededPrng): string[] {
  const count = rng.int(10);
  const chunks: string[] = [];
  for (let i = 0; i < count; i++) {
    const parts = rng.int(4);
    let chunk = "";
    for (let j = 0; j < parts; j++) {
      chunk += rng.pick(TEXT_TOKENS);
    }
    chunks.push(chunk);
  }
  return chunks;
}

function generateQuery(rng: SeededPrng): string {
  if (rng.bool(0.55)) return rng.pick(ADVERSARIAL_QUERIES);
  const words = 1 + rng.int(4);
  const out: string[] = [];
  for (let i = 0; i < words; i++) {
    out.push(rng.pick(TEXT_TOKENS));
  }
  return out.join(rng.pick([" ", "  ", "\n", "\t", "\u00a0"]));
}

function flattenPoint(chunks: readonly string[], point: { chunk: number; offset: number }): number {
  let total = 0;
  for (let i = 0; i < point.chunk; i++) {
    total += chunks[i]?.length ?? 0;
  }
  return total + point.offset;
}

function generateRandomItem(rng: SeededPrng, index: number): TimelineItem {
  const seq = index + 1;
  const iso = new Date(Date.UTC(2026, 11, 26, 10, 0, seq)).toISOString();
  const meta = rng.bool(0.85) ? { epoch: "e1", seqStart: seq, seqEnd: seq } : undefined;
  const key = `k:${seq}`;
  const kind = rng.int(11);

  if (kind === 0) {
    return toTimelineItem(
      {
        type: "user_message",
        text: rng.pick(["hi", "steer this", "   ", "😀"]),
        messageId: `u${seq}`,
      },
      key,
      iso,
      meta,
    );
  }
  if (kind === 1) {
    const isToolImg = rng.bool(0.25);
    const text = isToolImg
      ? "![Image](file:///tmp/paseo-attachments/a.png)"
      : rng.pick(["Here is the answer.", "  \n ", "Working on it 😀", ""]);
    const messageId = isToolImg ? `tool-image:c${Math.max(1, seq - 1)}:0` : `a${seq}`;
    return toTimelineItem({ type: "assistant_message", text, messageId }, key, iso, meta);
  }
  if (kind === 2) {
    const reasoningText = rng.pick([
      "",
      "   ",
      "plain thoughts",
      "**Analyzing code**\nMore details",
      "**Working**",
      "**...**",
      "**First**\n\n**Second heading with 🎉 emoji**",
      `**${"a".repeat(42)}🎉tail**`,
      "## Checking tests\r\nbody",
      "### ab\r\n",
      `#### ${"x".repeat(60)}`,
      "**a**",
    ]);
    return toTimelineItem({ type: "reasoning", text: reasoningText }, key, iso, meta);
  }
  if (kind === 3 || kind === 4 || kind === 5) {
    const status = rng.pick(["running", "completed", "failed", "canceled"] as const);
    const toolFlavor = rng.int(6);
    if (toolFlavor === 0) {
      const cmd = rng.pick([
        "pnpm test",
        "cd /w && timeout -k 5s 60 pnpm run verify",
        "   ",
        "MCP Tool linear_get_issue",
        "echo 😀\nnext",
      ]);
      return toTimelineItem(
        makeToolCall(`c${seq}`, { name: "Bash", status, detail: { type: "shell", command: cmd } }),
        key,
        iso,
        meta,
      );
    }
    if (toolFlavor === 1) {
      return toTimelineItem(
        makeToolCall(`c${seq}`, {
          name: "terminal",
          status,
          detail: { type: "plain_text", label: rng.pick(["ls -la", "   ", "git status"]) },
        }),
        key,
        iso,
        meta,
      );
    }
    if (toolFlavor === 2) {
      return toTimelineItem(
        makeToolCall(`c${seq}`, {
          name: "Read",
          status,
          detail: { type: "read", filePath: "/w/src/app.ts" },
        }),
        key,
        iso,
        meta,
      );
    }
    if (toolFlavor === 3) {
      return toTimelineItem(
        makeToolCall(`c${seq}`, {
          name: "Edit",
          status,
          detail: { type: "edit", filePath: "/w/src/app.ts", unifiedDiff: "@@ -1 +1 @@\n-a\n+b\n" },
        }),
        key,
        iso,
        meta,
      );
    }
    if (toolFlavor === 4) {
      return toTimelineItem(
        makeToolCall(`c${seq}`, {
          name: "agent_message",
          status,
          agentMessage: { event: "message", sender: { id: "s1" }, text: "ping" },
        }),
        key,
        iso,
        meta,
      );
    }
    return toTimelineItem(
      makeToolCall(`c${seq}`, {
        name: "mcp__ren__list_agents",
        status,
        detail: { type: "unknown", input: { q: "test" } },
      }),
      key,
      iso,
      meta,
    );
  }
  if (kind === 6) {
    const status = rng.pick(["loading", "completed"] as const);
    return toTimelineItem({ type: "compaction", status }, key, iso, meta);
  }
  if (kind === 7) {
    const todoFlavor = rng.int(4);
    const items =
      todoFlavor === 0
        ? [{ id: "1", text: "Run checks", completed: false, status: "in_progress" as const }]
        : todoFlavor === 1
          ? [{ id: "1", text: "...", completed: false, status: "in_progress" as const }]
          : todoFlavor === 2
            ? [
                {
                  id: "1",
                  text: `${"b".repeat(40)}🚀tail`,
                  completed: false,
                  status: "in_progress" as const,
                },
              ]
            : [{ id: "1", text: "Done", completed: true, status: "completed" as const }];
    return toTimelineItem({ type: "todo", items }, key, iso, meta);
  }
  if (kind === 8) {
    return toTimelineItem({ type: "error", message: "boom" }, key, iso, meta);
  }
  if (kind === 9) {
    return toTimelineItem(
      { type: "notification", level: "info", message: rng.pick(["Notice", "   "]) },
      key,
      iso,
      meta,
    );
  }
  return toTimelineItem(
    {
      type: "provider_switch",
      fromProvider: "claude",
      toProvider: "codex",
      context: { includedItems: 1, truncated: false, charCount: 1, budgetChars: 1 },
    },
    key,
    iso,
    meta,
  );
}

describe("timelineSearch fuzz", () => {
  it("never throws or infinite-loops on adversarial queries and regexes, and returns valid non-empty spans", async () => {
    let totalMatches = 0;

    for (const seed of SEARCH_SEEDS) {
      await runSeeded("timelineSearch-pattern", seed, (rng) => {
        for (let trial = 0; trial < 20; trial++) {
          const chunks = generateChunks(rng);
          const joined = chunks.join("");
          const query = generateQuery(rng);
          const ctx = `seed=${seed} trial=${trial} query=${JSON.stringify(query)} chunks=${JSON.stringify(chunks)}`;

          const pattern = buildSearchPattern(query);
          if (query.trim().length === 0) {
            assertInvariant(pattern === null, ctx, `expected null pattern for blank query`);
          } else {
            assertInvariant(pattern !== null, ctx, `expected RegExp for non-blank query`);
            const matches = findTextMatches(chunks, pattern!);
            totalMatches += matches.length;

            pattern!.lastIndex = Math.min(joined.length, 1 + rng.int(Math.max(1, joined.length)));
            const matchesAfterDirtyLastIndex = findTextMatches(chunks, pattern!);
            assertInvariant(
              JSON.stringify(matchesAfterDirtyLastIndex) === JSON.stringify(matches),
              ctx,
              `findTextMatches depended on stale pattern.lastIndex`,
            );

            let prevFlatEnd = 0;
            for (let i = 0; i < matches.length; i++) {
              const m = matches[i]!;
              assertInvariant(
                m.start.chunk >= 0 &&
                  m.start.chunk < chunks.length &&
                  m.end.chunk >= 0 &&
                  m.end.chunk < chunks.length,
                ctx,
                `match #${i} chunk index out of bounds`,
              );
              assertInvariant(
                m.start.offset >= 0 &&
                  m.start.offset <= chunks[m.start.chunk]!.length &&
                  m.end.offset >= 0 &&
                  m.end.offset <= chunks[m.end.chunk]!.length,
                ctx,
                `match #${i} offset out of chunk bounds`,
              );
              const flatStart = flattenPoint(chunks, m.start);
              const flatEnd = flattenPoint(chunks, m.end);
              assertInvariant(
                flatStart >= 0 && flatStart < flatEnd && flatEnd <= joined.length,
                ctx,
                `match #${i} invalid flat span [${flatStart}, ${flatEnd}) for len ${joined.length}`,
              );
              assertInvariant(
                flatStart >= prevFlatEnd,
                ctx,
                `match #${i} overlaps previous match: ${flatStart} < ${prevFlatEnd}`,
              );
              prevFlatEnd = flatEnd;
            }
          }

          const advPattern = rng.pick(ADVERSARIAL_PATTERNS);
          const advMatches = findTextMatches(chunks, advPattern);
          for (let i = 0; i < advMatches.length; i++) {
            const m = advMatches[i]!;
            assertInvariant(
              m.start.chunk >= 0 && m.start.chunk < chunks.length && m.end.chunk < chunks.length,
              `${ctx} adv=${advPattern}`,
              `adversarial match #${i} chunk out of bounds`,
            );
            const flatStart = flattenPoint(chunks, m.start);
            const flatEnd = flattenPoint(chunks, m.end);
            assertInvariant(
              flatStart >= 0 && flatStart < flatEnd && flatEnd <= joined.length,
              `${ctx} adv=${advPattern}`,
              `adversarial match #${i} emitted empty or out-of-bounds span [${flatStart}, ${flatEnd})`,
            );
          }
        }
      });
    }

    expect(totalMatches).toBeGreaterThan(0);
  });

  it("maintains pagination, match retention, and navigation invariants across randomized locations and cursors", async () => {
    let checkedSeeds = 0;

    for (const seed of NAV_SEEDS) {
      await runSeeded("timelineSearch-nav", seed, async (rng) => {
        checkedSeeds++;
        const pageCount = 1 + rng.int(6);
        const maxPages = 1 + rng.int(5);
        const cancelAt = rng.bool(0.2) ? rng.int(pageCount) : -1;
        let current = true;
        let pageIdx = 0;

        const pages = Array.from({ length: pageCount }, (_, p) => {
          const locCount = rng.int(5);
          const locs = Array.from({ length: locCount }, (_, j) => ({
            seq: p * 10 + j + 1,
            role: rng.pick(["user", "assistant"] as const),
            count: rng.pick([0, 0.5, -1, 1, 2.7, 4]),
          }));
          const cursorRoll = rng.int(5);
          const nextCursor =
            p === pageCount - 1
              ? null
              : cursorRoll === 0
                ? null
                : cursorRoll === 1
                  ? p * 10
                  : cursorRoll === 2
                    ? Number.NaN
                    : (p + 1) * 10;
          return {
            requestId: `r-${p}`,
            agentId: "a",
            epoch: "e1",
            locations: locs,
            nextCursor,
            error: null,
          };
        });

        const collected = await collectSearchResults(
          "q",
          async () => {
            const p = pages[Math.min(pageIdx, pages.length - 1)]!;
            if (pageIdx === cancelAt) current = false;
            pageIdx++;
            return p;
          },
          () => current,
          maxPages,
        );

        const ctx = `seed=${seed} pages=${pageCount} maxPages=${maxPages} cancelAt=${cancelAt}`;
        if (cancelAt >= 0 && !current) {
          assertInvariant(collected === null, ctx, `expected null after cancellation`);
        } else {
          assertInvariant(collected !== null, ctx, `expected non-null results`);
          for (const loc of collected!.locations) {
            assertInvariant(
              loc.count > 0 && Number.isInteger(loc.count),
              ctx,
              `collectSearchResults emitted invalid count=${loc.count}`,
            );
          }
        }

        const rawLocations: SearchLocation[] = [];
        let seq = 1;
        const n = rng.int(10);
        for (let i = 0; i < n; i++) {
          seq += 1 + rng.int(5);
          rawLocations.push({
            seq,
            role: rng.pick(["user", "assistant"] as const),
            count: rng.pick([0, 0.5, 1, 2.4, 3, 5]),
          });
        }
        const positiveLocations = rawLocations.filter((l) => Math.floor(l.count) > 0);
        const bySeq = new Map(positiveLocations.map((l) => [l.seq, Math.floor(l.count)]));

        const assertValidMember = (m: SearchMatch | null, label: string) => {
          if (positiveLocations.length === 0) {
            assertInvariant(
              m === null,
              `${ctx} ${label}`,
              `expected null for empty valid locations, got ${JSON.stringify(m)}`,
            );
            return;
          }
          assertInvariant(m !== null, `${ctx} ${label}`, `expected non-null match`);
          const count = bySeq.get(m!.seq);
          assertInvariant(
            count !== undefined &&
              Number.isInteger(m!.occurrence) &&
              m!.occurrence >= 0 &&
              m!.occurrence < count,
            `${ctx} ${label}`,
            `returned invalid match ${JSON.stringify(m)} against ${JSON.stringify(rawLocations)}`,
          );
        };

        for (let k = 0; k < 10; k++) {
          const anchor = rng.bool(0.25) ? null : rng.int(seq + 10);
          const nearest = nearestMatch(rawLocations, anchor);
          assertValidMember(nearest, `nearest(${anchor})`);

          const probeActive: SearchMatch | null = rng.bool(0.15)
            ? null
            : {
                seq:
                  rng.bool(0.6) && rawLocations.length > 0
                    ? rng.pick(rawLocations).seq
                    : rng.int(seq + 10),
                occurrence: rng.pick([-2, -1, 0, 1, 4, 99, Number.NaN]),
              };
          const retained = retainMatch(rawLocations, probeActive);
          if (probeActive === null) {
            assertInvariant(retained === null, ctx, `retainMatch(null) should return null`);
          } else {
            assertValidMember(retained, `retain(${JSON.stringify(probeActive)})`);
          }

          if (nearest) {
            const delta = rng.pick([1, -1] as const);
            assertValidMember(stepMatch(rawLocations, nearest, delta), `step(${delta})`);
            assertValidMember(
              retryStep(rawLocations, nearest, delta, rng.bool(0.5)),
              `retryStep(${delta})`,
            );
          }
        }

        const counts = new Map<number, number>();
        for (const loc of rawLocations) {
          if (rng.bool(0.5)) counts.set(loc.seq, rng.pick([-1, 0, 0.5, 1, 3.8]));
        }
        const reconciled = applyRenderedCounts(rawLocations, counts);
        for (const loc of reconciled) {
          assertInvariant(
            Number.isInteger(loc.count) && loc.count > 0,
            ctx,
            `applyRenderedCounts kept invalid count=${loc.count}`,
          );
        }
      });
    }

    expect(checkedSeeds).toBe(NAV_SEEDS.length);
  });

  it("regression: handles non-global regex, stale lastIndex, zero-length regex, huge queries, and fractional/non-positive counts", async () => {
    const hugeQuery = "a".repeat(40_000);
    const hugePattern = buildSearchPattern(hugeQuery);
    expect(hugePattern).toBeNull();
    expect(findTextMatches(["a", hugeQuery], new RegExp(hugeQuery, "giu"))).toEqual([]);
    expect(findTextMatches(["hello", " world"], /world/i)).toEqual([
      { start: { chunk: 1, offset: 1 }, end: { chunk: 1, offset: 6 } },
    ]);
    const pat = buildSearchPattern("alpha")!;
    pat.lastIndex = 10;
    expect(findTextMatches(["alpha beta"], pat)).toEqual([
      { start: { chunk: 0, offset: 0 }, end: { chunk: 0, offset: 5 } },
    ]);
    expect(findTextMatches([], /(?:)/g)).toEqual([]);
    expect(findTextMatches(["abc"], /(?:)/g)).toEqual([]);
    expect(findTextMatches(["aba"], /a*/g)).toEqual([
      { start: { chunk: 0, offset: 0 }, end: { chunk: 0, offset: 1 } },
      { start: { chunk: 0, offset: 2 }, end: { chunk: 0, offset: 3 } },
    ]);

    expect(nearestMatch([{ seq: 1, role: "assistant", count: 0 }], 1)).toBeNull();
    expect(nearestMatch([{ seq: 1, role: "assistant", count: 0.5 }], 1)).toBeNull();
    expect(
      retainMatch([{ seq: 1, role: "assistant", count: 2 }], { seq: 1, occurrence: -3 }),
    ).toEqual({ seq: 1, occurrence: 0 });
    expect(
      retainMatch(
        [
          { seq: 1, role: "assistant", count: 0.5 },
          { seq: 2, role: "assistant", count: 2 },
        ],
        { seq: 1, occurrence: 0 },
      ),
    ).toEqual({ seq: 2, occurrence: 0 });

    const collected = await collectSearchResults(
      "q",
      async () => ({
        requestId: "r",
        agentId: "a",
        epoch: "e1",
        locations: [
          { seq: 1, role: "assistant" as const, count: 0 },
          { seq: 2, role: "assistant" as const, count: 0.5 },
          { seq: 3, role: "assistant" as const, count: 2.9 },
        ],
        nextCursor: Number.NaN,
        error: null,
      }),
      () => true,
    );
    expect(collected).toEqual({
      query: "q",
      epoch: "e1",
      locations: [{ seq: 3, role: "assistant", count: 2 }],
      truncated: false,
    });
  });
});

describe("turnStatus fuzz", () => {
  it("is deterministic, never throws, and obeys status/command/prose invariants across randomized turn streams", async () => {
    let seenCompacting = 0;
    let seenWorking = 0;
    let seenReasoning = 0;
    let seenTodo = 0;
    let seenStarting = 0;
    let seenThinking = 0;
    let seenRunningCmds = 0;
    let seenTrailingProse = 0;

    for (const seed of TURN_SEEDS) {
      await runSeeded("turnStatus", seed, (rng) => {
        for (let trial = 0; trial < 8; trial++) {
          const len = rng.int(22);
          const items: TimelineItem[] = Array.from({ length: len }, (_, i) =>
            generateRandomItem(rng, i),
          );

          const boundaryMode = rng.int(4);
          const boundary: TurnBoundary | undefined =
            boundaryMode === 0
              ? undefined
              : boundaryMode === 1
                ? { floor: { epoch: "e1", seq: rng.int(Math.max(1, len + 2)) } }
                : boundaryMode === 2
                  ? { startedAtMs: Date.UTC(2026, 11, 26, 10, 0, rng.int(Math.max(1, len + 2))) }
                  : {
                      floor: { epoch: "e1", seq: rng.int(Math.max(1, len + 2)) },
                      startedAtMs: Date.UTC(2026, 11, 26, 10, 0, rng.int(Math.max(1, len + 2))),
                    };

          const ctx = `seed=${seed} trial=${trial} len=${len} boundary=${JSON.stringify(boundary)} types=${items.map((i) => `${i.type}:${i.status ?? ""}`).join(",")}`;

          const compacting = hasLoadingCompactionInTurn(items, boundary);
          const commands = runningTurnCommands(items, boundary);
          const prose = trailingAssistantProse(items, boundary);
          const status = deriveWorkingStatus(items, { boundary });

          expect(hasLoadingCompactionInTurn(items, boundary)).toBe(compacting);
          expect(runningTurnCommands(items, boundary)).toEqual(commands);
          expect(trailingAssistantProse(items, boundary)).toBe(prose);
          expect(deriveWorkingStatus(items, { boundary })).toEqual(status);

          const byKey = new Map(items.map((it) => [it.key, it]));
          for (const cmd of commands) {
            seenRunningCmds++;
            const src = byKey.get(cmd.key);
            assertInvariant(
              src !== undefined,
              ctx,
              `running command key ${cmd.key} missing from items`,
            );
            assertInvariant(
              src!.type === "tool_call" &&
                !src!.threadMessage &&
                isToolRunning(src!.status) &&
                describeTool(src!).action === "command",
              ctx,
              `runningTurnCommands reported non-running or non-command item ${cmd.key}`,
            );
            assertInvariant(
              cmd.command.length > 0 && cmd.rawCommand.length > 0,
              ctx,
              `empty command text for ${cmd.key}`,
            );
          }

          if (compacting) {
            assertInvariant(
              status.kind === "compacting",
              ctx,
              `expected status="compacting" when loading compaction is active, got ${status.kind}`,
            );
            assertInvariant(
              prose === null,
              ctx,
              `trailingAssistantProse must be null while compacting`,
            );
          } else if (commands.length > 0) {
            assertInvariant(
              status.kind === "working",
              ctx,
              `expected status="working" when running commands exist, got ${status.kind}`,
            );
          }

          if (prose !== null) {
            seenTrailingProse++;
            assertInvariant(
              prose.type === "assistant_message" && Boolean(prose.text?.trim()),
              ctx,
              `trailingAssistantProse returned non-prose item ${prose.key}`,
            );
            assertInvariant(
              isStreamingAssistantProse(items, prose.key, boundary) &&
                !isStreamingAssistantProse(items, null, boundary),
              ctx,
              `isStreamingAssistantProse inconsistent with trailingAssistantProse`,
            );
            const img = readToolImage(prose);
            if (img) {
              const hasStep = items.some(
                (it) => it.type === "tool_call" && !it.threadMessage && it.callId === img.callId,
              );
              assertInvariant(!hasStep, ctx, `trailingAssistantProse returned folded tool image`);
            }
          }

          for (const it of items) {
            if (it.type === "reasoning") {
              const heading = extractReasoningHeading(it.text);
              assertInvariant(
                extractReasoningHeading(it.text) === heading,
                ctx,
                `extractReasoningHeading was non-deterministic`,
              );
              if (heading !== null) {
                assertInvariant(heading.trim().length > 0, ctx, `empty reasoning heading`);
                assertInvariant(
                  isWellFormedUtf16(heading),
                  ctx,
                  `reasoning heading split UTF-16 surrogate pair: ${JSON.stringify(heading)}`,
                );
              }
            }
          }

          if (status.kind === "reasoning" || status.kind === "todo") {
            assertInvariant(
              isWellFormedUtf16(status.label),
              ctx,
              `working status label split UTF-16 surrogate pair: ${JSON.stringify(status.label)}`,
            );
          }

          const header = stepsGroupSummary(items);
          expect(stepsGroupSummary(items)).toEqual(header);

          const foundLoc = findLocationItem(items, "e1", {
            seq: Math.max(1, len),
            role: rng.pick(["user", "assistant"] as const),
          });
          if (foundLoc) {
            assertInvariant(
              foundLoc.type === "user_message" || foundLoc.type === "assistant_message",
              ctx,
              `findLocationItem returned non-message type ${foundLoc.type}`,
            );
          }

          if (status.kind === "compacting") seenCompacting++;
          else if (status.kind === "working") seenWorking++;
          else if (status.kind === "reasoning") seenReasoning++;
          else if (status.kind === "todo") seenTodo++;
          else if (status.kind === "starting") seenStarting++;
          else if (status.kind === "thinking") seenThinking++;
        }
      });
    }

    expect(seenCompacting).toBeGreaterThan(0);
    expect(seenWorking).toBeGreaterThan(0);
    expect(seenReasoning).toBeGreaterThan(0);
    expect(seenTodo).toBeGreaterThan(0);
    expect(seenStarting).toBeGreaterThan(0);
    expect(seenThinking).toBeGreaterThan(0);
    expect(seenRunningCmds).toBeGreaterThan(0);
    expect(seenTrailingProse).toBeGreaterThan(0);
  });

  it("regression: preserves UTF-16 surrogate pairs when truncating reasoning headings and todo status labels", () => {
    const heading = extractReasoningHeading(`**${"a".repeat(42)}🎉tail**`);
    expect(heading).toBe(`${"a".repeat(42)}…`);
    expect(isWellFormedUtf16(heading ?? "")).toBe(true);

    const status = deriveWorkingStatus([
      toTimelineItem({ type: "user_message", text: "go", messageId: "u1" }, "1"),
      toTimelineItem(
        {
          type: "todo",
          items: [
            {
              id: "1",
              text: `${"b".repeat(40)}🚀tail`,
              completed: false,
              status: "in_progress",
            },
          ],
        },
        "2",
      ),
    ]);
    expect(status).toEqual({ kind: "todo", label: `${"b".repeat(40)}…` });
    expect(isWellFormedUtf16(status.kind === "todo" ? status.label : "")).toBe(true);
  });
});

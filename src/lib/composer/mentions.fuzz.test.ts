import { describe, expect, it } from "vitest";
import type { RenAgent } from "@ren/client";
import { runSeeded, type SeededPrng } from "../../test/prng";
import {
  applyMentionSelection,
  computeUniqueShortIds,
  coverTouchedMentions,
  detectMentionTrigger,
  findCollidingIds,
  hasPotentialWireMention,
  hydrateDraftFromWireText,
  parseUserMessageMentions,
  reconcileMentionBindings,
  resolveAtomicMentionEdit,
  resolveMentionPaste,
  serializeMentionsForWire,
  snapCaretOutsideMention,
  splitDraftMentions,
  type DraftMentionBinding,
  type TextEditRange,
  type TextRange,
} from "./mentions";

const EDIT_SEEDS = Array.from({ length: 40 }, (_, i) => 0x51e0_0001 + i * 7919);
const SHORT_ID_SEEDS = Array.from({ length: 30 }, (_, i) => 0x7a1d_0001 + i * 6271);

const TRIGGER_BOUNDARY_RE = /^[\s([{/"']$/;
const END_WORD_CHAR_RE = /^[\p{L}\p{N}_]$/u;

const CANDIDATE_POOL: readonly { id: string; title: string }[] = [
  { id: "11111111-aaaa-4000-8000-000000000001", title: "Alpha" },
  { id: "22222222-bbbb-4000-8000-000000000002", title: "Alpha" },
  { id: "33333333-cccc-4000-8000-000000000003", title: "Beta task" },
  { id: "44444444-dddd-4000-8000-000000000004", title: "🎉 party time" },
  { id: "55555555-eeee-4000-8000-000000000005", title: "日本語テスト" },
  { id: "66666666-ffff-4000-8000-000000000006", title: 'say "hi"' },
  { id: "77777777-1111-4000-8000-000000000007", title: "--- dashed ---" },
  { id: "88888888-2222-4000-8000-000000000008", title: "fix foo@bar (v2) [wip]" },
  { id: "99999999-3333-4000-8000-000000000009", title: "" },
  { id: "aaaaaaaa-4444-4000-8000-000000000010", title: `${"a".repeat(199)}😀tail` },
  { id: "bbbbbbbb-5555-4000-8000-000000000011", title: "𠮷野家 テスト 🚀" },
];

const AGENT_POOL: readonly Pick<RenAgent, "id">[] = CANDIDATE_POOL.map(({ id }) => ({ id }));

const INSERT_CHUNKS = [
  "a",
  " ",
  "  ",
  "\n",
  "@",
  "@al",
  "@Alpha",
  "(",
  ")",
  '"',
  "/",
  "-",
  "...",
  "😀",
  "🎉",
  "🚀",
  "𠮷",
  "𝐀",
  "日本語",
  "テスト",
  "hello\nworld",
  "foo@bar",
  " ,.! ",
] as const;

const ATOMIC_INPUT_TYPES = [
  "deleteContentBackward",
  "deleteContentForward",
  "deleteWordBackward",
  "deleteWordForward",
  "deleteByCut",
  "insertText",
  "insertLineBreak",
  "historyUndo",
] as const;

function isInsideSurrogatePair(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return false;
  const prev = text.charCodeAt(index - 1);
  const next = text.charCodeAt(index);
  return prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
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

function codePointStringAt(text: string, index: number): string {
  const cp = text.codePointAt(index);
  return cp === undefined ? "" : String.fromCodePoint(cp);
}

function safeBoundaries(text: string): number[] {
  const out: number[] = [0];
  for (let i = 1; i <= text.length; i++) {
    if (!isInsideSurrogatePair(text, i)) out.push(i);
  }
  return out;
}

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`mentions fuzz invariant failed (${context}): ${detail}`);
  }
}

function assertNoPartialOverlap(
  range: TextRange,
  bindings: readonly DraftMentionBinding[],
  context: string,
  source: string,
): void {
  for (const b of bindings) {
    const disjoint = b.end <= range.start || b.start >= range.end;
    const fullyCovered = range.start <= b.start && range.end >= b.end;
    assertInvariant(
      disjoint || fullyCovered,
      context,
      `${source} returned [${range.start},${range.end}] which partially overlaps binding [${b.start},${b.end}] (@${b.label})`,
    );
  }
}

function verifyStateInvariants(
  text: string,
  bindings: readonly DraftMentionBinding[],
  rng: SeededPrng,
  context: string,
): void {
  assertInvariant(
    isWellFormedUtf16(text),
    context,
    `draft text became ill-formed UTF-16: ${JSON.stringify(text)}`,
  );

  let prevEnd = 0;
  for (let i = 0; i < bindings.length; i++) {
    const b = bindings[i]!;
    assertInvariant(
      b.start >= 0 && b.start < b.end && b.end <= text.length,
      context,
      `binding #${i} out of bounds [${b.start},${b.end}] for length ${text.length}`,
    );
    assertInvariant(
      b.start >= prevEnd,
      context,
      `binding #${i} [${b.start},${b.end}] overlaps or precedes prevEnd=${prevEnd}`,
    );
    assertInvariant(
      !isInsideSurrogatePair(text, b.start) && !isInsideSurrogatePair(text, b.end),
      context,
      `binding #${i} [${b.start},${b.end}] splits a UTF-16 surrogate pair`,
    );
    assertInvariant(
      isWellFormedUtf16(b.label),
      context,
      `binding #${i} label is ill-formed UTF-16: ${JSON.stringify(b.label)}`,
    );
    assertInvariant(
      text.slice(b.start, b.end) === `@${b.label}`,
      context,
      `binding #${i} slice ${JSON.stringify(text.slice(b.start, b.end))} !== @${JSON.stringify(b.label)}`,
    );
    if (b.start > 0) {
      assertInvariant(
        TRIGGER_BOUNDARY_RE.test(text[b.start - 1] ?? ""),
        context,
        `binding #${i} lacks trigger boundary before start=${b.start} (prev=${JSON.stringify(text[b.start - 1])})`,
      );
    }
    if (b.end < text.length) {
      const nextChar = codePointStringAt(text, b.end);
      assertInvariant(
        !END_WORD_CHAR_RE.test(nextChar),
        context,
        `binding #${i} glued to word char ${JSON.stringify(nextChar)} at end=${b.end}`,
      );
    }
    prevEnd = b.end;
  }

  const segments = splitDraftMentions(text, bindings);
  assertInvariant(
    segments.map((s) => s.text).join("") === text,
    context,
    `splitDraftMentions failed lossless reconstruction`,
  );
  const mentionSegments = segments.filter((s) => s.mention);
  assertInvariant(
    mentionSegments.length === bindings.length,
    context,
    `splitDraftMentions mention count ${mentionSegments.length} !== bindings.length ${bindings.length}`,
  );
  for (let i = 0; i < bindings.length; i++) {
    assertInvariant(
      mentionSegments[i]?.text === `@${bindings[i]!.label}`,
      context,
      `splitDraftMentions segment #${i} text mismatch`,
    );
  }

  const probePositions = new Set<number>([0, text.length]);
  for (const b of bindings) {
    probePositions.add(b.start);
    probePositions.add(b.end);
    if (b.end - b.start > 1) {
      probePositions.add(b.start + 1);
      probePositions.add(b.end - 1);
      probePositions.add(Math.floor((b.start + b.end) / 2));
    }
  }
  const boundaries = safeBoundaries(text);
  for (let k = 0; k < 4; k++) {
    probePositions.add(rng.pick(boundaries));
  }

  for (const pos of probePositions) {
    const prevCandidates: (number | null)[] = [null, 0, text.length];
    for (const b of bindings) {
      if (pos > b.start && pos < b.end) {
        prevCandidates.push(b.start, b.end);
      }
    }
    for (const prev of prevCandidates) {
      const snapped = snapCaretOutsideMention(pos, prev, bindings);
      assertInvariant(
        snapped >= 0 && snapped <= text.length,
        context,
        `snapCaretOutsideMention(${pos}, ${prev}) returned out-of-bounds ${snapped} for length ${text.length}`,
      );
      for (const b of bindings) {
        assertInvariant(
          !(snapped > b.start && snapped < b.end),
          context,
          `snapCaretOutsideMention(${pos}, ${prev}) landed at ${snapped} inside [${b.start},${b.end}]`,
        );
      }
    }
  }

  for (let k = 0; k < 4; k++) {
    const a = rng.pick(boundaries);
    const c = rng.pick(boundaries);
    const range: TextRange = { start: Math.min(a, c), end: Math.max(a, c) };
    const covered = coverTouchedMentions(range, bindings);
    assertInvariant(
      covered.start >= 0 && covered.start <= covered.end && covered.end <= text.length,
      context,
      `coverTouchedMentions([${range.start},${range.end}]) returned invalid [${covered.start},${covered.end}]`,
    );
    assertInvariant(
      covered.start <= range.start && covered.end >= range.end,
      context,
      `coverTouchedMentions([${range.start},${range.end}]) shrank to [${covered.start},${covered.end}]`,
    );
    assertNoPartialOverlap(covered, bindings, context, "coverTouchedMentions");

    const inputType = rng.pick(ATOMIC_INPUT_TYPES);
    const resolved = resolveAtomicMentionEdit(text, bindings, range, inputType);
    if (resolved !== null) {
      assertInvariant(
        resolved.start >= 0 && resolved.start <= resolved.end && resolved.end <= text.length,
        context,
        `resolveAtomicMentionEdit(${inputType}, [${range.start},${range.end}]) returned invalid [${resolved.start},${resolved.end}]`,
      );
      assertNoPartialOverlap(
        resolved,
        bindings,
        context,
        `resolveAtomicMentionEdit(${inputType}, [${range.start},${range.end}])`,
      );
    }
  }

  for (const b of bindings) {
    if (b.end - b.start <= 1) continue;
    const mid = b.start + 1;
    for (const inputType of [
      "deleteContentBackward",
      "deleteContentForward",
      "deleteWordBackward",
      "deleteWordForward",
    ] as const) {
      const resolved = resolveAtomicMentionEdit(
        text,
        bindings,
        { start: mid, end: mid },
        inputType,
      );
      if (resolved !== null) {
        assertInvariant(
          resolved.start >= 0 && resolved.start <= resolved.end && resolved.end <= text.length,
          context,
          `resolveAtomicMentionEdit(${inputType}, [${mid},${mid}]) returned invalid [${resolved.start},${resolved.end}]`,
        );
        assertNoPartialOverlap(
          resolved,
          bindings,
          context,
          `resolveAtomicMentionEdit(${inputType}, collapsed-inside [${mid},${mid}])`,
        );
      }
    }
  }

  if (!hasPotentialWireMention(text)) {
    const wire = serializeMentionsForWire(text, bindings);
    const parsed = parseUserMessageMentions(wire, AGENT_POOL);
    const rendered = parsed.map((seg) => (seg.kind === "mention" ? seg.label : seg.text)).join("");
    assertInvariant(
      rendered === text,
      context,
      `serializeMentionsForWire -> parseUserMessageMentions altered display text`,
    );
  }
}

function generatePathOrId(rng: SeededPrng, index: number): string {
  const mode = rng.int(10);
  if (mode === 0) {
    const shared = rng.pick(["deadbeef-cafe", "11223344-5566", "abcdef01-2345"]);
    const tail = `${rng.int(16).toString(16)}${rng.int(16).toString(16)}${rng.int(16).toString(16)}${rng.int(16).toString(16)}`;
    return `${shared}-${tail}-8000-${String(index).padStart(12, "0")}`;
  }
  if (mode === 1) {
    const dirs = ["src", "packages/app", "日本語", "a/b/c/d/e", "dir-with-dash", ""];
    const base = rng.pick(["index.ts", "mentions.ts", "README.md", "🎉.txt", "file-1.ts"]);
    const prefix = rng.pick(dirs);
    const trailing = rng.bool(0.3) ? "/" : "";
    return prefix ? `${prefix}/${base}${trailing}` : `/${base}${trailing}`;
  }
  if (mode === 2) {
    const base = rng.pick(["123456", "abcdef", "abcde-", "path/a"]);
    const emoji = rng.pick(["😀", "😁", "🎉", "🚀", "𠮷"]);
    const suffix = rng.pick(["", "a", "b", "😀", `-${index}`]);
    return `${base}${emoji}${suffix}`;
  }
  if (mode === 3) {
    const stem = rng.pick(["İİİİ123", "İabcdef", "123456İ", "café-12", "ΑΒΓΔΕΖΣ"]);
    return `${stem}${rng.pick(["a", "b", "1", "2", "123", "Α", "Β", ""])}`;
  }
  if (mode === 4) {
    const raw = rng.pick(["abcdefg", "AbCdEfG", "abcdefg-", "abcdefg-1", "abcdefg-2", "abcdefg12"]);
    return rng.bool(0.4) ? `${raw}${index}` : raw;
  }
  if (mode === 5) {
    return rng.pick(["/", "//", "-", "--", "a", "ab", "abc", "", "   "]);
  }
  if (mode === 6) {
    const specials = rng.pick([
      "foo[bar](baz)",
      "a+b*c?d^e$",
      "a\\b\\c",
      "user@host:path/to/file",
      "srv_gpu:deadbeef-cafe-4001",
      "srv_gpu:deadbeef-cafe-4002",
    ]);
    return rng.bool(0.5) ? `${specials}-${index}` : specials;
  }
  const len = 1 + rng.int(24);
  const alphabet = ["a", "b", "A", "B", "-", "/", "_", "0", "1", "😀", "漢", "İ"];
  let s = "";
  for (let i = 0; i < len; i++) s += rng.pick(alphabet);
  return s;
}

describe("mentions stateful edit-sequence and short-ID fuzz", () => {
  it("preserves binding, splitting, caret-snapping, trigger, and atomic-edit invariants across randomized edit sequences", async () => {
    let totalSteps = 0;
    let maxConcurrentBindings = 0;
    let duplicateLabelHits = 0;
    let atomicHits = 0;
    let pasteHits = 0;
    let triggerHits = 0;

    for (const seed of EDIT_SEEDS) {
      await runSeeded("mentions-edits", seed, (rng) => {
        let text = "";
        let bindings: DraftMentionBinding[] = [];
        let caret = 0;
        const trace: string[] = [];

        const ctx = (step: number) =>
          `seed=${seed} step=${step} trace=${trace.slice(-12).join(" -> ")}`;

        for (let step = 0; step < 65; step++) {
          totalSteps++;
          const boundaries = safeBoundaries(text);
          const roll = rng.int(100);

          if (roll < 22) {
            const pos = rng.pick(boundaries);
            const prefix = pos > 0 && !TRIGGER_BOUNDARY_RE.test(text[pos - 1] ?? "") ? " " : "";
            const query = rng.pick(["", "a", "al", "🎉", "日本", "beta "]);
            const inserted = `${prefix}@${query}`;
            const nextText = text.slice(0, pos) + inserted + text.slice(pos);
            const nextCaret = pos + inserted.length;
            const hint: TextEditRange | undefined = rng.bool(0.75)
              ? { prevStart: pos, prevEnd: pos, nextCaret }
              : undefined;
            const nextBindings = reconcileMentionBindings(text, nextText, bindings, hint);
            const trigger = detectMentionTrigger(nextText, nextCaret, nextBindings);
            trace.push(`at+select(pos=${pos},q=${JSON.stringify(query)})`);
            if (trigger) {
              triggerHits++;
              assertInvariant(
                trigger.start >= 0 &&
                  trigger.start < trigger.end &&
                  trigger.end === nextCaret &&
                  nextText[trigger.start] === "@" &&
                  trigger.query === nextText.slice(trigger.start + 1, trigger.end),
                ctx(step),
                `invalid trigger ${JSON.stringify(trigger)} for caret=${nextCaret}`,
              );
              const candidate = rng.pick(CANDIDATE_POOL);
              const applied = applyMentionSelection(nextText, trigger, candidate, nextBindings);
              assertInvariant(
                applied.caret >= 0 && applied.caret <= applied.text.length,
                ctx(step),
                `applyMentionSelection caret=${applied.caret} out of bounds for len=${applied.text.length}`,
              );
              text = applied.text;
              bindings = applied.bindings;
              caret = applied.caret;
            } else {
              text = nextText;
              bindings = nextBindings;
              caret = nextCaret;
            }
          } else if (roll < 42) {
            const a = rng.pick(boundaries);
            const b = rng.bool(0.5) ? a : rng.pick(boundaries);
            const start = Math.min(a, b);
            const end = Math.max(a, b);
            const chunk = rng.pick(INSERT_CHUNKS);
            const nextText = text.slice(0, start) + chunk + text.slice(end);
            const nextCaret = start + chunk.length;
            const hintMode = rng.int(4);
            const hint: TextEditRange | undefined =
              hintMode === 0
                ? { prevStart: start, prevEnd: end, nextCaret }
                : hintMode === 1
                  ? undefined
                  : hintMode === 2
                    ? { prevStart: end, prevEnd: start, nextCaret }
                    : { prevStart: 0, prevEnd: 0, nextCaret: nextText.length };
            trace.push(`edit([${start},${end}],${JSON.stringify(chunk)},h=${hintMode})`);
            bindings = reconcileMentionBindings(text, nextText, bindings, hint);
            text = nextText;
            caret = nextCaret;
          } else if (roll < 64 && text.length > 0) {
            const a = rng.pick(boundaries);
            const b = rng.bool(0.65) ? a : rng.pick(boundaries);
            const range: TextRange = { start: Math.min(a, b), end: Math.max(a, b) };
            const inputType = rng.pick(ATOMIC_INPUT_TYPES);
            const resolved = resolveAtomicMentionEdit(text, bindings, range, inputType);
            if (resolved) {
              atomicHits++;
              trace.push(
                `atomic(${inputType},[${range.start},${range.end}]->[${resolved.start},${resolved.end}])`,
              );
              assertInvariant(
                resolved.start >= 0 &&
                  resolved.start <= resolved.end &&
                  resolved.end <= text.length,
                ctx(step),
                `resolveAtomicMentionEdit(${inputType}, [${range.start},${range.end}]) produced invalid [${resolved.start},${resolved.end}]`,
              );
              assertNoPartialOverlap(resolved, bindings, ctx(step), `step-atomic(${inputType})`);
              const replacement =
                inputType === "insertLineBreak"
                  ? "\n"
                  : inputType === "insertText"
                    ? rng.pick(INSERT_CHUNKS)
                    : "";
              const nextText =
                text.slice(0, resolved.start) + replacement + text.slice(resolved.end);
              const nextCaret = resolved.start + replacement.length;
              bindings = reconcileMentionBindings(text, nextText, bindings, {
                prevStart: resolved.start,
                prevEnd: resolved.end,
                nextCaret,
              });
              text = nextText;
              caret = nextCaret;
            } else if (range.start < range.end) {
              const nextText = text.slice(0, range.start) + text.slice(range.end);
              trace.push(`del([${range.start},${range.end}])`);
              bindings = reconcileMentionBindings(text, nextText, bindings, {
                prevStart: range.start,
                prevEnd: range.end,
                nextCaret: range.start,
              });
              text = nextText;
              caret = range.start;
            } else if (range.start > 0) {
              const prevIdx = boundaries[Math.max(0, boundaries.indexOf(range.start) - 1)] ?? 0;
              const nextText = text.slice(0, prevIdx) + text.slice(range.start);
              trace.push(`bs([${prevIdx},${range.start}])`);
              bindings = reconcileMentionBindings(text, nextText, bindings, {
                prevStart: range.start,
                prevEnd: range.start,
                nextCaret: prevIdx,
              });
              text = nextText;
              caret = prevIdx;
            }
          } else if (roll < 78) {
            const a = rng.pick(boundaries);
            const b = rng.bool(0.5) ? a : rng.pick(boundaries);
            const covered = coverTouchedMentions(
              { start: Math.min(a, b), end: Math.max(a, b) },
              bindings,
            );
            const c1 = rng.pick(CANDIDATE_POOL);
            const c2 = rng.pick(CANDIDATE_POOL);
            const wirePaste = rng.bool(0.7)
              ? `check [@${c1.title || "Untitled"}](thread://${c1.id}) and [@${c2.title || "Untitled"}](thread://${c2.id}) `
              : `plain ${rng.pick(INSERT_CHUNKS)} paste\r\nline`;
            const pasted = resolveMentionPaste(text, covered, wirePaste, bindings, AGENT_POOL);
            trace.push(`paste([${covered.start},${covered.end}],hit=${pasted !== null})`);
            if (pasted) {
              pasteHits++;
              const nextText =
                text.slice(0, covered.start) + pasted.inserted + text.slice(covered.end);
              text = nextText;
              bindings = pasted.bindings;
              caret = covered.start + pasted.inserted.length;
            } else {
              const inserted = wirePaste.replace(/\r\n?/g, "\n");
              const nextText = text.slice(0, covered.start) + inserted + text.slice(covered.end);
              bindings = reconcileMentionBindings(text, nextText, bindings, {
                prevStart: covered.start,
                prevEnd: covered.end,
                nextCaret: covered.start + inserted.length,
              });
              text = nextText;
              caret = covered.start + inserted.length;
            }
          } else if (roll < 88) {
            const rawCaret = rng.pick(boundaries);
            const snapped = snapCaretOutsideMention(rawCaret, caret, bindings);
            trace.push(`snap(${rawCaret},prev=${caret}->${snapped})`);
            caret = snapped;
            const trig = detectMentionTrigger(text, caret, bindings);
            if (trig && rng.bool(0.5)) {
              const candidate = rng.pick(CANDIDATE_POOL);
              trace.push(`snap+select(${candidate.id.slice(0, 8)})`);
              const applied = applyMentionSelection(text, trig, candidate, bindings);
              text = applied.text;
              bindings = applied.bindings;
              caret = applied.caret;
            }
          } else {
            const wire = serializeMentionsForWire(text, bindings);
            const hydrated = hydrateDraftFromWireText(wire, AGENT_POOL);
            trace.push(`roundtrip(len=${text.length},b=${bindings.length})`);
            text = hydrated.text;
            bindings = hydrated.bindings;
            caret = Math.min(caret, text.length);
          }

          if (text.length > 400) {
            const cut = safeBoundaries(text).find((i) => i >= 200) ?? text.length;
            const nextText = text.slice(0, cut);
            bindings = reconcileMentionBindings(text, nextText, bindings, {
              prevStart: cut,
              prevEnd: text.length,
              nextCaret: cut,
            });
            text = nextText;
            caret = Math.min(caret, text.length);
          }

          if (bindings.length > maxConcurrentBindings) maxConcurrentBindings = bindings.length;
          if (new Set(bindings.map((b) => b.label)).size < bindings.length) duplicateLabelHits++;

          verifyStateInvariants(text, bindings, rng, ctx(step));
        }
      });
    }

    expect(totalSteps).toBe(EDIT_SEEDS.length * 65);
    expect(maxConcurrentBindings).toBeGreaterThanOrEqual(3);
    expect(duplicateLabelHits).toBeGreaterThan(0);
    expect(atomicHits).toBeGreaterThan(0);
    expect(pasteHits).toBeGreaterThan(0);
    expect(triggerHits).toBeGreaterThan(0);
  });

  it("produces unique well-formed short IDs and exact collision sets across randomized path and ID pools", async () => {
    let totalPools = 0;

    for (const seed of SHORT_ID_SEEDS) {
      await runSeeded("mentions-short-ids", seed, (rng) => {
        totalPools++;
        const count = 2 + rng.int(40);
        const ids: string[] = [];
        for (let i = 0; i < count; i++) {
          ids.push(generatePathOrId(rng, i));
        }

        const distinctIds = [...new Set(ids)];
        const shortIds = computeUniqueShortIds(ids);
        const ctx = `seed=${seed} ids=${JSON.stringify(distinctIds.slice(0, 12))}`;

        assertInvariant(
          shortIds.size === distinctIds.length,
          ctx,
          `shortIds.size ${shortIds.size} !== distinctIds.length ${distinctIds.length}`,
        );

        const seenOutputs = new Map<string, string>();
        for (const id of distinctIds) {
          const shortId = shortIds.get(id);
          assertInvariant(shortId !== undefined, ctx, `missing shortId for ${JSON.stringify(id)}`);
          assertInvariant(
            id.startsWith(shortId!),
            ctx,
            `shortId ${JSON.stringify(shortId)} is not a prefix of ${JSON.stringify(id)}`,
          );
          if (isWellFormedUtf16(id)) {
            assertInvariant(
              isWellFormedUtf16(shortId!),
              ctx,
              `shortId ${JSON.stringify(shortId)} split a UTF-16 surrogate pair from ${JSON.stringify(id)}`,
            );
          }
          const prevOwner = seenOutputs.get(shortId!);
          assertInvariant(
            prevOwner === undefined,
            ctx,
            `duplicate shortId ${JSON.stringify(shortId)} for ${JSON.stringify(prevOwner)} and ${JSON.stringify(id)}`,
          );
          seenOutputs.set(shortId!, id);
        }

        const labelPool = [
          "Review",
          " review ",
          "REVIEW",
          "日本語",
          "🎉",
          "",
          "   ",
          "src/index.ts",
          "a/b/c/",
        ];
        const records = distinctIds.map((id, idx) => ({
          id,
          label: rng.bool(0.65) ? rng.pick(labelPool) : `unique-${idx}-${id}`,
        }));
        const colliding = findCollidingIds(
          records,
          (r) => r.id,
          (r) => r.label,
        );
        const counts = new Map<string, number>();
        for (const r of records) {
          const norm = r.label.trim().toLowerCase();
          counts.set(norm, (counts.get(norm) ?? 0) + 1);
        }
        const expected = new Set(
          records
            .filter((r) => (counts.get(r.label.trim().toLowerCase()) ?? 0) > 1)
            .map((r) => r.id),
        );
        assertInvariant(
          colliding.size === expected.size && [...expected].every((id) => colliding.has(id)),
          ctx,
          `findCollidingIds mismatch: got ${colliding.size}, expected ${expected.size}`,
        );
      });
    }

    expect(totalPools).toBe(SHORT_ID_SEEDS.length);
  });

  it("regression: avoids splitting surrogate pairs in cleanMentionLabel and computeUniqueShortIds", () => {
    const applied = applyMentionSelection(
      "@",
      { start: 0, end: 1, query: "" },
      { id: "aaaaaaaa-4444-4000-8000-000000000010", title: `${"a".repeat(199)}😀tail` },
      [],
    );
    expect(isWellFormedUtf16(applied.text)).toBe(true);
    expect(applied.bindings[0]?.label).toBe("a".repeat(199));

    const shortIds = computeUniqueShortIds([
      "path/a🚀b",
      "path/a🎉b",
      "123456😀",
      "İİİİa1234",
      "İİİİb1234",
      "ΑΒΓΔΕΖΣΑ",
      "ΑΒΓΔΕΖΣΒ",
    ]);
    for (const [id, shortId] of shortIds) {
      expect(id.startsWith(shortId)).toBe(true);
      expect(isWellFormedUtf16(shortId)).toBe(true);
    }
    expect(shortIds.get("123456😀")).toBe("123456😀");
    expect(shortIds.get("İİİİa1234")).toBe("İİİİa12");
    expect(shortIds.get("İİİİb1234")).toBe("İİİİb12");
    expect(shortIds.get("ΑΒΓΔΕΖΣΑ")).toBe("ΑΒΓΔΕΖΣΑ");
    expect(shortIds.get("ΑΒΓΔΕΖΣΒ")).toBe("ΑΒΓΔΕΖΣΒ");
  });

  it("regression: drops bindings glued to astral Unicode word chars and preserves atomic coverage inside mentions", () => {
    const binding: DraftMentionBinding = {
      start: 0,
      end: 6,
      label: "Alpha",
      threadId: "11111111-aaaa-4000-8000-000000000001",
    };
    expect(
      reconcileMentionBindings("@Alpha ", "@Alpha𠮷", [binding], {
        prevStart: 6,
        prevEnd: 7,
        nextCaret: 8,
      }),
    ).toEqual([]);

    const hydrated = hydrateDraftFromWireText(
      "[@Alpha](thread://11111111-aaaa-4000-8000-000000000001)𠮷",
      AGENT_POOL,
    );
    expect(hydrated.bindings).toEqual([]);

    const adjacentText = "@Alpha @Beta";
    const adjacentBindings: DraftMentionBinding[] = [
      { start: 0, end: 6, label: "Alpha", threadId: "11111111-aaaa-4000-8000-000000000001" },
      { start: 7, end: 12, label: "Beta", threadId: "22222222-bbbb-4000-8000-000000000002" },
    ];
    expect(
      resolveAtomicMentionEdit(
        adjacentText,
        adjacentBindings,
        { start: 8, end: 8 },
        "deleteWordBackward",
      ),
    ).toEqual({ start: 7, end: 12 });

    const quotedText = '@say "hi" @Beta';
    const quotedBindings: DraftMentionBinding[] = [
      { start: 0, end: 9, label: 'say "hi"', threadId: "66666666-ffff-4000-8000-000000000006" },
      { start: 10, end: 15, label: "Beta", threadId: "22222222-bbbb-4000-8000-000000000002" },
    ];
    expect(
      resolveAtomicMentionEdit(
        quotedText,
        quotedBindings,
        { start: 8, end: 8 },
        "deleteWordForward",
      ),
    ).toEqual({ start: 0, end: 9 });
  });
});

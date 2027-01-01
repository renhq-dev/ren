import { describe, expect, it } from "vitest";
import type { Thread } from "../daemon/domain";
import { runSeeded } from "../../test/prng";
import {
  applyMentionSelection,
  coverTouchedMentions,
  reconcileMentionBindings,
  resolveAtomicMentionEdit,
  resolveMentionPaste,
  snapCaretOutsideMention,
} from "./mentionEditing";
import { computeUniqueShortIds, detectMentionTrigger, findCollidingIds } from "./mentionPicker";
import {
  hasPotentialWireMention,
  hydrateDraftFromWireText,
  parseUserMessageMentions,
  serializeMentionsForWire,
  splitDraftMentions,
  type DraftMentionBinding,
  type TextRange,
} from "./mentionWire";

const EDIT_SEEDS = Array.from({ length: 8 }, (_, i) => 0x51e0_0001 + i * 7919);
const STEPS_PER_SEED = 25;

const TRIGGER_BOUNDARY_RE = /^[\s([{/"']$/;
const END_WORD_CHAR_RE = /^[\p{L}\p{N}_]$/u;

const CANDIDATE_POOL: readonly { id: string; title: string }[] = [
  { id: "11111111-aaaa-4000-8000-000000000001", title: "Alpha" },
  { id: "22222222-bbbb-4000-8000-000000000002", title: "Alpha" },
  { id: "44444444-dddd-4000-8000-000000000004", title: "🎉 party time" },
  { id: "55555555-eeee-4000-8000-000000000005", title: "日本語テスト" },
  { id: "66666666-ffff-4000-8000-000000000006", title: 'say "hi"' },
  { id: "aaaaaaaa-4444-4000-8000-000000000010", title: `${"a".repeat(199)}😀tail` },
  { id: "bbbbbbbb-5555-4000-8000-000000000011", title: "𠮷野家 テスト 🚀" },
];
const AGENT_POOL: readonly Pick<Thread, "id">[] = CANDIDATE_POOL.map(({ id }) => ({ id }));
const INSERT_CHUNKS = ["a", " ", "\n", "@", "@al", "(", ")", '"', "😀", "𠮷", "日本語", "foo@bar"];
const ATOMIC_INPUT_TYPES = [
  "deleteContentBackward",
  "deleteContentForward",
  "deleteWordBackward",
  "deleteWordForward",
  "deleteByCut",
  "insertText",
  "insertLineBreak",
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

function safeBoundaries(text: string): number[] {
  const out: number[] = [0];
  for (let i = 1; i <= text.length; i++) {
    if (!isInsideSurrogatePair(text, i)) out.push(i);
  }
  return out;
}

function assertInvariant(condition: boolean, ctx: string, detail: string): void {
  if (!condition) throw new Error(`mentions invariant failed (${ctx}): ${detail}`);
}

function assertNoPartialOverlap(
  range: TextRange,
  bindings: readonly DraftMentionBinding[],
  ctx: string,
): void {
  for (const b of bindings) {
    const disjoint = b.end <= range.start || b.start >= range.end;
    const fullyCovered = range.start <= b.start && range.end >= b.end;
    assertInvariant(
      disjoint || fullyCovered,
      ctx,
      `partial overlap [${range.start},${range.end}] vs [${b.start},${b.end}]`,
    );
  }
}

function verifyStateInvariants(
  text: string,
  bindings: readonly DraftMentionBinding[],
  ctx: string,
): void {
  assertInvariant(isWellFormedUtf16(text), ctx, `ill-formed UTF-16 draft`);
  let prevEnd = 0;
  for (const b of bindings) {
    assertInvariant(
      b.start >= prevEnd && b.start < b.end && b.end <= text.length,
      ctx,
      `out-of-bounds or overlapping binding [${b.start},${b.end}]`,
    );
    assertInvariant(
      !isInsideSurrogatePair(text, b.start) && !isInsideSurrogatePair(text, b.end),
      ctx,
      `binding splits UTF-16 surrogate pair`,
    );
    assertInvariant(isWellFormedUtf16(b.label), ctx, `ill-formed label`);
    assertInvariant(text.slice(b.start, b.end) === `@${b.label}`, ctx, `slice label mismatch`);
    if (b.start > 0) {
      assertInvariant(
        TRIGGER_BOUNDARY_RE.test(text[b.start - 1] ?? ""),
        ctx,
        `missing trigger boundary before start=${b.start}`,
      );
    }
    if (b.end < text.length) {
      const cp = text.codePointAt(b.end);
      assertInvariant(
        !END_WORD_CHAR_RE.test(cp === undefined ? "" : String.fromCodePoint(cp)),
        ctx,
        `binding glued to word char at end=${b.end}`,
      );
    }
    prevEnd = b.end;
  }

  const segments = splitDraftMentions(text, bindings);
  assertInvariant(segments.map((s) => s.text).join("") === text, ctx, `split reconstruction`);
  const mentionTexts = segments.filter((s) => s.mention).map((s) => s.text);
  assertInvariant(
    mentionTexts.length === bindings.length &&
      mentionTexts.every((label, i) => label === `@${bindings[i]!.label}`),
    ctx,
    `split mention segments mismatch`,
  );

  for (const b of bindings) {
    if (b.end - b.start <= 1) continue;
    const mid = Math.floor((b.start + b.end) / 2);
    for (const prev of [null, b.start, b.end]) {
      const snapped = snapCaretOutsideMention(mid, prev, bindings);
      assertInvariant(
        snapped >= 0 && snapped <= text.length && !(snapped > b.start && snapped < b.end),
        ctx,
        `snapCaretOutsideMention landed inside mention at ${snapped}`,
      );
    }
    for (const inputType of ["deleteContentBackward", "deleteWordForward"] as const) {
      const resolved = resolveAtomicMentionEdit(
        text,
        bindings,
        { start: mid, end: mid },
        inputType,
      );
      if (resolved) assertNoPartialOverlap(resolved, bindings, ctx);
    }
  }

  if (!hasPotentialWireMention(text)) {
    const parsed = parseUserMessageMentions(serializeMentionsForWire(text, bindings), AGENT_POOL);
    assertInvariant(
      parsed.map((seg) => (seg.kind === "mention" ? seg.label : seg.text)).join("") === text,
      ctx,
      `wire roundtrip altered display text`,
    );
  }
}

describe("mentions stateful edit-sequence property test and Unicode regressions", () => {
  it("preserves binding, splitting, caret-snapping, paste, and atomic-edit invariants across edit sequences", async () => {
    let totalSteps = 0;

    for (const seed of EDIT_SEEDS) {
      await runSeeded("mentions-edits", seed, (rng) => {
        let text = "";
        let bindings: DraftMentionBinding[] = [];
        let caret = 0;

        for (let step = 0; step < STEPS_PER_SEED; step++) {
          totalSteps++;
          const ctx = `seed=${seed} step=${step}`;
          const boundaries = safeBoundaries(text);
          const roll = rng.int(100);

          if (roll < 25) {
            const pos = rng.pick(boundaries);
            const prefix = pos > 0 && !TRIGGER_BOUNDARY_RE.test(text[pos - 1] ?? "") ? " " : "";
            const inserted = `${prefix}@${rng.pick(["", "a", "🎉", "日本"])}`;
            const nextText = text.slice(0, pos) + inserted + text.slice(pos);
            const nextCaret = pos + inserted.length;
            const nextBindings = reconcileMentionBindings(text, nextText, bindings, {
              prevStart: pos,
              prevEnd: pos,
              nextCaret,
            });
            const trigger = detectMentionTrigger(nextText, nextCaret, nextBindings);
            if (trigger) {
              const applied = applyMentionSelection(
                nextText,
                trigger,
                rng.pick(CANDIDATE_POOL),
                nextBindings,
              );
              text = applied.text;
              bindings = applied.bindings;
              caret = applied.caret;
            } else {
              text = nextText;
              bindings = nextBindings;
              caret = nextCaret;
            }
          } else if (roll < 50) {
            const a = rng.pick(boundaries);
            const b = rng.bool(0.5) ? a : rng.pick(boundaries);
            const start = Math.min(a, b);
            const end = Math.max(a, b);
            const chunk = rng.pick(INSERT_CHUNKS);
            const nextText = text.slice(0, start) + chunk + text.slice(end);
            const nextCaret = start + chunk.length;
            bindings = reconcileMentionBindings(
              text,
              nextText,
              bindings,
              rng.bool(0.6) ? { prevStart: start, prevEnd: end, nextCaret } : undefined,
            );
            text = nextText;
            caret = nextCaret;
          } else if (roll < 72 && text.length > 0) {
            const a = rng.pick(boundaries);
            const b = rng.bool(0.65) ? a : rng.pick(boundaries);
            const range: TextRange = { start: Math.min(a, b), end: Math.max(a, b) };
            const inputType = rng.pick(ATOMIC_INPUT_TYPES);
            const resolved = resolveAtomicMentionEdit(text, bindings, range, inputType);
            if (resolved) {
              assertNoPartialOverlap(resolved, bindings, ctx);
              const repl =
                inputType === "insertLineBreak"
                  ? "\n"
                  : inputType === "insertText"
                    ? rng.pick(INSERT_CHUNKS)
                    : "";
              const nextText = text.slice(0, resolved.start) + repl + text.slice(resolved.end);
              const nextCaret = resolved.start + repl.length;
              bindings = reconcileMentionBindings(text, nextText, bindings, {
                prevStart: resolved.start,
                prevEnd: resolved.end,
                nextCaret,
              });
              text = nextText;
              caret = nextCaret;
            } else if (range.start < range.end) {
              const nextText = text.slice(0, range.start) + text.slice(range.end);
              bindings = reconcileMentionBindings(text, nextText, bindings, {
                prevStart: range.start,
                prevEnd: range.end,
                nextCaret: range.start,
              });
              text = nextText;
              caret = range.start;
            }
          } else if (roll < 88) {
            const a = rng.pick(boundaries);
            const b = rng.bool(0.5) ? a : rng.pick(boundaries);
            const covered = coverTouchedMentions(
              { start: Math.min(a, b), end: Math.max(a, b) },
              bindings,
            );
            assertNoPartialOverlap(covered, bindings, ctx);
            const c1 = rng.pick(CANDIDATE_POOL);
            const wirePaste = `check [@${c1.title || "Untitled"}](thread://${c1.id}) `;
            const pasted = resolveMentionPaste(text, covered, wirePaste, bindings, AGENT_POOL);
            if (pasted) {
              text = text.slice(0, covered.start) + pasted.inserted + text.slice(covered.end);
              bindings = pasted.bindings;
              caret = covered.start + pasted.inserted.length;
            }
          } else {
            caret = snapCaretOutsideMention(rng.pick(boundaries), caret, bindings);
            const hydrated = hydrateDraftFromWireText(
              serializeMentionsForWire(text, bindings),
              AGENT_POOL,
            );
            text = hydrated.text;
            bindings = hydrated.bindings;
            caret = Math.min(caret, text.length);
          }

          verifyStateInvariants(text, bindings, ctx);
        }
      });
    }

    expect(totalSteps).toBe(EDIT_SEEDS.length * STEPS_PER_SEED);
  });

  it("regression: avoids splitting surrogate pairs in cleanMentionLabel and computeUniqueShortIds, and computes exact collision sets", () => {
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
    expect(new Set(shortIds.values()).size).toBe(shortIds.size);
    expect(shortIds.get("123456😀")).toBe("123456😀");
    expect(shortIds.get("İİİİa1234")).toBe("İİİİa12");
    expect(shortIds.get("İİİİb1234")).toBe("İİİİb12");
    expect(shortIds.get("ΑΒΓΔΕΖΣΑ")).toBe("ΑΒΓΔΕΖΣΑ");
    expect(shortIds.get("ΑΒΓΔΕΖΣΒ")).toBe("ΑΒΓΔΕΖΣΒ");

    expect(
      findCollidingIds(
        [
          { id: "1", label: "Review" },
          { id: "2", label: "  review " },
          { id: "3", label: "Unique" },
          { id: "4", label: "" },
          { id: "5", label: "   " },
        ],
        (r) => r.id,
        (r) => r.label,
      ),
    ).toEqual(new Set(["1", "2", "4", "5"]));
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

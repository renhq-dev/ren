import type { Thread } from "../daemon/domain";
import { t } from "../i18n/runtime";
import {
  cleanMentionLabel,
  type DraftMentionBinding,
  type TextRange,
  isBindingIntact,
  serializeMentionsForWire,
  hydrateDraftFromWireText,
} from "./mentionWire";
import type { MentionCandidate, MentionTrigger } from "./mentionPicker";

export interface TextEditRange {
  prevStart: number;
  prevEnd: number;
  nextCaret: number;
}

const ATOMIC_DELETE_INPUT_RE = /^delete(?:Content|Word|ByCut)/;
const ATOMIC_INSERT_INPUT_RE = /^insert(?:Text|LineBreak)$/;
const NO_WORD_CHARS_RE = /^[^\p{L}\p{N}_\n]*$/u;

function shift(binding: DraftMentionBinding, offset: number) {
  return { ...binding, start: binding.start + offset, end: binding.end + offset };
}

function replaceBindings(
  bindings: readonly DraftMentionBinding[],
  range: TextRange,
  delta: number,
  added: readonly DraftMentionBinding[],
) {
  const before: DraftMentionBinding[] = [];
  const after: DraftMentionBinding[] = [];
  for (const b of bindings) {
    if (b.end <= range.start) before.push(b);
    else if (b.start >= range.end) after.push(shift(b, delta));
  }
  return before.concat(added, after);
}

export function applyMentionSelection(
  text: string,
  { start, end }: MentionTrigger,
  candidate: Pick<MentionCandidate, "id" | "title">,
  prevBindings: readonly DraftMentionBinding[],
) {
  const label = cleanMentionLabel(candidate.title) || t("composer.mentions.untitledThread");
  const after = text.slice(end);
  const token = `@${label}`;
  const inserted = after.startsWith(" ") ? token : `${token} `;
  const mentionEnd = start + token.length;
  const bindings = replaceBindings(prevBindings, { start, end }, inserted.length - (end - start), [
    { start, end: mentionEnd, label, threadId: candidate.id },
  ]);
  bindings.sort((a, b) => a.start - b.start);
  return { text: text.slice(0, start) + inserted + after, caret: mentionEnd + 1, bindings };
}

function resolveEditSpan(
  prev: string,
  next: string,
  delta: number,
  hint?: TextEditRange,
): TextRange {
  if (hint) {
    const { prevStart, prevEnd, nextCaret } = hint;
    const deleting = prevStart === prevEnd && delta < 0;
    const start = deleting ? nextCaret : prevStart;
    const end = nextCaret - delta;
    if (
      (deleting ? prevStart === start || prevStart === end : prevEnd === end) &&
      start >= 0 &&
      start <= nextCaret &&
      start <= end &&
      end <= prev.length &&
      prev.slice(0, start) === next.slice(0, start) &&
      prev.slice(end) === next.slice(nextCaret)
    ) {
      return { start, end };
    }
  }
  let start = 0;
  while (start < prev.length && prev[start] === next[start]) start++;
  let end = prev.length;
  while (end > start && end + delta > start && prev[end - 1] === next[end + delta - 1]) end--;
  return { start, end };
}

export function reconcileMentionBindings(
  prevText: string,
  nextText: string,
  prevBindings: readonly DraftMentionBinding[],
  editHint?: TextEditRange,
): DraftMentionBinding[] {
  if (prevBindings.length === 0) return [];
  if (prevText === nextText) return [...prevBindings];

  const delta = nextText.length - prevText.length;
  const range = resolveEditSpan(prevText, nextText, delta, editHint);
  const bindings: DraftMentionBinding[] = [];
  for (const b of prevBindings) {
    if (b.end > range.start && b.start < range.end) continue;
    const candidate = shift(b, b.end <= range.start ? 0 : delta);
    if (isBindingIntact(nextText, candidate)) bindings.push(candidate);
  }
  return bindings;
}

export function snapCaretOutsideMention(
  caret: number,
  prevCaret: number | null,
  bindings: readonly TextRange[],
): number {
  const b = bindings.find((m) => caret > m.start && caret < m.end);
  if (!b) return caret;
  if (prevCaret === b.start) return b.end;
  if (prevCaret === b.end) return b.start;
  return caret - b.start < b.end - caret ? b.start : b.end;
}

export function coverTouchedMentions(range: TextRange, bindings: readonly TextRange[]): TextRange {
  let { start, end } = range;
  for (const b of bindings) {
    if (b.start < range.end && b.end > range.start) {
      start = Math.min(start, b.start);
      end = Math.max(end, b.end);
    }
  }
  return { start, end };
}

export function resolveAtomicMentionEdit(
  text: string,
  bindings: readonly TextRange[],
  range: TextRange,
  inputType: string,
): TextRange | null {
  const isDelete = ATOMIC_DELETE_INPUT_RE.test(inputType);
  if (!isDelete && !ATOMIC_INSERT_INPUT_RE.test(inputType)) return null;

  const caret = range.start;
  if (!isDelete && caret === range.end) return null;
  const covered = coverTouchedMentions(range, bindings);
  if (covered.start !== caret || covered.end !== range.end) return covered;
  if (caret !== range.end) return null;

  const byWord = inputType.startsWith("deleteWord");
  const canReach = (from: number, to: number) =>
    from === to || (byWord && from < to && NO_WORD_CHARS_RE.test(text.slice(from, to)));
  const target = inputType.endsWith("Forward")
    ? bindings.find((b) => canReach(caret, b.start))
    : bindings.findLast((b) => canReach(b.end, caret));
  return target ? { start: Math.min(caret, target.start), end: Math.max(caret, target.end) } : null;
}

export function resolveMentionPaste(
  text: string,
  range: TextRange,
  pasted: string,
  prevBindings: readonly DraftMentionBinding[],
  threads: readonly Pick<Thread, "id">[],
): { inserted: string; bindings: DraftMentionBinding[] } | null {
  const hydrated = hydrateDraftFromWireText(pasted.replace(/\r\n?/g, "\n"), threads);
  if (hydrated.bindings.length === 0) return null;
  const nextText = text.slice(0, range.start) + hydrated.text + text.slice(range.end);
  const added = hydrated.bindings.map((b) => shift(b, range.start));
  if (!added.every((b) => isBindingIntact(nextText, b))) return null;
  const delta = nextText.length - text.length;
  const bindings = replaceBindings(prevBindings, range, delta, added).filter((b) =>
    isBindingIntact(nextText, b),
  );
  return { inserted: hydrated.text, bindings };
}

export function trackMentionHistory(
  history: Map<string, readonly DraftMentionBinding[]>,
  text: string,
  bindings: readonly DraftMentionBinding[],
  nextText: string,
): DraftMentionBinding[] | undefined {
  const known = history.get(text);
  if (known) {
    const unchanged =
      serializeMentionsForWire(text, known) === serializeMentionsForWire(text, bindings);
    if (!unchanged) history.set(text, []);
  } else if (bindings.length > 0) {
    history.set(text, bindings);
  }
  const restored = history.get(nextText);
  return restored && [...restored];
}

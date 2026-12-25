export const TYPEAHEAD_RESET_MS = 500;

interface TypeaheadState {
  buffer: string;
  at: number;
}

const normalize = (text: string) => text.toLocaleLowerCase().normalize("NFKD");

export function matchTypeahead(
  labels: readonly string[],
  buffer: string,
  from: number,
  enabled?: readonly boolean[],
): number {
  const query = normalize(buffer);
  if (!query) return from;
  const firstChar = query[0] ?? "";
  const repeated = Array.from(query).every((char) => char === firstChar);
  const needle = repeated ? firstChar : query;
  const start = repeated ? from + 1 : Math.max(from, 0);
  const count = labels.length;
  for (let step = 0; step < count; step++) {
    const index = (((start + step) % count) + count) % count;
    if (enabled && !enabled[index]) continue;
    if (normalize((labels[index] ?? "").trim()).startsWith(needle)) return index;
  }
  return from;
}

export function appendTypeahead(state: TypeaheadState, key: string, now: number): TypeaheadState {
  const buffer = now - state.at > TYPEAHEAD_RESET_MS ? key : state.buffer + key;
  return { buffer, at: now };
}

export function isTypeaheadKey(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">) {
  return e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
}

export interface Typeahead {
  type: (key: string) => string;
  typing: () => boolean;
  reset: () => void;
}

export function createTypeahead(now: () => number = Date.now): Typeahead {
  let state: TypeaheadState = { buffer: "", at: 0 };
  return {
    type: (key) => {
      state = appendTypeahead(state, key, now());
      return state.buffer;
    },
    typing: () => state.buffer !== "" && now() - state.at <= TYPEAHEAD_RESET_MS,
    reset: () => {
      state = { buffer: "", at: 0 };
    },
  };
}

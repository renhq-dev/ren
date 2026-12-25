export interface SeededPrng {
  readonly seed: number;
  next: () => number;
  int: (maxExclusive: number) => number;
  bool: (probability?: number) => boolean;
  pick: <T>(items: readonly T[]) => T;
}

function createPrng(seed: number): SeededPrng {
  let state = seed >>> 0 || 0x9e3779b9;
  const next = (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  const int = (maxExclusive: number): number => {
    if (maxExclusive <= 0) {
      throw new Error(`Expected positive maxExclusive, received ${maxExclusive}`);
    }
    return Math.floor(next() * maxExclusive);
  };
  const bool = (probability = 0.5): boolean => next() < probability;
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(items.length)];
    if (item === undefined) {
      throw new Error("Cannot pick from an empty list");
    }
    return item;
  };
  return { seed: seed >>> 0, next, int, bool, pick };
}

export async function runSeeded(
  suite: string,
  seed: number,
  run: (rng: SeededPrng) => Promise<void> | void,
): Promise<void> {
  const rng = createPrng(seed);
  try {
    await run(rng);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (detail.includes(`seed=${seed}`)) throw err;
    throw new Error(`[${suite} seed=${seed}] ${detail}`, { cause: err });
  }
}

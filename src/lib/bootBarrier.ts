import {
  createContext,
  createMemo,
  createSignal,
  onSettled,
  untrack,
  useContext,
  type Accessor,
} from "solid-js";

export interface BootGate {
  readonly id: string;
  readonly ready: Accessor<boolean>;
}

export interface BootBarrier {
  readonly active: Accessor<boolean>;
  readonly settled: Accessor<boolean>;
  readonly pending: Accessor<readonly string[]>;
  readonly has: (id: string) => boolean;
  readonly register: (id: string, ready: Accessor<boolean>) => () => void;
}

export function createBootBarrier(
  active: Accessor<boolean> = () => true,
  initialGates: readonly BootGate[] = [],
): BootBarrier {
  const [dynamicGates, setDynamicGates] = createSignal<readonly BootGate[]>([]);

  const register = (id: string, ready: Accessor<boolean>) => {
    const entry: BootGate = { id, ready };
    setDynamicGates((prev) => [...prev, entry]);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      setDynamicGates((prev) => prev.filter((item) => item !== entry));
    };
  };

  const has = (id: string) =>
    initialGates.some((entry) => entry.id === id) ||
    dynamicGates().some((entry) => entry.id === id);

  const pending = createMemo<readonly string[]>(() => {
    if (!active()) return [];
    const list: string[] = [];
    for (const entry of initialGates) {
      if (!entry.ready()) list.push(entry.id);
    }
    for (const entry of dynamicGates()) {
      if (!entry.ready()) list.push(entry.id);
    }
    return list;
  });

  const settled = createMemo(
    () =>
      !active() ||
      (initialGates.every((entry) => entry.ready()) &&
        dynamicGates().every((entry) => entry.ready())),
  );

  return { active, settled, pending, has, register };
}

export const BootBarrierContext = createContext<BootBarrier | null>(null);

export function useBootGate(id: string, ready: Accessor<boolean>): void {
  const barrier = useContext(BootBarrierContext);
  if (!barrier) return;
  onSettled(() => (untrack(barrier.active) ? barrier.register(id, ready) : undefined));
}

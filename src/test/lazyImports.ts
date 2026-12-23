import { beforeAll, vi } from "vitest";

const pending = new Set<string>();

Object.assign(globalThis, {
  __registerLazyImports(ids: string[]) {
    for (const id of ids) pending.add(id);
  },
});

beforeAll(async () => {
  while (pending.size) {
    const batch = [...pending];
    pending.clear();
    await Promise.all(batch.map((id) => vi.importActual(id)));
  }
});

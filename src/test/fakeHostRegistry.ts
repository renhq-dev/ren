import { createHostRegistry } from "../lib/shell/hostRegistry";
import type { HarnessCatalogEntry } from "../lib/harnesses/models";

export function fakeHostRegistry(
  daemon: Parameters<typeof createHostRegistry>[0],
  catalog: () => readonly HarnessCatalogEntry[] = () => [],
  loaded = () => true,
  refresh = () => {},
  loading: () => readonly string[] = () => [],
) {
  return createHostRegistry(daemon, { catalog, loaded, loading, ready: catalog, refresh });
}

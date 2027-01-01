import { createHostRegistry } from "../lib/shell/hostRegistry";
import type { HarnessCatalogEntry } from "../lib/harnesses/models";

export function fakeHostRegistry(
  daemon: Parameters<typeof createHostRegistry>[0],
  catalog: () => readonly HarnessCatalogEntry[] = () => [],
  loaded = () => true,
  refresh = () => {},
) {
  return createHostRegistry(daemon, { catalog, loaded, ready: catalog, refresh });
}

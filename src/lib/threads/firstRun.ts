import type { NewThreadCatalog } from "../locations/locationCatalog";
import type { DaemonConnState } from "../daemon/daemon";

export const NO_PROJECT_REASON = "Add a project to start a thread";
export const UNSET_PROJECT_REASON = "Choose a project to start a thread";

export function harnessesMissing(input: {
  connState: DaemonConnState;
  catalogLoaded: boolean;
  harnessCount: number;
}): boolean {
  return input.connState === "connected" && input.catalogLoaded && input.harnessCount === 0;
}

export function needsProjectCue(catalog: NewThreadCatalog): boolean {
  return catalog.projectById.size === 0;
}

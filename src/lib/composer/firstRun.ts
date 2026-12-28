import { t } from "../i18n/runtime";
import type { NewThreadCatalog } from "../locations/locationCatalog";
import type { DaemonConnState } from "../daemon/daemon";

export const NO_PROJECT_REASON = "no_project" as const;
export const UNSET_PROJECT_REASON = "unset_project" as const;

export function formatNewThreadBlockedReason(reason: string): string {
  if (reason === NO_PROJECT_REASON) return t("composer.send.addProjectReason");
  if (reason === UNSET_PROJECT_REASON) return t("composer.send.chooseProjectReason");
  return reason;
}

export function harnessesMissing(input: {
  connState: DaemonConnState;
  catalogLoaded: boolean;
  harnessCount: number;
}): boolean {
  return input.connState === "connected" && input.catalogLoaded && input.harnessCount === 0;
}

export function needsProjectCue(catalog: NewThreadCatalog): boolean {
  return catalog.loaded !== false && catalog.projectById.size === 0;
}

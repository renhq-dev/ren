import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { t } from "../i18n/runtime";
import type { HostOption } from "../daemon/hostOptions";
import { isFocusableTarget } from "../interaction/focusHandoff";
import { describeProjectPill, describeWorktreePill } from "../locations/location";
import type { NewThreadCatalog } from "../locations/locationCatalog";
import type { NewWorktreeOptions } from "../locations/worktreeOptions";
import { needsProjectCue } from "./firstRun";

export interface DraftHostPicker {
  value: string;
  label: string;
  isRemote: boolean;
  options: readonly HostOption[];
  onChange: (value: string) => void;
}

export const COLUMN_ROWS = 'button:not(:disabled):not([aria-disabled="true"])';

interface LocationTriggerInput {
  catalog: NewThreadCatalog;
  location: NewThreadLocation | null;
  worktreeOptions: NewWorktreeOptions | null;
  defaultBaseBranch: (projectId: string) => string | null;
  connected: boolean;
  hostPicker?: DraftHostPicker | null | undefined;
  hostOnly?: boolean | undefined;
  quietProjectCue?: boolean | undefined;
  unavailable?: boolean | undefined;
}

export function describeLocationTrigger(input: LocationTriggerInput) {
  const projectCue = needsProjectCue(input.catalog);
  const addsProject = projectCue && !input.location && input.connected && !input.hostPicker;
  const primaryProjectCue = addsProject && !input.quietProjectCue;
  const projectPill = describeProjectPill(input.location, input.catalog);
  const projectId = projectPill.projectId;
  const baseBranch = projectId ? input.defaultBaseBranch(projectId) : null;
  const worktreePill = describeWorktreePill(
    input.location,
    input.catalog,
    input.worktreeOptions,
    baseBranch,
  );
  const showsLocation = projectPill.isGit && !input.hostOnly;
  const triggerKind = showsLocation ? worktreePill.kind : projectPill.kind;
  const unavailable = Boolean(input.unavailable);
  const hint = projectCue
    ? t("composer.location.addProject")
    : unavailable
      ? t("composer.location.noLongerAvailable")
      : "";
  const triggerHost = input.hostPicker?.isRemote ? input.hostPicker.label : "";
  const triggerPathTooltip = showsLocation ? worktreePill.tooltip : projectPill.tooltip;
  const fullTriggerLabel = showsLocation
    ? `${projectPill.label} / ${worktreePill.label}`
    : projectPill.label;
  const triggerHiddenDetail =
    !triggerPathTooltip ||
    triggerPathTooltip === projectPill.label ||
    (showsLocation && triggerPathTooltip === worktreePill.label)
      ? ""
      : triggerPathTooltip;
  const triggerAria = [
    t("composer.location.ariaPrefix", { project: projectPill.label }),
    showsLocation ? worktreePill.label : "",
    triggerPathTooltip,
    hint,
    triggerHost,
  ]
    .filter(Boolean)
    .join(", ");

  return {
    projectCue,
    addsProject,
    primaryProjectCue,
    projectPill,
    projectId,
    worktreePill,
    showsLocation,
    triggerKind,
    unavailable,
    hint,
    triggerHost,
    triggerPathTooltip,
    fullTriggerLabel,
    triggerHiddenDetail,
    triggerAria,
  };
}

export function columnFocusTarget(
  el: HTMLElement | undefined,
  remembered?: HTMLElement | null,
): HTMLElement | undefined {
  if (remembered && el?.contains(remembered) && isFocusableTarget(remembered)) {
    return remembered;
  }
  return (
    el?.querySelector<HTMLElement>('[aria-current="true"]') ??
    el?.querySelector<HTMLElement>('[data-browsed="true"]') ??
    el?.querySelector<HTMLElement>(COLUMN_ROWS) ??
    undefined
  );
}

export function revealSelectedInColumn(el: HTMLElement | undefined): void {
  const selected = el?.querySelector<HTMLElement>('[aria-current="true"], [data-browsed="true"]');
  if (!el || !selected) return;
  const containerRect = el.getBoundingClientRect();
  const itemRect = selected.getBoundingClientRect();
  const deltaTop = itemRect.top - containerRect.top;
  const deltaBottom = itemRect.bottom - containerRect.bottom;
  if (deltaTop < 0) el.scrollTop += deltaTop - 6;
  else if (deltaBottom > 0) el.scrollTop += deltaBottom + 6;
}

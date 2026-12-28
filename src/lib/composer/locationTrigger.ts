import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { t } from "../i18n/runtime";
import { createMemo, mapArray, type Accessor } from "solid-js";
import { hostIdFromValue, hostValue, type HostOption } from "../daemon/hostOptions";
import { createOpenSnapshot } from "../interaction/stableOrder";
import type { LocationHost } from "../locations/locationFlow";
import type { ProjectLocationDefaults } from "../sidebar/sidebar";
import { isFocusableTarget } from "../interaction/focusHandoff";
import { describeProjectPill, describeWorktreePill } from "../locations/location";
import { buildNewThreadCatalog, type NewThreadCatalog } from "../locations/locationCatalog";
import type { NewWorktreeOptions } from "../locations/worktreeOptions";
import { needsProjectCue } from "./firstRun";

export interface DraftHostPicker {
  value: string;
  label: string;
  isRemote: boolean;
  options: readonly HostOption[];
  onChange: (value: string) => void;
  catalogForHost: (id: string | null) => NewThreadCatalog;
  defaultsForHost: (id: string | null) => ProjectLocationDefaults | null;
  projectsHostFor: (id: string | null) => LocationHost;
}

export const COLUMN_ROWS =
  'button:is([data-picker-row],[aria-expanded]):not(:disabled):not([aria-disabled="true"])';

export function createPickerCatalogs(
  open: Accessor<boolean>,
  picker: Accessor<DraftHostPicker | null>,
  catalog: Accessor<NewThreadCatalog>,
) {
  const hosts = createOpenSnapshot(() => {
    if (!open()) return [];
    return (
      picker()?.options ?? [{ value: hostValue(catalog().hostId ?? null), label: "", online: true }]
    );
  }, open);
  const online = createMemo(() => hosts().filter((h) => h.online));
  const offline = createMemo(() => hosts().filter((h) => !h.online));
  const catalogs = mapArray(online, (option) => {
    const hostId = hostIdFromValue(option.value);
    const current = createMemo(() =>
      (catalog().hostId ?? null) === hostId ? catalog() : picker()?.catalogForHost(hostId),
    );
    const ready = createMemo<boolean>((loaded) => loaded || current()?.loaded !== false, false);
    const snapshot = createOpenSnapshot(() => {
      const live = current();
      if (ready() && live) return live;
      const empty = buildNewThreadCatalog([], [], [], hostId, false);
      if (live?.retryProjects) empty.retryProjects = live.retryProjects;
      return empty;
    }, ready);
    return { hostId, label: option.label, catalog: snapshot };
  });
  return { catalogs, offline, grouped: () => hosts().length > 1 };
}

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

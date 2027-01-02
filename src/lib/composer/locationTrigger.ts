import { asHostId, type HostId } from "../daemon/hostRef";
import type { HostSummary } from "../daemon/domain";
import type { NewThreadLocation, ProjectLocationMode } from "@ren/protocol/ren/sidebar";
import { t } from "../i18n/runtime";
import { createMemo, mapArray, type Accessor } from "solid-js";
import { decodeHostValue, hostValue, type HostOption } from "../daemon/hostOptions";
import { createOpenSnapshot } from "../interaction/stableOrder";
import { offlineLocationHost, type LocationHost } from "../locations/locationFlow";
import type { ProjectLocationDefaults } from "../sidebar/sidebar";
import { isFocusableTarget } from "../interaction/focusHandoff";
import { describeProjectPill, describeWorktreePill } from "../locations/location";
import { buildNewThreadCatalog, type NewThreadCatalog } from "../locations/locationCatalog";
import type { NewWorktreeOptions } from "../locations/worktreeOptions";
import { needsProjectCue } from "./firstRun";

export type DraftHostOption = HostOption & { peer?: Partial<HostSummary> | undefined };

export interface DraftHostPicker {
  value: string;
  label: string;
  isRemote: boolean;
  options: readonly DraftHostOption[];
  onChange: (value: string) => void;
  catalogForHost: (id: HostId | null) => NewThreadCatalog;
  defaultsForHost: (id: HostId | null) => ProjectLocationDefaults | null;
  projectsHostFor: (id: HostId | null) => LocationHost;
}

export const COLUMN_ROWS =
  'button:is([data-picker-row],[aria-expanded]):not(:disabled):not([aria-disabled="true"])';

interface PickerSource {
  catalog: Accessor<NewThreadCatalog>;
  defaults: Accessor<ProjectLocationDefaults | null | undefined>;
  projects: Accessor<LocationHost>;
  defaultBase: (id: string) => string | null;
  connected: Accessor<boolean>;
}

export interface PickerGroup extends PickerSource {
  hostId: HostId | null;
  label: string;
  locationModes: Accessor<Record<string, ProjectLocationMode> | undefined>;
}

function sameLocationModes(
  a: Record<string, ProjectLocationMode> | undefined,
  b: Record<string, ProjectLocationMode> | undefined,
): boolean {
  if (a === b) return true;
  const aKeys = a ? Object.keys(a) : [];
  const bKeys = b ? Object.keys(b) : [];
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (a?.[key] !== b?.[key]) return false;
  }
  return true;
}

export function createPickerCatalogs(
  open: Accessor<boolean>,
  picker: Accessor<DraftHostPicker | null>,
  draft: PickerSource,
) {
  const draftHostId = createMemo(() => {
    const id = draft.catalog().hostId;
    return id ? asHostId(id) : null;
  });
  const hosts = createOpenSnapshot(() => {
    if (!open()) return [];
    return picker()?.options ?? [{ value: hostValue(draftHostId()), label: "", online: true }];
  }, open);
  const online = createMemo(() => hosts().filter((h) => h.online));
  const offline = createMemo(() => hosts().filter((h) => !h.online));
  const bindHost = (hostId: HostId | null) => {
    const catalog = () => picker()?.catalogForHost(hostId);
    const projects = () => picker()?.projectsHostFor(hostId) ?? offlineLocationHost;
    const other = {
      catalog,
      projects,
      defaults: () => picker()?.defaultsForHost(hostId),
      defaultBase: (id: string) => catalog()?.projectById.get(id)?.defaultBaseBranch ?? null,
      connected: () => projects() !== offlineLocationHost,
    };
    const source = () => (hostId === draftHostId() ? draft : other);
    return {
      hostId,
      catalog: () => source().catalog(),
      projects: () => source().projects(),
      defaults: () => source().defaults(),
      defaultBase: (id: string) => source().defaultBase(id),
      connected: () => source().connected(),
    };
  };
  const draftGroup = createMemo<PickerGroup>(() => {
    const current = draft.catalog();
    return {
      ...bindHost(draftHostId()),
      label: "",
      catalog: () => current,
      locationModes: () => draft.defaults()?.locations,
    };
  });
  const groups = mapArray(online, (option): PickerGroup | null => {
    const selection = decodeHostValue(option.value);
    if (selection.kind === "unregistered") return null;
    const group = bindHost(selection.hostId);
    const current = createMemo(group.catalog);
    const locationModes = createMemo(() => group.defaults()?.locations, {
      equals: sameLocationModes,
    });
    const ready = createMemo<boolean>(
      (loaded = false) => loaded || (!!current() && current()?.loaded !== false),
    );
    const snapshot = createOpenSnapshot(() => {
      const live = current();
      if (live && live.loaded !== false) return live;
      const empty = buildNewThreadCatalog([], [], [], group.hostId, false);
      if (live?.retryProjects) empty.retryProjects = live.retryProjects;
      return empty;
    }, ready);
    return { ...group, label: option.label, catalog: snapshot, locationModes };
  });
  const catalogs = createMemo(() => groups().filter((group) => group !== null));
  return { draftGroup, draftHostId, catalogs, offline, grouped: () => hosts().length > 1 };
}

interface LocationTriggerInput {
  catalog: NewThreadCatalog;
  location: NewThreadLocation | null;
  worktreeOptions: NewWorktreeOptions | null;
  defaultBaseBranch: (projectId: string) => string | null;
  connected: boolean;
  hostPicker?: DraftHostPicker | null | undefined;
  hostOnly?: boolean | undefined;
  projectSetup?: boolean | undefined;
  unavailable?: boolean | undefined;
}

export function describeLocationTrigger(input: LocationTriggerInput) {
  const projectCue = needsProjectCue(input.catalog);
  const addsProject = projectCue && !input.location && input.connected && !input.hostPicker;
  const showTrigger = !input.hostOnly && !(addsProject && input.projectSetup);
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
  const hint =
    projectCue && !input.projectSetup
      ? t("composer.location.addProject")
      : unavailable
        ? t("composer.location.noLongerAvailable")
        : "";
  const triggerHost = input.hostPicker?.isRemote ? input.hostPicker.label : "";
  const decodedHost = input.hostPicker?.isRemote ? decodeHostValue(input.hostPicker.value) : null;
  const triggerHostId: HostId | null = decodedHost?.kind === "host" ? decodedHost.hostId : null;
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
    showTrigger,
    projectPill,
    projectId,
    worktreePill,
    showsLocation,
    triggerKind,
    unavailable,
    hint,
    triggerHost,
    triggerHostId,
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

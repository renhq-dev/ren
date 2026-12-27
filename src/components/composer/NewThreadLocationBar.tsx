import {
  batch,
  createMemo,
  createRenderEffect,
  createSignal,
  lazy,
  on,
  onCleanup,
  onMount,
  Show,
  type JSX,
} from "solid-js";
import Folder from "lucide-solid/icons/folder";
import X from "lucide-solid/icons/x";
import type { ProjectLocationDefaults } from "../../lib/sidebar/sidebar";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { isCoarsePointer } from "../../lib/platform/media";
import { createAnimationFrames } from "../../lib/platform/clock";
import {
  COLUMN_ROWS,
  columnFocusTarget,
  describeLocationTrigger,
  revealSelectedInColumn,
  type DraftHostPicker,
} from "../../lib/composer/locationTrigger";
import { hostIdFromValue } from "../../lib/daemon/hostOptions";
import { t } from "../../lib/i18n/runtime";
import { preloadSoon } from "../../lib/idle";
import {
  createPressToggle,
  isImeKeyEvent,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import type { OverlayCloseReason } from "../../lib/interaction/overlay";
import { createAnchoredPlacer } from "../../lib/interaction/placement";
import {
  bindDeferredFocus,
  bindEvent,
  bindObserver,
  createKeyedSignal,
} from "../../lib/interaction/reactive";
import { createRovingFocus } from "../../lib/interaction/rovingFocus";
import { createOpenSnapshot } from "../../lib/interaction/stableOrder";
import {
  buildProjectList,
  buildWorktreeList,
  isProjectChoiceSelected,
  pickBrowseProject,
  projectMatchesQuery,
  type ProjectChoice,
} from "../../lib/locations/location";
import { getLocationProjectId, type NewThreadCatalog } from "../../lib/locations/locationCatalog";
import {
  createLocationFlow,
  type LocationHost,
  locationFormTitle,
  retainedAddProject,
} from "../../lib/locations/locationFlow";
import {
  isTooShortForPopover,
  locationEscapeStep,
  pickLocationSurface,
  type LocationSurface,
} from "../../lib/locations/locationSurface";
import { isCustomWorktree, type NewWorktreeOptions } from "../../lib/locations/worktreeOptions";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { haptic } from "../../lib/platform/platform";
import {
  getSafeTopInset,
  getVisualViewportBounds,
  isEditableElement,
  onVisualViewportResize,
} from "../../lib/platform/viewport";
import { BaseButton } from "../ui/BaseButton";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";
import { bindTrailSlide } from "../ui/DialogTrail";
import { LazyBoundary } from "../ui/LazyBoundary";
import { Pill } from "../ui/Pill";
import { Popover } from "../ui/Popover";
import { LocationHostMenu } from "./LocationHostMenu";
import {
  LocationHostRail,
  LocationHostSelect,
  LocationPlacesColumn,
  LocationProjectsColumn,
  LocationSearchField,
} from "./LocationPickerViews";
import { LocationTriggerButton } from "./LocationTriggerButton";
import styles from "./NewThreadLocationBar.module.css";

export type { DraftHostPicker } from "../../lib/composer/locationTrigger";

interface NewThreadLocationBarProps {
  catalog: NewThreadCatalog;
  defaults?: ProjectLocationDefaults | undefined;
  location: NewThreadLocation | null;
  chosenLocation: NewThreadLocation | null;
  worktreeOptions: NewWorktreeOptions | null;
  draftWorktreeOptions: NewWorktreeOptions | null;
  defaultBaseBranch: (projectId: string) => string | null;
  host: LocationHost;
  hostPicker?: DraftHostPicker | null | undefined;
  hostOnly?: boolean | undefined;
  quietProjectCue?: boolean | undefined;
  connected: boolean;
  isMobile: boolean;
  bottomInset?: number;
  unavailable?: boolean;
  openRequest?: { seq: number; byKeyboard: boolean } | null;
  folderName?: string | null;
  onClearFolder?: () => void;
  onSelectLocation: (location: NewThreadLocation, options?: NewWorktreeOptions | null) => void;
  onDonePicker?: () => void;
}

const LocationFormView = lazy(() => import("../ui/LocationFormView"));

const placeTargetPicker = createAnchoredPlacer({
  side: "above-or-below",
  bounds: "main",
  inset: 12,
  maxHeight: 344,
  sizing: "fixed",
  minRoom: 180,
  respectClipTop: true,
  aboveClearance: 20,
  constrainWidth: true,
});

const readIsShort = () => isTooShortForPopover(getVisualViewportBounds().height, getSafeTopInset());

const isKeyboardOpen = () => document.documentElement.dataset.keyboardOpen === "true";

const emptyCatalogFor = (hostId?: string | null): NewThreadCatalog => ({
  ...(hostId ? { hostId } : {}),
  loaded: false,
  activeGroups: [],
  dormantProjects: [],
  onlyProject: null,
  locationById: new Map(),
  projectById: new Map(),
});

type SheetStep = "projects" | "locations";

export function NewThreadLocationBar(props: NewThreadLocationBarProps) {
  const frames = createAnimationFrames();
  const hostOnly = createMemo(() => Boolean(props.hostOnly));
  const [open, setOpen] = createKeyedSignal(hostOnly, () => false);
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const [formOpen, setFormOpen] = createKeyedSignal(hostOnly, () => false);
  const [isShort, setIsShort] = createSignal(readIsShort());
  const [query, setQuery] = createSignal("");
  const [showAllProjects, setShowAllProjects] = createSignal(false);
  const [browsePick, setBrowsePick] = createSignal<string | null>(null);
  const [sheetStep, setSheetStep] = createSignal<SheetStep>("locations");
  const preloadForm = () => LocationFormView.preload();
  preloadSoon(preloadForm);

  let triggerEl: HTMLButtonElement | undefined;
  const moveInColumn = createRovingFocus({ items: COLUMN_ROWS, reveal: true });
  const onColumnKeyDown = (e: KeyboardEvent) => {
    if (
      (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") &&
      (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
    ) {
      return;
    }
    moveInColumn(e);
  };
  let projectsEl: HTMLDivElement | undefined;
  let locationsEl: HTMLDivElement | undefined;
  let lastProjectEl: HTMLElement | null = null;
  let lastLocation: { id: string | null; el: HTMLElement } | null = null;
  let searchEl: HTMLInputElement | undefined;
  let formEl: HTMLFormElement | undefined;
  let wasTyping = false;
  let keyboardWasOpen = isKeyboardOpen();

  const triggerView = createMemo(() =>
    describeLocationTrigger({
      catalog: props.catalog,
      location: props.location,
      worktreeOptions: props.worktreeOptions,
      defaultBaseBranch: (id) => props.defaultBaseBranch(id),
      connected: props.connected,
      hostPicker: props.hostPicker,
      hostOnly: props.hostOnly,
      quietProjectCue: props.quietProjectCue,
      unavailable: props.unavailable,
    }),
  );
  const projectId = createMemo(() => triggerView().projectId);
  const baseFor = (id: string | null) => (id ? props.defaultBaseBranch(id) : null);
  const draftWorktreeOptions = createMemo(() => props.draftWorktreeOptions);

  const syncShort = () => {
    setIsShort(readIsShort());
    keyboardWasOpen = isKeyboardOpen();
  };
  bindEvent(() => window, "resize", syncShort);
  onMount(() => {
    onCleanup(onVisualViewportResize(syncShort));
  });

  const finishPicker = () => {
    setOpen(false);
    setFormOpen(false);
    props.onDonePicker?.();
  };

  const connected = createMemo(() => props.connected);
  const flow = createLocationFlow({
    host: () => props.host,
    retainAdd: retainedAddProject,
    catalog: () => props.catalog,
    location: () => props.location,
    chosenLocation: () => props.chosenLocation,
    worktreeOptions: draftWorktreeOptions,
    defaultBaseBranch: (id) => props.defaultBaseBranch(id),
    connected,
    isOpen: () => open() || formOpen(),
    onSelect: (location, options) => props.onSelectLocation(location, options),
    onDone: finishPicker,
  });
  const inList = createMemo(() => flow.view().kind === "list");
  const catalogHostKey = createMemo(() => {
    const pickerHost = props.hostPicker ? hostIdFromValue(props.hostPicker.value) : null;
    return [pickerHost ?? "", props.catalog.hostId ?? "", Number(inList())].join("\0");
  });
  const catalogReady = createMemo(() => props.catalog.loaded !== false);
  const catalogFrozen = createMemo<{ key: string; frozen: boolean }>(
    (prev) => {
      const key = catalogHostKey();
      if (!open()) return { key, frozen: false };
      const keep = prev.key === key && prev.frozen;
      return { key, frozen: keep || catalogReady() };
    },
    { key: "", frozen: false },
  );
  const pickerCatalog = createOpenSnapshot(
    () => (catalogReady() ? props.catalog : emptyCatalogFor(props.catalog.hostId)),
    () => catalogFrozen().frozen,
    catalogHostKey,
  );
  const pickerProjectId = createMemo(() => getLocationProjectId(props.location, pickerCatalog()));

  const defaults = createMemo(() =>
    pickerCatalog().hostId || props.hostPicker?.isRemote ? null : (props.defaults ?? null),
  );
  const projects = createMemo(() =>
    buildProjectList(pickerCatalog(), query(), defaults()?.locations),
  );
  const selectedDormant = createMemo(() => {
    const id = projectId();
    return Boolean(id && props.catalog.dormantProjects.some((p) => p.projectId === id));
  });
  const browseId = createMemo(() =>
    pickBrowseProject(projects(), [browsePick(), pickerProjectId()]),
  );
  const browseProject = createMemo(() => {
    const id = browseId();
    return id ? (pickerCatalog().projectById.get(id) ?? null) : null;
  });
  const browseChoice = createMemo(() => {
    const id = browseId();
    const list = projects();
    return [...list.active, ...list.dormant].find((p) => p.projectId === id) ?? null;
  });
  const browseLabel = () => browseProject()?.label ?? "";
  const locationsTitle = () => t("composer.location.locationIn", { project: browseLabel() });
  const inBrowse = () => Boolean(browseId()) && pickerProjectId() === browseId();
  const worktrees = createMemo(() => {
    const id = browseId();
    if (!id) return null;
    const catalog = pickerCatalog();
    const scoped = projectMatchesQuery(catalog, id, query()) ? "" : query();
    return buildWorktreeList(catalog, id, scoped, baseFor(id));
  });
  const customWorktree = createMemo(
    () =>
      inBrowse() &&
      props.location?.kind === "worktree" &&
      isCustomWorktree(draftWorktreeOptions(), baseFor(browseId())),
  );

  const lastLocationEl = () => (lastLocation?.id === browseId() ? lastLocation.el : null);

  const changeQuery = (next: string) => {
    setQuery(next);
    lastProjectEl = null;
    lastLocation = null;
    if (projectsEl) projectsEl.scrollTop = 0;
    if (locationsEl) locationsEl.scrollTop = 0;
  };
  const formDialogOpen = () => formOpen() && !inList();
  const formTitle = createMemo(() => locationFormTitle(flow.formView()));
  const surface = createMemo<LocationSurface | null>(
    (last) => pickLocationSurface(open(), props.isMobile, isShort(), last === "sheet" && !inList()),
    null,
  );
  const sheetOpen = createMemo(() => surface() === "sheet");
  const initialSheetHostPicker = createOpenSnapshot(() => props.hostPicker ?? null, sheetOpen);
  const sheetHostPicker = createMemo<DraftHostPicker | null>((prev) => {
    if (!sheetOpen()) return props.hostPicker ?? null;
    const initial = initialSheetHostPicker();
    if (!initial) return null;
    const live = props.hostPicker;
    if (live) return live;
    const retained = prev ?? initial;
    return {
      ...retained,
      options: retained.options.filter((opt) => opt.value === retained.value),
    };
  });
  const sheetIsShort = createMemo<boolean>((last) => (sheetOpen() ? isShort() : last), false);
  const listDepth = createMemo(() =>
    sheetStep() === "locations" && browseProject()?.isGit ? 1 : 0,
  );
  const sheetDepth = createMemo(() => (inList() ? listDepth() : 2));
  const shownSheetDepth = createMemo<number>((last) => (sheetOpen() ? sheetDepth() : last), 0);
  const shownInList = createMemo<boolean>((last) => (sheetOpen() ? inList() : last), true);
  const formTrail = createMemo(() => [
    {
      label: listDepth() === 1 ? browseLabel() : t("composer.location.projects"),
      disabled: flow.shownBusy(),
      onSelect: () => flow.back(),
    },
  ]);
  const locationsTrail = createMemo(() => [
    { label: t("composer.location.projects"), onSelect: () => setSheetStep("projects") },
  ]);
  const [sheetPanel, setSheetPanel] = createSignal<HTMLDivElement>();
  const [sheetBodyEl, setSheetBodyEl] = createSignal<HTMLDivElement>();
  bindTrailSlide({
    host: sheetPanel,
    content: sheetBodyEl,
    place: () => ({ tab: "location", depth: sheetDepth() }),
    open: sheetOpen,
  });

  bindObserver(
    () => (sheetOpen() && sheetIsShort() && shownInList() ? (sheetBodyEl() ?? null) : null),
    (el) => {
      const fade = attachScrollFade(el);
      return () => fade.stop();
    },
  );

  createRenderEffect(() => {
    wasTyping = surface() !== null && isEditableElement(document.activeElement);
  });

  bindObserver(inList, () => {
    setFormOpen(false);
  });

  const openForm = (show: () => void) =>
    batch(() => {
      show();
      if (surface() !== "popover") return;
      setOpen(false);
      setFormOpen(true);
    });

  const closeForm = () => {
    flow.back();
    setFormOpen(false);
  };

  const shouldAutoFocus = () => openedByKeyboard() || !isCoarsePointer();

  const focusFormField = () => {
    if (!shouldAutoFocus()) return;
    frames.replace(() =>
      formEl
        ?.querySelector<HTMLInputElement>(`[data-field="${flow.field()}"]`)
        ?.focus({ preventScroll: true }),
    );
  };
  const listFocus = () =>
    (searchEl?.isConnected ? searchEl : undefined) ??
    columnFocusTarget(locationsEl, lastLocationEl()) ??
    columnFocusTarget(projectsEl, lastProjectEl);
  const activeInput = () =>
    inList()
      ? listFocus()
      : formEl?.querySelector<HTMLInputElement>(`[data-field="${flow.field()}"]`);

  bindDeferredFocus(inList, (isList) => {
    if (!open()) return null;
    if (shouldAutoFocus()) return activeInput();
    return !isList ? sheetBodyEl()?.querySelector<HTMLElement>("[data-crumb-back]") : null;
  });

  bindDeferredFocus(sheetDepth, (depth, prev) => {
    if (!sheetOpen() || depth === 2 || prev === 2 || prev === undefined) return null;
    if (searchEl && document.activeElement === searchEl) return null;
    const back =
      depth === 1 ? sheetBodyEl()?.querySelector<HTMLElement>("[data-crumb-back]") : null;
    return (
      back ??
      columnFocusTarget(
        depth === 1 ? locationsEl : projectsEl,
        depth === 1 ? lastLocationEl() : lastProjectEl,
      )
    );
  });

  const formModeKey = createMemo(() => `${flow.form().mode}:${flow.form().source}`);
  bindDeferredFocus(
    formModeKey,
    () => (open() && !inList() && shouldAutoFocus() ? activeInput() : null),
    { sync: true },
  );

  const close = (reason?: OverlayCloseReason) => {
    const step = reason === "escape" ? locationEscapeStep(!inList(), query().length > 0) : "close";
    if (step === "back") {
      flow.back();
      return;
    }
    if (step === "close") {
      setOpen(false);
      return;
    }
    changeQuery("");
    listFocus()?.focus({ preventScroll: true });
  };

  const openPicker = (byKeyboard = false) => {
    if (open()) {
      setOpen(false);
      return;
    }
    void preloadForm().catch(() => {});
    lastProjectEl = null;
    lastLocation = null;
    batch(() => {
      setOpenedByKeyboard(byKeyboard);
      setQuery("");
      setBrowsePick(null);
      setSheetStep(triggerView().projectPill.isGit ? "locations" : "projects");
      if (selectedDormant()) setShowAllProjects(true);
    });
    flow.reopen();
    if (triggerView().projectCue && connected() && inList() && !props.hostPicker) flow.openAdd();
    if (!inList() && pickLocationSurface(true, props.isMobile, isShort()) === "popover") {
      setFormOpen(true);
      return;
    }
    const active = document.activeElement;
    if (!byKeyboard && isCoarsePointer() && isEditableElement(active))
      (active as HTMLElement).blur();
    setOpen(true);
  };

  const trigger = createPressToggle(open);
  const clickTrigger = (e: MouseEvent) => {
    if (trigger.closes(e)) setOpen(false);
    else openPicker(isKeyboardActivation(e));
  };

  bindObserver(
    () => props.openRequest,
    (req) => {
      if (props.hostOnly || open() || formOpen()) return;
      openPicker(req.byKeyboard);
    },
    { defer: true },
  );

  const pick = (location: NewThreadLocation, selected: boolean) => {
    if (!selected) haptic("select");
    props.onSelectLocation(location, null);
    finishPicker();
  };

  const pickProject = (choice: ProjectChoice) => {
    if (
      choice.isGit ||
      !isProjectChoiceSelected(choice, props.location, pickerCatalog()) ||
      triggerView().unavailable
    ) {
      haptic("select");
      props.onSelectLocation(choice.location, null);
    }
    finishPicker();
  };

  const chooseProject = (choice: ProjectChoice, mode: LocationSurface) => {
    if (!choice.isGit) {
      pickProject(choice);
    } else if (mode === "sheet") {
      batch(() => {
        setBrowsePick(choice.projectId);
        setSheetStep("locations");
      });
    } else if (browseId() !== choice.projectId) {
      setBrowsePick(choice.projectId);
    } else {
      pickProject(choice);
    }
  };

  const crossColumn = (e: KeyboardEvent) => {
    if (e.defaultPrevented || isImeKeyEvent(e) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
      return;
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const target =
      e.key === "ArrowRight"
        ? columnFocusTarget(locationsEl, lastLocationEl())
        : columnFocusTarget(projectsEl, lastProjectEl);
    if (!target || target.contains(e.target as Node)) return;
    e.preventDefault();
    target.focus({ preventScroll: true });
    if (typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "nearest" });
    }
  };

  const searchArrowDown = (mode: LocationSurface) =>
    columnFocusTarget(
      mode === "sheet" && sheetDepth() === 0 ? projectsEl : locationsEl,
      mode === "sheet" && sheetDepth() === 0 ? lastProjectEl : lastLocationEl(),
    ) ?? columnFocusTarget(projectsEl, lastProjectEl);

  const projectsColumn = (mode: LocationSurface) => (
    <LocationProjectsColumn
      defaults={defaults()}
      mode={mode}
      catalog={pickerCatalog()}
      location={props.location}
      projects={projects()}
      browseId={browseId()}
      query={query()}
      showAllProjects={showAllProjects()}
      onToggleShowAll={() => setShowAllProjects((v) => !v)}
      onChooseProject={chooseProject}
      onOpenAdd={() => openForm(() => flow.openAdd())}
      onKeyDown={onColumnKeyDown}
      onFocusRow={(row) => {
        lastProjectEl = row;
      }}
      onRef={(el) => {
        projectsEl = el;
      }}
      onCleanupRef={(el) => {
        if (projectsEl === el) projectsEl = undefined;
      }}
    />
  );

  const locationsColumn = (mode: LocationSurface) => (
    <LocationPlacesColumn
      defaults={defaults()}
      mode={mode}
      catalog={pickerCatalog()}
      location={props.location}
      draftWorktreeOptions={draftWorktreeOptions()}
      hasBrowseProject={Boolean(browseProject())}
      locationsTitle={locationsTitle()}
      browseId={browseId()}
      browseLabel={browseLabel()}
      browseChoice={browseChoice()}
      inBrowse={inBrowse()}
      defaultBase={baseFor(browseId())}
      customWorktree={customWorktree()}
      worktrees={worktrees()}
      query={query()}
      onPick={pick}
      onPickProject={pickProject}
      onOpenWorktree={(id, label) => openForm(() => flow.openWorktree(id, label))}
      onOpenBase={(locationId, title) => openForm(() => flow.openBase(locationId, title))}
      onKeyDown={onColumnKeyDown}
      onFocusRow={(row) => {
        lastLocation = { id: browseId(), el: row };
      }}
      onRef={(el) => {
        locationsEl = el;
      }}
      onCleanupRef={(el) => {
        if (locationsEl === el) locationsEl = undefined;
      }}
    />
  );

  const formView = (surfaceKind?: "dialog") => (
    <LazyBoundary
      title={t("composer.location.formLoadError")}
      label={t("composer.location.loadingForm")}
    >
      <LocationFormView
        flow={flow}
        surface={surfaceKind}
        allowBrowse={!props.hostPicker?.isRemote}
        ref={(el) => {
          formEl = el;
          if (surfaceKind === "dialog") focusFormField();
        }}
      />
    </LazyBoundary>
  );

  const renderPickerContent = (mode: LocationSurface, content: () => JSX.Element) => {
    onMount(() => {
      const isSheet = mode === "sheet";
      const keyboardClosed = keyboardWasOpen && !isKeyboardOpen();
      const keepTyping = wasTyping && (isSheet || !keyboardClosed);
      if (keepTyping) activeInput()?.focus({ preventScroll: true });
      const focusSearch =
        keepTyping || openedByKeyboard() || (!isCoarsePointer() && !(isSheet && props.isMobile));
      const raf = requestAnimationFrame(() => {
        if (inList()) {
          revealSelectedInColumn(projectsEl);
          revealSelectedInColumn(locationsEl);
        }
        if (focusSearch) activeInput()?.focus({ preventScroll: true });
      });
      onCleanup(() => cancelAnimationFrame(raf));
    });
    return content();
  };

  const popoverContent = () => (
    <>
      <div class={styles.topBar}>
        <LocationSearchField
          query={query()}
          onQuery={changeQuery}
          inputRef={(el) => {
            searchEl = el;
          }}
          onArrowDown={() => searchArrowDown("popover")}
        />
        <LocationHostRail hostPicker={props.hostPicker} onResetQuery={() => changeQuery("")} />
      </div>
      <div class={styles.columns} onKeyDown={crossColumn}>
        {projectsColumn("popover")}
        {locationsColumn("popover")}
      </div>
    </>
  );

  const sheetList = () => (
    <>
      <LocationHostSelect hostPicker={sheetHostPicker()} onResetQuery={() => changeQuery("")} />
      <LocationSearchField
        query={query()}
        onQuery={changeQuery}
        inputRef={(el) => {
          searchEl = el;
        }}
        onArrowDown={() => searchArrowDown("sheet")}
      />
      <Show when={shownSheetDepth() === 1} fallback={projectsColumn("sheet")}>
        {locationsColumn("sheet")}
      </Show>
    </>
  );

  return (
    <div class={styles.wrap}>
      <LocationHostMenu
        hostOnly={props.hostOnly}
        hostPicker={props.hostPicker}
        bottomInset={props.bottomInset}
        pickerOpen={open()}
        onBeforeOpen={() => setOpen(false)}
        onDonePicker={props.onDonePicker}
      />

      <Show when={!props.hostOnly}>
        <LocationTriggerButton
          view={triggerView()}
          open={open()}
          buttonRef={(el) => {
            triggerEl = el;
          }}
          onPointerDown={trigger.press}
          onClick={clickTrigger}
        />
      </Show>

      <Show when={!props.hostOnly && props.onClearFolder ? props.folderName : null}>
        {(folder) => (
          <Pill class={styles.folderChip} data-folder-chip="">
            <Folder
              size={13}
              strokeWidth={1.85}
              class={styles.folderChipIcon ?? ""}
              aria-hidden="true"
            />
            <span
              class={styles.folderChipLabel}
              data-tooltip={folder()}
              data-tooltip-overflow="true"
            >
              {folder()}
            </span>
            <BaseButton
              class={styles.folderChipRemove}
              aria-label={t("composer.location.removeFolder")}
              data-tooltip={t("composer.location.moveToInbox")}
              onClick={(e) => {
                const hadFocus = document.activeElement === e.currentTarget;
                const byKeyboard = isKeyboardActivation(e);
                props.onClearFolder?.();
                if (hadFocus && (byKeyboard || !isCoarsePointer())) {
                  triggerEl?.focus({ preventScroll: true });
                }
              }}
            >
              <X size={12} strokeWidth={2} />
            </BaseButton>
          </Pill>
        )}
      </Show>

      <Popover
        when={surface() === "popover"}
        anchor={() =>
          on(
            () => props.bottomInset,
            () => triggerEl,
          )(undefined)
        }
        place={placeTargetPicker}
        portal
        byKeyboard={openedByKeyboard()}
        motion={openedByKeyboard() ? "none" : undefined}
        instantOpen
        onClose={close}
        class={styles.popover}
        role="dialog"
        aria-label={t("composer.location.chooseLocation")}
      >
        {() => renderPickerContent("popover", popoverContent)}
      </Popover>

      <Dialog
        when={formDialogOpen()}
        sheet={props.isMobile}
        byKeyboard={openedByKeyboard()}
        motion={openedByKeyboard() ? "none" : undefined}
        class={styles.formDialog}
        aria-label={formTitle()}
        returnFocus={() => triggerEl}
        onClose={(reason) => (reason === "dismiss" ? setFormOpen(false) : closeForm())}
      >
        {() => (
          <>
            <DialogHeader
              title={formTitle()}
              closeLabel={t("composer.location.closeForm", { title: formTitle() })}
              onClose={() => setFormOpen(false)}
            />
            {formView("dialog")}
          </>
        )}
      </Dialog>

      <Dialog
        when={sheetOpen()}
        sheet
        byKeyboard={openedByKeyboard()}
        motion={openedByKeyboard() ? "none" : undefined}
        exitMs={open() ? 0 : undefined}
        grabber={!sheetIsShort()}
        expandForKeyboard
        ref={(el) => {
          setSheetPanel(el);
          onCleanup(() => setSheetPanel(undefined));
        }}
        class={styles.sheet}
        data-short={sheetIsShort() ? "true" : undefined}
        aria-label={t("composer.location.chooseLocation")}
        returnFocus={() => triggerEl}
        onClose={close}
      >
        {() => (
          <div
            ref={(el) => {
              setSheetBodyEl(el);
              onCleanup(() => {
                setSheetBodyEl((current) => (current === el ? undefined : current));
              });
            }}
            class={styles.sheetBody}
            data-view={
              shownSheetDepth() === 2 ? "form" : shownSheetDepth() === 1 ? "places" : "list"
            }
          >
            <DialogHeader
              title={
                shownSheetDepth() === 2
                  ? formTitle()
                  : shownSheetDepth() === 1
                    ? locationsTitle()
                    : t("composer.location.projects")
              }
              trail={
                shownSheetDepth() === 2
                  ? formTrail()
                  : shownSheetDepth() === 1
                    ? locationsTrail()
                    : undefined
              }
              closeLabel={t("composer.location.closePicker")}
              onClose={() => close()}
            />
            {renderPickerContent("sheet", () => (
              <Show when={shownInList()} fallback={formView()}>
                {sheetList()}
              </Show>
            ))}
          </div>
        )}
      </Dialog>
    </div>
  );
}

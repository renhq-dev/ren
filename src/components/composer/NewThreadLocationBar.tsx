import { shouldCollapseList } from "../../lib/collapsibleList";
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
  createPickerCatalogs,
  describeLocationTrigger,
  revealSelectedInColumn,
  type DraftHostPicker,
} from "../../lib/composer/locationTrigger";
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
import {
  buildProjectList,
  buildWorktreeList,
  isProjectChoiceSelected,
  pickBrowseProject,
  projectMatchesQuery,
  sameProject,
  type ProjectRef,
  type ProjectChoice,
} from "../../lib/locations/location";
import type { NewThreadCatalog } from "../../lib/locations/locationCatalog";
import {
  createLocationFlow,
  type LocationHost,
  locationFormTitle,
  offlineLocationHost,
  retainedAddProject,
} from "../../lib/locations/locationFlow";
import {
  afterDetachedFormBack,
  isTooShortForPopover,
  locationEscapeStep,
  openLocationPresentation,
  pickLocationSurface,
  type LocationPresentation,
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
  LocationPlacesColumn,
  LocationProjectsColumn,
  LocationSearchField,
} from "./LocationPickerViews";
import { LocationTriggerButton } from "./LocationTriggerButton";
import styles from "./NewThreadLocationBar.module.css";

export type { DraftHostPicker } from "../../lib/composer/locationTrigger";

interface NewThreadLocationBarProps {
  catalog: NewThreadCatalog;
  defaults?: ProjectLocationDefaults | null | undefined;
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

type SheetStep = "projects" | "locations";

export function NewThreadLocationBar(props: NewThreadLocationBarProps) {
  const frames = createAnimationFrames();
  const hostOnly = createMemo(() => Boolean(props.hostOnly));
  const hostPicker = createMemo(() => props.hostPicker ?? null);
  const draftCatalog = createMemo(() => props.catalog);
  const draftLocation = createMemo(() => props.location);
  const chosenLocation = createMemo(() => props.chosenLocation);
  const defaultBaseBranch = createMemo(() => props.defaultBaseBranch);
  const connected = createMemo(() => props.connected);
  const isMobile = createMemo(() => props.isMobile);
  const onSelectLocation = createMemo(() => props.onSelectLocation);
  const onDonePicker = createMemo(() => props.onDonePicker);
  const onClearFolder = createMemo(() => props.onClearFolder);
  const folderName = createMemo(() => (!hostOnly() && onClearFolder() ? props.folderName : null));
  const bottomInset = createMemo(() => props.bottomInset);
  const [presentation, setPresentation] = createKeyedSignal(
    hostOnly,
    (): LocationPresentation => "closed",
  );
  const pickerOpen = createMemo(() => presentation() === "picker");
  const active = createMemo(() => presentation() !== "closed");
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const [isShort, setIsShort] = createSignal(readIsShort());
  const [query, setQuery] = createSignal("");
  const [expanded, setShowAllProjects] = createSignal<boolean>();
  const [browsePick, setBrowsePick] = createSignal<ProjectRef | null>(null);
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
  let lastLocation: { project: ProjectRef | null; el: HTMLElement } | null = null;
  let searchEl: HTMLInputElement | undefined;
  let formEl: HTMLFormElement | undefined;
  let wasTyping = false;
  let keyboardWasOpen = isKeyboardOpen();

  const pickerMotion = createMemo(() => (openedByKeyboard() ? ("none" as const) : undefined));
  const triggerView = createMemo(() =>
    describeLocationTrigger({
      catalog: draftCatalog(),
      location: draftLocation(),
      worktreeOptions: props.worktreeOptions,
      defaultBaseBranch: defaultBaseBranch(),
      connected: connected(),
      hostPicker: hostPicker(),
      hostOnly: hostOnly(),
      quietProjectCue: props.quietProjectCue,
      unavailable: props.unavailable,
    }),
  );
  const projectId = createMemo(() => triggerView().projectId);
  const draftHostId = createMemo(() => draftCatalog().hostId ?? null);
  const picker = createPickerCatalogs(active, hostPicker, draftCatalog);
  const projects = createMemo(() =>
    picker.catalogs().map(({ hostId, label, catalog }) => {
      const defaults =
        hostId === draftHostId() ? props.defaults : hostPicker()?.defaultsForHost(hostId);
      return {
        hostId,
        label,
        catalog: catalog(),
        defaults,
        ...buildProjectList(catalog(), query(), defaults?.locations),
      };
    }),
  );
  const selectedProject = createMemo(() => {
    const id = projectId();
    return id ? { hostId: draftHostId(), projectId: id } : null;
  });
  const dormantCount = createMemo(() =>
    projects().reduce((sum, group) => sum + group.dormant.length, 0),
  );
  const showAllProjects = createMemo(
    () => expanded() ?? (picker.grouped() && !projects().some((group) => group.active.length)),
  );
  const browseChoice = createMemo(() =>
    pickBrowseProject(
      projects(),
      [browsePick(), selectedProject()],
      !picker.grouped() ||
        !shouldCollapseList(dormantCount()) ||
        showAllProjects() ||
        !!query().trim(),
    ),
  );
  const browseGroup = createMemo(() =>
    projects().find((group) => group.hostId === browseChoice()?.hostId),
  );
  const pickerCatalog = createMemo(() => browseGroup()?.catalog ?? draftCatalog());
  const browseId = createMemo(() => browseChoice()?.projectId ?? null);
  const browseLabel = () => browseChoice()?.label ?? "";
  const locationsTitle = () =>
    picker.grouped()
      ? t("composer.location.hostDetail", {
          label: browseLabel(),
          detail: browseGroup()?.label ?? "",
        })
      : t("composer.location.locationIn", { project: browseLabel() });
  const inBrowse = () => sameProject(selectedProject(), browseChoice());
  const baseFor = (catalog: NewThreadCatalog, id: string) =>
    (catalog.hostId ?? null) === draftHostId()
      ? defaultBaseBranch()(id)
      : (catalog.projectById.get(id)?.defaultBaseBranch ?? null);
  const browseBase = createMemo(() => {
    const id = browseId();
    return id ? baseFor(pickerCatalog(), id) : null;
  });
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
    setPresentation("closed");
    onDonePicker()?.();
  };

  const [formTarget, setFormTarget] = createSignal<NewThreadCatalog>();
  const formCatalog = () => formTarget() ?? draftCatalog();
  const formHostId = createMemo(() => formCatalog().hostId ?? null);
  const formInDraft = () => formHostId() === draftHostId();
  const formHost = createMemo(() =>
    formInDraft()
      ? props.host
      : (hostPicker()?.projectsHostFor(formHostId()) ?? offlineLocationHost),
  );
  const flow = createLocationFlow({
    host: formHost,
    retainAdd: retainedAddProject,
    catalog: formCatalog,
    location: () => (formInDraft() ? draftLocation() : null),
    chosenLocation,
    worktreeOptions: draftWorktreeOptions,
    defaultBaseBranch: (id) => baseFor(formCatalog(), id),
    connected: () => (formInDraft() ? connected() : formHost() !== offlineLocationHost),
    isOpen: active,
    onSelect: (location, options) => onSelectLocation()(location, options),
    onDone: finishPicker,
  });
  const { inList } = flow;
  const selectedDormant = createMemo(() => {
    const id = projectId();
    return Boolean(id && draftCatalog().dormantProjects.some((p) => p.projectId === id));
  });
  const worktrees = createMemo(() => {
    const id = browseId();
    if (!id) return null;
    const catalog = pickerCatalog();
    const scoped = projectMatchesQuery(catalog, id, query()) ? "" : query();
    return buildWorktreeList(catalog, id, scoped, browseBase());
  });
  const customWorktree = createMemo(
    () =>
      inBrowse() &&
      draftLocation()?.kind === "worktree" &&
      isCustomWorktree(draftWorktreeOptions(), browseBase()),
  );

  const lastLocationEl = () =>
    lastLocation && sameProject(lastLocation.project, browseChoice()) ? lastLocation.el : null;

  const changeQuery = (next: string) => {
    setQuery(next);
    lastProjectEl = null;
    lastLocation = null;
    if (projectsEl) projectsEl.scrollTop = 0;
    if (locationsEl) locationsEl.scrollTop = 0;
  };
  const formDialogOpen = createMemo(() => presentation() === "detached-form" && !inList());
  const formTitle = createMemo(() => locationFormTitle(flow.formView()));
  const surface = createMemo<LocationSurface | null>(
    (last) =>
      pickLocationSurface(pickerOpen(), isMobile(), isShort(), last === "sheet" && !inList()),
    null,
  );
  const sheetOpen = createMemo(() => surface() === "sheet");
  const sheetIsShort = createMemo<boolean>((last) => (sheetOpen() ? isShort() : last), false);
  const listDepth = createMemo(() =>
    sheetStep() === "locations" && browseChoice()?.isGit ? 1 : 0,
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
    if (presentation() === "detached-form") setPresentation("closed");
  });

  const openForm = (catalog: NewThreadCatalog, show: () => void) =>
    batch(() => {
      setFormTarget(catalog);
      show();
      setPresentation(openLocationPresentation(surface(), inList()));
    });

  const closeForm = () =>
    batch(() => {
      flow.back();
      setPresentation(afterDetachedFormBack(inList(), picker.grouped()));
    });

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
    if (!pickerOpen()) return null;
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
    () => (pickerOpen() && !inList() && shouldAutoFocus() ? activeInput() : null),
    { sync: true },
  );

  const close = (reason?: OverlayCloseReason) => {
    const step = reason === "escape" ? locationEscapeStep(!inList(), query().length > 0) : "close";
    if (step === "back") {
      flow.back();
      return;
    }
    if (step === "close") {
      setPresentation("closed");
      return;
    }
    changeQuery("");
    listFocus()?.focus({ preventScroll: true });
  };

  const openPicker = (byKeyboard = false) => {
    if (pickerOpen()) {
      setPresentation("closed");
      return;
    }
    void preloadForm().catch(() => {});
    lastProjectEl = null;
    lastLocation = null;
    batch(() => {
      setOpenedByKeyboard(byKeyboard);
      setQuery("");
      setBrowsePick(null);
      setSheetStep(!hostPicker() && triggerView().projectPill.isGit ? "locations" : "projects");
      if (selectedDormant()) setShowAllProjects(true);
      else if (hostPicker()) setShowAllProjects(undefined);
    });
    flow.reopen();
    if (inList()) {
      setFormTarget(undefined);
      if (triggerView().projectCue && connected() && !hostPicker()) flow.openAdd();
    }
    const next = openLocationPresentation(
      pickLocationSurface(true, isMobile(), isShort()),
      inList(),
    );
    const focused = document.activeElement;
    if (next === "picker" && !byKeyboard && isCoarsePointer() && isEditableElement(focused))
      (focused as HTMLElement).blur();
    setPresentation(next);
  };

  const trigger = createPressToggle(pickerOpen);
  const clickTrigger = (e: MouseEvent) => {
    if (trigger.closes(e)) setPresentation("closed");
    else openPicker(isKeyboardActivation(e));
  };

  bindObserver(
    () => props.openRequest,
    (req) => {
      if (hostOnly() || active()) return;
      openPicker(req.byKeyboard);
    },
    { defer: true },
  );

  const pick = (location: NewThreadLocation, selected: boolean) => {
    if (!selected) haptic("select");
    onSelectLocation()(location, null);
    finishPicker();
  };

  const pickProject = (choice: ProjectChoice) => {
    if (
      choice.isGit ||
      !isProjectChoiceSelected(choice, draftLocation(), draftCatalog()) ||
      triggerView().unavailable
    ) {
      haptic("select");
      onSelectLocation()(choice.location, null);
    }
    finishPicker();
  };

  const chooseProject = (choice: ProjectChoice, mode: LocationSurface) => {
    if (!choice.isGit) {
      pickProject(choice);
    } else if (mode === "sheet") {
      batch(() => {
        setBrowsePick(choice);
        setSheetStep("locations");
      });
    } else if (
      !sameProject(browseChoice(), choice) ||
      (choice.hostId !== draftHostId() && !sameProject(browsePick(), choice))
    ) {
      setBrowsePick(choice);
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

  const searchArrowDown = (mode: LocationSurface) => {
    const projectsFirst = mode === "sheet" ? sheetDepth() === 0 : picker.grouped();
    return (
      (projectsFirst ? undefined : columnFocusTarget(locationsEl, lastLocationEl())) ??
      columnFocusTarget(projectsEl, lastProjectEl)
    );
  };

  const projectsColumn = (mode: LocationSurface) => (
    <LocationProjectsColumn
      mode={mode}
      location={draftLocation()}
      projects={projects()}
      grouped={picker.grouped()}
      offline={picker.offline()}
      browseChoice={browseChoice()}
      onBrowse={setBrowsePick}
      query={query()}
      dormantCount={dormantCount()}
      showAllProjects={showAllProjects()}
      onToggleShowAll={() => setShowAllProjects(!showAllProjects())}
      onChooseProject={chooseProject}
      onOpenAdd={(catalog) => openForm(catalog, flow.openAdd)}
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
      defaults={browseGroup()?.defaults ?? null}
      mode={mode}
      catalog={pickerCatalog()}
      location={draftLocation()}
      draftWorktreeOptions={draftWorktreeOptions()}
      grouped={picker.grouped()}
      locationsTitle={locationsTitle()}
      browseId={browseId()}
      browseLabel={browseLabel()}
      browseChoice={browseChoice()}
      inBrowse={inBrowse()}
      defaultBase={browseBase()}
      customWorktree={customWorktree()}
      worktrees={worktrees()}
      query={query()}
      onPick={pick}
      onPickProject={pickProject}
      onOpenWorktree={(id, label) => openForm(pickerCatalog(), () => flow.openWorktree(id, label))}
      onOpenBase={(locationId, title) =>
        openForm(pickerCatalog(), () => flow.openBase(locationId, title))
      }
      onKeyDown={onColumnKeyDown}
      onFocusRow={(row) => {
        lastLocation = { project: browseChoice(), el: row };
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
        allowBrowse={!formHostId()}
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
        keepTyping || openedByKeyboard() || (!isCoarsePointer() && !(isSheet && isMobile()));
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
      </div>
      <div class={styles.columns} onKeyDown={crossColumn}>
        {projectsColumn("popover")}
        {locationsColumn("popover")}
      </div>
    </>
  );

  const sheetList = () => (
    <>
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
        hostOnly={hostOnly()}
        hostPicker={hostPicker()}
        bottomInset={bottomInset()}
        pickerOpen={pickerOpen()}
        onBeforeOpen={() => setPresentation("closed")}
        onDonePicker={onDonePicker()}
      />

      <Show when={!hostOnly()}>
        <LocationTriggerButton
          view={triggerView()}
          open={pickerOpen()}
          buttonRef={(el) => {
            triggerEl = el;
          }}
          onPointerDown={trigger.press}
          onClick={clickTrigger}
        />
      </Show>

      <Show when={folderName()}>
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
                onClearFolder()?.();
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
        anchor={() => on(bottomInset, () => triggerEl)(undefined)}
        place={placeTargetPicker}
        portal
        byKeyboard={openedByKeyboard()}
        motion={pickerMotion()}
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
        sheet={isMobile()}
        byKeyboard={openedByKeyboard()}
        motion={pickerMotion()}
        data-host-id={formHostId() ?? ""}
        class={styles.formDialog}
        aria-label={formTitle()}
        returnFocus={() => triggerEl}
        onClose={(reason) => (reason === "dismiss" ? setPresentation("closed") : closeForm())}
      >
        {() => (
          <>
            <DialogHeader
              title={formTitle()}
              closeLabel={t("composer.location.closeForm", { title: formTitle() })}
              onClose={() => setPresentation("closed")}
            />
            {formView("dialog")}
          </>
        )}
      </Dialog>

      <Dialog
        when={sheetOpen()}
        sheet
        byKeyboard={openedByKeyboard()}
        motion={pickerMotion()}
        exitMs={pickerOpen() ? 0 : undefined}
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
            data-host-id={(shownInList() ? browseChoice()?.hostId : formHostId()) ?? ""}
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

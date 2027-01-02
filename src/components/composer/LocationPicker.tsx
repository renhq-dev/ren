import { shouldCollapseList } from "../../lib/collapsibleList";
import type { JSX } from "@solidjs/web";
import { createMemo, createRenderEffect, createSignal, lazy, onSettled, Show } from "solid-js";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { isCoarsePointer } from "../../lib/platform/media";
import { createAnimationFrames } from "../../lib/platform/clock";
import {
  COLUMN_ROWS,
  columnFocusTarget,
  createPickerCatalogs,
  type describeLocationTrigger,
  type PickerGroup,
  revealSelectedInColumn,
} from "../../lib/composer/locationTrigger";
import { t } from "../../lib/i18n/runtime";
import { canHandlePlainKey } from "../../lib/interaction/inputGuards";
import type { OverlayCloseReason } from "../../lib/interaction/overlay";
import { createAnchoredPlacer } from "../../lib/interaction/placement";
import { bindDeferredFocus, bindEvent, bindObserver } from "../../lib/interaction/reactive";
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
import {
  createLocationFlow,
  locationFormTitle,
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
import { isCustomWorktree } from "../../lib/locations/worktreeOptions";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import { haptic } from "../../lib/platform/platform";
import {
  getSafeTopInset,
  getVisualViewportBounds,
  isEditableElement,
  onVisualViewportResize,
} from "../../lib/platform/viewport";
import { HostTag } from "../shared/EntityTags";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";
import { bindTrailSlide } from "../ui/DialogTrail";
import { LazyBoundary } from "../shared/LazyBoundary";
import { Popover } from "../ui/Popover";
import {
  LocationPlacesColumn,
  LocationProjectsColumn,
  LocationSearchField,
} from "./LocationPickerViews";
import styles from "./NewThreadLocationBar.module.css";
import type { NewThreadLocationBarProps } from "./NewThreadLocationBar";

const LocationFormView = lazy(() => import("../shared/LocationFormView"));

const placeTargetPicker = createAnchoredPlacer({ kind: "main", maxHeight: 344, minRoom: 180 });

const readIsShort = () => isTooShortForPopover(getVisualViewportBounds().height, getSafeTopInset());

const isKeyboardOpen = () => document.documentElement.dataset.keyboardOpen === "true";

type SheetStep = "projects" | "locations";

export default function LocationPicker(
  props: NewThreadLocationBarProps & {
    trigger: () => HTMLButtonElement | undefined;
    triggerView: ReturnType<typeof describeLocationTrigger>;
    presentation: LocationPresentation;
    setPresentation: (value: LocationPresentation) => void;
    request: { byKeyboard: boolean } | null;
    onConsume: () => void;
  },
) {
  const frames = createAnimationFrames();
  const hostPicker = createMemo(() => props.hostPicker ?? null);
  const draftDefaults = createMemo(() => props.defaults);
  const draftProjects = createMemo(() => props.host);
  const draftCatalog = createMemo(() => props.catalog);
  const draftLocation = createMemo(() => props.location);
  const chosenLocation = createMemo(() => props.chosenLocation);
  const defaultBaseBranch = createMemo(() => props.defaultBaseBranch);
  const connected = createMemo(() => props.connected);
  const isMobile = createMemo(() => props.isMobile);
  const onSelectLocation = createMemo(() => props.onSelectLocation);
  const onDonePicker = createMemo(() => props.onDonePicker);
  const bottomInset = createMemo(() => props.bottomInset);

  const presentation = () => props.presentation;
  const setPresentation = (next: LocationPresentation) => props.setPresentation(next);
  const triggerView = () => props.triggerView;
  const pickerOpen = createMemo(() => presentation() === "picker");
  const active = createMemo(() => presentation() !== "closed");
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const [isShort, setIsShort] = createSignal(readIsShort());
  const [query, setQuery] = createSignal("");
  const [expanded, setShowAllProjects] = createSignal<boolean>();
  const [browsePick, setBrowsePick] = createSignal<ProjectRef | null>(null);
  const [sheetStep, setSheetStep] = createSignal<SheetStep>("locations");

  const onColumnKeyDown = createRovingFocus({ items: COLUMN_ROWS, reveal: true });
  let projectsEl: HTMLDivElement | undefined;
  let locationsEl: HTMLDivElement | undefined;
  let lastProjectEl: HTMLElement | null = null;
  let lastLocation: { project: ProjectRef | null; el: HTMLElement } | null = null;
  let searchEl: HTMLInputElement | undefined;
  let formEl: HTMLFormElement | undefined;
  let wasTyping = false;
  let keyboardWasOpen = isKeyboardOpen();

  const pickerMotion = createMemo(() => (openedByKeyboard() ? ("none" as const) : undefined));
  const projectId = createMemo(() => triggerView().projectId);
  const picker = createPickerCatalogs(active, hostPicker, {
    catalog: draftCatalog,
    defaults: draftDefaults,
    projects: draftProjects,
    defaultBase: (id) => defaultBaseBranch()(id),
    connected,
  });
  const { draftHostId } = picker;
  const projects = createMemo(() =>
    picker.catalogs().map((group) => ({
      ...group,
      ...buildProjectList(group.catalog(), query(), group.defaults()?.locations),
    })),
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
  const pickerCatalog = createMemo(() => browseGroup()?.catalog() ?? draftCatalog());
  const browseId = createMemo(() => browseChoice()?.projectId ?? null);
  const browseLabel = () => browseChoice()?.label ?? "";
  const locationsTitle = () =>
    picker.grouped()
      ? browseLabel()
      : t("composer.location.locationIn", { project: browseLabel() });
  const inBrowse = () => sameProject(selectedProject(), browseChoice());
  const browseBase = createMemo(() => {
    const id = browseId();
    return id ? (browseGroup()?.defaultBase(id) ?? null) : null;
  });
  const draftWorktreeOptions = createMemo(() => props.draftWorktreeOptions);

  const syncShort = () => {
    setIsShort(readIsShort());
    keyboardWasOpen = isKeyboardOpen();
  };
  bindEvent(() => window, "resize", syncShort);
  onSettled(() => onVisualViewportResize(syncShort));

  const finishPicker = () => {
    setPresentation("closed");
    onDonePicker()?.();
  };

  const [formTarget, setFormTarget] = createSignal<PickerGroup>();
  const formGroup = () => formTarget() ?? picker.draftGroup();
  const formHostId = createMemo(() => formGroup().hostId);
  const flow = createLocationFlow({
    host: () => formGroup().projects(),
    retainAdd: retainedAddProject,
    catalog: () => formGroup().catalog(),
    location: draftLocation,
    chosenLocation,
    worktreeOptions: draftWorktreeOptions,
    defaultBaseBranch: (id) => formGroup().defaultBase(id),
    connected: () => formGroup().connected(),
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
    return buildWorktreeList(catalog, id, scoped);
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
  const surface = createMemo<LocationSurface | null>((last = null) =>
    pickLocationSurface(pickerOpen(), isMobile(), isShort(), last === "sheet" && !inList()),
  );
  const sheetOpen = createMemo(() => surface() === "sheet");
  const sheetIsShort = createMemo<boolean>((last = false) => (sheetOpen() ? isShort() : last));
  const listDepth = createMemo(() =>
    sheetStep() === "locations" && browseChoice()?.isGit ? 1 : 0,
  );
  const sheetDepth = createMemo(() => (inList() ? listDepth() : 2));
  const shownSheetDepth = createMemo<number>((last = 0) => (sheetOpen() ? sheetDepth() : last));
  const shownInList = createMemo<boolean>((last = true) => (sheetOpen() ? inList() : last));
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

  createRenderEffect(surface, (current) => {
    wasTyping = current !== null && isEditableElement(document.activeElement);
  });

  bindObserver(inList, () => {
    if (presentation() === "detached-form") setPresentation("closed");
  });

  const openForm = (group: PickerGroup | undefined, show: (target: PickerGroup) => void) => {
    if (!group) return;
    setFormTarget(group);
    show(group);
    setPresentation(openLocationPresentation(surface(), false));
  };

  const closeForm = () => {
    const canLeave = !flow.busy();
    flow.back();
    setPresentation(afterDetachedFormBack(canLeave ? true : inList(), picker.grouped()));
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
    lastProjectEl = null;
    lastLocation = null;
    setOpenedByKeyboard(byKeyboard);
    setQuery("");
    setBrowsePick(null);
    setSheetStep(!hostPicker() && triggerView().projectPill.isGit ? "locations" : "projects");
    if (selectedDormant()) setShowAllProjects(true);
    else if (hostPicker()) setShowAllProjects(undefined);
    const reopenedToList = !flow.busy() && !flow.error();
    flow.reopen();
    const nowInList = inList() || reopenedToList;
    let willBeInList = nowInList;
    if (nowInList) {
      setFormTarget(undefined);
      if (triggerView().projectCue && connected() && !hostPicker()) {
        setFormTarget(picker.draftGroup());
        flow.openAdd(picker.draftGroup());
        willBeInList = false;
      }
    }
    const next = openLocationPresentation(
      pickLocationSurface(true, isMobile(), isShort()),
      willBeInList,
    );
    const focused = document.activeElement;
    if (
      next === "picker" &&
      !byKeyboard &&
      isCoarsePointer() &&
      focused instanceof HTMLElement &&
      isEditableElement(focused)
    )
      focused.blur();
    setPresentation(next);
  };

  bindObserver(
    () => props.request,
    (req) => {
      props.onConsume();
      openPicker(req.byKeyboard);
    },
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
      setBrowsePick(choice);
      setSheetStep("locations");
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
    if (!canHandlePlainKey(e)) return;
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const target =
      e.key === "ArrowRight"
        ? columnFocusTarget(locationsEl, lastLocationEl())
        : columnFocusTarget(projectsEl, lastProjectEl);
    if (!target || (e.target instanceof Node && target.contains(e.target))) return;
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
      onOpenAdd={(group) => openForm(group, flow.openAdd)}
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
      defaults={browseGroup()?.defaults() ?? null}
      mode={mode}
      catalog={pickerCatalog()}
      location={draftLocation()}
      draftWorktreeOptions={draftWorktreeOptions()}
      grouped={picker.grouped()}
      locationsTitle={locationsTitle()}
      hostId={browseGroup()?.hostId ?? null}
      hostLabel={browseGroup()?.label}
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
      onOpenWorktree={(id, label) =>
        openForm(browseGroup(), (target) => flow.openWorktree(id, label, target))
      }
      onOpenBase={(locationId, title) =>
        openForm(browseGroup(), (target) => flow.openBase(locationId, title, target))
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
        remote={Boolean(formHostId())}
        ref={(el) => {
          formEl = el;
          if (surfaceKind === "dialog") {
            focusFormField();
            return;
          }
          if (!pickerOpen() || inList() || !shouldAutoFocus()) return;
          const activeEl = document.activeElement;
          const focusMoved =
            activeEl instanceof HTMLElement &&
            activeEl !== document.body &&
            activeEl !== sheetBodyEl() &&
            activeEl !== sheetPanel() &&
            !el.contains(activeEl);
          if (!focusMoved) focusFormField();
        }}
      />
    </LazyBoundary>
  );

  const renderPickerContent = (mode: LocationSurface, content: () => JSX.Element) => {
    onSettled(() => {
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
      return () => cancelAnimationFrame(raf);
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
    <>
      <Popover
        when={surface() === "popover"}
        anchor={() => {
          void bottomInset();
          return props.trigger();
        }}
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
        returnFocus={() => props.trigger()}
        onClose={(reason) => (reason === "dismiss" ? setPresentation("closed") : closeForm())}
      >
        {() => (
          <>
            <DialogHeader
              title={formTitle()}
              meta={
                <Show when={formHostId()}>
                  {(id) => <HostTag hostId={id()} label={formGroup().label || undefined} />}
                </Show>
              }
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
        onPanelChange={setSheetPanel}
        class={styles.sheet}
        data-short={sheetIsShort() ? "true" : undefined}
        aria-label={t("composer.location.chooseLocation")}
        returnFocus={() => props.trigger()}
        onClose={close}
      >
        {() => (
          <div
            ref={ownedRef((el) => {
              setSheetBodyEl(el);
              return () => {
                setSheetBodyEl((current) => (current === el ? undefined : current));
              };
            })}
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
              meta={
                <Show
                  when={shownSheetDepth() === 2}
                  fallback={
                    <Show when={shownSheetDepth() === 1 && browseGroup()?.hostId}>
                      {(id) => (
                        <HostTag
                          size="compact"
                          hostId={id()}
                          label={browseGroup()?.label || undefined}
                        />
                      )}
                    </Show>
                  }
                >
                  <Show when={formHostId()}>
                    {(id) => (
                      <HostTag
                        size="compact"
                        hostId={id()}
                        label={formGroup().label || undefined}
                      />
                    )}
                  </Show>
                </Show>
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
    </>
  );
}

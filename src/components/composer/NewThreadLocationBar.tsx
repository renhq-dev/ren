import {
  batch,
  createEffect,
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
import Check from "lucide-solid/icons/check";
import ChevronRight from "lucide-solid/icons/chevron-right";
import GitBranch from "lucide-solid/icons/git-branch";
import Plus from "lucide-solid/icons/plus";
import Server from "lucide-solid/icons/server";
import type { HostOption } from "../../lib/daemon/hostOptions";
import { isCoarsePointer } from "../../lib/composer/composerKeys";
import { isFocusableTarget } from "../../lib/interaction/focusHandoff";
import { isImeKeyEvent, isKeyboardActivation } from "../../lib/interaction/keyGuards";
import { preloadSoon } from "../../lib/idle";
import { Keyed } from "../../lib/keyed";
import {
  buildProjectList,
  buildWorktreeList,
  describeProjectPill,
  describeWorktreePill,
  formatAheadBehind,
  isChoiceSelected,
  isProjectChoiceSelected,
  LOCATION_KIND_LABELS,
  pickBrowseProject,
  projectMatchesQuery,
  type LocationChoice,
  type LocationKind,
  type ProjectChoice,
} from "../../lib/locations/location";
import {
  createLocationFlow,
  type LocationHost,
  locationFormTitle,
  retainedAddProject,
} from "../../lib/locations/locationFlow";
import { shortDisplayPath, type NewThreadCatalog } from "../../lib/locations/locationCatalog";
import {
  describeWorktreeChoice,
  isCustomWorktree,
  type NewWorktreeOptions,
} from "../../lib/locations/worktreeOptions";
import { needsProjectCue } from "../../lib/threads/firstRun";
import {
  isTooShortForPopover,
  locationEscapeStep,
  pickLocationSurface,
  type LocationSurface,
} from "../../lib/locations/locationSurface";
import type { OverlayCloseReason } from "../../lib/interaction/overlay";
import { MENU_ITEM_FIRST } from "../../lib/interaction/menuKeys";
import { placeLocationList, placeTargetPicker } from "../../lib/interaction/placement";
import { createPressToggle } from "../../lib/interaction/pressToggle";
import {
  attachRovingTabIndex,
  createRovingFocus,
  MENU_ITEMS,
} from "../../lib/interaction/rovingFocus";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { haptic } from "../../lib/platform/platform";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import {
  getSafeTopInset,
  getVisualViewportBounds,
  isEditableElement,
  onVisualViewportResize,
} from "../../lib/platform/viewport";
import { AccountTag } from "../ui/AccountTag";
import { Button } from "../ui/Button";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { CollapseToggle } from "../ui/CollapseToggle";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";
import { Disclosure } from "../ui/Disclosure";
import { bindTrailSlide } from "../ui/DialogTrail";
import rows from "../ui/MenuRows.module.css";
import { attachMenuGlide } from "../ui/menuGlide";
import { Popover } from "../ui/Popover";
import { SearchField } from "../ui/SearchField";
import { Select } from "../ui/Select";
import { InlineEmpty } from "../ui/States";
import { SectionHeader } from "../ui/SectionHeader";
import { LazyBoundary } from "../ui/LazyBoundary";
import { LocationKindIcon } from "../ui/LocationKindIcon";
import { Tabs } from "../ui/Tabs";
import styles from "./NewThreadLocationBar.module.css";

export interface DraftHostPicker {
  value: string;
  label: string;
  isRemote: boolean;
  options: readonly HostOption[];
  onChange: (value: string) => void;
}

interface NewThreadLocationBarProps {
  catalog: NewThreadCatalog;
  location: NewThreadLocation | null;
  chosenLocation: NewThreadLocation | null;
  worktreeOptions: NewWorktreeOptions | null;
  draftWorktreeOptions: NewWorktreeOptions | null;
  defaultBaseBranch: (projectId: string) => string | null;
  host: LocationHost;
  hostPicker?: DraftHostPicker | null;
  hostOnly?: boolean;
  quietProjectCue?: boolean;
  connected: boolean;
  isMobile: boolean;
  bottomInset?: number;
  unavailable?: boolean;
  openRequest?: { seq: number; byKeyboard: boolean } | null;
  onSelectLocation: (location: NewThreadLocation, options?: NewWorktreeOptions | null) => void;
  onDonePicker?: () => void;
}

const LocationFormView = lazy(() => import("../ui/LocationFormView"));

const readIsShort = () => isTooShortForPopover(getVisualViewportBounds().height, getSafeTopInset());

const isKeyboardOpen = () => document.documentElement.dataset.keyboardOpen === "true";

type SheetStep = "projects" | "locations";

const PROJECTS_TITLE = "Projects";
const SEARCH_PLACEHOLDER = "Search projects or worktrees…";
const COLUMN_ROWS = 'button:not(:disabled):not([aria-disabled="true"])';

interface PickRowProps {
  icon: JSX.Element;
  title: string;
  aside?: string;
  behind?: string;
  selected: boolean;
  browsed?: boolean;
  tooltip?: string;
  drill?: boolean;
  onClick: () => void;
}

function PickRow(props: PickRowProps) {
  return (
    <button
      type="button"
      aria-current={props.selected ? "true" : undefined}
      data-browsed={props.browsed ? "true" : undefined}
      class={`${rows.row} ${styles.row} ${props.selected || props.browsed ? rows.rowActive : ""}`}
      data-tooltip={props.tooltip || undefined}
      onClick={() => props.onClick()}
    >
      <span class={`${rows.rowLeft} ${styles.rowLeft}`}>
        {props.icon}
        <span
          class={`${rows.rowLabel} ${styles.rowTitle}`}
          data-tooltip={props.title}
          data-tooltip-overflow="true"
        >
          {props.title}
        </span>
        <Show when={props.aside}>
          {(aside) => (
            <span class={styles.rowAside} data-tooltip={aside()} data-tooltip-overflow="true">
              {aside()}
            </span>
          )}
        </Show>
        <Show when={props.behind}>
          <span class={styles.rowBehind}>{props.behind}</span>
        </Show>
      </span>
      <Show
        when={props.drill}
        fallback={
          <Show when={props.selected}>
            <Check size={16} strokeWidth={2} class={styles.check} />
          </Show>
        }
      >
        <ChevronRight size={14} strokeWidth={1.85} class={styles.drill} aria-hidden="true" />
      </Show>
    </button>
  );
}

const kindIcon = (kind: LocationKind) => (
  <LocationKindIcon kind={kind} class={`${rows.rowIcon} ${styles.rowIcon}`} />
);

export function NewThreadLocationBar(props: NewThreadLocationBarProps) {
  const [open, setOpen] = createSignal(false);
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const [hostOpen, setHostOpen] = createSignal(false);
  const [hostByKeyboard, setHostByKeyboard] = createSignal(false);
  const hostMenuFocus = createMemo(() =>
    hostByKeyboard()
      ? [
          '[role="menuitemradio"][aria-checked="true"]:not(:disabled):not([aria-disabled="true"])',
          ...MENU_ITEM_FIRST,
        ]
      : undefined,
  );
  const [formOpen, setFormOpen] = createSignal(false);
  const [isShort, setIsShort] = createSignal(readIsShort());
  const [query, setQuery] = createSignal("");
  const [showAllProjects, setShowAllProjects] = createSignal(false);
  const [browsePick, setBrowsePick] = createSignal<string | null>(null);
  const [sheetStep, setSheetStep] = createSignal<SheetStep>("locations");
  const preloadForm = () => LocationFormView.preload();
  preloadSoon(preloadForm);

  let triggerEl: HTMLButtonElement | undefined;
  let hostTriggerEl: HTMLButtonElement | undefined;
  const moveInHostMenu = createRovingFocus({ items: MENU_ITEMS, reveal: true });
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
  let lastLocationEl: HTMLElement | null = null;
  let searchEl: HTMLInputElement | undefined;
  let formEl: HTMLFormElement | undefined;
  let wasTyping = false;
  let keyboardWasOpen = isKeyboardOpen();

  const projectCue = createMemo(() => needsProjectCue(props.catalog));
  const addsProject = createMemo(
    () => projectCue() && !props.location && props.connected && !props.hostPicker,
  );
  const primaryProjectCue = createMemo(() => addsProject() && !props.quietProjectCue);
  const projectPill = createMemo(() => describeProjectPill(props.location, props.catalog));
  const projectId = createMemo(() => projectPill().projectId);
  const baseFor = (id: string | null) => (id ? props.defaultBaseBranch(id) : null);
  const draftWorktreeOptions = createMemo(() => props.draftWorktreeOptions);
  const worktreePill = createMemo(() =>
    describeWorktreePill(
      props.location,
      props.catalog,
      props.worktreeOptions,
      baseFor(projectId()),
    ),
  );
  const showsLocation = createMemo(() => projectPill().isGit && !props.hostOnly);
  const triggerKind = createMemo(() =>
    showsLocation() ? worktreePill().kind : projectPill().kind,
  );

  const unavailable = createMemo(() => Boolean(props.unavailable));
  const hint = createMemo(() => {
    if (projectCue()) return "Add project";
    return unavailable() ? "No longer available" : "";
  });
  const triggerHost = createMemo(() => (props.hostPicker?.isRemote ? props.hostPicker.label : ""));
  const triggerPathTooltip = createMemo(() =>
    showsLocation() ? worktreePill().tooltip : projectPill().tooltip,
  );
  const fullTriggerLabel = createMemo(() =>
    showsLocation() ? `${projectPill().label} / ${worktreePill().label}` : projectPill().label,
  );
  const triggerHiddenDetail = createMemo(() => {
    const tip = triggerPathTooltip();
    if (!tip || tip === projectPill().label || (showsLocation() && tip === worktreePill().label)) {
      return "";
    }
    return tip;
  });
  const triggerAria = createMemo(() =>
    [
      `Location: ${projectPill().label}`,
      showsLocation() ? worktreePill().label : "",
      triggerPathTooltip(),
      hint(),
      triggerHost(),
    ]
      .filter(Boolean)
      .join(", "),
  );

  createEffect(() => {
    if (!props.hostOnly) return;
    setOpen(false);
    setFormOpen(false);
  });

  onMount(() => {
    const syncShort = () => {
      setIsShort(readIsShort());
      keyboardWasOpen = isKeyboardOpen();
    };
    window.addEventListener("resize", syncShort);
    const stopViewport = onVisualViewportResize(syncShort);
    onCleanup(() => {
      window.removeEventListener("resize", syncShort);
      stopViewport();
    });
  });

  const isSearching = () => query().trim().length > 0;
  const projects = createMemo(() => buildProjectList(props.catalog, query()));
  const hasProjects = () => projects().active.length > 0 || projects().dormant.length > 0;
  const selectedDormant = createMemo(() => {
    const id = projectId();
    return Boolean(id && props.catalog.dormantProjects.some((p) => p.projectId === id));
  });
  const browseId = createMemo(() => pickBrowseProject(projects(), [browsePick(), projectId()]));
  const browseProject = createMemo(() => {
    const id = browseId();
    return id ? (props.catalog.projectById.get(id) ?? null) : null;
  });
  const browseChoice = createMemo(() => {
    const id = browseId();
    const list = projects();
    return [...list.active, ...list.dormant].find((p) => p.projectId === id) ?? null;
  });
  const browseLabel = () => browseProject()?.label ?? "";
  const locationsTitle = () => `Location in ${browseLabel()}`;
  const inBrowse = () => Boolean(browseId()) && projectId() === browseId();
  const worktrees = createMemo(() => {
    const id = browseId();
    if (!id) return null;
    const scoped = projectMatchesQuery(props.catalog, id, query()) ? "" : query();
    return buildWorktreeList(props.catalog, id, scoped, baseFor(id));
  });
  const customWorktree = createMemo(
    () =>
      inBrowse() &&
      props.location?.kind === "worktree" &&
      isCustomWorktree(draftWorktreeOptions(), baseFor(browseId())),
  );

  const changeQuery = (next: string) => {
    setQuery(next);
    lastProjectEl = null;
    lastLocationEl = null;
    if (projectsEl) projectsEl.scrollTop = 0;
    if (locationsEl) locationsEl.scrollTop = 0;
  };

  createEffect(
    on(
      browseId,
      () => {
        lastLocationEl = null;
      },
      { defer: true },
    ),
  );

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
  const formDialogOpen = () => formOpen() && !inList();
  const formTitle = createMemo(() => locationFormTitle(flow.formView()));
  const surface = createMemo<LocationSurface | null>(
    (last) => pickLocationSurface(open(), props.isMobile, isShort(), last === "sheet" && !inList()),
    null,
  );
  const sheetOpen = createMemo(() => surface() === "sheet");
  const sheetIsShort = createMemo<boolean>((last) => (sheetOpen() ? isShort() : last), false);
  const listDepth = createMemo(() =>
    sheetStep() === "locations" && browseProject()?.isGit ? 1 : 0,
  );
  const sheetDepth = createMemo(() => (inList() ? listDepth() : 2));
  const shownSheetDepth = createMemo<number>((last) => (sheetOpen() ? sheetDepth() : last), 0);
  const shownInList = createMemo<boolean>((last) => (sheetOpen() ? inList() : last), true);
  const formTrail = createMemo(() => [
    {
      label: listDepth() === 1 ? browseLabel() : PROJECTS_TITLE,
      disabled: flow.shownBusy(),
      onSelect: () => flow.back(),
    },
  ]);
  const locationsTrail = createMemo(() => [
    { label: PROJECTS_TITLE, onSelect: () => setSheetStep("projects") },
  ]);
  const [sheetPanel, setSheetPanel] = createSignal<HTMLDivElement>();
  let sheetBodyEl: HTMLDivElement | undefined;
  bindTrailSlide({
    host: sheetPanel,
    content: () => sheetBodyEl,
    place: () => ({ tab: "location", depth: sheetDepth() }),
    open: sheetOpen,
  });

  createRenderEffect(() => {
    wasTyping = surface() !== null && isEditableElement(document.activeElement);
  });

  createEffect(() => {
    if (inList()) setFormOpen(false);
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
    requestAnimationFrame(() =>
      formEl
        ?.querySelector<HTMLInputElement>(`[data-field="${flow.field()}"]`)
        ?.focus({ preventScroll: true }),
    );
  };
  const columnFocus = (el: HTMLElement | undefined, remembered?: HTMLElement | null) => {
    if (remembered && el?.contains(remembered) && isFocusableTarget(remembered)) {
      return remembered;
    }
    return (
      el?.querySelector<HTMLElement>('[aria-current="true"]') ??
      el?.querySelector<HTMLElement>('[data-browsed="true"]') ??
      el?.querySelector<HTMLElement>(COLUMN_ROWS) ??
      undefined
    );
  };
  const listFocus = () =>
    (searchEl?.isConnected ? searchEl : undefined) ??
    columnFocus(locationsEl, lastLocationEl) ??
    columnFocus(projectsEl, lastProjectEl);
  const activeInput = () =>
    inList()
      ? listFocus()
      : formEl?.querySelector<HTMLInputElement>(`[data-field="${flow.field()}"]`);

  const revealSelected = (el: HTMLElement | undefined) => {
    const selected = el?.querySelector<HTMLElement>('[aria-current="true"], [data-browsed="true"]');
    if (!el || !selected) return;
    const containerRect = el.getBoundingClientRect();
    const itemRect = selected.getBoundingClientRect();
    const deltaTop = itemRect.top - containerRect.top;
    const deltaBottom = itemRect.bottom - containerRect.bottom;
    if (deltaTop < 0) el.scrollTop += deltaTop - 6;
    else if (deltaBottom > 0) el.scrollTop += deltaBottom + 6;
  };

  createEffect(
    on(
      inList,
      (isList) => {
        if (!open()) return;
        const raf = requestAnimationFrame(() => {
          if (shouldAutoFocus()) activeInput()?.focus({ preventScroll: true });
          else if (!isList)
            sheetBodyEl
              ?.querySelector<HTMLElement>("[data-crumb-back]")
              ?.focus({ preventScroll: true });
        });
        onCleanup(() => cancelAnimationFrame(raf));
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      sheetDepth,
      (depth, prev) => {
        if (!sheetOpen() || depth === 2 || prev === 2 || prev === undefined) return;
        if (searchEl && document.activeElement === searchEl) return;
        const raf = requestAnimationFrame(() => {
          const back =
            depth === 1 ? sheetBodyEl?.querySelector<HTMLElement>("[data-crumb-back]") : null;
          (
            back ??
            columnFocus(
              depth === 1 ? locationsEl : projectsEl,
              depth === 1 ? lastLocationEl : lastProjectEl,
            )
          )?.focus({
            preventScroll: true,
          });
        });
        onCleanup(() => cancelAnimationFrame(raf));
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      createMemo(() => `${flow.form().mode}:${flow.form().source}`),
      () => {
        if (open() && !inList() && shouldAutoFocus()) activeInput()?.focus({ preventScroll: true });
      },
      { defer: true },
    ),
  );

  const close = (reason?: OverlayCloseReason) => {
    const step = reason === "escape" ? locationEscapeStep(!inList(), query().length > 0) : "close";
    if (step === "back") return flow.back();
    if (step === "close") return setOpen(false);
    changeQuery("");
    listFocus()?.focus({ preventScroll: true });
  };

  const openPicker = (byKeyboard = false) => {
    setHostOpen(false);
    if (open()) {
      setOpen(false);
      return;
    }
    void preloadForm().catch(() => {});
    lastProjectEl = null;
    lastLocationEl = null;
    batch(() => {
      setOpenedByKeyboard(byKeyboard);
      setQuery("");
      setBrowsePick(null);
      setSheetStep(projectPill().isGit ? "locations" : "projects");
      if (selectedDormant()) setShowAllProjects(true);
    });
    flow.reopen();
    if (projectCue() && connected() && inList() && !props.hostPicker) flow.openAdd();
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

  createEffect(
    on(
      () => props.openRequest,
      (req) => {
        if (!req || props.hostOnly || open() || formOpen()) return;
        openPicker(req.byKeyboard);
      },
      { defer: true },
    ),
  );

  const pick = (location: NewThreadLocation, selected: boolean) => {
    if (!selected) haptic("select");
    props.onSelectLocation(location, null);
    finishPicker();
  };

  const pickProject = (choice: ProjectChoice) => {
    if (!isProjectChoiceSelected(choice, props.location, props.catalog) || unavailable()) {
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
    } else if (choice.projectId !== projectId() || unavailable()) {
      pickProject(choice);
    }
  };

  const projectRows = (list: () => readonly ProjectChoice[], mode: LocationSurface) => (
    <Keyed each={list()} by={(choice) => choice.projectId}>
      {(choice) => {
        const selected = createMemo(() =>
          isProjectChoiceSelected(choice(), props.location, props.catalog),
        );
        const browsed = createMemo(
          () => mode === "popover" && choice().isGit && browseId() === choice().projectId,
        );
        return (
          <PickRow
            icon={kindIcon(choice().kind)}
            title={choice().label}
            aside={choice().aside}
            selected={selected()}
            browsed={browsed()}
            drill={choice().isGit}
            onClick={() => chooseProject(choice(), mode)}
          />
        );
      }}
    </Keyed>
  );

  const hostSelect = () => (
    <Show when={props.hostPicker}>
      {(hostPicker) => (
        <div class={styles.hostBar} data-host-picker="">
          <Select
            value={hostPicker().value}
            options={hostPicker().options}
            aria-label="Host"
            class={styles.hostSelect}
            icon={() => (
              <Server size={13} strokeWidth={1.85} class={styles.hostIcon} aria-hidden="true" />
            )}
            onChange={(value) => {
              changeQuery("");
              hostPicker().onChange(value);
            }}
          />
        </div>
      )}
    </Show>
  );

  const hostRail = () => (
    <Show when={props.hostPicker}>
      {(hostPicker) => {
        const options = createMemo(() => hostPicker().options);
        const items = createMemo(() =>
          options().map((opt) => ({ id: opt.value, label: opt.label })),
        );
        return (
          <div class={styles.hostRail} data-host-picker="">
            <Tabs
              variant="rail"
              stretch
              scrollable
              aria-label="Host"
              items={items()}
              value={hostPicker().value}
              onChange={(value) => {
                changeQuery("");
                hostPicker().onChange(value);
              }}
            />
          </div>
        );
      }}
    </Show>
  );

  const searchField = (mode: LocationSurface) => (
    <div class={styles.searchWrap} data-list-search="">
      <SearchField
        variant="inline"
        class={styles.search}
        query={query()}
        onQuery={changeQuery}
        inputRef={(el) => {
          searchEl = el;
        }}
        placeholder={SEARCH_PLACEHOLDER}
        aria-label="Search projects or worktrees"
        onKeyDown={(e) => {
          if (
            e.key !== "ArrowDown" ||
            e.altKey ||
            e.ctrlKey ||
            e.metaKey ||
            e.shiftKey ||
            isImeKeyEvent(e)
          )
            return;
          const target =
            columnFocus(
              mode === "sheet" && sheetDepth() === 0 ? projectsEl : locationsEl,
              mode === "sheet" && sheetDepth() === 0 ? lastProjectEl : lastLocationEl,
            ) ?? columnFocus(projectsEl, lastProjectEl);
          if (!target) return;
          e.preventDefault();
          target.focus({ preventScroll: true });
          target.scrollIntoView?.({ block: "nearest" });
        }}
      />
    </div>
  );

  const columnRef = (column: "projects" | "places") => (el: HTMLDivElement) => {
    if (column === "projects") projectsEl = el;
    else locationsEl = el;
    attachScrollFade(el);
    if (column === "places") {
      attachMenuGlide(el, {
        rows: `.${styles.rowWrap}, .${rows.row}:not(:disabled, [aria-disabled="true"]):not(.${styles.rowWrap} > *)`,
        isSelected: (row) =>
          row.classList.contains(rows.rowActive) ||
          Boolean(row.querySelector(`.${rows.rowActive}`)),
      });
    } else {
      attachMenuGlide(el);
    }
    onCleanup(() => {
      if (column === "projects" && projectsEl === el) projectsEl = undefined;
      if (column === "places" && locationsEl === el) locationsEl = undefined;
    });
  };

  const crossColumn = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const target =
      e.key === "ArrowRight"
        ? columnFocus(locationsEl, lastLocationEl)
        : columnFocus(projectsEl, lastProjectEl);
    if (!target || target.contains(e.target as Node)) return;
    e.preventDefault();
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "nearest" });
  };

  const projectsColumn = (mode: LocationSurface) => (
    <div
      ref={columnRef("projects")}
      class={`${styles.scroll} ${styles.column}`}
      onKeyDown={onColumnKeyDown}
      onFocusIn={(e) => {
        const row = e.target instanceof Element ? e.target.closest<HTMLElement>(COLUMN_ROWS) : null;
        if (row) lastProjectEl = row;
      }}
    >
      <Show when={mode === "popover"}>
        <SectionHeader class={styles.groupHeader}>{PROJECTS_TITLE}</SectionHeader>
      </Show>
      {projectRows(() => projects().active, mode)}
      <Show
        when={!isSearching() && projects().active.length > 0}
        fallback={projectRows(() => projects().dormant, mode)}
      >
        <Show when={projects().dormant.length > 0}>
          <div class={rows.divider} />
          <CollapseToggle open={showAllProjects()} onToggle={() => setShowAllProjects((v) => !v)}>
            Other projects ({projects().dormant.length})
          </CollapseToggle>
          <Disclosure open={showAllProjects()} class={styles.columnGroup}>
            {projectRows(() => projects().dormant, mode)}
          </Disclosure>
        </Show>
      </Show>

      <Show when={isSearching() && !hasProjects()}>
        <InlineEmpty>No matches for “{query().trim()}”</InlineEmpty>
      </Show>

      <div class={rows.divider} />
      <PickRow
        icon={<Plus size={14} strokeWidth={1.85} class={`${rows.rowIcon} ${styles.rowIcon}`} />}
        title="Add project…"
        selected={false}
        onClick={() => openForm(() => flow.openAdd())}
      />
    </div>
  );

  const existingRow = (choice: () => LocationChoice) => {
    const selected = createMemo(() =>
      isChoiceSelected(choice(), props.location, props.catalog.hostId ?? null),
    );
    return (
      <div class={styles.rowWrap}>
        <PickRow
          icon={kindIcon(choice().kind)}
          title={choice().title}
          aside={choice().aside}
          selected={selected()}
          onClick={() => pick(choice().location, selected())}
        />
        <Show when={choice().canEditBase}>
          <Button
            icon
            size="xs"
            variant="ghost"
            class={`${styles.rowAction} ${styles.rowActionQuiet}`}
            data-tooltip="Change base branch"
            aria-label={`Change base branch of ${choice().title}`}
            onClick={() => {
              const locationId = choice().locationId;
              if (locationId) openForm(() => flow.openBase(locationId, choice().title));
            }}
          >
            <GitBranch size={14} strokeWidth={1.85} />
          </Button>
        </Show>
      </div>
    );
  };

  const gitLocations = (list: () => NonNullable<ReturnType<typeof worktrees>>) => {
    const newSelected = createMemo(
      () => inBrowse() && props.location?.kind === "worktree" && !customWorktree(),
    );
    const mainSelected = createMemo(() =>
      isChoiceSelected(list().main, props.location, props.catalog.hostId ?? null),
    );
    const customLabel = createMemo(() => {
      const options = draftWorktreeOptions();
      return customWorktree() && options ? describeWorktreeChoice(options) : "";
    });
    return (
      <>
        <PickRow
          icon={kindIcon("worktree")}
          title={list().newWorktree.title}
          aside={list().newWorktree.aside}
          selected={newSelected()}
          onClick={() => pick(list().newWorktree.location, newSelected())}
        />
        <PickRow
          icon={kindIcon("main")}
          title={LOCATION_KIND_LABELS.main}
          aside={list().main.aside}
          behind={formatAheadBehind({ behind: list().main.behindCount })}
          tooltip={list().main.isDirty ? "Uncommitted changes" : undefined}
          selected={mainSelected()}
          onClick={() => pick(list().main.location, mainSelected())}
        />
        <PickRow
          icon={
            <GitBranch size={14} strokeWidth={1.85} class={`${rows.rowIcon} ${styles.rowIcon}`} />
          }
          title="From branch or PR…"
          aside={customLabel()}
          selected={customWorktree()}
          drill
          onClick={() => {
            const id = browseId();
            if (!id) return;
            const label = browseLabel();
            openForm(() => flow.openWorktree(id, label));
          }}
        />
        <Show when={list().total > 0}>
          <div class={rows.divider} />
          <SectionHeader class={styles.groupHeader}>Existing worktrees</SectionHeader>
          <Keyed each={list().existing} by={(choice) => choice.key}>
            {(choice) => existingRow(choice)}
          </Keyed>
          <Show when={isSearching() && list().existing.length === 0}>
            <InlineEmpty>No matches for “{query().trim()}”</InlineEmpty>
          </Show>
        </Show>
      </>
    );
  };

  const locationsColumn = (mode: LocationSurface) => (
    <div
      ref={columnRef("places")}
      class={`${styles.scroll} ${styles.column}`}
      data-column="places"
      onKeyDown={onColumnKeyDown}
      onFocusIn={(e) => {
        const row = e.target instanceof Element ? e.target.closest<HTMLElement>(COLUMN_ROWS) : null;
        if (row) lastLocationEl = row;
      }}
    >
      <Show when={mode === "popover" && browseProject()}>
        <SectionHeader class={styles.groupHeader}>{locationsTitle()}</SectionHeader>
      </Show>
      <Show
        when={worktrees()}
        fallback={
          <Show
            when={browseChoice()}
            fallback={
              <Show when={!isSearching()}>
                <InlineEmpty>No projects yet</InlineEmpty>
              </Show>
            }
          >
            {(choice) => (
              <PickRow
                icon={kindIcon("directory")}
                title={LOCATION_KIND_LABELS.directory}
                aside={shortDisplayPath(choice().path)}
                selected={isProjectChoiceSelected(choice(), props.location, props.catalog)}
                onClick={() => pickProject(choice())}
              />
            )}
          </Show>
        }
      >
        {(list) => gitLocations(list)}
      </Show>
    </div>
  );

  const formView = (surfaceKind?: "dialog") => (
    <LazyBoundary title="Couldn't load the form" label="Loading form">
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
          revealSelected(projectsEl);
          revealSelected(locationsEl);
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
        {searchField("popover")}
        {hostRail()}
      </div>
      <div class={styles.columns} onKeyDown={crossColumn}>
        {projectsColumn("popover")}
        {locationsColumn("popover")}
      </div>
    </>
  );

  const sheetList = () => (
    <>
      {hostSelect()}
      {searchField("sheet")}
      <Show when={shownSheetDepth() === 1} fallback={projectsColumn("sheet")}>
        {locationsColumn("sheet")}
      </Show>
    </>
  );

  return (
    <div class={styles.wrap}>
      <Show when={props.hostOnly && props.hostPicker}>
        {(hostPicker) => (
          <Button
            ref={(el) => {
              hostTriggerEl = el;
            }}
            size="md"
            variant="secondary"
            class={`${styles.selector} ${styles.hostSelector} ${hostOpen() ? styles.selectorOpen : ""}`}
            data-host-picker=""
            aria-haspopup="menu"
            aria-expanded={hostOpen()}
            aria-label={`Host: ${hostPicker().label}`}
            data-tooltip={hostPicker().label}
            data-tooltip-overflow="true"
            onClick={(e) => {
              setOpen(false);
              setHostByKeyboard(isKeyboardActivation(e));
              setHostOpen((v) => !v);
            }}
          >
            <Server size={13} strokeWidth={1.85} class={styles.hostIcon} aria-hidden="true" />
            <span class={styles.selectorLabel}>{hostPicker().label}</span>
            <DisclosureChevron down size={12} open={hostOpen()} class={styles.chev} />
          </Button>
        )}
      </Show>
      <Show when={!props.hostOnly}>
        <Button
          ref={(el) => {
            triggerEl = el;
          }}
          size={addsProject() ? "md" : "sm"}
          variant={addsProject() ? (primaryProjectCue() ? "primary" : "secondary") : "ghost"}
          class={`${styles.selector} ${styles.target} ${addsProject() ? "" : styles.bareTarget} ${
            open() ? styles.selectorOpen : ""
          }`}
          data-pill="target"
          data-project-cue={addsProject() ? (primaryProjectCue() ? "primary" : "quiet") : undefined}
          aria-haspopup="dialog"
          aria-expanded={open()}
          data-tooltip={addsProject() ? undefined : triggerHiddenDetail() || fullTriggerLabel()}
          data-tooltip-overflow-text={
            addsProject() || !triggerHiddenDetail() ? undefined : fullTriggerLabel()
          }
          data-tooltip-overflow={addsProject() || triggerHiddenDetail() ? undefined : "true"}
          aria-label={addsProject() ? "Add project" : triggerAria()}
          onPointerDown={trigger.press}
          onClick={clickTrigger}
        >
          <Show
            when={addsProject()}
            fallback={
              <>
                <LocationKindIcon kind={triggerKind()} size={13} class={styles.selectorIcon} />
                <span class={styles.selectorLabel}>{projectPill().label}</span>
                <Show when={showsLocation()}>
                  <span class={styles.selectorLocation}>
                    <span aria-hidden="true">/</span>
                    <span class={styles.selectorLocationLabel}>{worktreePill().label}</span>
                  </span>
                </Show>
                <Show when={hint()}>
                  <span
                    class={`${styles.selectorHint} ${projectCue() ? styles.selectorCue : ""} ${
                      unavailable() && !projectCue() ? styles.selectorHintDanger : ""
                    }`}
                  >
                    <Show when={projectCue()}>
                      <Plus size={12} strokeWidth={2} aria-hidden="true" />
                    </Show>
                    {hint()}
                  </span>
                </Show>
                <AccountTag label={triggerHost() || null} class={styles.triggerHostTag} />
                <DisclosureChevron down size={12} open={open()} class={styles.chev} />
              </>
            }
          >
            <Plus size={14} strokeWidth={1.85} class={styles.addProjectIcon} aria-hidden="true" />
            <span class={styles.selectorLabel}>Add project</span>
          </Show>
        </Button>
      </Show>

      <Popover
        when={Boolean(props.hostOnly) && hostOpen() && Boolean(props.hostPicker)}
        anchor={() => {
          void props.bottomInset;
          return hostTriggerEl;
        }}
        place={placeLocationList}
        portal
        byKeyboard={hostByKeyboard()}
        motion={hostByKeyboard() ? "none" : undefined}
        instantOpen
        initialFocus={hostMenuFocus()}
        onClose={() => setHostOpen(false)}
        class={styles.hostPopover}
        role="menu"
        aria-label="Choose host"
        onKeyDown={moveInHostMenu}
      >
        {() => (
          <Show when={props.hostPicker}>
            {(hostPicker) => (
              <div
                ref={(el) => {
                  attachScrollFade(el);
                  attachMenuGlide(el);
                  attachRovingTabIndex(el, {
                    items: MENU_ITEMS,
                    preferred: '[role="menuitemradio"][aria-checked="true"]',
                  });
                }}
                class={rows.scroll}
              >
                <Keyed each={hostPicker().options} by={(opt) => opt.value}>
                  {(opt) => {
                    const active = () => hostPicker().value === opt().value;
                    return (
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={active()}
                        class={`${rows.row} ${styles.hostRow} ${active() ? rows.rowActive : ""}`}
                        onClick={() => {
                          if (!active()) haptic("select");
                          hostPicker().onChange(opt().value);
                          setHostOpen(false);
                          props.onDonePicker?.();
                        }}
                      >
                        <span class={`${rows.rowLeft} ${styles.rowLeft}`}>
                          <Server
                            size={13}
                            strokeWidth={1.85}
                            class={styles.hostIcon}
                            aria-hidden="true"
                          />
                          <span class={rows.rowLabel}>{opt().label}</span>
                        </span>
                        <Show when={active()}>
                          <Check size={16} strokeWidth={2} class={styles.check} />
                        </Show>
                      </button>
                    );
                  }}
                </Keyed>
              </div>
            )}
          </Show>
        )}
      </Popover>

      <Popover
        when={surface() === "popover"}
        anchor={() => {
          void props.bottomInset;
          return triggerEl;
        }}
        place={placeTargetPicker}
        portal
        byKeyboard={openedByKeyboard()}
        motion={openedByKeyboard() ? "none" : undefined}
        instantOpen
        onClose={close}
        class={styles.popover}
        role="dialog"
        aria-label="Choose location"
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
              closeLabel={`Close ${formTitle()}`}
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
        aria-label="Choose location"
        returnFocus={() => triggerEl}
        onClose={close}
      >
        {() => (
          <div
            ref={(el) => {
              sheetBodyEl = el;
              onCleanup(() => {
                sheetBodyEl = undefined;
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
                    : PROJECTS_TITLE
              }
              trail={
                shownSheetDepth() === 2
                  ? formTrail()
                  : shownSheetDepth() === 1
                    ? locationsTrail()
                    : undefined
              }
              closeLabel="Close location picker"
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

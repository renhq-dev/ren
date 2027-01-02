import { shortDisplayPath } from "../../lib/links";
import { shouldCollapseList } from "../../lib/collapsibleList";
import type { JSX } from "@solidjs/web";
import { createMemo, Show, useContext } from "solid-js";
import { locationKey, type NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { DEFAULT_PROJECT_LOCATION, type ProjectLocationDefaults } from "../../lib/sidebar/sidebar";
import { HostGlyph, LocationKindIcon } from "../shared/EntityTags";
import { Pill } from "../ui/Pill";
import { ProjectDefaultFooter } from "./ProjectDefaultFooter";
import Star from "@lucide/solid/icons/star";
import Check from "@lucide/solid/icons/check";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import GitBranch from "@lucide/solid/icons/git-branch";
import RefreshCw from "@lucide/solid/icons/refresh-cw";
import Plus from "@lucide/solid/icons/plus";
import { decodeHostValue } from "../../lib/daemon/hostOptions";
import type { HostSummary } from "../../lib/daemon/domain";
import { describeHostStatus } from "../../lib/daemon/hostsAdmin";
import { createOfflineRetryClock } from "../../lib/harnesses/hostScope";
import { HostRuntimeContext } from "../../lib/hostRuntime";
import { attachRovingTabIndex } from "../../lib/interaction/rovingFocus";
import {
  COLUMN_ROWS,
  type DraftHostOption,
  type PickerGroup,
} from "../../lib/composer/locationTrigger";
import { t } from "../../lib/i18n/runtime";
import { isImeKeyEvent } from "../../lib/interaction/inputGuards";
import { bindObserver, snapSelection } from "../../lib/interaction/reactive";
import { createKeyMatcher, Keyed } from "../../lib/keyed";
import {
  formatAheadBehind,
  isMainCheckoutSelected,
  isProjectChoiceSelected,
  formatLocationKindLabel,
  type LocationKind,
  type ProjectChoice,
  type ProjectList,
  type WorktreeList,
} from "../../lib/locations/location";
import {
  getLocationProjectId,
  locationHostId,
  type NewThreadCatalog,
} from "../../lib/locations/locationCatalog";
import type { LocationSurface } from "../../lib/locations/locationSurface";
import {
  describeWorktreeChoice,
  type NewWorktreeOptions,
} from "../../lib/locations/worktreeOptions";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { CollapseToggle } from "../ui/CollapseToggle";
import { Disclosure } from "../ui/Disclosure";
import rows from "../ui/MenuRows.module.css";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { attachMenuGlide } from "../ui/menuGlide";
import { SearchField } from "../ui/SearchField";
import { SectionAction, SectionHeader } from "../ui/SectionHeader";
import { InlineEmpty } from "../ui/EmptyPane";
import styles from "./NewThreadLocationBar.module.css";

const BASE_PLACEHOLDER = "\uE000";

function splitFromBaseTemplate(template: string): [string, string] {
  const index = template.indexOf(BASE_PLACEHOLDER);
  if (index === -1) return [template, ""];
  return [template.slice(0, index), template.slice(index + 1)];
}

interface PickRowProps {
  icon: JSX.Element;
  title: string;
  aside?: string | undefined;
  fromBase?: string | undefined;
  behind?: string;
  middleTitle?: boolean;
  middleAside?: boolean;
  selected: boolean;
  browsed?: boolean;
  tooltip?: string | undefined;
  drill?: boolean;
  isDefault?: boolean;
  onFocus?: () => void;
  onClick: () => void;
}

function PickRow(props: PickRowProps) {
  const active = createMemo(() => props.selected || !!props.browsed);
  const fromBaseParts = createMemo(() =>
    props.fromBase
      ? splitFromBaseTemplate(t("locations.worktree.fromBase", { base: BASE_PLACEHOLDER }))
      : null,
  );
  const titleNode = () => (
    <Show
      when={props.middleTitle}
      fallback={
        <span
          class={`${rows.rowLabel} ${styles.rowTitle}`}
          data-tooltip={props.title}
          data-tooltip-overflow="true"
        >
          <bdi>{props.title}</bdi>
        </span>
      }
    >
      <MiddleTruncate text={props.title} tooltip class={`${rows.rowLabel} ${styles.rowTitle}`} />
    </Show>
  );
  let rowEl: HTMLElement | undefined;
  bindObserver(
    () => (active() ? 1 : 0),
    () => snapSelection(rowEl),
    { defer: true },
  );
  return (
    <BaseButton
      ref={(el) => {
        rowEl = el;
      }}
      data-picker-row=""
      onFocus={(e) => {
        if (e.currentTarget.matches(":focus-visible")) props.onFocus?.();
      }}
      aria-current={props.selected ? "true" : undefined}
      data-browsed={props.browsed ? "true" : undefined}
      class={`${rows.row} ${styles.row} ${active() ? rows.rowActive : ""}`}
      data-tooltip={props.tooltip || undefined}
      onClick={() => props.onClick()}
    >
      <span class={`${rows.rowLeft} ${styles.rowLeft}`}>
        {props.icon}
        <Show
          when={props.fromBase}
          fallback={
            <>
              {titleNode()}
              <Show when={props.aside}>
                {(aside) => (
                  <Show
                    when={props.middleAside}
                    fallback={
                      <span
                        class={styles.rowAside}
                        data-tooltip={aside()}
                        data-tooltip-overflow="true"
                      >
                        {aside()}
                      </span>
                    }
                  >
                    <MiddleTruncate text={aside()} tooltip class={styles.rowAside} />
                  </Show>
                )}
              </Show>
            </>
          }
        >
          {(base) => (
            <span class={styles.rowText}>
              {titleNode()}
              <span class={styles.rowAsideFrom}>
                <Show when={fromBaseParts()?.[0]}>
                  {(prefix) => <span class={styles.rowAsideAffix}>{prefix()}</span>}
                </Show>
                <MiddleTruncate text={base()} tooltip class={styles.rowAsideBranch} />
                <Show when={fromBaseParts()?.[1]}>
                  {(suffix) => <span class={styles.rowAsideAffix}>{suffix()}</span>}
                </Show>
              </span>
            </span>
          )}
        </Show>
        <Show when={props.behind}>
          <span class={styles.rowBehind}>{props.behind}</span>
        </Show>
      </span>
      <Show when={props.isDefault}>
        <Pill size="xs">{t("composer.options.default")}</Pill>
      </Show>
      <Show
        when={props.drill}
        fallback={
          <Show when={props.selected}>
            <Check size={16} strokeWidth={2} class={styles.check ?? ""} />
          </Show>
        }
      >
        <ChevronRight size={14} strokeWidth={1.85} class={styles.drill ?? ""} aria-hidden="true" />
      </Show>
    </BaseButton>
  );
}

const kindIcon = (kind: LocationKind) => (
  <LocationKindIcon kind={kind} class={`${rows.rowIcon} ${styles.rowIcon}`} />
);

interface LocationSearchFieldProps {
  query: string;
  onQuery: (next: string) => void;
  inputRef: (el: HTMLInputElement) => void;
  onArrowDown: () => HTMLElement | undefined;
}

export function LocationSearchField(props: LocationSearchFieldProps) {
  return (
    <div class={styles.searchWrap} data-list-search="">
      <SearchField
        variant="inline"
        class={styles.search}
        query={props.query}
        onQuery={(next) => props.onQuery(next)}
        inputRef={(el) => props.inputRef(el)}
        placeholder={t("composer.location.searchPlaceholder")}
        aria-label={t("composer.location.searchLabel")}
        onKeyDown={(e) => {
          if (
            e.key !== "ArrowDown" ||
            e.altKey ||
            e.ctrlKey ||
            e.metaKey ||
            e.shiftKey ||
            isImeKeyEvent(e)
          ) {
            return;
          }
          const target = props.onArrowDown();
          if (!target) return;
          e.preventDefault();
          target.focus({ preventScroll: true });
          if (typeof target.scrollIntoView === "function") {
            target.scrollIntoView({ block: "nearest" });
          }
        }}
      />
    </div>
  );
}

function attachColumnGlide(el: HTMLDivElement): () => void {
  const stopRoving = attachRovingTabIndex(el, { items: COLUMN_ROWS });
  const glide = attachMenuGlide(el, {
    rows: `.${styles.rowWrap},.${rows.row}:not(:disabled,[aria-disabled="true"],.${styles.rowWrap}>*)`,
    isSelected: (row) =>
      Boolean(
        rows.rowActive &&
        (row.classList.contains(rows.rowActive) || row.querySelector(`.${rows.rowActive}`)),
      ),
  });
  return () => {
    stopRoving();
    glide.stop();
  };
}

type HostProjects = PickerGroup & ProjectList;

interface LocationProjectsColumnProps {
  mode: LocationSurface;
  location: NewThreadLocation | null;
  projects: readonly HostProjects[];
  grouped: boolean;
  offline: readonly DraftHostOption[];
  browseChoice: ProjectChoice | null;
  onBrowse: (choice: ProjectChoice) => void;
  query: string;
  showAllProjects: boolean;
  dormantCount: number;
  onToggleShowAll: () => void;
  onChooseProject: (choice: ProjectChoice, mode: LocationSurface) => void;
  onOpenAdd: (group: PickerGroup) => void;
  onKeyDown: (e: KeyboardEvent) => void;
  onFocusRow: (row: HTMLElement) => void;
  onRef: (el: HTMLDivElement) => void;
  onCleanupRef: (el: HTMLDivElement) => void;
}

const projectRowKey = (hostId: string | null, projectId: string) => `${hostId ?? ""}\0${projectId}`;

export function LocationProjectsColumn(props: LocationProjectsColumnProps) {
  const isSearching = createMemo(() => props.query.trim().length > 0);
  const collapsible = createMemo(() => shouldCollapseList(props.dormantCount));
  const hasActive = createMemo(() => props.projects.some((group) => group.active.length > 0));
  const isBrowsedProject = createKeyMatcher(() =>
    props.mode === "popover" && props.browseChoice
      ? projectRowKey(props.browseChoice.hostId, props.browseChoice.projectId)
      : null,
  );
  const projectRows = (
    group: () => HostProjects,
    list: () => readonly ProjectChoice[],
    isSelectedProject: (projectId: string) => boolean,
    isPinnedProject: (projectId: string) => boolean,
    hasDefaults: () => boolean,
  ) => (
    <Keyed each={list()} by={(choice) => choice.projectId}>
      {(choice) => {
        const selected = createMemo(
          () =>
            isSelectedProject(choice().projectId) &&
            (choice().isGit ||
              isProjectChoiceSelected(choice(), props.location, group().catalog())),
        );
        const browsed = createMemo(
          () =>
            choice().isGit && isBrowsedProject(projectRowKey(choice().hostId, choice().projectId)),
        );
        const pinned = () => isPinnedProject(choice().projectId);
        const pinLabel = createMemo(() =>
          pinned()
            ? t("composer.location.unpin", { project: choice().label })
            : t("composer.location.pin", { project: choice().label }),
        );
        return (
          <div class={styles.rowWrap}>
            <PickRow
              icon={kindIcon(choice().kind)}
              title={choice().label}
              aside={choice().aside}
              middleTitle
              middleAside
              selected={selected()}
              browsed={browsed()}
              drill={choice().isGit}
              onFocus={() => {
                if (props.grouped && props.mode === "popover") props.onBrowse(choice());
              }}
              onClick={() => props.onChooseProject(choice(), props.mode)}
            />
            <Show when={hasDefaults()}>
              <Button
                icon
                size="xs"
                variant="ghost"
                class={`${styles.rowAction} ${styles.rowActionQuiet}`}
                aria-label={pinLabel()}
                data-tooltip={
                  pinned() ? t("composer.location.clearDefault") : t("composer.location.setDefault")
                }
                aria-pressed={pinned() ? "true" : "false"}
                onClick={() =>
                  group()
                    .defaults()
                    ?.setDefaultProject(pinned() ? null : choice().projectId)
                }
              >
                <Star
                  size={14}
                  strokeWidth={1.85}
                  fill={pinned() ? "currentColor" : "none"}
                  aria-hidden="true"
                />
              </Button>
            </Show>
          </div>
        );
      }}
    </Keyed>
  );

  const addRow = (group: () => HostProjects) => (
    <PickRow
      icon={<Plus size={14} strokeWidth={1.85} class={`${rows.rowIcon} ${styles.rowIcon}`} />}
      title={t("composer.location.addProjectEllipsis")}
      selected={false}
      onClick={() => props.onOpenAdd(group())}
    />
  );
  const otherProjects = () => (
    <CollapseToggle open={props.showAllProjects} onToggle={() => props.onToggleShowAll()}>
      {t("composer.location.otherProjects", { count: props.dormantCount })}
    </CollapseToggle>
  );
  const sections = (dormant: boolean) => (
    <Keyed each={props.projects} by={(group) => group.hostId ?? ""}>
      {(group) => {
        const isSelectedProject = createKeyMatcher(() => {
          const current = props.location;
          if (locationHostId(current) !== (group().hostId ?? null)) return null;
          return getLocationProjectId(current, group().catalog());
        });
        const isPinnedProject = createKeyMatcher(() => group().defaults()?.defaultProjectId);
        const hasDefaults = createMemo(() => Boolean(group().defaults()));
        const list = createMemo(() => {
          if (
            dormant ||
            (!hasActive() && !isSearching() && (!props.grouped || props.showAllProjects))
          )
            return group().dormant;
          return isSearching() || !collapsible()
            ? [...group().active, ...group().dormant]
            : group().active;
        });
        const addLabel = () => t("composer.location.addProjectOnHost", { host: group().label });
        return (
          <Show when={list().length || (!dormant && !isSearching())}>
            <div class={styles.columnGroup} data-host-id={group().hostId ?? ""}>
              <Show when={props.grouped}>
                <SectionHeader
                  class={styles.hostHeader}
                  action={
                    !dormant && (
                      <SectionAction
                        aria-label={addLabel()}
                        data-tooltip={t("composer.location.addProject")}
                        onClick={() => props.onOpenAdd(group())}
                      >
                        <Plus size={14} strokeWidth={1.85} />
                      </SectionAction>
                    )
                  }
                >
                  <span translate="no" data-tooltip={group().label} data-tooltip-overflow="true">
                    <bdi>{group().label}</bdi>
                  </span>
                </SectionHeader>
              </Show>
              <Show when={!dormant && group().catalog().retryProjects}>
                {(retry) => (
                  <PickRow
                    icon={
                      <RefreshCw
                        size={14}
                        strokeWidth={1.85}
                        class={`${rows.rowIcon} ${styles.rowIcon}`}
                      />
                    }
                    title={t("ui.actions.retry")}
                    selected={false}
                    onClick={() => retry()()}
                  />
                )}
              </Show>
              {projectRows(group, list, isSelectedProject, isPinnedProject, hasDefaults)}
              <Show
                when={
                  props.grouped &&
                  !dormant &&
                  !group().catalog().projectById.size &&
                  group().catalog().loaded !== false
                }
              >
                {addRow(group)}
              </Show>
            </div>
          </Show>
        );
      }}
    </Keyed>
  );

  return (
    <div
      ref={ownedRef((el) => {
        const cleanup = props.onCleanupRef;
        props.onRef(el);
        const fade = attachScrollFade(el);
        const stopGlide = attachColumnGlide(el);
        return () => {
          stopGlide();
          fade.stop();
          cleanup(el);
        };
      })}
      data-column="projects"
      class={`${styles.scroll} ${styles.column}`}
      onKeyDown={(e) => props.onKeyDown(e)}
      onFocusIn={(e) => {
        const row = e.target instanceof Element ? e.target.closest<HTMLElement>(COLUMN_ROWS) : null;
        if (row) props.onFocusRow(row);
      }}
    >
      <Show when={!props.grouped && props.mode === "popover"}>
        <SectionHeader class={styles.groupHeader}>{t("composer.location.projects")}</SectionHeader>
      </Show>
      <Show when={props.grouped && !isSearching() && !hasActive() && collapsible()}>
        {otherProjects()}
      </Show>
      {sections(false)}
      <Show when={!isSearching() && hasActive() && collapsible()}>
        <div class={rows.divider} />
        {otherProjects()}
        <Disclosure open={props.showAllProjects} class={styles.columnGroup}>
          {sections(true)}
        </Disclosure>
      </Show>
      <Show when={isSearching() && !hasActive() && !props.dormantCount}>
        <InlineEmpty>{t("composer.location.noMatches", { query: props.query.trim() })}</InlineEmpty>
      </Show>
      <Show when={!props.grouped && props.projects[0]}>
        {(group) => (
          <Show when={group().catalog().loaded !== false}>
            <div class={rows.divider} />
            {addRow(group)}
          </Show>
        )}
      </Show>
      <Show when={!isSearching()}>
        <Keyed each={props.offline} by={(host) => host.value}>
          {(host) => {
            const runtime = useContext(HostRuntimeContext);
            const peerSummary = createMemo<Pick<
              HostSummary,
              "enabled" | "status" | "nextRetryAt"
            > | null>(() => {
              const peer = host().peer;
              if (!peer || typeof peer.enabled !== "boolean" || !peer.status) return null;
              return {
                enabled: peer.enabled,
                status: peer.status,
                nextRetryAt: peer.nextRetryAt ?? null,
              };
            });
            const fallbackNow = createOfflineRetryClock(peerSummary);
            const status = createMemo(() => {
              const current = host();
              const decoded = decodeHostValue(current.value);
              const live =
                decoded.kind === "host"
                  ? runtime.hostStatus(decoded.hostId)
                  : decoded.kind === "unregistered"
                    ? runtime.registrationStatus(decoded.registrationId)
                    : runtime.hostStatus(null);
              if (live) return live;
              const peer = peerSummary();
              if (peer?.enabled && peer.status === "online" && !current.online) {
                return {
                  tone: "connecting" as const,
                  label: t("locations.host.status.connecting"),
                };
              }
              if (peer) return describeHostStatus(peer, fallbackNow());
              return { tone: "offline" as const, label: t("locations.host.status.offline") };
            });
            return (
              <SectionHeader
                class={`${styles.groupHeader} ${styles.offlineHostHeader}`}
                meta={
                  <span class={styles.hostStatusText} data-tone={status().tone}>
                    {status().label}
                  </span>
                }
              >
                <span class={styles.offlineHostLead}>
                  <HostGlyph tone={status().tone} size={13} />
                  <span translate="no">
                    <bdi>{host().label}</bdi>
                  </span>
                </span>
              </SectionHeader>
            );
          }}
        </Keyed>
      </Show>
    </div>
  );
}

interface LocationPlacesColumnProps {
  defaults: ProjectLocationDefaults | null;
  mode: LocationSurface;
  catalog: NewThreadCatalog;
  location: NewThreadLocation | null;
  draftWorktreeOptions: NewWorktreeOptions | null;
  grouped: boolean;
  locationsTitle: string;
  browseId: string | null;
  browseLabel: string;
  browseChoice: ProjectChoice | null;
  inBrowse: boolean;
  defaultBase: string | null;
  customWorktree: boolean;
  worktrees: WorktreeList | null;
  query: string;
  onPick: (location: NewThreadLocation, selected: boolean) => void;
  onPickProject: (choice: ProjectChoice) => void;
  onOpenWorktree: (projectId: string, label: string) => void;
  onOpenBase: (locationId: string, title: string) => void;
  onKeyDown: (e: KeyboardEvent) => void;
  onFocusRow: (row: HTMLElement) => void;
  onRef: (el: HTMLDivElement) => void;
  onCleanupRef: (el: HTMLDivElement) => void;
}

export function LocationPlacesColumn(props: LocationPlacesColumnProps) {
  const isSearching = createMemo(() => props.query.trim().length > 0);
  const browseId = createMemo(() => props.browseId);
  const browseLabel = createMemo(() => props.browseLabel);
  const isSelectedWorkspace = createKeyMatcher(() => {
    const current = props.location;
    return current?.kind === "workspace" ? current.workspaceId : null;
  });

  const existingRow = (choice: () => WorktreeList["existing"][number]) => {
    const selected = () => isSelectedWorkspace(choice().location.workspaceId);
    return (
      <div class={styles.rowWrap}>
        <PickRow
          icon={kindIcon(choice().kind)}
          title={choice().title}
          aside={choice().aside}
          middleTitle
          selected={selected()}
          onClick={() => props.onPick(choice().location, selected())}
        />
        <Show when={choice().canEditBase}>
          <Button
            icon
            size="xs"
            variant="ghost"
            class={`${styles.rowAction} ${styles.rowActionQuiet}`}
            data-tooltip={t("composer.location.changeBaseBranch")}
            aria-label={t("composer.location.changeBaseBranchOf", { name: choice().title })}
            onClick={() => {
              const locationId = choice().location.workspaceId;
              if (locationId) props.onOpenBase(locationId, choice().title);
            }}
          >
            <GitBranch size={14} strokeWidth={1.85} />
          </Button>
        </Show>
      </div>
    );
  };

  const defaults = createMemo(() => props.defaults);
  let placesEl: HTMLDivElement | undefined;
  const defaultMode = createMemo(() => {
    const id = browseId();
    const prefs = defaults();
    if (!id || !prefs || !props.worktrees) return null;
    return prefs.locations[id] ?? DEFAULT_PROJECT_LOCATION;
  });
  const footer = createMemo(() => {
    const mode = defaultMode();
    const id = browseId();
    const list = props.worktrees;
    if (!id || !mode || !list || !props.inBrowse || props.customWorktree) return null;
    const main = isMainCheckoutSelected(list.main, props.location, props.catalog.hostId ?? null);
    if (!main && (props.location?.kind !== "worktree" || mode === "worktree")) return null;
    const reset = main && mode === "main";
    return {
      project: browseLabel(),
      choice: main ? list.main.title : list.newWorktree.title,
      reset: reset ? t("composer.defaults.resetWorktree") : null,
      onChange: () => {
        const projectId = browseId();
        if (!main) placesEl?.querySelector<HTMLElement>('[aria-current="true"]')?.focus();
        if (projectId)
          defaults()?.setProjectLocation(projectId, main && !reset ? "main" : "worktree");
      },
    };
  });

  const gitLocations = (list: () => WorktreeList) => {
    const newSelected = createMemo(
      () => props.inBrowse && props.location?.kind === "worktree" && !props.customWorktree,
    );
    const mainSelected = createMemo(() =>
      isMainCheckoutSelected(list().main, props.location, props.catalog.hostId ?? null),
    );
    const customFromBase = createMemo(() => {
      const options = props.draftWorktreeOptions;
      if (!props.customWorktree || !options) return undefined;
      if (options.mode === "branch-off" && !options.branchName && options.baseBranch) {
        return options.baseBranch;
      }
      return undefined;
    });
    const customLabel = createMemo(() => {
      const options = props.draftWorktreeOptions;
      return props.customWorktree && options ? describeWorktreeChoice(options) : "";
    });
    const customAsideIsBranch = createMemo(() => {
      const options = props.draftWorktreeOptions;
      if (!props.customWorktree || !options) return false;
      return (
        options.mode === "checkout-branch" ||
        (options.mode === "branch-off" && Boolean(options.branchName))
      );
    });
    return (
      <>
        <PickRow
          icon={kindIcon("worktree")}
          title={list().newWorktree.title}
          fromBase={props.defaultBase || undefined}
          isDefault={defaultMode() === "worktree"}
          selected={newSelected()}
          onClick={() => props.onPick(list().newWorktree.location, newSelected())}
        />
        <PickRow
          icon={kindIcon("main")}
          title={list().main.title}
          aside={list().main.aside}
          middleAside
          behind={formatAheadBehind({ behind: list().main.behindCount })}
          tooltip={list().main.isDirty ? t("composer.location.uncommittedChanges") : undefined}
          isDefault={defaultMode() === "main"}
          selected={mainSelected()}
          onClick={() => props.onPick(list().main.location, mainSelected())}
        />
        <PickRow
          icon={
            <GitBranch size={14} strokeWidth={1.85} class={`${rows.rowIcon} ${styles.rowIcon}`} />
          }
          title={t("composer.location.fromBranchOrPr")}
          aside={customFromBase() ? undefined : customLabel()}
          fromBase={customFromBase()}
          middleAside={customAsideIsBranch()}
          selected={props.customWorktree}
          drill
          onClick={() => {
            const id = browseId();
            if (!id) return;
            props.onOpenWorktree(id, browseLabel());
          }}
        />
        <Show when={list().total > 0}>
          <div class={rows.divider} />
          <SectionHeader class={styles.groupHeader}>
            {t("composer.location.existingWorktrees")}
          </SectionHeader>
          <Keyed each={list().existing} by={(choice) => locationKey(choice.location)}>
            {(choice) => existingRow(choice)}
          </Keyed>
          <Show when={isSearching() && list().existing.length === 0}>
            <InlineEmpty>
              {t("composer.location.noMatches", { query: props.query.trim() })}
            </InlineEmpty>
          </Show>
        </Show>
      </>
    );
  };

  return (
    <div class={styles.places} data-host-id={props.catalog.hostId ?? ""}>
      <Show when={props.mode === "popover" && props.grouped && props.browseChoice}>
        <SectionHeader class={`${styles.groupHeader} ${styles.placesHeader}`}>
          <span translate="no" data-tooltip={props.locationsTitle} data-tooltip-overflow="true">
            <bdi>{props.locationsTitle}</bdi>
          </span>
        </SectionHeader>
      </Show>
      <div
        ref={ownedRef((el) => {
          placesEl = el;
          const cleanup = props.onCleanupRef;
          props.onRef(el);
          const fade = attachScrollFade(el);
          const stopGlide = attachColumnGlide(el);
          return () => {
            stopGlide();
            fade.stop();
            cleanup(el);
            if (placesEl === el) placesEl = undefined;
          };
        })}
        class={`${styles.scroll} ${styles.column}`}
        data-column="places"
        onKeyDown={(e) => props.onKeyDown(e)}
        onFocusIn={(e) => {
          const row =
            e.target instanceof Element ? e.target.closest<HTMLElement>(COLUMN_ROWS) : null;
          if (row) props.onFocusRow(row);
        }}
      >
        <Show when={props.mode === "popover" && !props.grouped && props.browseChoice}>
          <SectionHeader class={styles.groupHeader}>
            <bdi>{props.locationsTitle}</bdi>
          </SectionHeader>
        </Show>
        <Show
          when={props.worktrees}
          fallback={
            <Show
              when={props.browseChoice}
              fallback={
                <Show when={!isSearching() && props.catalog.loaded !== false}>
                  <InlineEmpty>{t("composer.location.noProjectsYet")}</InlineEmpty>
                </Show>
              }
            >
              {(choice) => (
                <PickRow
                  icon={kindIcon("directory")}
                  title={formatLocationKindLabel("directory")}
                  aside={shortDisplayPath(choice().path)}
                  middleAside
                  selected={isProjectChoiceSelected(choice(), props.location, props.catalog)}
                  onClick={() => props.onPickProject(choice())}
                />
              )}
            </Show>
          }
        >
          {(list) => gitLocations(list)}
        </Show>
      </div>
      <Show when={footer()}>{(action) => <ProjectDefaultFooter value={action()} />}</Show>
    </div>
  );
}

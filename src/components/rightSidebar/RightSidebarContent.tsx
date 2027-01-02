import { ownedRef } from "../../lib/ownedRef";
import type { JSX } from "@solidjs/web";
import {
  dynamicComponent,
  createMemo,
  createSignal,
  lazy,
  Show,
  untrack,
  useContext,
  type Accessor,
} from "solid-js";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import ExternalLink from "@lucide/solid/icons/external-link";
import Folder from "@lucide/solid/icons/folder";
import FolderGit2 from "@lucide/solid/icons/folder-git-2";
import FolderOpen from "@lucide/solid/icons/folder-open";
import GitBranch from "@lucide/solid/icons/git-branch";
import GitCommitHorizontal from "@lucide/solid/icons/git-commit-horizontal";
import GitCompareArrows from "@lucide/solid/icons/git-compare-arrows";
import GitPullRequest from "@lucide/solid/icons/git-pull-request";
import ScrollText from "@lucide/solid/icons/scroll-text";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { describeHostStatus } from "../../lib/daemon/hostsAdmin";
import { HostRuntimeContext } from "../../lib/hostRuntime";
import { formatGitCount } from "../../lib/git/locationDiff";
import { resolveRepoRow } from "../../lib/git/locationGitStore";
import { primaryHarnessCatalog } from "../../lib/harnesses/harnesses";
import { createOfflineRetryClock } from "../../lib/harnesses/hostScope";
import { i18n, t } from "../../lib/i18n/runtime";
import {
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
} from "../../lib/interaction/focusHandoff";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { bindObserver } from "../../lib/interaction/reactive";
import { Keyed } from "../../lib/keyed";
import { isMacDesktop, openLocalPath } from "../../lib/links";
import {
  describeLocationRows,
  formatLocationKindLabel,
  type RepoHost,
} from "../../lib/locations/location";
import { LOCAL_FILE_ORIGIN, type LocalFileRef } from "../../lib/media/filePreview";
import { instructionsLayerStates } from "../../lib/settings/instructions";
import { useInstructions } from "../../lib/settings/instructionsStore";
import {
  describeRightSidebarChanges,
  describeRightSidebarBranch,
  createRightSidebarSetupMode,
} from "../../lib/threads/rightSidebarView";
import { DiffCounts, HostGlyph, LocationKindIcon } from "../shared/EntityTags";
import { LazyBoundary } from "../shared/LazyBoundary";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { SectionHeader } from "../ui/SectionHeader";
import { ErrorBanner } from "../ui/Notice";
import { GitHubMark, GitLabMark } from "./RepoHostMark";
import type { RightSidebarProps } from "./RightSidebar";
import styles from "./RightSidebar.module.css";

const SidebarSetup = lazy(() =>
  import("./SidebarSetup").then((m) => ({ default: m.SidebarSetup })),
);

type MetaIcon = (props: {
  size: number;
  strokeWidth: number;
  "aria-hidden": "true";
}) => JSX.Element;

interface MetaRowProps {
  value: string;
  label: string;
  icon: JSX.Element;
  actions?: JSX.Element;
  children: JSX.Element;
}

function projectIcon(info: { repoHost: RepoHost | null; isGit: boolean }): MetaIcon {
  if (info.repoHost === "github") return GitHubMark;
  if (info.repoHost === "gitlab") return GitLabMark;
  return info.isGit ? FolderGit2 : Folder;
}

function MetaRow(props: MetaRowProps) {
  return (
    <div class={styles.metaRow}>
      <span
        class={styles.metaIcon}
        role="img"
        aria-label={props.label}
        data-tooltip={props.label === props.value ? undefined : props.label}
      >
        {props.icon}
      </span>
      <span class={styles.metaValWrap}>{props.children}</span>
      {props.actions}
    </div>
  );
}

function MetaValue(props: { label: string; tooltip: string }) {
  const distinct = createMemo(() => props.tooltip && props.tooltip !== props.label);
  return (
    <Show
      when={distinct()}
      fallback={
        <span
          class={styles.metaVal}
          data-selectable="true"
          translate="no"
          data-tooltip={props.label}
          data-tooltip-overflow="true"
        >
          <bdi>{props.label}</bdi>
        </span>
      }
    >
      <span
        class={styles.metaVal}
        data-selectable="true"
        translate="no"
        tabindex={0}
        data-tooltip={props.tooltip}
      >
        <bdi>{props.label}</bdi>
      </span>
    </Show>
  );
}

function TailVal(props: { value: string }) {
  return (
    <MiddleTruncate text={props.value} class={styles.tailVal} data-selectable="true" tooltip />
  );
}

interface NavRowProps {
  icon: typeof GitCompareArrows;
  label: string;
  tooltip?: string | undefined;
  tooltipDetail?: string | undefined;
  meta?: JSX.Element;
  metaText?: string | undefined;
  disabled?: boolean;
  onClick: (e: MouseEvent & { currentTarget: HTMLButtonElement }) => void;
}

function NavRow(props: NavRowProps) {
  const Icon = dynamicComponent(() => props.icon);
  const onClick = createMemo(() => props.onClick);
  const metaText = createMemo(() => props.metaText || undefined);
  const metaOverflow = createMemo(() => (props.metaText ? "true" : undefined));
  return (
    <BaseButton
      class={styles.navRow}
      disabled={props.disabled}
      data-tooltip={props.tooltip}
      data-tooltip-detail={props.tooltipDetail}
      onClick={(e) => onClick()(e)}
    >
      <span class={styles.gitLead}>
        <span class={styles.gitIcon} aria-hidden="true">
          <Icon size={14} strokeWidth={1.85} aria-hidden="true" />
        </span>
        <span class={styles.gitLabel}>{props.label}</span>
      </span>
      <span class={styles.gitMeta}>
        <Show when={props.meta}>
          {(meta) => (
            <span
              class={styles.gitMetaText}
              data-tooltip={metaText()}
              data-tooltip-overflow={metaOverflow()}
            >
              {meta()}
            </span>
          )}
        </Show>
        <span class={styles.navTrailing}>
          <ChevronRight
            size={13}
            strokeWidth={1.85}
            class={`${styles.navArrow ?? ""} ${styles.navChevron ?? ""}`}
            aria-hidden="true"
          />
        </span>
      </span>
    </BaseButton>
  );
}

export function RightSidebarContent(
  props: RightSidebarProps & {
    local: boolean;
    root: Accessor<HTMLElement | undefined>;
    frozen: boolean;
    resetKey: string;
  },
) {
  const [revealError, setRevealError] = createSignal<string | null>(null);
  const hostRuntime = useContext(HostRuntimeContext);
  const copy = createCopyFeedback();
  const instructions = useInstructions();
  const threadId = createMemo(() => props.thread?.id ?? null);
  const hostInfo = createMemo(() => props.host ?? null);
  const location = createMemo(() => props.view.location());
  const isGit = createMemo(() => props.view.isGit());
  const baseRef = createMemo(() => props.view.baseRef());
  const hasCwd = createMemo(() => Boolean(location()?.rawCwd.trim()));
  const gitDisabled = createMemo(() => !hasCwd());
  const changes = createMemo(() =>
    describeRightSidebarChanges(
      hasCwd() ? props.view.changes() : { kind: "clean" },
      baseRef(),
      i18n(),
    ),
  );
  const tracking = createMemo(() => describeRightSidebarBranch(location(), baseRef(), i18n()));
  const harnessId = createMemo(() => props.thread?.provider);
  const model = createMemo(() => props.thread?.model ?? null);
  const instructionRows = createMemo(() => {
    const id = threadId();
    const harness = harnessId();
    const target =
      harness !== undefined ? { harnessId: harness, model: model() } : props.draftTarget;
    if (!target || instructions?.status() !== "ready") return [];
    if (!props.local) return [];
    const file = instructions.file();
    const applied = id ? instructions.applied(id) : undefined;
    const layers = instructionsLayerStates(
      file,
      target,
      applied ?? null,
      primaryHarnessCatalog.getCached(),
    );
    return layers.map((layer) => ({
      ...layer,
      state: applied === undefined ? null : layer.state,
    }));
  });
  const localOrigin = createMemo(() => (props.local ? LOCAL_FILE_ORIGIN : null));
  const canReveal = () => isMacDesktop() && localOrigin() !== null;
  const hostNowMs = createOfflineRetryClock(hostInfo);
  const branch = createMemo(() => location()?.branch ?? null);
  const actions = createMemo(() => props.actions);
  const view = createMemo(() => props.view);
  const worktreeSetup = createMemo(() => props.worktreeSetup);
  const setupState = createMemo(() => (props.thread ? (worktreeSetup()?.state() ?? null) : null));
  const setupFolded = createMemo(() =>
    props.thread ? (worktreeSetup()?.folded() ?? false) : false,
  );
  const mode = createRightSidebarSetupMode(
    setupState,
    setupFolded,
    () => props.frozen,
    () => props.resetKey,
  );
  const visibleSetup = createMemo(() => (mode() === "none" ? null : setupState()));
  const setupMounted = createMemo<boolean>((mounted = false) => mounted || visibleSetup() !== null);
  const setupExpanded = createMemo(() => mode() === "card");
  const root = untrack(() => props.root);
  let locationSectionEl: HTMLElement | undefined;
  const recoverSetupFocus = (departed: HTMLElement | undefined, prefer: HTMLElement | null) => {
    queueMicrotask(() => {
      if (!isFocusLost(departed)) return;
      const locationButtons = locationSectionEl
        ? [...locationSectionEl.querySelectorAll<HTMLElement>("button:not(:disabled)")].reverse()
        : [];
      const rootEl = root();
      const sidebarFocusables = rootEl ? focusablesInScope(rootEl) : [];
      focusFirstAvailable([prefer, ...locationButtons, ...sidebarFocusables], { reveal: true });
    });
  };

  bindObserver(
    () => threadId() ?? "",
    () => {
      copy.reset();
      setRevealError(null);
    },
    { defer: true },
  );

  const reveal = async (target: LocalFileRef) => {
    setRevealError(null);
    try {
      await openLocalPath(target, true);
    } catch (err) {
      setRevealError(
        err instanceof Error ? err.message : i18n().t("rightSidebar.location.revealFailed"),
      );
    }
  };

  const pathActions = (target: () => string, copyKey: "project-path" | "location-path") => (
    <span class={styles.pathActions}>
      <Show when={canReveal()}>
        <Button
          icon
          size="xs"
          variant="ghost"
          class={styles.revealBtn}
          onClick={() => {
            const origin = localOrigin();
            if (!origin) return;
            void reveal({ path: target(), origin });
          }}
          aria-label={t("rightSidebar.location.revealInFinder")}
          data-tooltip={t("rightSidebar.location.revealInFinder")}
        >
          <FolderOpen size={13} strokeWidth={1.85} aria-hidden="true" />
        </Button>
      </Show>
      <CopyButton
        text={target()}
        label={t("rightSidebar.location.copyPath")}
        copiedLabel={t("rightSidebar.location.copiedPath")}
        feedback={copy}
        copyKey={copyKey}
        class={styles.copyBtn}
      />
    </span>
  );

  return (
    <>
      <Show when={location()}>
        {(info) => {
          const ProjectIcon = dynamicComponent(() => projectIcon(info()));
          const rows = createMemo(() => describeLocationRows(info()));
          const showFiles = createMemo(() => Boolean(info().rawCwd.trim() || props.worktreeBase));
          const filesDisabled = createMemo(() => !info().rawCwd.trim());
          return (
            <section
              ref={ownedRef<HTMLElement>((el) => {
                locationSectionEl = el;
                return () => {
                  if (locationSectionEl === el) locationSectionEl = undefined;
                };
              })}
              class={styles.section}
              aria-label={t("rightSidebar.section.location")}
            >
              <SectionHeader>{t("rightSidebar.section.location")}</SectionHeader>
              <Show when={hostInfo()}>
                {(host) => {
                  const status = createMemo(() => describeHostStatus(host(), hostNowMs()));
                  const targetDetail = createMemo(() => {
                    const id = host().hostId;
                    return id ? (hostRuntime.hostRawTarget(id) ?? undefined) : undefined;
                  });
                  return (
                    <MetaRow
                      label={t("rightSidebar.location.host")}
                      value={host().label}
                      icon={<HostGlyph tone={status().tone} size={14} />}
                    >
                      <Show
                        when={targetDetail()}
                        fallback={
                          <span
                            class={styles.metaVal}
                            data-host-row=""
                            translate="no"
                            data-tooltip={host().label}
                            data-tooltip-overflow="true"
                          >
                            <bdi>{host().label}</bdi>
                          </span>
                        }
                      >
                        {(detail) => (
                          <span
                            class={styles.metaVal}
                            data-host-row=""
                            translate="no"
                            tabindex={0}
                            data-tooltip={host().label}
                            data-tooltip-detail={detail()}
                          >
                            <bdi>{host().label}</bdi>
                          </span>
                        )}
                      </Show>
                      <span class={status().tone === "online" ? styles.srOnly : styles.hostState}>
                        {status().label}
                      </span>
                    </MetaRow>
                  );
                }}
              </Show>
              <Show when={resolveRepoRow(info())}>
                {(repo) => (
                  <Show
                    when={repo().url}
                    fallback={
                      <MetaRow
                        label={t("rightSidebar.location.project")}
                        value={repo().label}
                        icon={<ProjectIcon size={14} strokeWidth={1.85} aria-hidden="true" />}
                        actions={
                          <Show when={rows().project.path}>
                            {(path) => pathActions(path, "project-path")}
                          </Show>
                        }
                      >
                        <MetaValue
                          label={repo().label}
                          tooltip={rows().project.tooltip || repo().tooltip}
                        />
                      </MetaRow>
                    }
                  >
                    {(url) => (
                      <a
                        class={styles.navRow}
                        href={url()}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-tooltip={repo().tooltip}
                        data-tooltip-overflow={repo().tooltipOverflow ? "true" : undefined}
                      >
                        <span class={styles.repoLead}>
                          <span class={styles.metaIcon} aria-hidden="true">
                            <ProjectIcon size={14} strokeWidth={1.85} aria-hidden="true" />
                          </span>
                          <span class={styles.metaVal} translate="no">
                            <bdi>{repo().label}</bdi>
                          </span>
                        </span>
                        <span class={styles.navTrailing}>
                          <ExternalLink
                            size={13}
                            strokeWidth={1.85}
                            class={styles.navArrow ?? ""}
                            aria-hidden="true"
                          />
                        </span>
                      </a>
                    )}
                  </Show>
                )}
              </Show>

              <Show when={rows().location}>
                {(location) => (
                  <MetaRow
                    label={formatLocationKindLabel(location().kind)}
                    value={location().label}
                    icon={<LocationKindIcon kind={location().kind} />}
                    actions={
                      <Show when={location().path}>
                        {pathActions(() => location().path, "location-path")}
                      </Show>
                    }
                  >
                    <MetaValue label={location().label} tooltip={location().tooltip} />
                  </MetaRow>
                )}
              </Show>
              <Show when={showFiles()}>
                <NavRow
                  icon={Folder}
                  label={t("rightSidebar.location.files")}
                  disabled={filesDisabled()}
                  onClick={(e) => {
                    const path = info().rawCwd.trim();
                    if (!path) return;
                    actions().onOpenFiles(path, null, isKeyboardActivation(e));
                  }}
                />
              </Show>
              <Show when={setupMounted()}>
                <LazyBoundary inline title={t("startup.somethingWentWrong")}>
                  <SidebarSetup
                    setup={visibleSetup()}
                    expanded={setupExpanded()}
                    store={worktreeSetup()}
                    onOpen={actions().onOpenSetup}
                    recoverFocus={recoverSetupFocus}
                  />
                </LazyBoundary>
              </Show>
              <ErrorBanner
                class={styles.revealError}
                message={revealError()}
                onDismiss={() => setRevealError(null)}
              />
            </section>
          );
        }}
      </Show>

      <Show when={isGit()}>
        <section class={styles.section} aria-label={t("rightSidebar.section.git")}>
          <SectionHeader>{t("rightSidebar.section.git")}</SectionHeader>
          <Show
            when={branch()}
            fallback={
              <Show when={props.worktreeBase}>
                {(base) => {
                  const BaseIcon = dynamicComponent(() =>
                    base().kind === "pr" ? GitPullRequest : GitBranch,
                  );
                  return (
                    <MetaRow
                      label={base().label}
                      value={base().value}
                      icon={<BaseIcon size={14} strokeWidth={1.85} aria-hidden="true" />}
                    >
                      <TailVal value={base().value} />
                    </MetaRow>
                  );
                }}
              </Show>
            }
          >
            {(br) => (
              <MetaRow
                label={t("rightSidebar.git.branch")}
                value={br()}
                icon={<GitBranch size={14} strokeWidth={1.85} aria-hidden="true" />}
                actions={
                  <CopyButton
                    text={br()}
                    label={t("rightSidebar.git.copyBranch")}
                    aria-label={t("git.branch.copyAria", { branch: br() })}
                    copiedLabel={t("rightSidebar.git.copiedBranch")}
                    feedback={copy}
                    copyKey="branch"
                    class={styles.copyBtn}
                  />
                }
              >
                <TailVal value={br()} />
                <Show when={tracking().behind}>
                  {(behind) => (
                    <span
                      class={`${styles.behind} ${behind().blocked ? styles.behindWarn : ""}`}
                      tabindex={0}
                      data-tooltip={behind().tooltip}
                      data-tooltip-detail={behind().detail}
                      data-tooltip-tone={behind().blocked ? "warn" : undefined}
                    >
                      <span aria-hidden="true">{behind().text}</span>
                      <span class={styles.srOnly}>{behind().label}</span>
                    </span>
                  )}
                </Show>
              </MetaRow>
            )}
          </Show>
          <NavRow
            icon={GitCompareArrows}
            label={t("rightSidebar.git.changes")}
            tooltip={changes().tooltip}
            tooltipDetail={changes().detail}
            meta={
              <Show when={changes().counts} fallback={changes().meta}>
                {(counts) => (
                  <DiffCounts
                    added={counts().additions}
                    removed={counts().deletions}
                    hideZero
                    format={formatGitCount}
                    class={styles.diffGroup}
                  />
                )}
              </Show>
            }
            metaText={changes().meta}
            disabled={gitDisabled()}
            onClick={(e) =>
              actions().onOpenGit("changes", e.currentTarget, isKeyboardActivation(e))
            }
          />
          <NavRow
            icon={GitCommitHorizontal}
            label={t("rightSidebar.git.commits")}
            tooltip={t("rightSidebar.git.commitsTooltip")}
            meta={tracking().ahead}
            metaText={tracking().ahead}
            disabled={gitDisabled()}
            onClick={(e) =>
              actions().onOpenGit("commits", e.currentTarget, isKeyboardActivation(e))
            }
          />
          <ErrorBanner
            class={styles.notice}
            message={view().error()}
            action={t("rightSidebar.actions.retry")}
            onAction={() => view().retry()}
          />
        </section>
      </Show>

      <Show when={instructionRows().length > 0}>
        <section class={styles.section} aria-label={t("rightSidebar.section.instructions")}>
          <SectionHeader>{t("rightSidebar.section.instructions")}</SectionHeader>
          <Keyed each={instructionRows()} by={(layer) => `${layer.scope}:${layer.key}`}>
            {(layer) => (
              <NavRow
                icon={ScrollText}
                label={layer().label}
                tooltip={
                  layer().state === "live"
                    ? t("rightSidebar.instructions.liveTooltip")
                    : layer().state === "after-reload"
                      ? t("rightSidebar.instructions.afterReloadTooltip")
                      : undefined
                }
                meta={
                  layer().state === "after-reload"
                    ? t("rightSidebar.instructions.afterReloadMeta")
                    : undefined
                }
                onClick={(e) =>
                  instructions?.open(
                    { scope: layer().scope, key: layer().key, edit: true },
                    e.currentTarget,
                    isKeyboardActivation(e),
                  )
                }
              />
            )}
          </Keyed>
        </section>
      </Show>
    </>
  );
}

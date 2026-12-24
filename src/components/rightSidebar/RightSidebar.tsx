import {
  createEffect,
  createMemo,
  createSignal,
  lazy,
  on,
  onCleanup,
  Show,
  Suspense,
  useContext,
  type JSX,
} from "solid-js";
import type { RenAgent } from "@ren/client";
import { instructionsEntry } from "@ren/protocol/ren/instructions";
import { Dynamic } from "solid-js/web";
import ChevronRight from "lucide-solid/icons/chevron-right";
import ExternalLink from "lucide-solid/icons/external-link";
import Folder from "lucide-solid/icons/folder";
import FolderOpen from "lucide-solid/icons/folder-open";
import FolderGit2 from "lucide-solid/icons/folder-git-2";
import GitBranch from "lucide-solid/icons/git-branch";
import GitCommitHorizontal from "lucide-solid/icons/git-commit-horizontal";
import GitCompareArrows from "lucide-solid/icons/git-compare-arrows";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import ScrollText from "lucide-solid/icons/scroll-text";
import { createCopyFeedback } from "../../lib/copyFeedback";
import {
  formatFileCount,
  formatGitCount,
  resolveRepoRow,
  type ChangesLine,
  type RightSidebarView,
} from "../../lib/git/locationGitStore";
import type { DraftWorktreeBase } from "../../lib/threads/newThreadSidebar";
import { baseName } from "../../lib/git/gitHistory";
import { isRemoteHostKey, hostIdFromKey, type HostInfo } from "../../lib/daemon/hostRef";
import { createOfflineRetryClock } from "../../lib/daemon/hostScope";
import { describeHostStatus } from "../../lib/daemon/hostsAdmin";
import { truncateText } from "../../lib/timeline/turns";
import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { primaryHarnessCatalog } from "../../lib/harnesses/harnesses";
import { attachHoverGlide, type HoverGlideHandle } from "../../lib/motion/hoverGlide";
import { instructionsLayerStates } from "../../lib/settings/instructions";
import { useInstructions } from "../../lib/settings/instructionsStore";
import { Keyed } from "../../lib/keyed";
import { PrWatchContext } from "../../lib/prWatch/prWatchContext";
import { InvokedSubagentContext } from "../../lib/threads/invokedSubagentContext";
import { isPrWatchWork, withoutPrWatchWork } from "../../lib/prWatch/prWatchDetails";
import { isMacDesktop, openLocalPath } from "../../lib/links";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import {
  describeLocationRows,
  formatAheadBehind,
  LOCATION_KIND_LABELS,
  splitNameTail,
  type RepoHost,
} from "../../lib/locations/location";
import type { GitTab } from "../../lib/git/locationDiff";
import { Button } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import { HostGlyph } from "../ui/HostGlyph";
import { LocationKindIcon } from "../ui/LocationKindIcon";
import { GitHubMark, GitLabMark } from "./RepoHostMark";
import { SectionHeader } from "../ui/SectionHeader";
import { ErrorBanner } from "../ui/States";
import { Spinner } from "../ui/Spinner";
import {
  ACTIVITY_ROW_SELECTOR,
  BackgroundRows,
  HarnessSubagentRow,
  ThreadRow,
} from "./ActivityRows";
import styles from "./RightSidebar.module.css";

const PrWatchBackgroundRows = lazy(() => import("./PrWatchBackgroundRows"));

interface RightSidebarProps {
  thread: RenAgent | null;
  host?: HostInfo | null;
  remote?: boolean;
  view: RightSidebarView;
  activity: ThreadActivityStore;
  sameWorktreeThreads: readonly SidebarNode[];
  worktreeBase?: DraftWorktreeBase | null;
  pendingBranch?: string | null;
  creating?: boolean;
  recent?: { project: string; threads: readonly SidebarNode[] } | null;
  docked?: boolean;
  held?: boolean;
  class: string;
  onSelectThread: (threadId: string) => void;
  onOpenSubagent: (subagentId: string) => void;
  onOpenGit: (tab: GitTab) => void;
  onOpenFiles: (path: string) => void;
}

type MetaIcon = (props: {
  size: number;
  strokeWidth: number;
  "aria-hidden": "true";
}) => JSX.Element;

interface MetaRowProps {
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
      <span class={styles.metaIcon} role="img" aria-label={props.label} data-tooltip={props.label}>
        {props.icon}
      </span>
      <span class={styles.metaValWrap}>{props.children}</span>
      {props.actions}
    </div>
  );
}

function TailVal(props: { value: string }) {
  const parts = createMemo(() => splitNameTail(props.value));
  return (
    <span
      class={`${styles.metaVal} ${styles.tailVal}`}
      data-selectable="true"
      data-tooltip={props.value}
      data-tooltip-overflow="true"
    >
      <span class={styles.tailHead}>{parts().head}</span>
      <Show when={parts().tail}>{(tail) => <span class={styles.tailEnd}>{tail()}</span>}</Show>
    </span>
  );
}

interface GitRowProps {
  icon: typeof GitCompareArrows;
  label: string;
  tooltip: string;
  meta?: JSX.Element;
  metaText?: string;
  disabled?: boolean;
  onClick: () => void;
}

function GitRow(props: GitRowProps) {
  return (
    <button
      type="button"
      class={styles.navRow}
      aria-disabled={props.disabled ? "true" : undefined}
      data-tooltip={props.tooltip}
      onClick={() => {
        if (!props.disabled) props.onClick();
      }}
    >
      <span class={styles.gitLead}>
        <Dynamic
          component={props.icon}
          size={14}
          strokeWidth={1.85}
          class={styles.gitIcon}
          aria-hidden="true"
        />
        <span class={styles.gitLabel}>{props.label}</span>
      </span>
      <span class={styles.gitMeta}>
        <span
          class={styles.gitMetaText}
          data-tooltip={props.metaText || undefined}
          data-tooltip-overflow="true"
        >
          {props.meta}
        </span>
      </span>
    </button>
  );
}

interface ChangesRowDisplay {
  primary: string;
  secondary?: string;
  additions: number;
  deletions: number;
  hasSubline: boolean;
}

function resolveChangesDisplay(line: ChangesLine): ChangesRowDisplay | null {
  if (line.kind === "files") {
    return {
      primary: formatFileCount(line.files),
      additions: line.additions,
      deletions: line.deletions,
      hasSubline: line.additions > 0 || line.deletions > 0,
    };
  }
  if (line.kind === "summary") {
    return {
      primary: line.text,
      secondary: line.secondary,
      additions: line.additions,
      deletions: line.deletions,
      hasSubline: line.additions > 0 || line.deletions > 0 || Boolean(line.secondary),
    };
  }
  return null;
}

function changesTooltip(line: ChangesLine, baseRef: string | null): string {
  if (line.kind === "summary" && line.secondary) return `${line.text}, ${line.secondary}`;
  return baseRef
    ? `Uncommitted and branch changes vs ${baseName(baseRef)}`
    : "Changes since the last commit";
}

function behindTooltip(count: number, baseRef: string | null): string {
  const commits = `${count} ${count === 1 ? "commit" : "commits"} behind`;
  return baseRef ? `${commits} ${baseName(baseRef)}` : commits;
}

function firstLine(text: string | undefined): string | undefined {
  const line = text
    ?.split("\n")
    .find((entry) => entry.trim())
    ?.trim();
  return line ? truncateText(line, 120) : undefined;
}

interface ChangesRowProps {
  line: ChangesLine;
  tooltip: string;
  disabled?: boolean;
  onClick: () => void;
}

function ChangesRow(props: ChangesRowProps) {
  const disabled = createMemo(() => Boolean(props.disabled));
  const ariaDisabled = createMemo(() => (disabled() ? "true" : undefined));
  const onClick = createMemo(() => props.onClick);
  const display = createMemo(() => resolveChangesDisplay(props.line));
  const subline = createMemo(() => {
    const shown = display();
    return shown?.hasSubline ? shown : null;
  });
  const isLoading = createMemo(() => props.line.kind === "loading");
  const hasDiffStats = createMemo(() => {
    const shown = subline();
    return Boolean(shown && (shown.additions > 0 || shown.deletions > 0));
  });
  const additionsText = createMemo(() => {
    const count = subline()?.additions ?? 0;
    return count > 0 ? `+${formatGitCount(count)}` : null;
  });
  const deletionsText = createMemo(() => {
    const count = subline()?.deletions ?? 0;
    return count > 0 ? `−${formatGitCount(count)}` : null;
  });
  const secondaryText = createMemo(() => subline()?.secondary ?? null);
  return (
    <button
      type="button"
      class={`${styles.navRow} ${styles.changesRow}`}
      aria-disabled={ariaDisabled()}
      data-tooltip={props.tooltip}
      onClick={() => {
        if (!disabled()) onClick()();
      }}
    >
      <span class={styles.changesIcon} aria-hidden="true">
        <GitCompareArrows size={14} strokeWidth={1.85} />
      </span>
      <span class={styles.changesTop}>
        <span class={styles.changesLabel}>Changes</span>
        <span class={styles.gitMeta}>
          <Show
            when={display()}
            fallback={
              <Show when={isLoading()}>
                <Spinner fade size={12} label="Loading changes" />
              </Show>
            }
          >
            {(shown) => (
              <span
                class={styles.gitMetaText}
                data-tooltip={shown().primary}
                data-tooltip-overflow="true"
              >
                {shown().primary}
              </span>
            )}
          </Show>
        </span>
      </span>
      <Show when={subline()}>
        <span class={styles.changesSubline}>
          <Show when={hasDiffStats()}>
            <span class={styles.diffGroup}>
              <Show when={additionsText()}>
                {(text) => <span class={styles.diffAdd}>{text()}</span>}
              </Show>
              <Show when={deletionsText()}>
                {(text) => <span class={styles.diffDel}>{text()}</span>}
              </Show>
            </span>
          </Show>
          <Show when={secondaryText()}>
            {(secondary) => (
              <span
                class={styles.changesSecondary}
                data-tooltip={secondary()}
                data-tooltip-overflow="true"
              >
                {secondary()}
              </span>
            )}
          </Show>
        </span>
      </Show>
    </button>
  );
}

export function RightSidebar(props: RightSidebarProps) {
  const [revealError, setRevealError] = createSignal<string | null>(null);
  const copy = createCopyFeedback();
  let glide: HoverGlideHandle | undefined;
  const instructions = useInstructions();
  const prWatch = useContext(PrWatchContext);
  const invokedSubagents = useContext(InvokedSubagentContext);
  const subagentCatalog = createMemo(
    () => invokedSubagents?.catalog?.() ?? primaryHarnessCatalog.getCached(),
  );
  const subagentParentHarnesses = createMemo(() =>
    invokedSubagents?.alternateAccounts
      ? buildParentHarnessByAccountId(invokedSubagents.alternateAccounts())
      : undefined,
  );
  const threadId = createMemo(() => props.thread?.id ?? null);
  const hostInfo = createMemo(() => props.host ?? null);
  const location = createMemo(() => props.view.location());
  const isGit = createMemo(() => props.view.isGit());
  const changes = createMemo(() => props.view.changes());
  const baseRef = createMemo(() => props.view.baseRef());
  const hasCwd = createMemo(() => Boolean(location()?.rawCwd.trim()));
  const gitDisabled = createMemo(() => !hasCwd());
  const changesLine = createMemo<ChangesLine>(() => (hasCwd() ? changes() : { kind: "clean" }));
  const changesRowTooltip = createMemo(() => changesTooltip(changesLine(), baseRef()));
  const siblings = createMemo(() => (props.thread ? props.sameWorktreeThreads : []));
  const subagents = createMemo(() => (props.thread ? props.activity.subagents() : []));
  const harnessSubagents = createMemo(() =>
    props.thread ? props.activity.runningHarnessSubagents() : [],
  );
  const subscriptions = createMemo(() => props.activity.subscriptions());
  const instructionRows = createMemo(() => {
    const thread = props.thread;
    if (!thread || !instructions || instructions.status() !== "ready") return [];
    if (props.remote || (props.host && !props.host.isPrimary) || isRemoteHostKey(thread.id))
      return [];
    const file = instructions.file();
    const applied = instructions.applied(thread.id);
    const layers = instructionsLayerStates(
      file,
      { provider: thread.provider, model: thread.model ?? null },
      applied ?? null,
      primaryHarnessCatalog.getCached(),
    );
    return layers.map((layer) => ({
      ...layer,
      state: applied === undefined ? null : layer.state,
      preview: file ? firstLine(instructionsEntry(file, layer.scope, layer.key)?.text) : undefined,
    }));
  });
  const prRows = createMemo(() =>
    props.thread ? (prWatch()?.watchedPrs(props.thread.id) ?? []) : [],
  );
  const bgItems = createMemo(() => {
    if (!props.thread) return [];
    const items = withoutPrWatchWork(props.activity.bgItems(), prRows());
    return prWatch()?.hostState(hostIdFromKey(props.thread.id))
      ? items
      : items.filter((item) => !isPrWatchWork(item));
  });
  const stopError = createMemo(() => (props.thread ? props.activity.stopError() : null));

  const canReveal = () =>
    isMacDesktop() &&
    !props.remote &&
    (!hostInfo() || hostInfo()!.isPrimary) &&
    !isRemoteHostKey(threadId());
  const contentHostAttr = createMemo(() => {
    const host = hostInfo();
    if (host && !host.isPrimary) return host.hostId;
    const keyHost = hostIdFromKey(threadId());
    if (keyHost) return keyHost;
    return props.remote ? undefined : "";
  });
  const hostNowMs = createOfflineRetryClock(hostInfo);
  const branch = () => location()?.branch ?? null;
  const aheadText = createMemo(
    () => formatAheadBehind({ ahead: location()?.aheadCount }) || undefined,
  );
  const behindCount = createMemo(() => location()?.behindCount ?? 0);
  const updateBlocked = createMemo(
    () => location()?.kind === "main" && !baseRef() && location()?.isDirty === true,
  );
  const branchCopyDetail = createMemo(() => {
    if (copy.isCopied("branch") || behindCount() <= 0) return undefined;
    return updateBlocked()
      ? "Uncommitted changes block auto-update"
      : behindTooltip(behindCount(), baseRef());
  });
  const branchCopyTone = createMemo(() =>
    !copy.isCopied("branch") && behindCount() > 0 && updateBlocked() ? "warn" : undefined,
  );
  const hasSubagents = createMemo(() => subagents().length > 0 || harnessSubagents().length > 0);
  const hasSubscribedTo = createMemo(() => threadId() !== null && subscriptions().peers.length > 0);
  const hasBackground = createMemo(
    () => bgItems().length > 0 || Boolean(stopError()) || prRows().length > 0,
  );
  const onOpenSubagent = createMemo(() => props.onOpenSubagent);
  const selectThread = createMemo(() => props.onSelectThread);

  createEffect(
    on(
      threadId,
      () => {
        copy.reset();
        setRevealError(null);
        glide?.reset();
      },
      { defer: true },
    ),
  );

  const reveal = async (target: string) => {
    setRevealError(null);
    try {
      await openLocalPath(target, true);
    } catch (err) {
      setRevealError(err instanceof Error ? err.message : "Couldn't reveal in Finder.");
    }
  };

  const pathActions = (target: () => string) => (
    <span class={styles.pathActions}>
      <Show when={canReveal()}>
        <Button
          icon
          size="xs"
          variant="ghost"
          class={styles.revealBtn}
          onClick={() => void reveal(target())}
          aria-label="Reveal in Finder"
          data-tooltip="Reveal in Finder"
        >
          <FolderOpen size={13} strokeWidth={1.85} aria-hidden="true" />
        </Button>
      </Show>
      <CopyButton
        text={target()}
        label="Copy path"
        copiedLabel="Copied path"
        iconSize={13}
        reveal="hover"
        feedback={copy}
        copyKey="path"
        class={styles.copyBtn}
      />
    </span>
  );

  return (
    <div
      ref={(el) => {
        attachScrollFade(el);
        glide = attachHoverGlide(el, {
          rows: ACTIVITY_ROW_SELECTOR,
        });
        onCleanup(() => {
          glide = undefined;
        });
      }}
      class={`${props.class} ${styles.root} ${props.docked ? styles.docked : ""}`}
      inert={props.held}
      data-host-id={contentHostAttr()}
    >
      <Show when={location()}>
        {(info) => {
          const rows = createMemo(() => describeLocationRows(info()));
          return (
            <section class={styles.section} aria-label="Location">
              <SectionHeader>Location</SectionHeader>
              <Show when={hostInfo()}>
                {(host) => {
                  const status = createMemo(() => describeHostStatus(host(), hostNowMs()));
                  return (
                    <MetaRow label="Host" icon={<HostGlyph tone={status().tone} size={14} />}>
                      <span
                        class={styles.metaVal}
                        data-host-row=""
                        data-tooltip={host().label}
                        data-tooltip-overflow="true"
                      >
                        {host().label}
                      </span>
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
                        label="Project"
                        icon={
                          <Dynamic
                            component={projectIcon(info())}
                            size={14}
                            strokeWidth={1.85}
                            aria-hidden="true"
                          />
                        }
                        actions={
                          <Show when={rows().project.path}>{(path) => pathActions(path)}</Show>
                        }
                      >
                        <span
                          class={styles.metaVal}
                          data-tooltip={rows().project.tooltip || repo().tooltip}
                          data-tooltip-overflow={rows().project.tooltip ? undefined : "true"}
                        >
                          {repo().label}
                        </span>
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
                            <Dynamic
                              component={projectIcon(info())}
                              size={14}
                              strokeWidth={1.85}
                              aria-hidden="true"
                            />
                          </span>
                          <span class={styles.metaVal}>{repo().label}</span>
                        </span>
                        <ExternalLink
                          size={13}
                          strokeWidth={1.85}
                          class={styles.navArrow}
                          aria-hidden="true"
                        />
                      </a>
                    )}
                  </Show>
                )}
              </Show>

              <Show when={rows().location}>
                {(location) => (
                  <MetaRow
                    label={LOCATION_KIND_LABELS[location().kind]}
                    icon={<LocationKindIcon kind={location().kind} />}
                    actions={
                      <Show when={location().path}>{pathActions(() => location().path)}</Show>
                    }
                  >
                    <span
                      class={styles.metaVal}
                      data-selectable="true"
                      data-tooltip={location().tooltip || undefined}
                      data-tooltip-overflow={
                        location().tooltip === location().label ? "true" : undefined
                      }
                    >
                      {location().label}
                    </span>
                    <Show when={location().tag}>
                      {(text) => (
                        <span class={styles.kindTag} aria-hidden="true">
                          {text()}
                        </span>
                      )}
                    </Show>
                  </MetaRow>
                )}
              </Show>
              <Show when={!props.worktreeBase && (info().rawCwd.trim() || props.creating)}>
                <button
                  type="button"
                  class={styles.navRow}
                  aria-disabled={!info().rawCwd.trim() ? "true" : undefined}
                  onClick={() => {
                    const path = info().rawCwd.trim();
                    if (path) props.onOpenFiles(path);
                  }}
                >
                  <span class={styles.gitLead}>
                    <Folder
                      size={14}
                      strokeWidth={1.85}
                      class={styles.gitIcon}
                      aria-hidden="true"
                    />
                    <span class={styles.gitLabel}>Files</span>
                  </span>
                  <ChevronRight
                    size={13}
                    strokeWidth={1.85}
                    class={styles.navArrow}
                    aria-hidden="true"
                  />
                </button>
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
        <section class={styles.section} aria-label="Git">
          <SectionHeader>Git</SectionHeader>
          <Show
            when={props.worktreeBase}
            fallback={
              <>
                <Show
                  when={branch()}
                  fallback={
                    <Show when={props.pendingBranch}>
                      {(pending) => (
                        <MetaRow
                          label="Branch"
                          icon={<GitBranch size={14} strokeWidth={1.85} aria-hidden="true" />}
                        >
                          <TailVal value={pending()} />
                        </MetaRow>
                      )}
                    </Show>
                  }
                >
                  {(br) => (
                    <MetaRow
                      label="Branch"
                      icon={<GitBranch size={14} strokeWidth={1.85} aria-hidden="true" />}
                      actions={
                        <CopyButton
                          text={br()}
                          label="Copy branch"
                          copiedLabel="Copied branch"
                          iconSize={13}
                          reveal="hover"
                          feedback={copy}
                          copyKey="branch"
                          class={styles.copyBtn}
                          data-tooltip-detail={branchCopyDetail()}
                          data-tooltip-tone={branchCopyTone()}
                        />
                      }
                    >
                      <TailVal value={br()} />
                      <Show when={behindCount() > 0}>
                        <span
                          class={styles.behind}
                          data-tooltip={behindTooltip(behindCount(), baseRef())}
                          data-tooltip-detail={
                            updateBlocked() ? "Uncommitted changes block auto-update" : undefined
                          }
                          data-tooltip-tone={updateBlocked() ? "warn" : undefined}
                        >
                          {formatAheadBehind({ behind: behindCount() })}
                        </span>
                      </Show>
                    </MetaRow>
                  )}
                </Show>
                <ChangesRow
                  line={changesLine()}
                  tooltip={changesRowTooltip()}
                  disabled={gitDisabled()}
                  onClick={() => props.onOpenGit("changes")}
                />
                <GitRow
                  icon={GitCommitHorizontal}
                  label="Commits"
                  tooltip="Commits on this branch"
                  meta={aheadText()}
                  metaText={aheadText()}
                  disabled={gitDisabled()}
                  onClick={() => props.onOpenGit("commits")}
                />
                <ErrorBanner
                  class={styles.notice}
                  message={props.view.error()}
                  action="Retry"
                  onAction={() => props.view.retry()}
                />
              </>
            }
          >
            {(base) => (
              <MetaRow
                label={base().label}
                icon={
                  <Dynamic
                    component={base().label === "Pull request" ? GitPullRequest : GitBranch}
                    size={14}
                    strokeWidth={1.85}
                    aria-hidden="true"
                  />
                }
              >
                <TailVal value={base().value} />
              </MetaRow>
            )}
          </Show>
        </section>
      </Show>

      <Show when={instructionRows().length > 0}>
        <section class={styles.section} aria-label="Instructions">
          <SectionHeader>Instructions</SectionHeader>
          <Keyed each={instructionRows()} by={(layer) => `${layer.scope}:${layer.key}`}>
            {(layer) => (
              <button
                type="button"
                class={styles.navRow}
                data-tooltip={
                  layer().state === "live"
                    ? "Added when this thread last opened"
                    : layer().state === "after-reload"
                      ? "Added the next time this thread reloads"
                      : layer().label
                }
                data-tooltip-detail={layer().preview}
                onClick={() =>
                  instructions?.open({ scope: layer().scope, key: layer().key, edit: true })
                }
              >
                <span class={styles.gitLead}>
                  <ScrollText
                    size={14}
                    strokeWidth={1.85}
                    class={styles.gitIcon}
                    aria-hidden="true"
                  />
                  <span class={styles.gitLabel}>{layer().label}</span>
                </span>
                <span class={styles.gitMeta}>
                  <Show when={layer().state === "after-reload"}>
                    <span class={styles.gitMetaText}>Applies after reload</span>
                  </Show>
                </span>
              </button>
            )}
          </Keyed>
        </section>
      </Show>

      <Show when={hasSubagents()}>
        <section class={styles.section} aria-label="Subagents">
          <SectionHeader>Subagents</SectionHeader>

          <Keyed each={subagents()} by={(n) => n.thread.id}>
            {(n) => {
              const quiet = createMemo(() => subscriptions().quietSubagentIds.has(n().thread.id));
              return (
                <ThreadRow
                  node={n()}
                  quiet={quiet()}
                  hostLabel={props.activity.subagentHostLabel(n().thread.id)}
                />
              );
            }}
          </Keyed>

          <Keyed each={harnessSubagents()} by={(sub) => sub.id}>
            {(sub) => (
              <HarnessSubagentRow
                subagent={sub()}
                catalog={subagentCatalog()}
                parentHarnessByAccountId={subagentParentHarnesses()}
                onOpen={onOpenSubagent()}
              />
            )}
          </Keyed>
        </section>
      </Show>

      <Show when={hasSubscribedTo()}>
        <section class={styles.section} aria-label="Subscribed to">
          <SectionHeader>Subscribed to</SectionHeader>

          <Keyed each={subscriptions().peers} by={(n) => n.thread.id}>
            {(n) => <ThreadRow node={n()} />}
          </Keyed>
        </section>
      </Show>

      <Show when={hasBackground()}>
        <section class={styles.section} aria-label="Background">
          <SectionHeader>Background</SectionHeader>

          <BackgroundRows items={bgItems()} activity={props.activity} threadId={threadId()} />

          <Show when={prRows().length > 0 && props.thread}>
            {(shown) => (
              <Suspense>
                <PrWatchBackgroundRows threadKey={shown().id} rows={prRows()} />
              </Suspense>
            )}
          </Show>
        </section>
      </Show>

      <Show when={siblings().length > 0}>
        <section class={styles.section} aria-label="Same worktree">
          <SectionHeader>Same worktree</SectionHeader>

          <Keyed each={siblings()} by={(n) => n.thread.id}>
            {(n) => <ThreadRow node={n()} />}
          </Keyed>
        </section>
      </Show>

      <Show when={(props.recent?.threads.length ?? 0) > 0}>
        <section class={styles.section} aria-label="Recent">
          <SectionHeader>Recent in {props.recent?.project}</SectionHeader>

          <Keyed each={props.recent?.threads ?? []} by={(n) => n.thread.id}>
            {(n) => <ThreadRow node={n()} onSelect={selectThread()} />}
          </Keyed>
        </section>
      </Show>
    </div>
  );
}

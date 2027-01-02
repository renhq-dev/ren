import { createMemo, Show, Match, Switch, omit, useContext } from "solid-js";
import { type JSX, dynamic } from "@solidjs/web";
import Server from "@lucide/solid/icons/server";
import ServerOff from "@lucide/solid/icons/server-off";
import Folder from "@lucide/solid/icons/folder";
import FolderGit2 from "@lucide/solid/icons/folder-git-2";
import FolderTree from "@lucide/solid/icons/folder-tree";
import Workflow from "@lucide/solid/icons/workflow";
import GitMerge from "@lucide/solid/icons/git-merge";
import GitPullRequest from "@lucide/solid/icons/git-pull-request";
import GitPullRequestClosed from "@lucide/solid/icons/git-pull-request-closed";
import GitPullRequestDraft from "@lucide/solid/icons/git-pull-request-draft";
import { hostIdFromKey, optionalContentHostAttr, type HostId } from "../../lib/daemon/hostRef";
import type { HostStatusPresentation, HostStatusTone } from "../../lib/daemon/hostsAdmin";
import { HostRuntimeContext } from "../../lib/hostRuntime";
import { tooltipFocusRef } from "../../lib/interaction/tooltip";
import { resolveAccountTag } from "../../lib/harnesses/accountRegistry";
import { formatThreadLinkLabel } from "../../lib/daemon/threadLinks";
import { THREAD_LINK_CLASS } from "../../lib/links";
import { i18n, t } from "../../lib/i18n/runtime";
import { splitFileExtension } from "../../lib/git/locationDiff";
import type { LocationKind } from "../../lib/locations/location";
import type { HarnessSubagentStatus } from "../../lib/daemon/daemon";
import { harnessSubagentKind } from "../../lib/threads/activeWork";
import type { PrGlyph } from "../../lib/prWatch/prWatch";
import { BaseButton } from "../ui/BaseButton";
import { IconBadge } from "../ui/IconBadge";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { Pill, type PillTone } from "../ui/Pill";
import { StatusDot } from "../ui/StatusDot";
import { FailedGlyph, WaitingGlyph, GlyphSlot } from "./StateGlyph";
import stateGlyphStyles from "./StateGlyph.module.css";
import hostTagStyles from "./HostTag.module.css";
import hostGlyphStyles from "./HostGlyph.module.css";
import accountTagStyles from "./AccountTag.module.css";
import link from "../ui/InlineLink.module.css";
import threadLinkStyles from "./ThreadLink.module.css";
import diffCountsStyles from "./DiffCounts.module.css";
import fileNameStyles from "./FileName.module.css";
import subagentStatusIconStyles from "./SubagentStatusIcon.module.css";

type HostTagSize = "compact" | "default" | "wide";

interface HostTagProps {
  hostId?: HostId | null | undefined;
  label?: string | null | undefined;
  status?: HostStatusPresentation | undefined;
  tooltip?: string | false | undefined;
  size?: HostTagSize | undefined;
  compact?: boolean;
  muted?: boolean;
  class?: string | undefined;
}

export function RunHostTag(props: { thread: string | null; hostId: HostId | null }) {
  return (
    <Show when={props.hostId !== hostIdFromKey(props.thread)}>
      <HostTag hostId={props.hostId} size="compact" muted tooltip={false} />
    </Show>
  );
}

export function HostTag(props: HostTagProps) {
  const runtime = useContext(HostRuntimeContext);
  const label = createMemo(() => {
    if (props.label !== undefined) return props.label?.trim();
    if (props.hostId !== undefined) return runtime.hostLabel(props.hostId)?.trim();
    return undefined;
  });
  const resolvedStatus = createMemo(() =>
    props.status !== undefined
      ? props.status
      : props.hostId !== undefined
        ? runtime.hostStatus(props.hostId)
        : undefined,
  );
  const rawTarget = createMemo(() =>
    props.hostId !== undefined ? runtime.hostRawTarget(props.hostId) : null,
  );
  const degraded = createMemo(() => {
    const current = resolvedStatus();
    return current?.tone === "online" ? undefined : current;
  });
  const tone = createMemo(() => degraded()?.tone);
  const tooltipDetail = createMemo(() => {
    const parts = [degraded()?.label, rawTarget()].filter(Boolean);
    return parts.length > 0 ? parts.join("\n") : undefined;
  });
  const hasDetails = createMemo(
    () => props.tooltip !== false && Boolean(props.tooltip || tooltipDetail()),
  );
  const size = createMemo<HostTagSize>(() => props.size ?? (props.compact ? "compact" : "default"));

  return (
    <Show when={label()}>
      {(text) => (
        <Pill
          ref={tooltipFocusRef(hasDetails)}
          size="xs"
          tone="muted"
          class={`${hostTagStyles.tag} ${props.class ?? ""}`}
          data-host-tag=""
          data-size={size()}
          data-compact={size() === "compact" ? "" : undefined}
          data-tone={tone()}
          data-muted={props.muted ? "" : undefined}
          data-tooltip={props.tooltip === false ? undefined : props.tooltip || text()}
          data-tooltip-detail={props.tooltip === false ? undefined : tooltipDetail()}
          data-tooltip-overflow={props.tooltip === false || hasDetails() ? undefined : "true"}
        >
          <span class={hostTagStyles.leading} aria-hidden="true">
            <Switch fallback={<Server size={10} strokeWidth={2} aria-hidden="true" />}>
              <Match when={tone() === "connecting"}>
                <StatusDot pulse="live" />
              </Match>
              <Match when={tone() === "retrying"}>
                <WaitingGlyph size={10} tone="warn" />
              </Match>
              <Match when={tone() === "error"}>
                <FailedGlyph size={10} />
              </Match>
              <Match when={tone() === "offline" || tone() === "disabled"}>
                <ServerOff size={10} strokeWidth={2} aria-hidden="true" />
              </Match>
            </Switch>
          </span>
          <MiddleTruncate class={hostTagStyles.text} text={text()} />
        </Pill>
      )}
    </Show>
  );
}

export function HostGlyph(props: { tone: HostStatusTone; size: number }) {
  const tone = createMemo(() => props.tone);
  const isOff = createMemo(() => tone() === "offline" || tone() === "disabled");
  const mark = createMemo(() => tone() === "retrying" || tone() === "error");
  const hasBadge = createMemo(() => mark() || tone() === "connecting");

  return (
    <IconBadge
      badge={
        hasBadge() ? (
          <Switch fallback={<StatusDot pulse="live" />}>
            <Match when={tone() === "retrying"}>
              <WaitingGlyph size={10} tone="warn" />
            </Match>
            <Match when={tone() === "error"}>
              <FailedGlyph size={10} />
            </Match>
          </Switch>
        ) : null
      }
      mark={mark()}
      class={`${hostGlyphStyles.glyph} ${tone() === "offline" ? hostGlyphStyles.offline : tone() === "disabled" ? hostGlyphStyles.disabled : ""}`}
    >
      <Show
        when={isOff()}
        fallback={<Server size={props.size} strokeWidth={1.85} aria-hidden="true" />}
      >
        <ServerOff size={props.size} strokeWidth={1.85} aria-hidden="true" />
      </Show>
    </IconBadge>
  );
}

interface AccountTagProps {
  harnessId?: string | null | undefined;
  label?: string | null | undefined;
  tooltip?: string | false | undefined;
  tone?: PillTone | undefined;
  class?: string | undefined;
}

export function AccountTag(props: AccountTagProps) {
  const resolved = () => {
    if (props.label !== undefined) {
      const trimmed = props.label?.trim();
      return trimmed || null;
    }
    return resolveAccountTag(props.harnessId);
  };

  const hasDetails = createMemo(() => Boolean(props.tooltip));

  return (
    <Show when={resolved()}>
      {(text) => (
        <Pill
          ref={tooltipFocusRef(hasDetails)}
          size="xs"
          tone={props.tone ?? "neutral"}
          class={`${accountTagStyles.tag} ${props.class ?? ""}`}
          data-account-tag=""
          data-tooltip={props.tooltip === false ? undefined : props.tooltip || text()}
          data-tooltip-overflow={hasDetails() || props.tooltip === false ? undefined : "true"}
        >
          <span class={accountTagStyles.text} translate="no">
            <bdi>{text()}</bdi>
          </span>
        </Pill>
      )}
    </Show>
  );
}

interface ThreadLinkProps extends Omit<
  JSX.ButtonHTMLAttributes<HTMLButtonElement>,
  "type" | "children"
> {
  threadId: string;
  hostId?: string | null | undefined;
  label: string;
  truncate?: boolean;
}

export function ThreadLink(props: ThreadLinkProps) {
  const rest = omit(props, "threadId", "hostId", "label", "truncate", "class");
  return (
    <BaseButton
      {...rest}
      class={[
        THREAD_LINK_CLASS,
        link.link,
        props.truncate && threadLinkStyles.truncate,
        props.class,
      ]}
      data-host-id={optionalContentHostAttr(props.hostId)}
      data-thread-key=""
      data-thread-id={props.threadId}
    >
      <span class={threadLinkStyles.label}>
        <bdi>{formatThreadLinkLabel(props.label)}</bdi>
      </span>
    </BaseButton>
  );
}

export interface DiffCountsProps {
  added: number;
  removed: number;
  hideZero?: boolean;
  aligned?: boolean;
  format?: (count: number) => string;
  class?: string | undefined;
}

export function diffRemovalColWidth(
  removals: Iterable<number>,
  format?: (count: number) => string,
): string {
  const fmt = format ?? ((count: number) => i18n().format.number(count));
  let maxChars = 0;
  for (const count of removals) {
    if (count <= 0) continue;
    const len = `−${fmt(count)}`.length;
    if (len > maxChars) maxChars = len;
  }
  return maxChars > 0 ? `${Math.max(3.2, maxChars + 0.25)}ch` : "3.2ch";
}

export function DiffCounts(props: DiffCountsProps) {
  const showAdded = () => !props.hideZero || props.added > 0;
  const showRemoved = () => !props.hideZero || props.removed > 0;
  const format = (count: number) =>
    props.format ? props.format(count) : i18n().format.number(count);
  const srLabel = () => {
    const added = showAdded()
      ? t("ui.diffCounts.additions", { count: props.added, formatted: format(props.added) })
      : null;
    const removed = showRemoved()
      ? t("ui.diffCounts.deletions", { count: props.removed, formatted: format(props.removed) })
      : null;
    if (added && removed) {
      return t("ui.diffCounts.both", { additions: added, deletions: removed });
    }
    return added ?? removed ?? "";
  };

  return (
    <Show when={showAdded() || showRemoved()}>
      <span
        class={`${diffCountsStyles.counts} ${props.class ?? ""}`}
        data-aligned={props.aligned ? "true" : undefined}
      >
        <Show when={showAdded()}>
          <span class={diffCountsStyles.added} aria-hidden="true">
            +{format(props.added)}
          </span>
        </Show>
        <Show when={showRemoved()}>
          <span class={diffCountsStyles.removed} aria-hidden="true">
            −{format(props.removed)}
          </span>
        </Show>
        <span class={diffCountsStyles.srOnly}>{srLabel()}</span>
      </span>
    </Show>
  );
}

export function FileName(props: { name: string; class?: string | undefined }) {
  const name = createMemo(() => props.name.replace(/\r\n|\r|\n/g, " "));
  const parts = createMemo(() => splitFileExtension(name()));
  return (
    <span class={`${fileNameStyles.name} ${props.class ?? ""}`} translate="no">
      <span class={fileNameStyles.full}>{name()}</span>
      <span class={fileNameStyles.stem} aria-hidden="true" data-text={parts().stem} />
      <Show when={parts().extension}>
        {(extension) => (
          <span class={fileNameStyles.extension} aria-hidden="true" data-text={extension()} />
        )}
      </Show>
    </span>
  );
}

const LOCATION_KIND_ICONS = {
  worktree: FolderTree,
  main: FolderGit2,
  directory: Folder,
} as const satisfies Record<LocationKind, unknown>;

interface LocationKindIconProps {
  kind: LocationKind;
  size?: number | undefined;
  class?: string | undefined;
}

export function LocationKindIcon(props: LocationKindIconProps) {
  const size = () => props.size ?? 14;
  const Icon = dynamic(() => LOCATION_KIND_ICONS[props.kind]);
  return (
    <Icon
      size={size()}
      strokeWidth={size() <= 12 || size() >= 17 ? 2 : 1.85}
      class={props.class ?? ""}
      aria-hidden="true"
    />
  );
}

function subagentIconClass(status: HarnessSubagentStatus, settled?: boolean): string {
  switch (status) {
    case "running":
      return settled
        ? (subagentStatusIconStyles.iconCompleted ?? "")
        : (subagentStatusIconStyles.iconBadged ?? "");
    case "failed":
      return subagentStatusIconStyles.iconBadged ?? "";
    case "completed":
      return subagentStatusIconStyles.iconCompleted ?? "";
    case "canceled":
      return "";
  }
}

export function SubagentStatusIcon(props: {
  status: HarnessSubagentStatus;
  settled?: boolean | undefined;
}) {
  const iconClass = () => subagentIconClass(props.status, props.settled);
  return (
    <GlyphSlot kind={harnessSubagentKind(props.status, props.settled)}>
      <span class={`${subagentStatusIconStyles.icon} ${iconClass()}`}>
        <Workflow size={15} strokeWidth={1.85} />
      </span>
    </GlyphSlot>
  );
}

export function TerminalGlyph(props: { badge: boolean; size: number; class?: string | undefined }) {
  const stroke = () => (props.size >= 20 ? 1.75 : props.size <= 12 || props.size === 17 ? 2 : 1.85);
  return (
    <svg
      width={props.size}
      height={props.size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={stroke()}
      stroke-linecap="round"
      stroke-linejoin="round"
      class={`${stateGlyphStyles.terminalGlyph} ${props.class ?? ""}`}
      aria-hidden="true"
      data-terminal-active={props.badge ? "true" : undefined}
    >
      <path
        d="m4 17 6-6-6-6"
        class={props.badge ? stateGlyphStyles.terminalPrompt : undefined}
        stroke={props.badge ? "var(--text-secondary)" : undefined}
      />
      <path
        d="M12 19h8"
        class={props.badge ? stateGlyphStyles.terminalCursor : undefined}
        stroke={props.badge ? "var(--accent)" : undefined}
        stroke-width={props.badge ? Number((stroke() + 0.55).toFixed(2)) : undefined}
      />
    </svg>
  );
}

const ICONS = {
  open: GitPullRequest,
  draft: GitPullRequestDraft,
  merged: GitMerge,
  closed: GitPullRequestClosed,
} satisfies Record<PrGlyph, typeof GitPullRequest>;

export function PrGlyphIcon(props: { glyph: PrGlyph }) {
  const Icon = dynamic(() => ICONS[props.glyph]);
  return <Icon size={14} strokeWidth={1.85} aria-hidden="true" />;
}

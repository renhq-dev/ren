import { createMemo, createSignal, createUniqueId, onCleanup, Show, untrack } from "solid-js";
import { dynamic } from "@solidjs/web";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import GitCompareArrows from "@lucide/solid/icons/git-compare-arrows";
import { useBlockedAction } from "../../lib/daemon/hostConnectivity";
import { asHostId } from "../../lib/daemon/hostRef";
import { t } from "../../lib/i18n/runtime";
import { blockRepeatedEnter, isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import {
  classifyFileLinkKind,
  fileBaseName,
  fileDirName,
  formatHomePath,
  resolvePosixPath,
} from "../../lib/links";
import { isPhoneViewport, PHONE_MEDIA_QUERY, subscribeMediaQuery } from "../../lib/platform/media";
import type { TurnDiff } from "../../lib/timeline/stepsSummary";
import { DiffCounts, diffRemovalColWidth, FileName } from "../shared/EntityTags";
import { fileLinkIcon } from "../shared/fileLinkIcons";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import styles from "./TurnDiffStrip.module.css";

export type ReviewTurn = (
  diff: TurnDiff,
  path: string | null,
  trigger: HTMLElement,
  byKeyboard: boolean,
  context: { hostId: string | null; cwd: string | null },
) => void;

export function TurnDiffStrip(props: {
  diff: TurnDiff;
  held: boolean;
  hostId: string | null | undefined;
  cwd: string | null | undefined;
  connected: boolean;
  onReview: ReviewTurn | undefined;
  holdPosition: ((apply: () => void) => void) | undefined;
  initialOpen?: boolean;
}) {
  const [open, setOpen] = createSignal(untrack(() => Boolean(props.initialOpen)));
  const [mobile, setMobile] = createSignal(isPhoneViewport());
  onCleanup(subscribeMediaQuery(PHONE_MEDIA_QUERY, setMobile));
  const id = createUniqueId();
  const review = createMemo(() => props.onReview);
  const hold = createMemo(() => props.holdPosition);
  const blocked = useBlockedAction(
    () => (props.hostId ? asHostId(props.hostId) : null),
    () => props.connected,
  );
  const label = createMemo(() => t("git.commits.filesChanged", { count: props.diff.files.length }));
  const delCol = createMemo(() =>
    diffRemovalColWidth(props.diff.files.map((file) => file.removed)),
  );
  const toggle = () => {
    const apply = () => setOpen((value) => !value);
    const keep = hold();
    if (keep) keep(apply);
    else apply();
  };
  return (
    <div
      class={styles.strip}
      data-host-id={props.hostId ?? ""}
      data-held={props.held ? "" : undefined}
    >
      <div class={styles.header}>
        <BaseButton
          class={styles.summary}
          data-disclosure=""
          aria-expanded={open() ? "true" : "false"}
          aria-controls={open() ? id : undefined}
          onKeyDown={blockRepeatedEnter}
          onClick={toggle}
        >
          <GitCompareArrows size={14} strokeWidth={1.85} aria-hidden="true" />
          <span class={styles.label} data-tooltip={label()} data-tooltip-overflow="true">
            {label()}
          </span>
          <DiffCounts added={props.diff.added} removed={props.diff.removed} hideZero />
          <DisclosureChevron open={open()} />
        </BaseButton>
        <Show when={review()}>
          {(action) => (
            <Button
              size="sm"
              variant="secondary"
              class={styles.review}
              onClick={(event) =>
                action()(props.diff, null, event.currentTarget, isKeyboardActivation(event), {
                  hostId: props.hostId ?? null,
                  cwd: props.cwd ?? null,
                })
              }
            >
              {t("timeline.diff.review")}
            </Button>
          )}
        </Show>
      </div>
      <Disclosure id={id} open={open()}>
        <div class={styles.files} style={{ "--diff-del-col": delCol() }}>
          <Keyed each={props.diff.files} by={(file) => file.path}>
            {(file) => {
              const path = createMemo(() => file().path);
              const kind = createMemo(() => classifyFileLinkKind(path()));
              const Icon = dynamic(() => fileLinkIcon(kind()));
              const displayPath = createMemo(() => formatHomePath(path()));
              const directory = createMemo(() =>
                displayPath().includes("/") ? fileDirName(displayPath()) : "",
              );
              const openDiff = createMemo(() => review());
              const preview = createMemo(() => {
                if (openDiff() || blocked()) return undefined;
                if (file().absolutePath) return file().absolutePath ?? undefined;
                if (path().startsWith("/")) return path();
                return props.cwd ? resolvePosixPath(props.cwd, path()) : undefined;
              });
              const rowBlocked = createMemo(() => (openDiff() ? undefined : blocked()));
              const truncatedOnly = createMemo(
                () => file().added === 0 && file().removed === 0 && Boolean(file().truncated),
              );
              return (
                <BaseButton
                  class={styles.file}
                  data-file-kind={kind()}
                  data-file-path={preview()}
                  disabled={Boolean(rowBlocked()) || (!openDiff() && !preview())}
                  data-tooltip={
                    rowBlocked() ?? (openDiff() || preview() ? displayPath() : undefined)
                  }
                  data-tooltip-overflow={rowBlocked() ? undefined : "true"}
                  aria-description={rowBlocked()}
                  onClick={(event) =>
                    openDiff()?.(
                      props.diff,
                      path(),
                      event.currentTarget,
                      isKeyboardActivation(event),
                      {
                        hostId: props.hostId ?? null,
                        cwd: props.cwd ?? null,
                      },
                    )
                  }
                >
                  <Icon
                    size={14}
                    strokeWidth={2}
                    class={styles.fileIcon ?? ""}
                    aria-hidden="true"
                  />
                  <FileName class={styles.name} name={fileBaseName(path())} />
                  <Show when={directory()}>
                    {(dir) => (
                      <MiddleTruncate class={styles.directory} text={dir()} tooltip={false} />
                    )}
                  </Show>
                  <span class={styles.trailing}>
                    <Show
                      when={!truncatedOnly()}
                      fallback={
                        <span class={styles.tag}>{t("timeline.turnDiff.truncatedTag")}</span>
                      }
                    >
                      <DiffCounts added={file().added} removed={file().removed} hideZero aligned />
                    </Show>
                    <Show when={openDiff() && mobile()}>
                      <ChevronRight
                        size={14}
                        strokeWidth={1.85}
                        class={styles.chevron ?? ""}
                        aria-hidden="true"
                      />
                    </Show>
                  </span>
                </BaseButton>
              );
            }}
          </Keyed>
        </div>
      </Disclosure>
    </div>
  );
}

import { createMemo, createSignal, For, onCleanup, onSettled, Show } from "solid-js";
import FolderTree from "@lucide/solid/icons/folder-tree";
import TriangleExclamationPoint from "@lucide/solid/icons/triangle-exclamation-point";
import {
  pendingArchiveConfirm,
  type PendingArchiveConfirm,
} from "../../lib/threads/archiveConfirm";
import type {
  ArchiveConfirmRequest,
  ArchiveWarningLine,
  DirectoryLeftBehind,
} from "../../lib/threads/archiveWarnings";
import { errorText } from "../../lib/errorText";
import { t } from "../../lib/i18n/runtime";
import { createDelayedPending } from "../../lib/pending";
import { createAnimationFrames } from "../../lib/platform/clock";
import { haptic } from "../../lib/platform/platform";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { DiffCounts } from "../shared/EntityTags";
import { Button } from "../ui/Button";
import { Callout } from "../ui/Callout";
import { Dialog } from "../ui/Dialog";
import { DialogFooter } from "../ui/DialogFooter";
import { DialogHeader } from "../ui/DialogHeader";
import { ErrorBanner } from "../ui/Notice";
import styles from "./ArchiveWarningDialog.module.css";

const COPY_KEYS = {
  archive: {
    title: "thread.archiveWarning.archiveWorktree.title",
    closeLabel: "thread.archiveWarning.archiveWorktree.closeLabel",
    fallbackError: "thread.archiveWarning.archiveWorktree.fallbackError",
    cancel: "thread.archiveWarning.archiveWorktree.cancel",
    confirm: "thread.archiveWarning.archiveWorktree.confirm",
    warningsLabel: "thread.archiveWarning.archiveWorktree.warningsLabel",
  },
  archiveThread: {
    title: "thread.archiveWarning.archiveThread.title",
    closeLabel: "thread.archiveWarning.archiveThread.closeLabel",
    fallbackError: "thread.archiveWarning.archiveThread.fallbackError",
    cancel: "thread.archiveWarning.archiveThread.cancel",
    confirm: "thread.archiveWarning.archiveThread.confirm",
    warningsLabel: "thread.archiveWarning.archiveThread.warningsLabel",
  },
  remove: {
    title: "thread.archiveWarning.removeProject.title",
    closeLabel: "thread.archiveWarning.removeProject.closeLabel",
    fallbackError: "thread.archiveWarning.removeProject.fallbackError",
    cancel: "thread.archiveWarning.removeProject.cancel",
    confirm: "thread.archiveWarning.removeProject.confirm",
    warningsLabel: "thread.archiveWarning.removeProject.warningsLabel",
  },
} as const;

const requestGroups = (request: ArchiveConfirmRequest) =>
  "groups" in request ? request.groups : [];
const requestLeftBehind = (request: ArchiveConfirmRequest) =>
  "leftBehind" in request ? request.leftBehind : null;
const requestReturnFocus = (request: ArchiveConfirmRequest) =>
  "returnFocus" in request ? request.returnFocus : undefined;

interface LeftBehindNotice {
  entry: PendingArchiveConfirm;
  leftBehind: DirectoryLeftBehind;
}

function WarningLine(props: { line: ArchiveWarningLine }) {
  const additions = createMemo(() => props.line.additions);
  const deletions = createMemo(() => props.line.deletions);
  const hasDiff = createMemo(() => (additions() ?? 0) > 0 || (deletions() ?? 0) > 0);
  return (
    <li class={styles.line}>
      <span class={styles.lineIcon} aria-hidden="true">
        <TriangleExclamationPoint size={13} strokeWidth={1.85} />
      </span>
      <span class={styles.lineText}>
        {props.line.text}
        <Show when={props.line.source}>
          {(source) => <span class={styles.source}>{source()}</span>}
        </Show>
      </span>
      <Show when={hasDiff()}>
        <DiffCounts added={additions() ?? 0} removed={deletions() ?? 0} class={styles.diffStat} />
      </Show>
    </li>
  );
}

function focusWithinDialog(el: HTMLElement | undefined): () => void {
  const raf = requestAnimationFrame(() => {
    const dialog = el?.closest<HTMLElement>("[role=dialog]");
    if (el && !dialog?.contains(document.activeElement)) el.focus({ preventScroll: true });
  });
  return () => cancelAnimationFrame(raf);
}

function ArchiveWarningPanel(props: {
  entry: PendingArchiveConfirm;
  running: boolean;
  notice: DirectoryLeftBehind | null;
  onRunning: (entry: PendingArchiveConfirm, running: boolean) => void;
  onLeftBehind: (notice: LeftBehindNotice) => void;
  onClose: () => void;
  focusRef: (el: HTMLButtonElement) => void;
}) {
  const copy = createMemo(() => {
    const keys = COPY_KEYS[props.entry.request.action];
    return {
      title: t(keys.title),
      closeLabel: t(keys.closeLabel),
      fallbackError: t(keys.fallbackError),
      cancel: t(keys.cancel),
      confirm: t(keys.confirm),
      warningsLabel: t(keys.warningsLabel),
    };
  });
  const subject = createMemo(() => props.entry.request.name.trim());
  const groups = createMemo(() => requestGroups(props.entry.request));
  const notice = createMemo(() => props.notice);
  const bodyLabel = createMemo(() =>
    notice() ? t("thread.archiveWarning.noticeLabel") : copy().warningsLabel,
  );
  const slow = createDelayedPending(() => props.running);
  const [error, setError] = createSignal<string | null>(null);
  const frames = createAnimationFrames();
  let cancelEl: HTMLButtonElement | undefined;
  let closeEl: HTMLButtonElement | undefined;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  onSettled(() => focusWithinDialog(cancelEl ?? closeEl));

  const proceed = async () => {
    const entry = props.entry;
    const request = entry.request;
    if (props.running || !("proceed" in request)) return;
    haptic("confirm");
    props.onRunning(entry, true);
    setError(null);
    try {
      const result = await request.proceed();
      props.onRunning(entry, false);
      if (result.status === "kept") entry.settle(false);
      else if (result.leftBehind && !disposed) {
        props.onLeftBehind({ entry, leftBehind: result.leftBehind });
        frames.replace(() => closeEl?.focus({ preventScroll: true }));
      } else entry.settle(true);
    } catch (err) {
      props.onRunning(entry, false);
      if (!disposed) setError(errorText(err, { fallback: copy().fallbackError }));
    }
  };

  return (
    <>
      <DialogHeader
        title={copy().title}
        subtitle={subject() || undefined}
        closeLabel={copy().closeLabel}
        closeDisabled={props.running}
        onClose={props.onClose}
      />
      <div class={styles.bodyFrame}>
        <div
          ref={scrollFadeRef()}
          class={styles.body}
          tabindex={0}
          role="region"
          aria-label={bodyLabel()}
        >
          <Show
            when={notice()}
            fallback={
              <ul class={styles.groups} aria-label={t("thread.archiveWarning.warningsListLabel")}>
                <For keyed={false} each={groups()}>
                  {(group) => (
                    <li class={styles.group}>
                      <Show when={group().title}>
                        {(title) => (
                          <span class={styles.groupTitle}>
                            <span class={styles.groupIcon} aria-hidden="true">
                              <FolderTree size={13} strokeWidth={1.85} />
                            </span>
                            <span
                              class={styles.groupName}
                              data-tooltip={title()}
                              data-tooltip-overflow="true"
                            >
                              {title()}
                            </span>
                          </span>
                        )}
                      </Show>
                      <Callout variant="filled" tone="danger" class={styles.linesCallout}>
                        <ul class={styles.lines}>
                          <For keyed={false} each={group().lines}>
                            {(line) => <WarningLine line={line()} />}
                          </For>
                        </ul>
                      </Callout>
                    </li>
                  )}
                </For>
              </ul>
            }
          >
            {(left) => (
              <Callout
                variant="filled"
                tone="warn"
                role="status"
                class={styles.notice}
                icon={<TriangleExclamationPoint size={13} strokeWidth={1.85} aria-hidden="true" />}
              >
                <div class={styles.noticeText}>
                  <span>{t("thread.archiveWarning.leftBehind")}</span>
                  <span class={styles.noticePath} data-selectable="true" translate="no">
                    {left().path}
                  </span>
                  <span class={styles.noticeReason}>{left().reason}</span>
                </div>
              </Callout>
            )}
          </Show>
          <ErrorBanner class={styles.error} message={error()} onDismiss={() => setError(null)} />
        </div>
      </div>
      <DialogFooter>
        <Show
          when={notice()}
          fallback={
            <>
              <Button
                ref={(el) => {
                  cancelEl = el;
                  props.focusRef(el);
                }}
                variant="ghost"
                size="sm"
                disabled={props.running}
                onClick={props.onClose}
              >
                {copy().cancel}
              </Button>
              <Button
                variant="primary"
                tone="danger"
                size="sm"
                disabled={props.running}
                pending={slow()}
                aria-busy={props.running ? "true" : undefined}
                onClick={() => void proceed()}
              >
                {copy().confirm}
              </Button>
            </>
          }
        >
          <Button
            ref={(el) => {
              closeEl = el;
              props.focusRef(el);
            }}
            variant="primary"
            size="sm"
            onClick={props.onClose}
          >
            {t("common.actions.close")}
          </Button>
        </Show>
      </DialogFooter>
    </>
  );
}

export function ArchiveWarningDialogHost(props: { sheet: boolean }) {
  const [runningFor, setRunningFor] = createSignal<PendingArchiveConfirm | null>(null);
  const [noticeFor, setNoticeFor] = createSignal<LeftBehindNotice | null>(null);
  const current = createMemo(() => pendingArchiveConfirm());
  const running = createMemo(() => {
    const entry = runningFor();
    return entry !== null && entry === current();
  });
  const notice = createMemo(() => {
    const entry = current();
    if (!entry) return null;
    const shown = noticeFor();
    return shown?.entry === entry ? shown.leftBehind : requestLeftBehind(entry.request);
  });
  const returnFocus = createMemo<(() => HTMLElement | null | undefined) | undefined>((last) => {
    const entry = current();
    return entry ? requestReturnFocus(entry.request) : last;
  });
  let focusEl: HTMLButtonElement | undefined;

  const close = () => {
    const entry = current();
    if (!entry || running()) return;
    const archived = notice() !== null;
    setNoticeFor((shown) => (shown?.entry === entry ? null : shown));
    entry.settle(archived);
  };

  return (
    <Dialog
      when={current()}
      sheet={props.sheet}
      class={styles.panel}
      aria-label={t(COPY_KEYS[current()?.request.action ?? "archive"].title)}
      initialFocus={() => focusEl}
      returnFocus={() => returnFocus()?.()}
      canDismiss={() => !running()}
      onClose={close}
    >
      {(entry) => (
        <Show when={entry()} keyed>
          {(shown) => (
            <ArchiveWarningPanel
              entry={shown}
              running={running()}
              notice={notice()}
              onRunning={(owner, next) =>
                setRunningFor((active) => (next ? owner : active === owner ? null : active))
              }
              onLeftBehind={setNoticeFor}
              onClose={close}
              focusRef={(el) => {
                focusEl = el;
              }}
            />
          )}
        </Show>
      )}
    </Dialog>
  );
}

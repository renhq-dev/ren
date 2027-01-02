import { createMemo, createSignal, createUniqueId, Show } from "solid-js";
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
import type { TurnDiff } from "../../lib/timeline/stepsSummary";
import { DiffCounts, diffRemovalColWidth } from "../shared/EntityTags";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import styles from "./TurnDiffStrip.module.css";

export type ReviewTurn = (path: string | null, trigger: HTMLElement, byKeyboard: boolean) => void;

export function TurnDiffStrip(props: {
  diff: TurnDiff;
  held: boolean;
  hostId: string | null | undefined;
  cwd: string | null | undefined;
  connected: boolean;
  onReview: ReviewTurn | undefined;
  holdPosition: ((apply: () => void) => void) | undefined;
}) {
  const [open, setOpen] = createSignal(false);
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
              disabled={Boolean(blocked())}
              data-tooltip={blocked()}
              aria-description={blocked()}
              onClick={(event) => action()(null, event.currentTarget, isKeyboardActivation(event))}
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
              const displayPath = createMemo(() => formatHomePath(path()));
              const directory = createMemo(() =>
                displayPath().includes("/") ? fileDirName(displayPath()) : "",
              );
              const git = createMemo(() => (path().startsWith("/") ? undefined : review()));
              const preview = createMemo(() => {
                if (git() || blocked()) return undefined;
                if (path().startsWith("/")) return path();
                return props.cwd ? resolvePosixPath(props.cwd, path()) : undefined;
              });
              return (
                <BaseButton
                  class={styles.file}
                  data-file-kind={classifyFileLinkKind(path())}
                  data-file-path={preview()}
                  translate="no"
                  disabled={Boolean(blocked()) || (!git() && !preview())}
                  data-tooltip={blocked() ?? (git() || preview() ? displayPath() : undefined)}
                  data-tooltip-overflow={blocked() ? undefined : "true"}
                  aria-description={blocked()}
                  onClick={(event) =>
                    git()?.(path(), event.currentTarget, isKeyboardActivation(event))
                  }
                >
                  <MiddleTruncate class={styles.name} text={fileBaseName(path())} tooltip={false} />
                  <Show when={directory()}>
                    {(dir) => (
                      <MiddleTruncate class={styles.directory} text={dir()} tooltip={false} />
                    )}
                  </Show>
                  <DiffCounts
                    class={styles.counts}
                    added={file().added}
                    removed={file().removed}
                    hideZero
                    aligned
                  />
                </BaseButton>
              );
            }}
          </Keyed>
        </div>
      </Disclosure>
    </div>
  );
}

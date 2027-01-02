import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, Show, useContext } from "solid-js";
import Split from "@lucide/solid/icons/split";
import { createComposerCanvas, type ComposerCanvasOptions } from "../../lib/composer/composerStage";
import { asHostId, effectiveMultiHost, type HostId } from "../../lib/daemon/hostRef";
import { HostRuntimeContext } from "../../lib/hostRuntime";
import { t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { SCROLL_FADE_LG, scrollFadeRef } from "../../lib/motion/scrollFade";
import { ACTION_PENDING_DELAY_MS, createDelayedPending } from "../../lib/pending";
import type { ForkDraftContext } from "../../lib/threads/newThreadStore";
import { HostTag } from "../shared/EntityTags";
import { Button } from "../ui/Button";
import { ReadingDialog, ReadingHeader } from "../ui/ReadingDialog";
import styles from "./NewThreadCanvas.module.css";

interface NewThreadCanvasProps extends ComposerCanvasOptions {
  held?: boolean;
  selector: JSX.Element;
  forkSourceTitle?: string | null;
  forkContext?: ForkDraftContext | null;
  onRemoveFork?: (() => void) | undefined;
  onRetryFork?: (() => void) | undefined;
  hostId?: string | null;
  isMobile?: boolean;
  harnessSetup?: JSX.Element;
  hostSetup?: JSX.Element;
  hostSwitchable?: boolean;
}

function formatForkScope(fork: Pick<ForkDraftContext, "turnNumber" | "totalTurns">): string {
  if (fork.turnNumber !== null) {
    if (fork.totalTurns !== null && fork.totalTurns > fork.turnNumber) {
      return t("composer.fork.upToTurnOfTotal", {
        turn: fork.turnNumber,
        total: fork.totalTurns,
      });
    }
    return t("composer.fork.upToTurn", { turn: fork.turnNumber });
  }
  return t("composer.fork.fullHistory");
}

export function NewThreadCanvas(props: NewThreadCanvasProps) {
  const runtime = useContext(HostRuntimeContext);
  const { syncLift, centered, bottomInset, canvasRef, innerRef, slotRef, belowRef } =
    createComposerCanvas(props, styles.ghost ?? "");
  let previewBtnEl: HTMLButtonElement | undefined;
  let previewOpenerEl: HTMLElement | null = null;
  const [previewOpen, setPreviewOpen] = createSignal(false);
  const [previewByKeyboard, setPreviewByKeyboard] = createSignal(false);
  const forkSourceTitle = createMemo(
    () => props.forkContext?.sourceTitle ?? props.forkSourceTitle ?? null,
  );
  const draftHostId = createMemo<HostId | null>(() =>
    props.hostId ? asHostId(props.hostId) : null,
  );
  const forkSourceHostId = createMemo<HostId | null>(() => props.forkContext?.sourceHostId ?? null);
  const showForkHost = createMemo(() => {
    const fork = props.forkContext;
    if (!fork) return false;
    return (
      effectiveMultiHost(forkSourceHostId(), runtime.multiHostActive(), draftHostId()) &&
      (forkSourceHostId() !== null || fork.portable)
    );
  });
  const previewFork = createMemo(() => {
    if (!previewOpen()) return null;
    const fork = props.forkContext;
    return fork && fork.text !== null ? fork : null;
  });
  const onRemoveFork = createMemo(() => props.onRemoveFork);
  const onRetryFork = createMemo(() => props.onRetryFork);
  const refreshingSlow = createDelayedPending(
    () => Boolean(props.forkContext?.refreshing),
    ACTION_PENDING_DELAY_MS,
  );

  const openPreview = (opener: HTMLElement, byKeyboard: boolean) => {
    previewOpenerEl = opener;
    setPreviewByKeyboard(byKeyboard);
    setPreviewOpen(true);
  };

  const closePreview = () => setPreviewOpen(false);

  return (
    <div
      ref={[canvasRef, scrollFadeRef({ size: SCROLL_FADE_LG })]}
      class={styles.canvas}
      onScroll={syncLift}
      inert={props.held}
      data-centered={centered() ? "true" : undefined}
      style={{ "--canvas-bottom-inset": `${bottomInset()}px` }}
    >
      <div
        ref={innerRef}
        class={`${styles.inner} ${props.noHarnesses ? styles.wide : ""}`}
        data-centered={centered() ? "true" : undefined}
      >
        <Show
          when={!props.noHarnesses}
          fallback={
            <>
              {props.harnessSetup}
              <Show when={props.hostSwitchable}>
                <div class={styles.pills}>{props.selector}</div>
              </Show>
            </>
          }
        >
          <div class={styles.hero}>
            <div class={styles.headingGroup}>
              <h1
                class={styles.heading}
                data-tooltip={(() => {
                  const title = forkSourceTitle();
                  return title ? t("composer.newThread.forkOf", { title }) : undefined;
                })()}
                data-tooltip-overflow="true"
              >
                <Show when={forkSourceTitle()} fallback={t("composer.newThread.prompt")}>
                  {(title) => (
                    <span class={styles.fork}>
                      <span class={styles.forkLead}>{t("composer.newThread.forkLead")}</span>
                      <span class={styles.forkSource}>
                        <bdi>{title()}</bdi>
                      </span>
                    </span>
                  )}
                </Show>
              </h1>
              <Show when={props.forkContext}>
                {(fork) => {
                  const hasError = () => Boolean(fork().error && fork().text === null);
                  const canRetry = () => hasError() && Boolean(onRetryFork());
                  const previewUnavailable = () =>
                    !canRetry() && (fork().refreshing || fork().text === null);
                  const reserveRefresh = () =>
                    Boolean(props.hostSwitchable) || fork().refreshing || hasError();
                  return (
                    <div class={styles.forkMeta} data-fork-meta="">
                      <Show when={showForkHost()}>
                        <HostTag hostId={forkSourceHostId()} size="compact" />
                      </Show>
                      <span
                        class={`${styles.forkScope} ${hasError() ? styles.forkScopeError : ""}`}
                        data-fork-scope=""
                      >
                        {formatForkScope(fork())}
                      </span>
                      <div class={styles.forkActions}>
                        <Button
                          ref={(el) => (previewBtnEl = el)}
                          variant="ghost"
                          size="sm"
                          class={styles.forkAction}
                          pending={refreshingSlow()}
                          disabled={previewUnavailable()}
                          data-tooltip={
                            fork().refreshing ? t("composer.fork.updatingContext") : undefined
                          }
                          aria-haspopup={canRetry() ? undefined : "dialog"}
                          onClick={(e) => {
                            if (canRetry()) {
                              onRetryFork()?.();
                              return;
                            }
                            openPreview(e.currentTarget, isKeyboardActivation(e));
                          }}
                        >
                          <span class={styles.forkActionSlot}>
                            <span>
                              {canRetry() ? t("composer.fork.retry") : t("composer.fork.preview")}
                            </span>
                            <Show when={reserveRefresh()}>
                              <span class={styles.forkActionMeasure} aria-hidden="true">
                                {t("composer.fork.preview")}
                              </span>
                              <span class={styles.forkActionMeasure} aria-hidden="true">
                                {t("composer.fork.retry")}
                              </span>
                            </Show>
                          </span>
                        </Button>
                        <Show when={onRemoveFork()}>
                          {(remove) => (
                            <Button
                              variant="ghost"
                              size="sm"
                              class={styles.forkAction}
                              onClick={() => {
                                setPreviewOpen(false);
                                remove()();
                              }}
                            >
                              {t("composer.fork.remove")}
                            </Button>
                          )}
                        </Show>
                      </div>
                    </div>
                  );
                }}
              </Show>
            </div>
            <div class={styles.pills}>{props.selector}</div>
          </div>
        </Show>
      </div>
      <Show when={centered()}>
        <div ref={slotRef} class={styles.slot} data-composer-slot="" aria-hidden="true" />
      </Show>
      <div ref={[belowRef, scrollFadeRef()]} class={styles.below}>
        {props.hostSetup}
      </div>
      <ReadingDialog
        kind="transcript"
        when={previewFork()}
        sheet={Boolean(props.isMobile)}
        byKeyboard={previewByKeyboard()}
        aria-label={t("composer.fork.previewDialogLabel")}
        data-host-id={props.hostId ?? ""}
        data-fork-preview-dialog=""
        returnFocus={() => previewOpenerEl ?? previewBtnEl ?? null}
        onClose={closePreview}
      >
        {(fork) => (
          <>
            <ReadingHeader
              title={t("composer.newThread.forkOf", { title: fork().sourceTitle })}
              meta={
                <Show when={showForkHost()}>
                  <HostTag hostId={forkSourceHostId()} />
                </Show>
              }
              leading={
                <Split
                  size={14}
                  strokeWidth={1.85}
                  class={styles.previewIcon ?? ""}
                  aria-hidden="true"
                />
              }
              subtitle={formatForkScope(fork())}
              closeLabel={t("composer.fork.closePreview")}
              onClose={closePreview}
            />
            <div class={styles.previewFrame}>
              <div
                ref={scrollFadeRef()}
                class={styles.previewBody}
                tabindex={0}
                role="region"
                aria-label={t("composer.fork.previewRegionLabel")}
              >
                <div class={styles.previewWell}>
                  <pre class={styles.previewText} data-selectable="true">
                    {fork().text ?? ""}
                  </pre>
                </div>
              </div>
            </div>
          </>
        )}
      </ReadingDialog>
    </div>
  );
}

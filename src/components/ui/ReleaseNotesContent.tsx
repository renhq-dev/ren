import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, Match, Show, Switch } from "solid-js";
import { i18n, t } from "../../lib/i18n/runtime";
import { startupText } from "../../lib/i18n/startup";
import type { WhatsNewViewState } from "../../lib/i18n/whats-new/loader";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { Button } from "./Button";
import { Markdown } from "./Markdown";
import styles from "./ReleaseNotesContent.module.css";
import { InlineLoading, LoadingPane, MessagePane, PaneAction } from "./States";

export interface ReleaseNotesContentProps {
  state: WhatsNewViewState;
  onRetry?: () => void;
  inline?: boolean;
  children?: JSX.Element;
}

export function ReleaseNotesContent(props: ReleaseNotesContentProps) {
  const inline = createMemo(() => Boolean(props.inline));
  const onRetry = createMemo(() => props.onRetry);
  const readyNotes = createMemo(() => (props.state.kind === "ready" ? props.state.notes : null));
  const loadingLabel = createMemo(() =>
    i18n().hasKey("whatsNew.loading")
      ? t("whatsNew.loading")
      : startupText(i18n().locale, "startup.splash.ariaLabel"),
  );
  const errorTitle = createMemo(() =>
    i18n().hasKey("whatsNew.loadFailed")
      ? t("whatsNew.loadFailed")
      : startupText(i18n().locale, "startup.somethingWentWrong"),
  );
  const retryLabel = createMemo(() => startupText(i18n().locale, "startup.retry"));

  let bodyEl: HTMLDivElement | undefined;
  let retryBtnEl: HTMLButtonElement | undefined;
  let restoreFocusAfterRetry = false;

  const handleRetry = () => {
    restoreFocusAfterRetry = Boolean(
      retryBtnEl &&
      (document.activeElement === retryBtnEl || retryBtnEl.contains(document.activeElement)),
    );
    onRetry()?.();
  };

  createEffect(
    () => props.state.kind,
    (kind) => {
      if (!restoreFocusAfterRetry) return;
      if (kind === "ready") {
        restoreFocusAfterRetry = false;
        bodyEl?.focus({ preventScroll: true });
      } else if (kind === "error") {
        restoreFocusAfterRetry = false;
        retryBtnEl?.focus({ preventScroll: true });
      }
    },
  );

  return (
    <div class={`${styles.root} ${inline() ? styles.inline : styles.bodyFrame}`}>
      <Switch>
        <Match when={props.state.kind === "loading"}>
          <Show when={inline()} fallback={<LoadingPane label={loadingLabel()} />}>
            <InlineLoading label={loadingLabel()} class={styles.inlineLoading} />
          </Show>
        </Match>
        <Match when={props.state.kind === "error"}>
          <Show
            when={inline()}
            fallback={
              <MessagePane error title={errorTitle()}>
                <Show when={onRetry()}>
                  <PaneAction
                    ref={(el) => {
                      retryBtnEl = el;
                    }}
                    onClick={handleRetry}
                  >
                    {retryLabel()}
                  </PaneAction>
                </Show>
              </MessagePane>
            }
          >
            <div class={styles.inlineError} role="alert">
              <p class={styles.inlineErrorText}>{errorTitle()}</p>
              <Show when={onRetry()}>
                <Button
                  ref={(el) => {
                    retryBtnEl = el;
                  }}
                  variant="secondary"
                  size="sm"
                  onClick={handleRetry}
                >
                  {retryLabel()}
                </Button>
              </Show>
            </div>
          </Show>
        </Match>
        <Match when={readyNotes()}>
          {(notes) => (
            <Show
              when={inline()}
              fallback={
                <div
                  ref={[
                    (el) => {
                      bodyEl = el;
                    },
                    scrollFadeRef(),
                  ]}
                  class={styles.body}
                  tabindex={0}
                  role="region"
                  aria-label={t("ui.releaseNotes.regionLabel")}
                  data-selectable="true"
                >
                  {props.children}
                  <div class={styles.notes}>
                    <Markdown text={notes().markdown} compact />
                  </div>
                </div>
              }
            >
              <div
                ref={(el) => {
                  bodyEl = el;
                }}
                class={styles.inlineBody}
                tabindex={-1}
                role="region"
                aria-label={t("ui.releaseNotes.regionLabel")}
                data-selectable="true"
              >
                {props.children}
                <div class={styles.notes}>
                  <Markdown text={notes().markdown} compact />
                </div>
              </div>
            </Show>
          )}
        </Match>
      </Switch>
    </div>
  );
}

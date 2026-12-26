import { createEffect, createMemo, Match, Show, Switch, type JSX } from "solid-js";
import { i18n, t } from "../../lib/i18n/runtime";
import { startupText } from "../../lib/i18n/startup";
import type { WhatsNewViewState } from "../../lib/i18n/whats-new/loader";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { Markdown } from "./Markdown";
import styles from "./ReleaseNotesContent.module.css";
import { LoadingPane, MessagePane, PaneAction } from "./States";

export interface ReleaseNotesContentProps {
  state: WhatsNewViewState;
  onRetry?: () => void;
  children?: JSX.Element;
}

export function ReleaseNotesContent(props: ReleaseNotesContentProps) {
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

  createEffect(() => {
    const kind = props.state.kind;
    if (!restoreFocusAfterRetry) return;
    if (kind === "ready") {
      restoreFocusAfterRetry = false;
      bodyEl?.focus({ preventScroll: true });
    } else if (kind === "error") {
      restoreFocusAfterRetry = false;
      retryBtnEl?.focus({ preventScroll: true });
    }
  });

  return (
    <div class={styles.bodyFrame}>
      <Switch>
        <Match when={props.state.kind === "loading"}>
          <LoadingPane label={loadingLabel()} />
        </Match>
        <Match when={props.state.kind === "error"}>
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
        </Match>
        <Match when={readyNotes()}>
          {(notes) => (
            <div
              ref={(el) => {
                bodyEl = el;
                attachScrollFade(el);
              }}
              class={styles.body}
              tabIndex={0}
              role="region"
              aria-label={t("ui.releaseNotes.regionLabel")}
              data-selectable="true"
            >
              {props.children}
              <div class={styles.notes}>
                <Markdown text={notes().markdown} compact />
              </div>
            </div>
          )}
        </Match>
      </Switch>
    </div>
  );
}

import { createEffect, createMemo, For, Match, Show, Switch, type JSX } from "solid-js";
import { i18n, t } from "../../lib/i18n/runtime";
import { startupText } from "../../lib/i18n/startup";
import type { WhatsNewViewState } from "../../lib/i18n/whats-new/loader";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import {
  needsTitleSeparatorSpace,
  type ChangelogInlineNode,
  type ReleaseNoteEntry,
} from "../../lib/platform/changelog";
import inlineLink from "./InlineLink.module.css";
import styles from "./ReleaseNotesContent.module.css";
import { LoadingPane, MessagePane, PaneAction } from "./States";

export interface ReleaseNotesContentProps {
  state: WhatsNewViewState;
  onRetry?: () => void;
  children?: JSX.Element;
}

function InlineNodes(props: { nodes: readonly ChangelogInlineNode[] }) {
  return (
    <For each={props.nodes}>
      {(node) => (
        <Switch>
          <Match when={node.kind === "text" ? node : null}>{(text) => text().text}</Match>
          <Match when={node.kind === "code" ? node : null}>
            {(code) => (
              <code class={styles.code} translate="no">
                {code().text}
              </code>
            )}
          </Match>
          <Match when={node.kind === "strong" ? node : null}>
            {(strong) => (
              <strong class={styles.strong}>
                <InlineNodes nodes={strong().children} />
              </strong>
            )}
          </Match>
          <Match when={node.kind === "link" ? node : null}>
            {(link) => (
              <a
                class={inlineLink.link}
                href={link().href}
                target="_blank"
                rel="noopener noreferrer"
              >
                <InlineNodes nodes={link().children} />
              </a>
            )}
          </Match>
        </Switch>
      )}
    </For>
  );
}

function EntryParagraph(props: {
  title: readonly ChangelogInlineNode[] | null;
  nodes: readonly ChangelogInlineNode[] | undefined;
}) {
  const needsSpace = createMemo(() =>
    props.title ? needsTitleSeparatorSpace(props.title, props.nodes) : false,
  );
  return (
    <>
      <Show when={props.title}>
        {(title) => (
          <strong class={styles.strong}>
            <InlineNodes nodes={title()} />
          </strong>
        )}
      </Show>
      <Show when={needsSpace()}> </Show>
      <Show when={props.nodes}>{(nodes) => <InlineNodes nodes={nodes()} />}</Show>
    </>
  );
}

function ReleaseEntry(props: { entry: ReleaseNoteEntry }) {
  const paragraphs = createMemo(() => props.entry.paragraphs);
  const firstParagraph = createMemo(() => paragraphs()[0]);
  const trailingParagraphs = createMemo(() => paragraphs().slice(1));
  const multiParagraph = createMemo(() => paragraphs().length > 1);

  return (
    <li class={styles.entry}>
      <Show
        when={multiParagraph()}
        fallback={<EntryParagraph title={props.entry.title} nodes={firstParagraph()} />}
      >
        <p class={styles.entryParagraph}>
          <EntryParagraph title={props.entry.title} nodes={firstParagraph()} />
        </p>
        <For each={trailingParagraphs()}>
          {(paragraph) => (
            <p class={styles.entryParagraph}>
              <InlineNodes nodes={paragraph} />
            </p>
          )}
        </For>
      </Show>
    </li>
  );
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
              <Show when={notes().intro.length > 0}>
                <div class={styles.introBlock}>
                  <For each={notes().intro}>
                    {(paragraph) => (
                      <p class={styles.intro}>
                        <InlineNodes nodes={paragraph} />
                      </p>
                    )}
                  </For>
                </div>
              </Show>
              <For each={notes().groups}>
                {(group) => (
                  <section class={styles.group}>
                    <h3 class={styles.groupHeading}>{group.heading}</h3>
                    <ul class={styles.items}>
                      <For each={group.items}>{(item) => <ReleaseEntry entry={item} />}</For>
                    </ul>
                  </section>
                )}
              </For>
            </div>
          )}
        </Match>
      </Switch>
    </div>
  );
}

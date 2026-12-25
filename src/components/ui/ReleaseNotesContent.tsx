import { createMemo, For, Match, Show, Switch, type JSX } from "solid-js";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import {
  parseReleaseNoteEntry,
  tokenizeInlineMarkdown,
  type ChangelogInlineNode,
  type CurrentReleaseNotes,
} from "../../lib/platform/changelog";
import inlineLink from "./InlineLink.module.css";
import styles from "./ReleaseNotesContent.module.css";

export interface ReleaseNotesContentProps {
  notes: CurrentReleaseNotes;
  children?: JSX.Element;
}

function InlineNodes(props: { nodes: readonly ChangelogInlineNode[] }) {
  return (
    <For each={props.nodes}>
      {(node) => (
        <Switch>
          <Match when={node.kind === "text" ? node : null}>{(text) => text().text}</Match>
          <Match when={node.kind === "code" ? node : null}>
            {(code) => <code class={styles.code}>{code().text}</code>}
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

export function ReleaseNotesContent(props: ReleaseNotesContentProps) {
  const introParagraphs = createMemo(() => {
    const intro = props.notes.intro;
    return intro ? intro.split(/\n\n+/).filter(Boolean) : [];
  });

  return (
    <div class={styles.bodyFrame}>
      <div
        ref={(el) => attachScrollFade(el)}
        class={styles.body}
        tabIndex={0}
        role="region"
        aria-label="Release notes"
        data-selectable="true"
      >
        {props.children}
        <Show when={introParagraphs().length > 0}>
          <div class={styles.introBlock}>
            <For each={introParagraphs()}>
              {(paragraph) => (
                <p class={styles.intro}>
                  <InlineNodes nodes={tokenizeInlineMarkdown(paragraph)} />
                </p>
              )}
            </For>
          </div>
        </Show>
        <For each={props.notes.groups}>
          {(group) => (
            <section class={styles.group}>
              <h3 class={styles.groupHeading}>
                <span>{group.heading}</span>
                <span class={styles.groupCount}>{group.items.length}</span>
              </h3>
              <ul class={styles.items}>
                <For each={group.items}>
                  {(item) => {
                    const entry = parseReleaseNoteEntry(item);
                    return (
                      <li class={styles.entry}>
                        <Show when={entry.title}>
                          {(title) => (
                            <p class={styles.entryTitle}>
                              <InlineNodes nodes={title()} />
                            </p>
                          )}
                        </Show>
                        <For each={entry.paragraphs}>
                          {(paragraph) => (
                            <p class={styles.entryDesc}>
                              <InlineNodes nodes={paragraph} />
                            </p>
                          )}
                        </For>
                      </li>
                    );
                  }}
                </For>
              </ul>
            </section>
          )}
        </For>
      </div>
    </div>
  );
}

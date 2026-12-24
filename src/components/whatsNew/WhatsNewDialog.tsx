import { createMemo, For, Match, Show, Switch } from "solid-js";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import {
  changelogUrlForVersion,
  formatReleaseDate,
  tokenizeInlineMarkdown,
  type ChangelogInlineNode,
  type CurrentReleaseNotes,
} from "../../lib/platform/changelog";
import { InlineExternalLink } from "../ui/InlineLink";
import { ReadingDialog, ReadingHeader } from "../ui/ReadingDialog";
import { StatusDot, type StatusDotTone } from "../ui/StatusDot";
import styles from "./WhatsNewDialog.module.css";

export interface WhatsNewDialogProps {
  open: boolean;
  notes: CurrentReleaseNotes | null;
  isMobile: boolean;
  getReturnFocusEl?: () => HTMLElement | null;
  onClick?: (e: MouseEvent) => void;
  onClose: () => void;
}

function groupTone(heading: string): StatusDotTone {
  const key = heading.trim().toLowerCase();
  if (key === "added" || key === "highlights") return "success";
  if (key === "changed") return "accent";
  if (key === "removed") return "danger";
  return "neutral";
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
              <a class={styles.link} href={link().href} target="_blank" rel="noopener noreferrer">
                <InlineNodes nodes={link().children} />
              </a>
            )}
          </Match>
        </Switch>
      )}
    </For>
  );
}

export function WhatsNewDialog(props: WhatsNewDialogProps) {
  const activeNotes = createMemo(() => (props.open ? props.notes : null));
  const onClose = createMemo(() => props.onClose);
  const onClick = createMemo(() => props.onClick);

  return (
    <ReadingDialog
      kind="whatsNew"
      when={activeNotes()}
      sheet={props.isMobile}
      aria-label="What's new"
      returnFocus={props.getReturnFocusEl}
      onClick={(e) => onClick()?.(e)}
      onClose={() => onClose()()}
    >
      {(notes) => {
        const subtitle = createMemo(() => {
          const current = notes();
          const date = formatReleaseDate(current.date);
          return date ? `v${current.version}, ${date}` : `v${current.version}`;
        });
        const introParagraphs = createMemo(() => {
          const intro = notes().intro;
          return intro ? intro.split(/\n\n+/).filter(Boolean) : [];
        });
        const changelogHref = createMemo(() => changelogUrlForVersion(notes().version));

        return (
          <>
            <ReadingHeader
              title="What's new"
              subtitle={subtitle()}
              closeLabel="Close what's new"
              onClose={() => onClose()()}
            />
            <div
              ref={(el) => attachScrollFade(el)}
              class={styles.body}
              tabIndex={0}
              role="region"
              aria-label="Release notes"
              data-selectable="true"
            >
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
              <For each={notes().groups}>
                {(group) => (
                  <section class={styles.group}>
                    <h3 class={styles.groupHeading}>
                      <StatusDot tone={groupTone(group.heading)} />
                      <span>{group.heading}</span>
                    </h3>
                    <ul class={styles.items}>
                      <For each={group.items}>
                        {(item) => {
                          const paragraphs = item.split(/\n\n+/).filter(Boolean);
                          return (
                            <li class={styles.item}>
                              <Show
                                when={paragraphs.length > 1}
                                fallback={<InlineNodes nodes={tokenizeInlineMarkdown(item)} />}
                              >
                                <div class={styles.itemParagraphs}>
                                  <For each={paragraphs}>
                                    {(paragraph) => (
                                      <p class={styles.itemParagraph}>
                                        <InlineNodes nodes={tokenizeInlineMarkdown(paragraph)} />
                                      </p>
                                    )}
                                  </For>
                                </div>
                              </Show>
                            </li>
                          );
                        }}
                      </For>
                    </ul>
                  </section>
                )}
              </For>
            </div>
            <footer class={styles.footer}>
              <InlineExternalLink href={changelogHref()} tone="muted">
                Full changelog
              </InlineExternalLink>
            </footer>
          </>
        );
      }}
    </ReadingDialog>
  );
}

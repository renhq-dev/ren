import { createMemo, For, Match, Show, Switch } from "solid-js";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import {
  changelogUrlForVersion,
  formatReleaseDate,
  parseReleaseNoteEntry,
  tokenizeInlineMarkdown,
  type ChangelogInlineNode,
  type CurrentReleaseNotes,
} from "../../lib/platform/changelog";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { DialogFooter } from "../ui/DialogFooter";
import { DialogHeader } from "../ui/DialogHeader";
import { InlineExternalLink } from "../ui/InlineLink";
import { Pill } from "../ui/Pill";
import styles from "./WhatsNewDialog.module.css";

export interface WhatsNewDialogProps {
  open: boolean;
  notes: CurrentReleaseNotes | null;
  isMobile: boolean;
  getReturnFocusEl?: () => HTMLElement | null;
  onClick?: (e: MouseEvent) => void;
  onClose: () => void;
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
    <Dialog
      when={activeNotes()}
      sheet={props.isMobile}
      tone="canvas"
      class={`${styles.panel} ${props.isMobile ? styles.sheet : ""}`}
      aria-label="What's new"
      returnFocus={props.getReturnFocusEl}
      onClick={(e) => onClick()?.(e)}
      onClose={() => onClose()()}
    >
      {(notes) => {
        const releaseDate = createMemo(() => formatReleaseDate(notes().date));
        const introParagraphs = createMemo(() => {
          const intro = notes().intro;
          return intro ? intro.split(/\n\n+/).filter(Boolean) : [];
        });
        const changelogHref = createMemo(() => changelogUrlForVersion(notes().version));

        return (
          <>
            <DialogHeader
              title="What's new"
              meta={
                <Pill size="xs" tone="neutral">
                  v{notes().version}
                </Pill>
              }
              subtitle={releaseDate() ?? undefined}
              closeLabel="Close what's new"
              onClose={() => onClose()()}
            />
            <div class={styles.bodyFrame}>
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
            <DialogFooter
              class={styles.footer}
              start={
                <InlineExternalLink href={changelogHref()} tone="muted" class={styles.footerLink}>
                  Full changelog
                </InlineExternalLink>
              }
            >
              <Button variant="secondary" size="sm" onClick={() => onClose()()}>
                Done
              </Button>
            </DialogFooter>
          </>
        );
      }}
    </Dialog>
  );
}

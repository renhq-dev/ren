import { createMemo } from "solid-js";
import {
  changelogUrlForVersion,
  formatReleaseDate,
  type CurrentReleaseNotes,
} from "../../lib/platform/changelog";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { DialogFooter } from "../ui/DialogFooter";
import { DialogHeader } from "../ui/DialogHeader";
import { InlineExternalLink } from "../ui/InlineLink";
import { Pill } from "../ui/Pill";
import { ReleaseNotesContent } from "../ui/ReleaseNotesContent";
import styles from "./WhatsNewDialog.module.css";

export interface WhatsNewDialogProps {
  open: boolean;
  notes: CurrentReleaseNotes | null;
  isMobile: boolean;
  getReturnFocusEl?: () => HTMLElement | null;
  onClick?: (e: MouseEvent) => void;
  onClose: () => void;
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
            <ReleaseNotesContent notes={notes()} />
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

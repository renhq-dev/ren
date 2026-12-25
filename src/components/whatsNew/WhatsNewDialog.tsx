import { createMemo } from "solid-js";
import {
  createWhatsNewState,
  formatWhatsNewDate,
  type WhatsNewLoader,
} from "../../lib/i18n/whats-new/loader";
import { changelogUrlForVersion, type ReleaseMetadata } from "../../lib/platform/changelog";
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
  meta: ReleaseMetadata | null;
  isMobile: boolean;
  loader?: WhatsNewLoader | undefined;
  getReturnFocusEl?: () => HTMLElement | null;
  onClick?: (e: MouseEvent) => void;
  onDisplayed?: () => void;
  onClose: () => void;
}

export function WhatsNewDialog(props: WhatsNewDialogProps) {
  const activeMeta = createMemo(() => (props.open ? props.meta : null));
  const onClose = createMemo(() => props.onClose);
  const onClick = createMemo(() => props.onClick);
  const onDisplayed = createMemo(() => props.onDisplayed);
  const whatsNew = createWhatsNewState({
    open: () => activeMeta() !== null,
    meta: activeMeta,
    loader: () => props.loader,
    onDisplayed: () => onDisplayed()?.(),
  });

  return (
    <Dialog
      when={activeMeta()}
      sheet={props.isMobile}
      tone="canvas"
      class={`${styles.panel} ${props.isMobile ? styles.sheet : ""}`}
      aria-label="What's new"
      returnFocus={props.getReturnFocusEl}
      onClick={(e) => onClick()?.(e)}
      onClose={() => onClose()()}
    >
      {(meta) => {
        const releaseDate = createMemo(() => formatWhatsNewDate(meta().date));
        const changelogHref = createMemo(() => changelogUrlForVersion(meta().version));

        return (
          <>
            <DialogHeader
              title="What's new"
              meta={
                <Pill size="xs" tone="neutral">
                  v{meta().version}
                </Pill>
              }
              subtitle={releaseDate() ?? undefined}
              closeLabel="Close what's new"
              onClose={() => onClose()()}
            />
            <ReleaseNotesContent state={whatsNew.state()} onRetry={whatsNew.retry} />
            <DialogFooter
              class={styles.footer}
              start={
                <InlineExternalLink href={changelogHref()} muted class={styles.footerLink}>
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

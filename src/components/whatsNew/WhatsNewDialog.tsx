import { untrack, createMemo, createSignal, lazy } from "solid-js";
import { t } from "../../lib/i18n/runtime";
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
import { LazyBoundary } from "../shared/LazyBoundary";
import styles from "./WhatsNewDialog.module.css";

const ReleaseNotesContent = lazy(() =>
  import("./ReleaseNotesContent").then((mod) => ({ default: mod.ReleaseNotesContent })),
);

export interface WhatsNewDialogProps {
  open: boolean;
  meta: ReleaseMetadata | null;
  isMobile: boolean;
  byKeyboard?: boolean | undefined;
  motion?: "none" | undefined;
  loader?: WhatsNewLoader | undefined;
  getReturnFocusEl?: () => HTMLElement | null;
  onClick?: (e: MouseEvent) => void;
  onDisplayed?: () => void;
  onClose: () => void;
}

export function WhatsNewDialog(props: WhatsNewDialogProps) {
  const [interactive, setInteractive] = createSignal(false);
  const activeMeta = createMemo(() => (props.open ? props.meta : null));
  const onClose = createMemo(() => props.onClose);
  const onClick = createMemo(() => props.onClick);
  const onDisplayed = createMemo(() => props.onDisplayed);

  const whatsNew = createWhatsNewState({
    open: () => activeMeta() !== null,
    meta: activeMeta,
    loader: () => props.loader,
    readyToNotify: interactive,
    onDisplayed: () => untrack(onDisplayed)?.(),
  });

  return (
    <Dialog
      when={activeMeta()}
      sheet={props.isMobile}
      tone="canvas"
      byKeyboard={props.byKeyboard}
      motion={props.motion ?? (props.byKeyboard ? "none" : undefined)}
      onInteractiveChange={setInteractive}
      class={styles.panel}
      aria-label={t("whatsNew.title")}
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
              title={t("whatsNew.title")}
              meta={
                <Pill size="xs" tone="neutral" translate="no">
                  v{meta().version}
                </Pill>
              }
              subtitle={releaseDate() ?? undefined}
              closeLabel={t("whatsNew.closeLabel")}
              onClose={() => onClose()()}
            />
            <LazyBoundary title={t("whatsNew.loadFailed")} label={t("whatsNew.loading")}>
              <ReleaseNotesContent state={whatsNew.state()} onRetry={whatsNew.retry} />
            </LazyBoundary>
            <DialogFooter
              start={
                <InlineExternalLink href={changelogHref()} muted class={styles.footerLink}>
                  {t("whatsNew.fullChangelog")}
                </InlineExternalLink>
              }
            >
              <Button variant="secondary" size="sm" onClick={() => onClose()()}>
                {t("whatsNew.done")}
              </Button>
            </DialogFooter>
          </>
        );
      }}
    </Dialog>
  );
}

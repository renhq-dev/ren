import { createMemo, createSignal, lazy, Show, untrack } from "solid-js";
import { ensureI18nNamespaces, hasI18nNamespaces, t } from "../../lib/i18n/runtime";
import {
  createWhatsNewState,
  formatWhatsNewDate,
  type WhatsNewLoader,
} from "../../lib/i18n/whats-new/loader";
import { bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import { changelogUrlForVersion, type ReleaseMetadata } from "../../lib/platform/changelog";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { DialogFooter } from "../ui/DialogFooter";
import { DialogHeader } from "../ui/DialogHeader";
import { MessagePane, PaneAction } from "../ui/EmptyPane";
import { InlineExternalLink } from "../ui/InlineLink";
import { Pill } from "../ui/Pill";
import { LazyBoundary } from "../shared/LazyBoundary";
import styles from "./WhatsNewDialog.module.css";

const ReleaseNotesContent = lazy(async () => {
  const [mod] = await Promise.all([
    import("./ReleaseNotesContent"),
    ensureI18nNamespaces(["whatsNew"]),
  ]);
  return { default: mod.ReleaseNotesContent };
});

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
  const [i18nAttempt, setI18nAttempt] = createSignal(0);
  const activeMeta = createMemo(() => (props.open ? props.meta : null));
  const [i18nFailed, setI18nFailed] = createKeyedSignal(activeMeta, () => false);
  const i18nReady = createMemo(() => hasI18nNamespaces(["whatsNew"]));
  const dialogMeta = createMemo(() => {
    const meta = activeMeta();
    return meta && (i18nReady() || i18nFailed()) ? meta : null;
  });
  const onClose = createMemo(() => props.onClose);
  const onClick = createMemo(() => props.onClick);
  const onDisplayed = createMemo(() => props.onDisplayed);

  bindObserver(
    () => (activeMeta() !== null && !i18nReady() ? i18nAttempt() + 1 : false),
    () => {
      let cancelled = false;
      void ReleaseNotesContent.preload().catch(() => {});
      void ensureI18nNamespaces(["whatsNew"]).then(
        () => {
          if (!cancelled) setI18nFailed(false);
        },
        () => {
          if (!cancelled) setI18nFailed(true);
        },
      );
      return () => {
        cancelled = true;
      };
    },
  );

  const whatsNew = createWhatsNewState({
    open: () => activeMeta() !== null,
    meta: activeMeta,
    loader: () => props.loader,
    readyToNotify: () => interactive() && i18nReady(),
    onDisplayed: () => untrack(onDisplayed)?.(),
  });

  return (
    <Dialog
      when={dialogMeta()}
      sheet={props.isMobile}
      tone="canvas"
      byKeyboard={props.byKeyboard}
      motion={props.motion ?? (props.byKeyboard ? "none" : undefined)}
      onInteractiveChange={setInteractive}
      class={styles.panel}
      aria-label={i18nReady() ? t("whatsNew.title") : t("startup.catalogLoadFailed")}
      returnFocus={props.getReturnFocusEl}
      onClick={(e) => onClick()?.(e)}
      onClose={() => onClose()()}
    >
      {(meta) => {
        const releaseDate = createMemo(() => formatWhatsNewDate(meta().date));
        const changelogHref = createMemo(() => changelogUrlForVersion(meta().version));

        return (
          <Show
            when={i18nReady()}
            fallback={
              <>
                <DialogHeader
                  title={t("startup.catalogLoadFailed")}
                  closeLabel={t("common.actions.close")}
                  onClose={() => onClose()()}
                />
                <MessagePane error title={t("startup.catalogLoadFailed")}>
                  <PaneAction onClick={() => setI18nAttempt((n) => n + 1)}>
                    {t("startup.retry")}
                  </PaneAction>
                </MessagePane>
              </>
            }
          >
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
          </Show>
        );
      }}
    </Dialog>
  );
}

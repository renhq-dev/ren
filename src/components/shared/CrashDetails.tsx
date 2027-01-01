import { createMemo, createSignal, createUniqueId, Show } from "solid-js";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { startupText, i18n, t } from "../../lib/i18n/runtime";
import { createKeyedSignal } from "../../lib/interaction/reactive";
import { SCROLL_FADE_SM, scrollFadeRef } from "../../lib/motion/scrollFade";
import { Button } from "../ui/Button";
import { DiagnosticBlock } from "../ui/Callout";
import { CollapseToggle } from "../ui/CollapseToggle";
import { Disclosure } from "../ui/Disclosure";
import styles from "../ui/EmptyPane.module.css";

interface CrashDetailsProps {
  details: string;
  bleed?: boolean | undefined;
  onClear?: (() => void) | undefined;
  clearLabel?: string | undefined;
  class?: string | undefined;
}

export function CrashDetails(props: CrashDetailsProps) {
  const [open, setOpen] = createSignal(false);
  const [copyError, setCopyError] = createKeyedSignal(
    () => props.details,
    () => "",
  );
  const copyFeedback = createCopyFeedback();
  const panelId = createUniqueId();
  const locale = createMemo(() => i18n().locale);
  const details = createMemo(() => props.details);
  const onClear = createMemo(() => props.onClear);
  const detailsLabel = createMemo(() => startupText(locale(), "startup.details"));
  const copyLabel = createMemo(() => startupText(locale(), "startup.copy"));
  const clearLabel = createMemo(() => props.clearLabel ?? t("settings.actions.clear"));
  const copied = createMemo(() => copyFeedback.isCopied("crash"));
  const preFadeRef = scrollFadeRef({ size: SCROLL_FADE_SM, focusLabel: detailsLabel });

  const handleCopy = async () => {
    setCopyError("");
    const ok = await copyFeedback
      .copy(details(), "crash", startupText(locale(), "startup.copied"))
      .catch(() => false);
    if (!ok) setCopyError(startupText(locale(), "startup.copyFailed"));
  };

  return (
    <div class={`${styles.crashDetails} ${props.class ?? ""}`}>
      <CollapseToggle
        open={open()}
        controlsId={panelId}
        bleed={Boolean(props.bleed)}
        class={styles.crashToggle}
        onToggle={() => setOpen((was) => !was)}
      >
        {detailsLabel()}
      </CollapseToggle>
      <Disclosure id={panelId} open={open()} class={styles.crashDisclosure}>
        <div class={styles.crashBody}>
          <DiagnosticBlock class={styles.crashBlock}>
            <pre ref={preFadeRef} class={styles.crashPre} data-selectable="true" translate="no">
              {details()}
            </pre>
          </DiagnosticBlock>
          <div class={styles.crashActions}>
            <Button variant="secondary" size="sm" done={copied()} onClick={() => void handleCopy()}>
              {copyLabel()}
            </Button>
            <Show when={onClear()}>
              {(clear) => (
                <Button variant="ghost" size="sm" onClick={() => clear()()}>
                  {clearLabel()}
                </Button>
              )}
            </Show>
            <span class={styles.crashStatus} role="status">
              {copyError()}
            </span>
          </div>
        </div>
      </Disclosure>
    </div>
  );
}

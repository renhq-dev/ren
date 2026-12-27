import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import { createAction } from "../../lib/actionStatus";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { formatBytes } from "../../lib/composer/queue";
import { t } from "../../lib/i18n/runtime";
import { createTimeouts } from "../../lib/platform/clock";
import { nativeShell } from "../../lib/platform/platform";
import { useCloseGuard, type RegisterCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { diagnosticsFileName } from "../../lib/settings/systemAdmin";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import { useTrailStep } from "../ui/DialogTrail";
import styles from "./HostDiagnosticsView.module.css";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

const isPaired = nativeShell()?.platform === "ios";

const copyFailedNotice = () =>
  isPaired
    ? t("settings.hosts.diagnostics.copyFailedPaired")
    : t("settings.hosts.diagnostics.copyFailed");

interface HostDiagnosticsViewProps {
  text: string;
  onBack: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}

export default function HostDiagnosticsView(props: HostDiagnosticsViewProps) {
  const report = createMemo(() => props.text);
  const [copyFailed, setCopyFailed] = createSignal(false);
  const copyFeedback = createCopyFeedback();
  const copy = createAction(async () => {
    const copied = await copyFeedback.copy(
      report(),
      "diagnostics",
      t("settings.hosts.diagnostics.copied"),
    );
    setCopyFailed(!copied);
    return copied;
  });
  const pendingUrls = new Set<string>();
  const timers = createTimeouts();
  const revokeUrl = (url: string) => {
    if (!pendingUrls.delete(url)) return;
    URL.revokeObjectURL(url);
  };
  onCleanup(() => {
    timers.cancel();
    for (const url of pendingUrls) URL.revokeObjectURL(url);
    pendingUrls.clear();
  });
  const download = () => {
    const url = URL.createObjectURL(new Blob([report()], { type: "text/plain" }));
    pendingUrls.add(url);
    const link = document.createElement("a");
    link.href = url;
    link.download = diagnosticsFileName(new Date());
    link.click();
    timers.schedule(() => revokeUrl(url), 1000);
  };

  useCloseGuard(
    (guard) => props.onRegisterCloseGuard(guard),
    (reason) => {
      if (reason !== "escape") return false;
      props.onBack();
      return true;
    },
  );
  useTrailStep({
    label: () => t("settings.hosts.diagnostics.title"),
    back: () => props.onBack(),
    action: () => <span class={parts.headerNote}>{formatBytes(report().length)}</span>,
  });

  return (
    <div class={parts.view}>
      <SettingsScroll tabIndex={0} role="region" aria-label={t("settings.hosts.diagnostics.title")}>
        <pre class={`${styles.diagnostics} ${parts.mono}`} data-selectable="true" translate="no">
          {report()}
        </pre>
      </SettingsScroll>
      <DialogFooter notice={copyFailed() ? copyFailedNotice() : null}>
        <Button
          variant="secondary"
          size="sm"
          disabled={copy.busy()}
          pending={copy.slow()}
          done={copy.done()}
          onClick={() => void copy.start()}
        >
          {t("common.actions.copy")}
        </Button>
        <Show when={!isPaired}>
          <Button variant="primary" size="sm" onClick={download}>
            {t("settings.dictation.download")}
          </Button>
        </Show>
      </DialogFooter>
    </div>
  );
}

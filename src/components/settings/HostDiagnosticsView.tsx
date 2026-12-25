import { createSignal, onCleanup, Show } from "solid-js";
import { createAction } from "../../lib/actionStatus";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { formatBytes } from "../../lib/composer/queue";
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

const copyFailedNotice = isPaired
  ? "Couldn't copy. Select the text instead."
  : "Couldn't copy. Download the report or select the text instead.";

interface HostDiagnosticsViewProps {
  text: string;
  onBack: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}

export function HostDiagnosticsView(props: HostDiagnosticsViewProps) {
  const [copyFailed, setCopyFailed] = createSignal(false);
  const copyFeedback = createCopyFeedback();
  const copy = createAction(async () => {
    const copied = await copyFeedback.copy(props.text, "diagnostics", "Copied diagnostics");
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
    const url = URL.createObjectURL(new Blob([props.text], { type: "text/plain" }));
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
    label: () => "Diagnostics",
    back: () => props.onBack(),
    action: () => <span class={parts.headerNote}>{formatBytes(props.text.length)}</span>,
  });

  return (
    <div class={parts.view}>
      <SettingsScroll tabIndex={0} role="region" aria-label="Diagnostics">
        <pre class={`${styles.diagnostics} ${parts.mono}`} data-selectable="true">
          {props.text}
        </pre>
      </SettingsScroll>
      <DialogFooter notice={copyFailed() ? copyFailedNotice : null}>
        <Button
          variant="secondary"
          size="sm"
          disabled={copy.busy()}
          pending={copy.slow()}
          done={copy.done()}
          onClick={() => void copy.start()}
        >
          Copy
        </Button>
        <Show when={!isPaired}>
          <Button variant="primary" size="sm" onClick={download}>
            Download
          </Button>
        </Show>
      </DialogFooter>
    </div>
  );
}

import { createMemo, Show } from "solid-js";
import Laptop from "@lucide/solid/icons/laptop";
import { t } from "../../lib/i18n/runtime";
import type { ManagedScreen } from "../../lib/setup/setupController";
import { Button } from "../ui/Button";
import { EditorialCompactCard } from "../ui/EditorialCard";
import { Spinner } from "../ui/Spinner";
import { SetupScreen } from "./SetupScreens";
import styles from "./HostSetup.module.css";

const CLI_PATH = "~/.local/bin/ren";

export function ManagedSetup(props: {
  screen: ManagedScreen;
  onBack: () => void;
  onAction: () => void;
  onSettings: () => void;
  onDone: () => void;
}) {
  const action = createMemo(() => props.screen.operation);
  const step = createMemo(() => props.screen.step);
  const approval = createMemo(() => step() === "approval");
  const pending = createMemo(() =>
    ["checking", "downloading", "verifying", "starting"].includes(step()),
  );
  const title = createMemo(() => {
    if (approval()) return t("platform.host.approval");
    if (step() === "failed") return t("platform.host.failed");
    if (step() === "done") return t("platform.host.installed");
    if (action() === "tools") return t("platform.host.tools");
    if (action() === "migrate") return t("platform.host.migrate");
    return t("settings.hosts.useThisMac");
  });
  const text = createMemo(() => {
    const screen = props.screen;
    switch (screen.step) {
      case "confirm":
        return action() === "tools"
          ? t("platform.host.toolsDetail")
          : t("platform.host.switchDetail");
      case "approval":
        return t("platform.host.approvalDetail");
      case "done":
        return t("platform.host.installedDetail");
      case "failed":
        return screen.error;
      case "checking":
        return t("platform.host.checking");
      case "downloading":
        return t("platform.host.downloading");
      case "verifying":
        return t("platform.host.verifying");
      case "starting":
        return t("platform.host.starting");
    }
  });
  const done = createMemo(() => step() === "done");
  const label = createMemo(() =>
    step() === "confirm" ? title() : approval() ? t("platform.host.settings") : t("startup.retry"),
  );
  const focus = (el: HTMLButtonElement) => queueMicrotask(() => el.focus({ preventScroll: true }));
  return (
    <SetupScreen>
      <EditorialCompactCard
        as="h1"
        class={`${styles.choice} ${styles.management}`}
        title={title()}
        tone={step() === "failed" ? "danger" : approval() ? "warn" : "neutral"}
        icon={
          pending() ? (
            <Spinner size={18} />
          ) : (
            <Laptop size={18} strokeWidth={1.85} aria-hidden="true" />
          )
        }
        detail={
          <span role="status" aria-live="polite">
            {text()}
          </span>
        }
        actions={
          pending() ? undefined : (
            <Show
              when={done()}
              fallback={
                <>
                  <Button size="sm" onClick={() => props.onBack()}>
                    {t("chrome.threadTitle.back")}
                  </Button>
                  <Show when={approval()}>
                    <Button variant="secondary" size="sm" onClick={() => props.onAction()}>
                      {t("startup.retry")}
                    </Button>
                  </Show>
                  <Button
                    ref={focus}
                    variant="primary"
                    size="sm"
                    onClick={() => (approval() ? props.onSettings() : props.onAction())}
                  >
                    {label()}
                  </Button>
                </>
              }
            >
              <Button ref={focus} variant="primary" size="sm" onClick={() => props.onDone()}>
                {t("common.actions.close")}
              </Button>
            </Show>
          )
        }
      >
        <Show when={action() === "tools" && (step() === "confirm" || done())}>
          <code class={styles.address} translate="no">
            {CLI_PATH}
          </code>
        </Show>
      </EditorialCompactCard>
    </SetupScreen>
  );
}

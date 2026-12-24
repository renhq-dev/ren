import { createMemo, Match, Switch } from "solid-js";
import Check from "lucide-solid/icons/check";
import { openExternalUrl } from "../../lib/links";
import { createDelayedPending } from "../../lib/pending";
import {
  createManualUpdateCheck,
  formatAboutVersion,
  formatBuildTooltip,
  formatManualCheckError,
  type AppUpdatesStore,
  type ManualCheckFeedback,
} from "../../lib/platform/appUpdates";
import { Button } from "../ui/Button";
import list from "../ui/SettingsList.module.css";
import styles from "./AboutView.module.css";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

const PASEO_SOURCE_URL = "https://github.com/getpaseo/paseo";

export interface AboutViewProps {
  appUpdates: AppUpdatesStore;
  onShowUpdateInSidebar: () => void;
}

export default function AboutView(props: AboutViewProps) {
  const appUpdates = createMemo(() => props.appUpdates);
  const onShowUpdateInSidebar = createMemo(() => props.onShowUpdateInSidebar);
  const check = createManualUpdateCheck(appUpdates);
  const checking = createMemo(
    () => check.feedback().kind === "checking" || appUpdates().manualChecking(),
  );
  const checkSlow = createDelayedPending(checking);
  const buildTooltip = createMemo(() =>
    formatBuildTooltip(appUpdates().current.bundleId, appUpdates().current.builtAt),
  );
  const versionLabel = createMemo(() =>
    formatAboutVersion(
      appUpdates().hostManifest()?.appVersion ?? appUpdates().current.appVersion,
      appUpdates().shell,
    ),
  );
  const errorFeedback = createMemo<Extract<ManualCheckFeedback, { kind: "error" }> | null>(() => {
    const current = check.feedback();
    return current.kind === "error" ? current : null;
  });

  const handleCheck = async () => {
    const outcome = await check.run();
    if (outcome === "offered" && appUpdates().notice()) {
      onShowUpdateInSidebar()();
    }
  };

  return (
    <div class={parts.view}>
      <SettingsScroll>
        <div class={list.list}>
          <div class={list.groupCard}>
            <div class={list.row}>
              <div class={list.body}>
                <span class={list.title}>ren</span>
                <div class={styles.meta}>
                  <span
                    class={`${list.subtitle} ${styles.build}`}
                    data-selectable="true"
                    data-tooltip={buildTooltip()}
                  >
                    {versionLabel()}
                  </span>
                  <span class={styles.status} role="status">
                    <Switch>
                      <Match when={check.feedback().kind === "up-to-date"}>
                        <span class={styles.statusOk}>
                          <Check
                            size={12}
                            strokeWidth={2}
                            class={styles.statusIcon}
                            aria-hidden="true"
                          />
                          <span>Up to date</span>
                        </span>
                      </Match>
                      <Match when={errorFeedback()}>
                        {(err) => (
                          <span class={styles.statusError}>{formatManualCheckError(err())}</span>
                        )}
                      </Match>
                    </Switch>
                  </span>
                </div>
              </div>
              <Button
                variant="secondary"
                size="sm"
                class={parts.action}
                disabled={checking()}
                pending={checkSlow()}
                onClick={() => void handleCheck()}
              >
                Check for updates
              </Button>
            </div>
            <div class={list.row}>
              <div class={list.body}>
                <span class={list.title}>About</span>
                <span class={list.subtitle} data-selectable="true">
                  ren server is based on Paseo, © Paseo contributors, Apache License 2.0
                </span>
              </div>
              <Button
                variant="secondary"
                size="sm"
                class={parts.action}
                onClick={() => openExternalUrl(PASEO_SOURCE_URL)}
              >
                View source
              </Button>
            </div>
          </div>
        </div>
      </SettingsScroll>
    </div>
  );
}

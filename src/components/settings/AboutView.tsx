import { openExternalUrl } from "../../lib/links";
import { formatBuildTooltip } from "../../lib/platform/appUpdates";
import type { BundleManifest } from "../../lib/platform/bundleManifest";
import { Button } from "../ui/Button";
import list from "../ui/SettingsList.module.css";
import styles from "./AboutView.module.css";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

const PASEO_SOURCE_URL = "https://github.com/getpaseo/paseo";

export default function AboutView(props: { current: BundleManifest }) {
  return (
    <div class={parts.view}>
      <SettingsScroll>
        <div class={list.list}>
          <div class={list.groupCard}>
            <div class={list.row}>
              <div class={list.body}>
                <span class={list.title}>ren</span>
                <span
                  class={`${list.subtitle} ${styles.build}`}
                  data-selectable="true"
                  data-tooltip={formatBuildTooltip(props.current.bundleId, props.current.builtAt)}
                >
                  {`v${__REN_VERSION__}`}
                </span>
              </div>
            </div>
            <div class={list.row}>
              <div class={list.body}>
                <span class={list.title}>About</span>
                <span class={list.subtitle} data-selectable="true">
                  The daemon is based on Paseo, © Paseo contributors, Apache License 2.0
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

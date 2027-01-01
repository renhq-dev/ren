import { Match, onSettled, Show, Switch } from "solid-js";
import { chromeDragRegion, type LaunchScreen } from "../../lib/platform/platform";
import { bindVisualViewport } from "../../lib/platform/viewport";
import { LocalStartup } from "./LocalStartup";
import { PairServer } from "./PairServer";
import styles from "./ServerSetup.module.css";

export default function ServerSetup(props: { screen: Exclude<LaunchScreen, "app"> }) {
  onSettled(() => bindVisualViewport());
  const drag = chromeDragRegion(document.documentElement.dataset.shell);
  return (
    <>
      <Switch>
        <Match when={props.screen === "local"}>
          <LocalStartup />
        </Match>
        <Match when={props.screen === "setup"}>
          <PairServer />
        </Match>
      </Switch>
      <Show when={drag}>
        {(region) => (
          <div class={styles.drag} data-tauri-drag-region={region()} aria-hidden="true" />
        )}
      </Show>
    </>
  );
}

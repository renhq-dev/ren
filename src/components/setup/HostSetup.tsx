import { Match, onSettled, Show, Switch } from "solid-js";
import { chromeDragRegion, type LaunchScreen } from "../../lib/platform/platform";
import { bindVisualViewport } from "../../lib/platform/viewport";
import { LocalStartup } from "./LocalStartup";
import { PairHost } from "./PairHost";
import styles from "./HostSetup.module.css";

export default function HostSetup(props: { screen: Exclude<LaunchScreen, "app"> }) {
  onSettled(() => bindVisualViewport());
  const drag = chromeDragRegion(document.documentElement.dataset.shell);
  return (
    <>
      <Switch>
        <Match when={props.screen === "local"}>
          <LocalStartup />
        </Match>
        <Match when={props.screen === "setup"}>
          <PairHost />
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

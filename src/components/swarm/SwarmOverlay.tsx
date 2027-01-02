import { PluginFeaturesContext } from "../../lib/pluginFeatures";
import { WAAPI_SAFETY_EXIT_MS } from "../../lib/interaction/overlayExit";
import { createPresenceValue } from "../../lib/motion/presence";
import { Errored, createMemo, createSignal, lazy, Show, useContext, untrack } from "solid-js";
import { ensureI18nNamespaces, t } from "../../lib/i18n/runtime";
import type { SwarmEnvironment } from "./environment";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";
import { LazyBoundary } from "../shared/LazyBoundary";
import styles from "./SwarmOverlay.module.css";

const SwarmGitDialog = lazy(async () => {
  const [mod] = await Promise.all([import("./SwarmGitDialog"), ensureI18nNamespaces(["git"])]);
  return mod;
});
const SwarmDialog = lazy(() => import("./SwarmDialog"));

export function SwarmOverlay(props: { env: SwarmEnvironment }) {
  const store = useContext(PluginFeaturesContext).swarms;
  const app = untrack(() => props.env);
  const mobile = app.mobile;
  const [pending, setPending] = createSignal<"post" | "stop" | null>(null);
  const target = () => store?.target();
  const git = createPresenceValue(() => store?.gitTarget(), WAAPI_SAFETY_EXIT_MS);
  const name = createMemo(() => {
    const current = target();
    return current && store?.lookup(current.hostId, current.runId)?.name;
  });
  return (
    <Show when={store} keyed>
      {(activeStore) => (
        <>
          <Dialog
            when={target()}
            sheet={mobile()}
            surface={mobile() ? "opaque" : "split"}
            tone="canvas"
            class={styles.panel}
            expandForKeyboard
            data-host-id={target()?.hostId ?? ""}
            offline={{ hostId: () => target()?.hostId ?? null }}
            byKeyboard={target()?.byKeyboard}
            aria-label={name() || t("timeline.swarm.board")}
            returnFocus={() => target()?.trigger}
            canDismiss={() => !pending()}
            onClose={activeStore.close}
          >
            {(current) => (
              <LazyBoundary
                title={t("timeline.swarm.unavailable")}
                label={t("timeline.swarm.board")}
                header={
                  <DialogHeader
                    title={name() || t("timeline.swarm.board")}
                    closeLabel={t("common.actions.close")}
                    onClose={activeStore.close}
                  />
                }
              >
                <Show when={current()} keyed>
                  {(target) => (
                    <SwarmDialog
                      env={app}
                      target={target}
                      store={activeStore}
                      pending={pending}
                      setPending={setPending}
                    />
                  )}
                </Show>
              </LazyBoundary>
            )}
          </Dialog>
          <Show when={git.value()} keyed>
            {(current) => (
              <Errored fallback={null}>
                <LazyBoundary
                  inline
                  title={t("format.git.loadError")}
                  label={t("git.changes.loading")}
                >
                  <SwarmGitDialog
                    env={app}
                    target={current}
                    visible={Boolean(activeStore.gitTarget())}
                    onClose={() => activeStore.setGitTarget(null)}
                  />
                </LazyBoundary>
              </Errored>
            )}
          </Show>
        </>
      )}
    </Show>
  );
}

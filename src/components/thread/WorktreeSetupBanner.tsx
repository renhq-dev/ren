import { createUniqueId, Show } from "solid-js";
import X from "lucide-solid/icons/x";
import { createEnterPhase } from "../../lib/interaction/dialog";
import { Keyed } from "../../lib/keyed";
import { createPresenceValue, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { cleanSetupLog, type WorktreeSetupStore } from "../../lib/locations/worktreeSetup";
import { Button } from "../ui/Button";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { LiveDot } from "../ui/LiveDot";
import { AlertGlyph } from "../ui/StateGlyph";
import { glassSheen } from "../../lib/motion/glassSheen";
import styles from "./WorktreeSetupBanner.module.css";

interface WorktreeSetupBannerProps {
  setup: WorktreeSetupStore;
  open: boolean;
}

export function WorktreeSetupBanner(props: WorktreeSetupBannerProps) {
  const { setup } = props;
  const logId = createUniqueId();
  const presence = createPresenceValue(
    () => (props.open ? setup.banner() : null),
    PRESENCE_EXIT_MS,
    setup.worktreeId,
  );
  const entered = createEnterPhase({
    mounted: () => presence.value() !== null,
    visible: presence.visible,
    immediate: () => !presence.animated(),
  });

  return (
    <Show when={presence.value()}>
      {(state) => {
        const expandable = () => state().commands.length > 0 || Boolean(state().error);
        return (
          <div class={styles.wrap}>
            <section
              ref={glassSheen}
              class={styles.banner}
              data-state={entered() ? "open" : "closed"}
              data-enter={presence.animated() ? "true" : undefined}
              inert={presence.exiting()}
              aria-label="Worktree setup"
            >
              <span class={styles.glass} aria-hidden="true" />
              <div class={styles.header}>
                <span class={styles.glyph} aria-hidden="true">
                  <Show
                    when={state().status === "running" || setup.starting()}
                    fallback={
                      state().status === "blocked" ? (
                        <AlertGlyph size={14} />
                      ) : (
                        <span class={styles.dot} data-status={state().status} />
                      )
                    }
                  >
                    <LiveDot />
                  </Show>
                </span>
                <div class={styles.headerMain}>
                  <span class={styles.summary} role="status">
                    <span class={styles.title}>{state().title}</span>
                    <Show when={state().detail}>
                      <span
                        class={styles.detail}
                        data-tooltip={state().detail ?? undefined}
                        data-tooltip-overflow="true"
                      >
                        {state().detail}
                      </span>
                    </Show>
                  </span>
                  <Show when={state().rerunLabel}>
                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={setup.starting()}
                      onClick={() => void setup.rerun()}
                    >
                      {state().rerunLabel}
                    </Button>
                  </Show>
                  <Show when={expandable()}>
                    <Button
                      icon
                      size="xs"
                      aria-expanded={setup.expanded()}
                      aria-controls={logId}
                      aria-label={setup.expanded() ? "Hide setup log" : "Show setup log"}
                      data-tooltip={setup.expanded() ? "Hide setup log" : "Show setup log"}
                      onClick={() => setup.setExpanded((v) => !v)}
                    >
                      <DisclosureChevron down open={setup.expanded()} class={styles.chevron} />
                    </Button>
                  </Show>
                  <Show when={state().status !== "running"}>
                    <Button
                      icon
                      size="xs"
                      aria-label="Dismiss setup status"
                      data-tooltip="Dismiss"
                      onClick={setup.dismiss}
                    >
                      <X size={14} strokeWidth={1.85} />
                    </Button>
                  </Show>
                </div>
                <Show when={setup.rerunError()}>
                  <div class={styles.error} role="alert" data-selectable="true">
                    {setup.rerunError()}
                  </div>
                </Show>
              </div>

              <div class={styles.logSlot}>
                <Disclosure open={setup.expanded()} class={styles.logDisclosure}>
                  <div
                    ref={(el) => {
                      attachScrollFade(el);
                    }}
                    id={logId}
                    class={styles.log}
                    data-selectable="true"
                  >
                    <Keyed each={state().commands} by={(command) => String(command.index)}>
                      {(command) => (
                        <div class={styles.command}>
                          <span class={styles.commandGlyph}>
                            {command().status === "running" ? (
                              <LiveDot label="Running" />
                            ) : (
                              <span class={styles.dot} data-status={command().status} />
                            )}
                          </span>
                          <div class={styles.commandHeader}>
                            <code class={styles.commandText}>{command().command}</code>
                            <Show when={command().status === "failed"}>
                              <span class={styles.exit}>
                                {command().exitCode === null
                                  ? "Failed"
                                  : `Exit ${command().exitCode}`}
                              </span>
                            </Show>
                          </div>
                          <Show when={cleanSetupLog(command().log)}>
                            {(log) => <pre class={styles.output}>{log()}</pre>}
                          </Show>
                        </div>
                      )}
                    </Keyed>
                    <Show when={state().error}>
                      <div class={styles.logError}>{state().error}</div>
                    </Show>
                  </div>
                </Disclosure>
              </div>
            </section>
          </div>
        );
      }}
    </Show>
  );
}

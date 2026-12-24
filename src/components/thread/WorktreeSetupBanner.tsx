import { createMemo, createUniqueId, Match, Show, Switch } from "solid-js";
import CircleExclamationPoint from "lucide-solid/icons/circle-exclamation-point";
import TriangleExclamationPoint from "lucide-solid/icons/triangle-exclamation-point";
import X from "lucide-solid/icons/x";
import { createEnterPhase } from "../../lib/interaction/dialog";
import { Keyed } from "../../lib/keyed";
import { createPresenceValue, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { createDelayedPending } from "../../lib/pending";
import { cleanSetupLog, type WorktreeSetupStore } from "../../lib/locations/worktreeSetup";
import { Button } from "../ui/Button";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { EditorialCompactCard } from "../ui/EditorialCard";
import { LiveDot } from "../ui/LiveDot";
import { StatusDot, type StatusDotTone } from "../ui/StatusDot";
import { glassSheen } from "../../lib/motion/glassSheen";
import styles from "./WorktreeSetupBanner.module.css";

const setupDotTone = (status: string): StatusDotTone =>
  status === "failed" ? "danger" : "neutral";

interface WorktreeSetupBannerProps {
  setup: WorktreeSetupStore;
  open: boolean;
  inline?: boolean;
  as?: "h2" | "h3";
}

export function WorktreeSetupBanner(props: WorktreeSetupBannerProps) {
  const { setup } = props;
  const logId = createUniqueId();
  const startingSlow = createDelayedPending(() => setup.starting());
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

  const renderCommands = (
    commands: () => NonNullable<ReturnType<typeof presence.value>>["commands"],
  ) => (
    <Keyed each={commands()} by={(command) => String(command.index)}>
      {(command) => (
        <div class={styles.command}>
          <span class={styles.commandGlyph}>
            {command().status === "running" ? (
              <LiveDot label="Running" />
            ) : (
              <StatusDot tone={setupDotTone(command().status)} data-status={command().status} />
            )}
          </span>
          <div class={styles.commandHeader}>
            <code class={styles.commandText}>{command().command}</code>
            <Show when={command().status === "failed"}>
              <span class={styles.exit}>
                {command().exitCode === null ? "Failed" : `Exit ${command().exitCode}`}
              </span>
            </Show>
          </div>
          <Show when={cleanSetupLog(command().log)}>
            {(log) => <pre class={styles.output}>{log()}</pre>}
          </Show>
        </div>
      )}
    </Keyed>
  );

  return (
    <Show when={presence.value()}>
      {(state) => {
        const expandable = () => state().commands.length > 0 || Boolean(state().error);
        const blockedBadge = createMemo(() => {
          const badge = state().badge;
          return badge ? <code class={styles.sourceBadge}>{badge}</code> : undefined;
        });
        const failedMeta = createMemo(() =>
          expandable() ? (
            <Button
              variant="ghost"
              size="sm"
              class={styles.logToggle}
              aria-expanded={setup.expanded()}
              aria-controls={logId}
              onClick={() => setup.setExpanded((v) => !v)}
            >
              <DisclosureChevron open={setup.expanded()} class={styles.chevron} />
              {setup.expanded() ? "Hide setup log" : "Show setup log"}
            </Button>
          ) : undefined,
        );
        const blockedActions = createMemo(() => (
          <>
            <Button variant="ghost" size="sm" onClick={setup.dismiss}>
              Dismiss
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={setup.starting()}
              pending={startingSlow()}
              onClick={() => void setup.rerun()}
            >
              {state().rerunLabel ?? "Run setup"}
            </Button>
          </>
        ));
        const failedActions = createMemo(() => (
          <>
            <Button variant="ghost" size="sm" onClick={setup.dismiss}>
              Dismiss
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={setup.starting()}
              pending={startingSlow()}
              onClick={() => void setup.rerun()}
            >
              {state().rerunLabel ?? "Rerun setup"}
            </Button>
          </>
        ));

        return (
          <div class={`${styles.wrap} ${props.inline ? styles.wrapInline : ""}`}>
            <Switch>
              <Match when={state().status === "blocked"}>
                <div
                  class={styles.cardFrame}
                  data-worktree-setup="blocked"
                  data-state={entered() ? "open" : "closed"}
                  data-enter={presence.animated() ? "true" : undefined}
                  inert={presence.exiting()}
                >
                  <EditorialCompactCard
                    as={props.as ?? "h3"}
                    tone="warn"
                    class={styles.card}
                    icon={
                      <TriangleExclamationPoint size={15} strokeWidth={1.85} aria-hidden="true" />
                    }
                    title={state().title}
                    badge={blockedBadge()}
                    detail={state().detail ?? undefined}
                    meta="Commands from ren.json"
                    actions={blockedActions()}
                  >
                    <Show when={state().commands.length > 0}>
                      <ul class={styles.blockedCommands}>
                        <Keyed each={state().commands} by={(command) => String(command.index)}>
                          {(command) => (
                            <li class={styles.blockedCommand}>
                              <code class={styles.commandText}>{command().command}</code>
                            </li>
                          )}
                        </Keyed>
                      </ul>
                    </Show>
                    <Show when={setup.rerunError()}>
                      {(message) => (
                        <p class={styles.cardError} role="alert" data-selectable="true">
                          {message()}
                        </p>
                      )}
                    </Show>
                  </EditorialCompactCard>
                </div>
              </Match>
              <Match when={state().status === "failed"}>
                <div
                  class={styles.cardFrame}
                  data-worktree-setup="failed"
                  data-state={entered() ? "open" : "closed"}
                  data-enter={presence.animated() ? "true" : undefined}
                  inert={presence.exiting()}
                >
                  <EditorialCompactCard
                    as={props.as ?? "h3"}
                    tone="danger"
                    class={styles.card}
                    icon={
                      <CircleExclamationPoint size={15} strokeWidth={1.85} aria-hidden="true" />
                    }
                    title={state().title}
                    badge={state().badge ?? undefined}
                    badgeTone="danger"
                    detail={state().detail ?? undefined}
                    meta={failedMeta()}
                    actions={failedActions()}
                  >
                    <Show when={setup.rerunError()}>
                      {(message) => (
                        <p class={styles.cardError} role="alert" data-selectable="true">
                          {message()}
                        </p>
                      )}
                    </Show>
                    <Show when={expandable()}>
                      <Disclosure open={setup.expanded()} class={styles.cardLogDisclosure}>
                        <div
                          ref={(el) => {
                            attachScrollFade(el);
                          }}
                          id={logId}
                          class={styles.cardLog}
                          data-selectable="true"
                        >
                          {renderCommands(() => state().commands)}
                          <Show when={state().error}>
                            <div class={styles.logError}>{state().error}</div>
                          </Show>
                        </div>
                      </Disclosure>
                    </Show>
                  </EditorialCompactCard>
                </div>
              </Match>
              <Match when={true}>
                <section
                  ref={glassSheen}
                  class={styles.banner}
                  data-worktree-setup={state().status}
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
                          <StatusDot
                            tone={setupDotTone(state().status)}
                            data-status={state().status}
                          />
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
                        {renderCommands(() => state().commands)}
                        <Show when={state().error}>
                          <div class={styles.logError}>{state().error}</div>
                        </Show>
                      </div>
                    </Disclosure>
                  </div>
                </section>
              </Match>
            </Switch>
          </div>
        );
      }}
    </Show>
  );
}

import {
  createComputed,
  createMemo,
  createUniqueId,
  Match,
  onCleanup,
  Show,
  Switch,
  untrack,
} from "solid-js";
import CircleExclamationPoint from "lucide-solid/icons/circle-exclamation-point";
import TriangleExclamationPoint from "lucide-solid/icons/triangle-exclamation-point";
import X from "lucide-solid/icons/x";
import {
  findComposerInput,
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
} from "../../lib/interaction/focusHandoff";
import { ignoreHeldKey } from "../../lib/interaction/heldEnter";
import { blockRepeatedEnter, isKeyboardActivation } from "../../lib/interaction/keyGuards";
import { Keyed } from "../../lib/keyed";
import { createEnterPhase, createPresenceValue, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { createDelayedPending } from "../../lib/pending";
import { cleanSetupLog, type WorktreeSetupStore } from "../../lib/locations/worktreeSetup";
import { t } from "../../lib/i18n/runtime";
import { Button } from "../ui/Button";
import { DiagnosticBlock } from "../ui/Callout";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { EditorialCompactCard } from "../ui/EditorialCard";
import { LiveDot } from "../ui/LiveDot";
import { ErrorBanner } from "../ui/States";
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
  const setup = untrack(() => props.setup);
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
  let wrapEl: HTMLDivElement | undefined;
  let prevBranch: "blocked" | "failed" | "pill" | null = null;
  let prevExiting = false;
  let handoffFrame = 0;

  const branchOf = (status: string | null): "blocked" | "failed" | "pill" | null =>
    status === null ? null : status === "blocked" || status === "failed" ? status : "pill";

  onCleanup(() => cancelAnimationFrame(handoffFrame));

  createComputed(() => {
    const val = presence.value();
    const exiting = presence.exiting();
    const nextBranch = branchOf(val?.status ?? null);
    untrack(() => {
      const departed = (prevBranch !== null && nextBranch === null) || (exiting && !prevExiting);
      const switchedBranch =
        prevBranch !== null && nextBranch !== null && nextBranch !== prevBranch;
      prevBranch = nextBranch;
      prevExiting = exiting;
      if (!departed && !switchedBranch) return;
      const host = wrapEl;
      if (!host?.contains(document.activeElement)) return;
      const scope =
        host.closest<HTMLElement>('[role="dialog"]') ?? host.closest<HTMLElement>("main") ?? null;
      cancelAnimationFrame(handoffFrame);
      handoffFrame = requestAnimationFrame(() => {
        handoffFrame = 0;
        if (!isFocusLost(host)) return;
        const composer = findComposerInput(scope);
        const timeline = scope?.querySelector<HTMLElement>("[data-timeline-scroll]") ?? null;
        if (switchedBranch && !presence.exiting()) {
          focusFirstAvailable([...focusablesInScope(host), composer, timeline]);
        } else {
          focusFirstAvailable([composer, timeline]);
        }
      });
    });
  });

  const renderCommands = (
    commands: () => NonNullable<ReturnType<typeof presence.value>>["commands"],
  ) => (
    <Keyed each={commands()} by={(command) => String(command.index)}>
      {(command) => (
        <div class={styles.command}>
          <span class={styles.commandGlyph}>
            <Show
              when={command().status === "running"}
              fallback={
                <StatusDot tone={setupDotTone(command().status)} data-status={command().status} />
              }
            >
              <LiveDot label={t("thread.worktreeSetup.running")} />
            </Show>
          </span>
          <div class={styles.commandHeader}>
            <code class={styles.commandText} translate="no">
              {command().command}
            </code>
            <Show when={command().status === "failed"}>
              <span class={styles.exit}>
                {(() => {
                  const code = command().exitCode;
                  return code === null
                    ? t("thread.worktreeSetup.failed")
                    : t("thread.worktreeSetup.exitCode", { code: String(code) });
                })()}
              </span>
            </Show>
          </div>
          <Show when={cleanSetupLog(command().log)}>
            {(log) => (
              <pre class={styles.output} translate="no">
                {log()}
              </pre>
            )}
          </Show>
        </div>
      )}
    </Keyed>
  );

  const renderLog = (
    state: () => NonNullable<ReturnType<typeof presence.value>>,
    options: { disclosureClass: string | undefined; logClass: string | undefined },
  ) => (
    <Disclosure open={setup.expanded()} class={options.disclosureClass}>
      <div
        ref={(el) => {
          attachScrollFade(el);
        }}
        id={logId}
        class={`${styles.log} ${options.logClass ?? ""}`}
        tabIndex={0}
        role="region"
        aria-label={t("thread.worktreeSetup.logLabel")}
        data-selectable="true"
      >
        {renderCommands(() => state().commands)}
        <Show when={state().error}>{(error) => <DiagnosticBlock>{error()}</DiagnosticBlock>}</Show>
      </div>
    </Disclosure>
  );

  return (
    <Show when={presence.value()}>
      {(state) => {
        const expandable = () => state().commands.length > 0 || Boolean(state().error);
        const blockedBadge = createMemo(() => {
          const badge = state().badge;
          return badge ? (
            <code class={styles.sourceBadge} translate="no">
              {badge}
            </code>
          ) : undefined;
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
              {setup.expanded()
                ? t("thread.worktreeSetup.hideLog")
                : t("thread.worktreeSetup.showLog")}
            </Button>
          ) : undefined,
        );
        const cardActions = createMemo(() => (
          <>
            <Button variant="ghost" size="sm" onClick={setup.dismiss}>
              {t("thread.worktreeSetup.dismiss")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              aria-disabled={setup.starting() ? "true" : undefined}
              aria-busy={setup.starting() || undefined}
              pending={startingSlow()}
              onKeyDown={(e) => {
                blockRepeatedEnter(e);
              }}
              onClick={(e) => {
                if (setup.starting()) return;
                if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
                void setup.rerun();
              }}
            >
              {state().rerunLabel ??
                (state().status === "blocked"
                  ? t("thread.worktreeSetup.run")
                  : t("thread.worktreeSetup.rerun"))}
            </Button>
          </>
        ));

        return (
          <div
            ref={(el) => {
              wrapEl = el;
              onCleanup(() => {
                if (wrapEl === el) wrapEl = undefined;
              });
            }}
            class={`${styles.wrap} ${props.inline ? styles.wrapInline : ""}`}
            data-worktree-setup-inline={props.inline ? "" : undefined}
          >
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
                    bodyClass={props.inline ? undefined : styles.cardBody}
                    bodyRef={(el) => {
                      if (!props.inline)
                        attachScrollFade(el, {
                          focusLabel: () => t("thread.worktreeSetup.regionLabel"),
                        });
                    }}
                    icon={
                      <TriangleExclamationPoint size={15} strokeWidth={1.85} aria-hidden="true" />
                    }
                    title={state().title}
                    badge={blockedBadge()}
                    detail={state().detail ?? undefined}
                    meta={t("thread.worktreeSetup.commandsSource")}
                    actions={cardActions()}
                  >
                    <Show when={state().commands.length > 0}>
                      <ul class={styles.blockedCommands}>
                        <Keyed each={state().commands} by={(command) => String(command.index)}>
                          {(command) => (
                            <li class={styles.blockedCommand}>
                              <code class={styles.commandText} translate="no">
                                {command().command}
                              </code>
                            </li>
                          )}
                        </Keyed>
                      </ul>
                    </Show>
                    <ErrorBanner message={setup.rerunError()} />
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
                    bodyClass={props.inline ? undefined : styles.cardBody}
                    bodyRef={(el) => {
                      if (!props.inline)
                        attachScrollFade(el, {
                          focusLabel: () => t("thread.worktreeSetup.regionLabel"),
                        });
                    }}
                    icon={
                      <CircleExclamationPoint size={15} strokeWidth={1.85} aria-hidden="true" />
                    }
                    title={state().title}
                    badge={state().badge ?? undefined}
                    badgeDanger
                    detail={state().detail ?? undefined}
                    meta={failedMeta()}
                    actions={cardActions()}
                  >
                    <ErrorBanner message={setup.rerunError()} />
                    <Show when={expandable()}>
                      {renderLog(state, {
                        disclosureClass: styles.logDisclosure,
                        logClass: styles.cardLog,
                      })}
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
                  aria-label={t("thread.worktreeSetup.regionLabel")}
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
                          aria-label={
                            setup.expanded()
                              ? t("thread.worktreeSetup.hideLog")
                              : t("thread.worktreeSetup.showLog")
                          }
                          data-tooltip={
                            setup.expanded()
                              ? t("thread.worktreeSetup.hideLog")
                              : t("thread.worktreeSetup.showLog")
                          }
                          onClick={() => setup.setExpanded((v) => !v)}
                        >
                          <DisclosureChevron down open={setup.expanded()} class={styles.chevron} />
                        </Button>
                      </Show>
                      <Show when={state().status !== "running"}>
                        <Button
                          icon
                          size="xs"
                          aria-label={t("thread.worktreeSetup.dismissLabel")}
                          data-tooltip={t("thread.worktreeSetup.dismiss")}
                          onClick={setup.dismiss}
                        >
                          <X size={14} strokeWidth={1.85} />
                        </Button>
                      </Show>
                    </div>
                    <ErrorBanner class={styles.error} message={setup.rerunError()} />
                  </div>

                  <div class={styles.logSlot}>
                    {renderLog(state, {
                      disclosureClass: `${styles.logDisclosure} ${styles.bannerLogDisclosure}`,
                      logClass: styles.bannerLog,
                    })}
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

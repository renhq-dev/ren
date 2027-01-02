import { createMemo, Show } from "solid-js";
import { asHostId, type HostIdInput } from "../../lib/daemon/hostRef";
import { t } from "../../lib/i18n/runtime";
import {
  blockRepeatedEnter,
  ignoreHeldKey,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import { bindObserver } from "../../lib/interaction/reactive";
import { Keyed } from "../../lib/keyed";
import {
  cleanSetupLog,
  type WorktreeSetupState,
  type WorktreeSetupStore,
} from "../../lib/locations/worktreeSetup";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { createDelayedPending } from "../../lib/pending";
import { HostTag } from "../shared/EntityTags";
import { StatusDot, type StatusDotTone } from "../ui/StatusDot";
import { Button } from "../ui/Button";
import { DiagnosticBlock } from "../ui/Callout";
import { DialogFooter } from "../ui/DialogFooter";
import { Pill } from "../ui/Pill";
import { ReadingDialog, ReadingHeader } from "../ui/ReadingDialog";
import { ErrorBanner } from "../ui/Notice";
import { InlineLoading } from "../ui/EmptyPane";
import styles from "./WorktreeSetupDialog.module.css";

interface WorktreeSetupDialogProps {
  open: boolean;
  setup: WorktreeSetupStore;
  worktreeName?: string | null;
  hostId?: HostIdInput | null | undefined;
  remote?: boolean | undefined;
  isMobile: boolean;
  byKeyboard?: boolean;
  getReturnFocusEl?: () => HTMLElement | null;
  onClose: () => void;
}

const COMMAND_DOT_TONE: Partial<Record<string, StatusDotTone>> = {
  failed: "danger",
  completed: "success",
};

function statusMeta(status: WorktreeSetupState["status"], state: () => WorktreeSetupState) {
  if (status === "running") {
    return (
      <Pill size="xs" tone="accent">
        <StatusDot pulse="live" />
        {t("thread.worktreeSetup.running")}
      </Pill>
    );
  }
  if (status === "completed") {
    return (
      <Pill size="xs" tone="success">
        {t("rightSidebar.location.setupFinished")}
      </Pill>
    );
  }
  if (status === "failed" && state().badge) {
    return (
      <Pill size="xs" tone="danger">
        {state().badge}
      </Pill>
    );
  }
  if (status === "blocked" && state().compactBadge) {
    return (
      <Pill
        size="xs"
        tone="warn"
        class={styles.headerPill}
        translate="no"
        tabindex={state().badge && state().compactBadge !== state().badge ? 0 : undefined}
        data-tooltip={state().badge ?? undefined}
        data-tooltip-overflow={state().compactBadge === state().badge ? "true" : undefined}
      >
        <span class={styles.headerPillText}>{state().compactBadge}</span>
      </Pill>
    );
  }
  return undefined;
}

export function WorktreeSetupDialog(props: WorktreeSetupDialogProps) {
  const startingSlow = createDelayedPending(() => props.setup.starting());
  const onClose = createMemo(() => props.onClose);

  bindObserver(
    () => (props.open ? props.setup : false),
    (setup) => {
      setup.refreshBlockedConfig();
    },
  );

  return (
    <ReadingDialog
      kind="transcript"
      when={props.open ? props.setup.state() : null}
      sheet={props.isMobile}
      byKeyboard={props.byKeyboard}
      aria-label={t("thread.worktreeSetup.regionLabel")}
      data-host-id={props.hostId ?? (props.remote ? undefined : "")}
      data-worktree-setup-dialog=""
      offline={{ hostId: () => props.hostId ?? null }}
      returnFocus={props.getReturnFocusEl}
      onClose={() => onClose()()}
    >
      {(state) => {
        const status = createMemo(() => state().status);
        const isBlocked = createMemo(() => status() === "blocked");
        const blockedConfig = () => props.setup.blockedConfig();
        const blockedCommands = () => state().blockedCommands;
        const name = createMemo(() => props.worktreeName?.trim());

        return (
          <>
            <ReadingHeader
              title={state().title}
              subtitle={name() || undefined}
              meta={
                <>
                  {statusMeta(status(), state)}
                  <Show when={props.hostId}>{(id) => <HostTag hostId={asHostId(id())} />}</Show>
                </>
              }
              closeLabel={t("thread.worktreeSetup.closeLabel")}
              onClose={() => onClose()()}
            />
            <div class={styles.bodyFrame}>
              <div
                ref={scrollFadeRef()}
                class={`${styles.body} ${!isBlocked() ? styles.bodySafeBottom : ""}`}
                tabindex={0}
                role="region"
                aria-label={t("thread.worktreeSetup.logLabel")}
              >
                <div class={styles.column}>
                  <Show when={isBlocked()}>
                    <Show when={state().detail}>
                      {(detail) => <p class={styles.detail}>{detail()}</p>}
                    </Show>
                    <Show when={state().badge}>
                      {(source) => (
                        <p class={styles.sourceProvenance} data-selectable="true" translate="no">
                          {source()}
                        </p>
                      )}
                    </Show>
                    <p class={styles.sectionLabel}>{t("thread.worktreeSetup.commandsSource")}</p>
                    <Show
                      when={blockedCommands().length > 0}
                      fallback={
                        <>
                          <Show when={blockedConfig().kind === "loading"}>
                            <InlineLoading label={t("thread.worktreeSetup.loadingCommands")} />
                          </Show>
                          <Show when={blockedConfig().kind === "ready"}>
                            <p class={styles.emptyCommands}>
                              {t("thread.worktreeSetup.noCommands")}
                            </p>
                          </Show>
                          <Show when={blockedConfig().kind === "unavailable"}>
                            <ErrorBanner
                              message={(() => {
                                const config = blockedConfig();
                                const reason = config.kind === "unavailable" ? config.reason : null;
                                return reason
                                  ? [t("thread.worktreeSetup.commandsUnavailable"), reason].join(
                                      " ",
                                    )
                                  : t("thread.worktreeSetup.commandsUnavailable");
                              })()}
                            />
                          </Show>
                        </>
                      }
                    >
                      <ul class={styles.blockedCommands} data-selectable="true">
                        <Keyed
                          each={blockedCommands().map((command, index) => ({ index, command }))}
                          by={(entry) => String(entry.index)}
                        >
                          {(entry) => (
                            <li class={styles.blockedCommand}>
                              <code class={styles.commandText} translate="no">
                                {entry().command}
                              </code>
                            </li>
                          )}
                        </Keyed>
                      </ul>
                    </Show>
                    <ErrorBanner message={props.setup.rerunError()} />
                  </Show>

                  <Show when={!isBlocked()}>
                    <Show when={status() === "failed" && state().detail}>
                      <p class={styles.detail}>{state().detail}</p>
                    </Show>
                    <Show when={state().commands.length > 0}>
                      <div class={styles.commandList}>
                        <Keyed each={state().commands} by={(command) => String(command.index)}>
                          {(command) => (
                            <div class={styles.command}>
                              <div class={styles.commandHeader}>
                                <span class={styles.commandGlyph}>
                                  <Show
                                    when={command().status === "running"}
                                    fallback={
                                      <StatusDot
                                        tone={COMMAND_DOT_TONE[command().status] ?? "neutral"}
                                        data-status={command().status}
                                      />
                                    }
                                  >
                                    <StatusDot
                                      pulse="live"
                                      role="status"
                                      aria-hidden={false}
                                      aria-label={t("thread.worktreeSetup.running")}
                                    />
                                  </Show>
                                </span>
                                <code
                                  class={styles.commandText}
                                  data-selectable="true"
                                  translate="no"
                                >
                                  {command().command}
                                </code>
                                <Show when={command().status === "failed"}>
                                  <Pill size="xs" tone="danger">
                                    {(() => {
                                      const code = command().exitCode;
                                      return code === null
                                        ? t("thread.worktreeSetup.failed")
                                        : t("thread.worktreeSetup.exitCode", {
                                            code: String(code),
                                          });
                                    })()}
                                  </Pill>
                                </Show>
                              </div>
                              <Show when={cleanSetupLog(command().log)}>
                                {(log) => (
                                  <div class={styles.outputWell}>
                                    <pre
                                      class={styles.output}
                                      data-selectable="true"
                                      translate="no"
                                    >
                                      {log()}
                                    </pre>
                                  </div>
                                )}
                              </Show>
                            </div>
                          )}
                        </Keyed>
                      </div>
                    </Show>
                    <Show
                      when={
                        status() === "running" && state().commands.length === 0 && !state().error
                      }
                    >
                      <p class={styles.detail} role="status">
                        {t("locations.setup.runningTitle")}
                      </p>
                    </Show>
                    <Show when={state().error}>
                      {(error) => <DiagnosticBlock>{error()}</DiagnosticBlock>}
                    </Show>
                  </Show>
                </div>
              </div>
            </div>
            <Show when={state().canRun}>
              <DialogFooter>
                <Button
                  variant="primary"
                  size="sm"
                  aria-disabled={props.setup.starting() ? "true" : undefined}
                  aria-busy={props.setup.starting() ? "true" : undefined}
                  pending={startingSlow()}
                  onKeyDown={(e) => {
                    blockRepeatedEnter(e);
                  }}
                  onClick={(e) => {
                    if (props.setup.starting()) return;
                    if (isKeyboardActivation(e)) ignoreHeldKey();
                    void props.setup.rerun();
                  }}
                >
                  {t("thread.worktreeSetup.run")}
                </Button>
              </DialogFooter>
            </Show>
          </>
        );
      }}
    </ReadingDialog>
  );
}

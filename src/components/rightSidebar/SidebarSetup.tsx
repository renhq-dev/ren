import { ownedRef } from "../../lib/ownedRef";
import { createMemo, Match, Show, Switch } from "solid-js";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import Terminal from "@lucide/solid/icons/terminal";
import X from "@lucide/solid/icons/x";
import { t } from "../../lib/i18n/runtime";
import {
  blockRepeatedEnter,
  ignoreHeldKey,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import type { WorktreeSetupState, WorktreeSetupStore } from "../../lib/locations/worktreeSetup";
import { conciseTooltip } from "../../lib/threads/rightSidebarView";
import { createDelayedPending } from "../../lib/pending";
import { StatusDot } from "../ui/StatusDot";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { Pill } from "../ui/Pill";
import { ErrorBanner } from "../ui/Notice";
import type { RightSidebarActions } from "./RightSidebar";
import styles from "./RightSidebar.module.css";

export function SidebarSetup(props: {
  setup: WorktreeSetupState | null;
  expanded: boolean;
  store: Pick<WorktreeSetupStore, "starting" | "rerunError" | "dismiss" | "rerun"> | undefined;
  onOpen: RightSidebarActions["onOpenSetup"];
  recoverFocus: (departed: HTMLElement | undefined, prefer: HTMLElement | null) => void;
}) {
  const worktreeSetup = createMemo(() => props.store);
  const onOpen = createMemo(() => props.onOpen);
  const recoverFocus = createMemo(() => props.recoverFocus);
  const setupStarting = createMemo(() =>
    props.setup ? (worktreeSetup()?.starting() ?? false) : false,
  );
  const setupStartingSlow = createDelayedPending(setupStarting);
  const setupRerunError = createMemo(() =>
    props.setup ? (worktreeSetup()?.rerunError() ?? null) : null,
  );
  let setupCardEl: HTMLDivElement | undefined;
  let setupRowEl: HTMLButtonElement | undefined;
  let setupCardOwnedFocus = false;
  let setupRowOwnedFocus = false;

  const foldSetupCard = () => {
    const card = setupCardEl;
    const owned = Boolean(card?.contains(document.activeElement)) || setupCardOwnedFocus;
    setupCardOwnedFocus = false;
    worktreeSetup()?.dismiss();
    if (owned) recoverFocus()(card, setupRowEl ?? null);
  };

  return (
    <Show when={props.setup}>
      {(setup) => (
        <Show
          when={props.expanded}
          fallback={
            <BaseButton
              ref={ownedRef<HTMLButtonElement>((el) => {
                setupRowEl = el;
                return () => {
                  const hadFocus = el.contains(document.activeElement) || setupRowOwnedFocus;
                  setupRowOwnedFocus = false;
                  if (setupRowEl === el) setupRowEl = undefined;
                  if (hadFocus) {
                    recoverFocus()(
                      el,
                      setupCardEl?.querySelector<HTMLElement>("[data-worktree-setup-trigger]") ??
                        null,
                    );
                  }
                };
              })}
              class={styles.navRow}
              data-worktree-setup-row={setup().status}
              data-worktree-setup-trigger=""
              onFocusIn={() => {
                setupRowOwnedFocus = true;
              }}
              onFocusOut={(e) => {
                const next = e.relatedTarget;
                if (!(next instanceof Node) || !setupRowEl?.contains(next)) {
                  setupRowOwnedFocus = false;
                }
              }}
              onClick={(e) => {
                onOpen()?.(e.currentTarget, isKeyboardActivation(e));
              }}
            >
              <span class={styles.gitLead}>
                <span class={styles.gitIcon} aria-hidden="true">
                  <Switch fallback={<Terminal size={14} strokeWidth={1.85} aria-hidden="true" />}>
                    <Match when={setup().status === "running"}>
                      <StatusDot pulse="live" />
                    </Match>
                    <Match when={setup().status === "failed"}>
                      <StatusDot tone="danger" />
                    </Match>
                    <Match when={setup().status === "blocked"}>
                      <StatusDot tone="warn" />
                    </Match>
                  </Switch>
                </span>
                <span class={styles.gitLabel}>
                  {setup().status === "running"
                    ? t("rightSidebar.location.settingUp")
                    : t("rightSidebar.location.setup")}
                </span>
              </span>
              <span class={styles.setupMetaGroup}>
                <Show
                  when={
                    setup().status === "running"
                      ? setup().detail
                      : setup().status === "completed"
                        ? t("rightSidebar.location.setupFinished")
                        : setup().status === "failed"
                          ? t("locations.setup.failedBadge")
                          : t("rightSidebar.location.setupBlocked")
                  }
                >
                  {(meta) => (
                    <span
                      class={`${styles.gitMetaText} ${
                        setup().status === "running" ? styles.setupMetaMono : ""
                      }`}
                      translate={setup().status === "running" ? "no" : undefined}
                      data-tooltip={conciseTooltip(meta())}
                      data-tooltip-overflow="true"
                    >
                      {meta()}
                    </span>
                  )}
                </Show>
                <span class={styles.navTrailing}>
                  <ChevronRight
                    size={13}
                    strokeWidth={1.85}
                    class={`${styles.navArrow ?? ""} ${styles.navChevron ?? ""}`}
                    aria-hidden="true"
                  />
                </span>
              </span>
            </BaseButton>
          }
        >
          <div
            ref={ownedRef<HTMLDivElement>((el) => {
              setupCardEl = el;
              return () => {
                const hadFocus = el.contains(document.activeElement) || setupCardOwnedFocus;
                setupCardOwnedFocus = false;
                if (setupCardEl === el) setupCardEl = undefined;
                if (hadFocus) {
                  recoverFocus()(el, setupRowEl ?? null);
                }
              };
            })}
            class={styles.setupCard}
            data-worktree-setup-card={setup().status}
            data-tone={setup().status === "failed" ? "danger" : "warn"}
            onFocusIn={() => {
              setupCardOwnedFocus = true;
            }}
            onFocusOut={(e) => {
              const next = e.relatedTarget;
              if (!(next instanceof Node) || !setupCardEl?.contains(next)) {
                setupCardOwnedFocus = false;
              }
            }}
          >
            <div class={styles.setupCardHeader}>
              <div class={styles.setupCardTitleWrap}>
                <StatusDot
                  tone={setup().status === "failed" ? "danger" : "warn"}
                  class={styles.setupCardDot}
                />
                <span class={styles.setupCardTitle}>
                  {setup().status === "failed"
                    ? t("rightSidebar.location.setupFailed")
                    : t("locations.setup.blockedTitle")}
                </span>
              </div>
              <div class={styles.setupCardTrailing}>
                <Show when={setup().compactBadge}>
                  {(badge) => (
                    <Pill
                      size="xs"
                      tone={setup().status === "failed" ? "danger" : "warn"}
                      class={styles.setupCardBadge}
                      translate={setup().status === "blocked" ? "no" : undefined}
                      tabindex={
                        setup().status === "blocked" && setup().badge && badge() !== setup().badge
                          ? 0
                          : undefined
                      }
                      data-tooltip-overflow={badge() === setup().badge ? "true" : undefined}
                      data-tooltip={
                        setup().status === "blocked" ? (setup().badge ?? undefined) : undefined
                      }
                    >
                      <span class={styles.setupCardBadgeText}>{badge()}</span>
                    </Pill>
                  )}
                </Show>
                <Button
                  icon
                  size="xs"
                  variant="ghost"
                  class={styles.setupCardDismiss}
                  aria-label={t("thread.worktreeSetup.dismissLabel")}
                  data-tooltip={t("thread.worktreeSetup.dismiss")}
                  onClick={foldSetupCard}
                >
                  <X size={13} strokeWidth={1.85} />
                </Button>
              </div>
            </div>
            <Show
              when={
                setup().previewCommand ??
                (setup().status === "blocked"
                  ? (setup().badge ?? t("thread.worktreeSetup.commandsSource"))
                  : null)
              }
            >
              {(preview) => (
                <div class={styles.setupPreview}>
                  <span
                    class={styles.setupPreviewCode}
                    data-selectable="true"
                    data-tooltip={conciseTooltip(preview())}
                    data-tooltip-overflow="true"
                  >
                    <Show when={setup().previewCommand || setup().badge} fallback={preview()}>
                      <code translate="no">{preview()}</code>
                    </Show>
                  </span>
                </div>
              )}
            </Show>
            <Show when={setup().status === "blocked"}>
              <ErrorBanner message={setupRerunError()} />
            </Show>
            <div class={styles.setupCardActions}>
              <Button
                variant="secondary"
                size="sm"
                class={styles.setupActionBtn}
                data-worktree-setup-trigger=""
                onClick={(e) => {
                  onOpen()?.(e.currentTarget, isKeyboardActivation(e));
                }}
              >
                {setup().status === "failed"
                  ? t("rightSidebar.location.viewLog")
                  : t("rightSidebar.location.inspect")}
              </Button>
              <Show when={setup().canRun}>
                <Button
                  variant="primary"
                  size="sm"
                  class={styles.setupActionBtn}
                  aria-disabled={setupStarting() ? "true" : undefined}
                  aria-busy={setupStarting() ? "true" : undefined}
                  pending={setupStartingSlow()}
                  onKeyDown={(e) => {
                    blockRepeatedEnter(e);
                  }}
                  onClick={(e) => {
                    if (setupStarting()) return;
                    if (isKeyboardActivation(e)) ignoreHeldKey();
                    void worktreeSetup()?.rerun();
                  }}
                >
                  {t("thread.worktreeSetup.run")}
                </Button>
              </Show>
            </div>
          </div>
        </Show>
      )}
    </Show>
  );
}

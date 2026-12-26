import { createMemo, ErrorBoundary, lazy, onCleanup, Show, Suspense, useContext } from "solid-js";
import type { RenAgent, RenAgentQueueItem } from "@ren/client";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Clock from "lucide-solid/icons/clock";
import Ellipsis from "lucide-solid/icons/ellipsis";
import Pencil from "lucide-solid/icons/pencil";
import Play from "lucide-solid/icons/play";
import X from "lucide-solid/icons/x";
import { parseWakeMessageId } from "@ren/protocol/ren/pr-watch";
import { stripMentionIdsForDisplay } from "../../lib/composer/mentions";
import { t } from "../../lib/i18n/runtime";
import {
  canRoundTripEdit,
  describeQueueAttachment,
  queuedThreadMessage,
} from "../../lib/composer/queue";
import {
  createQueueBarController,
  type QueueBarQueue,
} from "../../lib/composer/queueBarController";
import { keyQueueAttachments } from "../../lib/composer/threadQueue";
import type { DaemonConnState, RenDaemonClient } from "../../lib/daemon/daemon";
import { hostIdFromKey, isRemoteHostKey, PrimaryHostContext } from "../../lib/daemon/hostRef";
import {
  catalogDisabledBaseHarnesses,
  type RegisteredAlternateAccount,
} from "../../lib/harnesses/accountRegistry";
import {
  formatTargetDisplayText,
  resolveModelBrand,
  resolveModelIconLabel,
  resolveTargetDisplay,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import { ignoreHeldKey } from "../../lib/interaction/heldEnter";
import { blockRepeatedEnter, isKeyboardActivation } from "../../lib/interaction/keyGuards";
import { placeMenu } from "../../lib/interaction/placement";
import { Keyed } from "../../lib/keyed";
import { isAbsoluteFsPath } from "../../lib/links";
import { imageZoomLabel, videoPlayLabel } from "../../lib/media/lightboxGallery";
import { glassSheen } from "../../lib/motion/glassSheen";
import { createDelayedPending } from "../../lib/pending";
import { createSenderModel } from "../../lib/threads/senderLookup";
import { formatThreadMessageText, type ThreadMessage } from "../../lib/timeline/timeline";
import {
  formatThreadMessageVerb,
  threadMessagePreview,
  threadSenderName,
} from "../../lib/timeline/turnCards";
import { AccountTag } from "../ui/AccountTag";
import { ArmedButton, useArmAnnouncement } from "../ui/ArmedButton";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { FileChip } from "../ui/FileChip";
import { HarnessIcon } from "../ui/HarnessIcon";
import { LinkPreview } from "../ui/LinkPreview";
import { MenuPopover } from "../ui/MenuPopover";
import rows from "../ui/MenuRows.module.css";
import { ModelIcon } from "../ui/ModelIcon";
import { Pill } from "../ui/Pill";
import { ThreadLink } from "../ui/ThreadLink";
import styles from "./QueueBar.module.css";

const QueuedPrWake = lazy(() =>
  import("../timeline/PrWatchRows").then((m) => ({ default: m.QueuedPrWake })),
);

export interface QueueBarProps {
  client: RenDaemonClient | null;
  clientEpoch: number;
  threadId: string | null;
  threads: readonly RenAgent[];
  connState: DaemonConnState;
  locked?: boolean;
  queue: QueueBarQueue;
  harnessCatalog?: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly RegisteredAlternateAccount[] | undefined;
}

function isDispatching(item: RenAgentQueueItem): boolean {
  return item.state === "dispatching";
}

function queueCue(item: RenAgentQueueItem): string {
  if (isDispatching(item)) return t("composer.queue.sending");
  return item.held ? t("composer.queue.held") : t("composer.queue.afterTurn");
}

function QueuedThreadMessage(props: {
  message: ThreadMessage;
  client: RenDaemonClient | null;
  threads: readonly RenAgent[];
  catalog: readonly HarnessCatalogEntry[];
}) {
  const sender = createMemo(() => {
    const id = props.message.senderId;
    return id ? props.threads.find((thread) => thread.id === id) : undefined;
  });
  const senderModel = createSenderModel(
    () => props.client,
    () => props.message.senderId,
    () => props.threads,
  );
  const name = () => threadSenderName(props.message, sender(), senderModel()?.title);
  const preview = createMemo(() => threadMessagePreview(formatThreadMessageText(props.message)));
  return (
    <div class={styles.threadMessage} data-context-scope="">
      <span class={styles.threadMessageIcon} aria-hidden="true">
        <Show
          when={senderModel()}
          fallback={<ModelIcon brand="generic" label={name()} size={13} monochrome />}
        >
          {(model) => (
            <ModelIcon
              brand={resolveModelBrand(model().model, model().provider)}
              label={resolveModelIconLabel(props.catalog, model().provider, model().model)}
              size={13}
            />
          )}
        </Show>
      </span>
      <div class={styles.threadMessageContent}>
        <div class={styles.threadMessageHead}>
          <Show
            when={props.message.senderId}
            fallback={
              <span
                class={styles.threadMessageSender}
                data-tooltip={name()}
                data-tooltip-overflow="true"
              >
                {name()}
              </span>
            }
          >
            {(id) => (
              <ThreadLink
                threadId={id()}
                data-host-id=""
                label={name()}
                truncate
                class={styles.threadMessageSenderLink}
              />
            )}
          </Show>
          <span class={styles.threadMessageVerb} data-event={props.message.event}>
            {formatThreadMessageVerb(props.message.event)}
          </span>
        </div>
        <Show when={preview()}>
          <span class={styles.threadMessagePreview}>{preview()}</span>
        </Show>
      </div>
    </div>
  );
}

export function QueueBar(props: QueueBarProps) {
  const primaryHostId = useContext(PrimaryHostContext);
  const ctrl = createQueueBarController({
    client: () => props.client,
    clientEpoch: () => props.clientEpoch,
    threadId: () => props.threadId,
    connState: () => props.connState,
    locked: () => Boolean(props.locked),
    queue: () => props.queue,
    ghostClass: styles.ghost ?? "",
  });

  useArmAnnouncement(
    () => {
      const menu = ctrl.rowMenu();
      return Boolean(menu && ctrl.removal.isArmed(menu.id));
    },
    () => t("composer.queue.confirmRemove"),
  );

  return (
    <>
      <Show when={ctrl.mounted()}>
        <div
          ref={(el) => {
            ctrl.setZoneEl(el);
            onCleanup(() => ctrl.clearZoneEl(el));
          }}
          class={`${styles.zone} ${props.queue.items().length === 0 ? styles.zoneEmpty : ""}`}
          style={{
            height:
              ctrl.deck().expanded && ctrl.lockedHeight() !== null
                ? `${ctrl.lockedHeight()}px`
                : undefined,
          }}
          data-peek-count={ctrl.deck().peekCount > 0 ? String(ctrl.deck().peekCount) : undefined}
          data-expanded={ctrl.deck().expanded ? "true" : undefined}
          data-locked={ctrl.locked() ? "true" : undefined}
          onKeyDown={ctrl.onZoneKeyDown}
        >
          <div
            ref={(el) => {
              ctrl.setBarEl(el);
              onCleanup(() => ctrl.clearBarEl(el));
            }}
            class={styles.surface}
          >
            <div
              ref={(el) => {
                ctrl.setGhostLayerEl(el);
                onCleanup(() => ctrl.clearGhostLayerEl(el));
              }}
              class={styles.ghostLayer}
              aria-hidden="true"
            />
            <Show when={ctrl.deck().expanded}>
              <div class={styles.deckBar}>
                <Button
                  ref={(el) => {
                    ctrl.setCollapseBtnEl(el);
                    glassSheen(el);
                    onCleanup(() => ctrl.clearCollapseBtnEl(el));
                  }}
                  size="sm"
                  variant="ghost"
                  class={styles.deckToggle}
                  aria-expanded="true"
                  onClick={(e) => ctrl.collapseDeck(isKeyboardActivation(e))}
                >
                  {t("composer.queue.collapseStack", { count: ctrl.deck().total })}
                </Button>
              </div>
            </Show>
            <div
              ref={ctrl.bindListEl}
              class={`${styles.list} ${ctrl.deck().expanded ? styles.listExpanded : ""}`}
            >
              <Keyed each={ctrl.deck().cards} by={(entry) => entry.item.id}>
                {(entry) => {
                  const item = () => entry().item;
                  const depth = () => entry().depth;
                  const isPeek = () => entry().isPeek;
                  const isFront = () => entry().isFront;
                  const isInteractiveFront = () => ctrl.deck().collapsed && isFront();
                  const displayText = () => stripMentionIdsForDisplay(item().text, props.threads);
                  const rowAction = () => props.queue.actionFor(item().id);
                  const busy = () =>
                    ctrl.isOffline() ||
                    rowAction() !== null ||
                    isDispatching(item()) ||
                    props.queue.isPending(item().id);
                  const threadMessage = createMemo(() =>
                    queuedThreadMessage(item(), hostIdFromKey(props.threadId), primaryHostId()),
                  );
                  const removeArmed = () => ctrl.removal.isArmed(item().id);
                  const removePending = () => rowAction() === "remove";
                  const rowSlow = createDelayedPending(() => rowAction() !== null);
                  const prWake = createMemo(() => parseWakeMessageId(item().id) !== null);
                  const switchTarget = createMemo(() => {
                    const sw = item().providerSwitch;
                    if (!sw) return null;
                    const catalog = props.harnessCatalog ?? [];
                    const accounts = props.alternateAccounts;
                    return resolveTargetDisplay({
                      harnessId: sw.provider,
                      modelId: sw.model,
                      catalog,
                      alternateAccounts: accounts,
                      disabledBaseHarnesses:
                        accounts && props.harnessCatalog
                          ? catalogDisabledBaseHarnesses(catalog, accounts)
                          : undefined,
                    });
                  });
                  const editable = () =>
                    !threadMessage() &&
                    !prWake() &&
                    canRoundTripEdit(
                      isDispatching(item()) ? { ...item(), state: "queued" } : item(),
                    );
                  const canSendNow = () => item().id === ctrl.leadId();
                  const hasText = () => item().text.trim().length > 0;
                  const attachments = createMemo(() => keyQueueAttachments(item().attachments));
                  return (
                    <div
                      class={`${styles.card} ${isInteractiveFront() ? styles.cardInteractive : ""}`}
                      data-flip-key={item().id}
                      data-front={ctrl.deck().collapsed && isFront() ? "true" : undefined}
                      data-peek={isPeek() ? String(depth()) : undefined}
                      aria-hidden={isPeek() ? "true" : undefined}
                      inert={isPeek()}
                      onClick={(e) => ctrl.onCardClick(e, isInteractiveFront())}
                    >
                      <span class={styles.glass} aria-hidden="true" />
                      <span
                        ref={(el) => glassSheen(el)}
                        class={styles.cardRim}
                        aria-hidden="true"
                      />
                      <Show when={isInteractiveFront() && !ctrl.locked()}>
                        <BaseButton
                          ref={(el) => {
                            ctrl.setDeckHitEl(el);
                            onCleanup(() => ctrl.clearDeckHitEl(el));
                          }}
                          class={styles.deckHit}
                          aria-expanded="false"
                          aria-label={t("composer.queue.showAll", { count: ctrl.deck().total })}
                          onClick={(e) => {
                            e.stopPropagation();
                            ctrl.expandDeck(isKeyboardActivation(e));
                          }}
                        />
                      </Show>
                      <div
                        class={`${styles.row} ${threadMessage() ? styles.rowThreadMessage : ""}`}
                      >
                        <Clock
                          size={13}
                          strokeWidth={1.85}
                          class={styles.cueIcon ?? ""}
                          aria-hidden="true"
                        />
                        <span class={styles.cue}>{queueCue(item())}</span>
                        <div class={styles.content}>
                          <Show when={isInteractiveFront()}>
                            <Pill size="sm" tone="accent" aria-hidden="true">
                              {ctrl.deck().total}
                            </Pill>
                          </Show>
                          <Show when={threadMessage()}>
                            {(message) => (
                              <QueuedThreadMessage
                                message={message()}
                                client={props.client}
                                threads={props.threads}
                                catalog={props.harnessCatalog ?? []}
                              />
                            )}
                          </Show>
                          <Show when={prWake()}>
                            <ErrorBoundary fallback={null}>
                              <Suspense>
                                <QueuedPrWake
                                  messageId={item().id}
                                  hostId={hostIdFromKey(props.threadId)}
                                />
                              </Suspense>
                            </ErrorBoundary>
                          </Show>
                          <Show when={!threadMessage() && switchTarget()}>
                            {(target) => (
                              <Pill
                                size="sm"
                                tone="neutral"
                                class={styles.switchTag}
                                data-queued-switch=""
                              >
                                <HarnessIcon
                                  brand={target().harnessBrand}
                                  label={target().harnessLabel}
                                  size={12}
                                  class={styles.switchIcon}
                                />
                                <span class={styles.switchLabel} translate="no">
                                  {formatTargetDisplayText(
                                    { ...target(), accountTag: null },
                                    { harness: "always" },
                                  )}
                                </span>
                                <AccountTag label={target().accountTag} />
                              </Pill>
                            )}
                          </Show>
                          <Show when={attachments().length > 0}>
                            <div class={styles.attachments} data-lightbox-gallery="true">
                              <Keyed each={attachments()} by={(att) => att.key}>
                                {(att) => {
                                  const meta = createMemo(() =>
                                    describeQueueAttachment(
                                      att().attachment,
                                      isRemoteHostKey(props.threadId),
                                    ),
                                  );
                                  const brokenKey = () => `${item().id}:${att().key}`;
                                  const showThumb = createMemo(
                                    () =>
                                      meta().kind === "image" &&
                                      Boolean(meta().imageSrc) &&
                                      !ctrl.brokenImages()[brokenKey()],
                                  );
                                  const showVideo = createMemo(
                                    () => meta().kind === "video" && Boolean(meta().videoSrc),
                                  );
                                  const localVideoPath = createMemo(() => {
                                    const raw = att().attachment;
                                    return !isRemoteHostKey(props.threadId) &&
                                      raw.type === "uploaded_file" &&
                                      isAbsoluteFsPath(raw.path)
                                      ? raw.path
                                      : undefined;
                                  });
                                  const thumb = createMemo(() =>
                                    showThumb() ? (
                                      <img
                                        src={meta().imageSrc}
                                        alt={meta().label}
                                        data-zoomable="true"
                                        decoding="async"
                                        onError={() => ctrl.markBrokenImage(brokenKey())}
                                      />
                                    ) : undefined,
                                  );
                                  const videoThumb = createMemo(() =>
                                    showVideo() ? (
                                      <span class={styles.videoThumb} aria-hidden="true">
                                        <Play
                                          size={9}
                                          fill="currentColor"
                                          strokeWidth={0}
                                          class={styles.videoThumbIcon ?? ""}
                                        />
                                      </span>
                                    ) : undefined,
                                  );
                                  const tooltipOverflow = createMemo(() =>
                                    meta().title === meta().label ? "true" : undefined,
                                  );
                                  return (
                                    <Show
                                      when={showThumb()}
                                      fallback={
                                        <Show
                                          when={showVideo()}
                                          fallback={
                                            <FileChip
                                              compact
                                              class={styles.attachmentChip}
                                              kind={meta().kind}
                                              label={meta().label}
                                              data-tooltip={meta().title}
                                              data-tooltip-overflow={tooltipOverflow()}
                                            />
                                          }
                                        >
                                          <FileChip
                                            interactive
                                            compact
                                            class={styles.attachmentChip}
                                            kind="video"
                                            label={meta().label}
                                            thumb={videoThumb()}
                                            aria-label={videoPlayLabel(meta().label)}
                                            data-lightbox-video-src={meta().videoSrc}
                                            data-lightbox-video-label={meta().label}
                                            data-lightbox-video-path={localVideoPath()}
                                            data-tooltip={meta().title}
                                            data-tooltip-overflow={tooltipOverflow()}
                                          />
                                        </Show>
                                      }
                                    >
                                      <FileChip
                                        interactive
                                        compact
                                        class={styles.attachmentChip}
                                        kind={meta().kind}
                                        label={meta().label}
                                        thumb={thumb()}
                                        aria-label={imageZoomLabel(meta().label)}
                                        data-zoom-trigger="true"
                                        data-tooltip={meta().title}
                                        data-tooltip-overflow={tooltipOverflow()}
                                      />
                                    </Show>
                                  );
                                }}
                              </Keyed>
                            </div>
                          </Show>
                          <Show when={!threadMessage() && !prWake() && hasText()}>
                            <span class={styles.text}>{displayText()}</span>
                          </Show>
                        </div>
                        <div class={styles.actions} onClick={(e) => e.stopPropagation()}>
                          <Show when={editable()}>
                            <Button
                              icon
                              size="xs"
                              data-queue-action="edit"
                              class={`${styles.action} ${styles.wideOnly}`}
                              disabled={busy()}
                              pending={rowSlow() && rowAction() === "edit"}
                              onKeyDown={(e) => {
                                blockRepeatedEnter(e);
                              }}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
                                void props.queue.editItem(item());
                              }}
                              aria-label={t("composer.queue.editMessage")}
                              data-tooltip={t("composer.queue.edit")}
                            >
                              <Pencil size={13} strokeWidth={1.85} />
                            </Button>
                          </Show>
                          <Show when={canSendNow()}>
                            <Button
                              icon
                              size="xs"
                              data-queue-action="send-now"
                              class={styles.action}
                              disabled={busy()}
                              aria-busy={isDispatching(item()) || undefined}
                              onKeyDown={(e) => {
                                blockRepeatedEnter(e);
                              }}
                              onClick={(e) => {
                                e.stopPropagation();
                                ctrl.sendNow(item(), isKeyboardActivation(e));
                              }}
                              aria-label={t("composer.send.sendNow")}
                              data-tooltip={t("composer.send.sendNow")}
                            >
                              <ArrowUp size={14} strokeWidth={1.85} />
                            </Button>
                          </Show>
                          <ArmedButton
                            confirm={ctrl.removal}
                            armKey={item().id}
                            data-queue-action="remove"
                            icon={<X size={14} strokeWidth={1.85} />}
                            label={t("composer.attachments.remove")}
                            confirmLabel={t("composer.queue.confirmRemove")}
                            aria-label={t("composer.queue.removeFromQueue")}
                            disabled={busy() && !removePending()}
                            aria-disabled={removePending() ? "true" : undefined}
                            acting={removePending()}
                            pending={rowSlow() && removePending()}
                            class={`${styles.removeBtn} ${removeArmed() || removePending() ? "" : styles.action} ${editable() ? styles.wideOnly : ""}`}
                          />
                          <Show when={editable()}>
                            <Button
                              icon
                              size="xs"
                              data-queue-action="menu"
                              class={`${styles.action} ${styles.narrowOnly}`}
                              disabled={busy()}
                              pending={rowSlow() && rowAction() !== "sendNow"}
                              aria-haspopup="menu"
                              aria-expanded={ctrl.rowMenu()?.id === item().id}
                              aria-label={t("composer.queue.actionsLabel")}
                              data-tooltip={t("composer.queue.messageActions")}
                              onKeyDown={(e) => {
                                blockRepeatedEnter(e);
                              }}
                              onClick={(e) => {
                                e.stopPropagation();
                                ctrl.toggleRowMenu(
                                  item().id,
                                  e.currentTarget,
                                  isKeyboardActivation(e),
                                );
                              }}
                            >
                              <Ellipsis size={14} strokeWidth={1.85} />
                            </Button>
                          </Show>
                        </div>
                      </div>
                    </div>
                  );
                }}
              </Keyed>
            </div>
          </div>
          <LinkPreview root={ctrl.getBarEl} />
        </div>
      </Show>
      <MenuPopover
        when={ctrl.rowMenuItem()}
        anchor={() => ctrl.rowMenu()?.anchor}
        place={placeMenu}
        portal
        motion={ctrl.rowMenuMotion()}
        byKeyboard={Boolean(ctrl.rowMenu()?.byKeyboard)}
        initialFocus={ctrl.rowMenuFocus()}
        onClose={ctrl.closeRowMenu}
        class={styles.menu}
        data-blinking={ctrl.rowMenuBlink.isBlinking() ? "true" : undefined}
        aria-label={t("composer.queue.actionsLabel")}
        listRef={ctrl.setRowMenuEl}
      >
        {(target) => {
          const confirming = () =>
            ctrl.removal.isArmed(target().id) || ctrl.rowMenuBlink.blinkingKey() === "remove";
          return (
            <>
              <BaseButton
                role="menuitem"
                class={rows.row}
                onKeyDown={(e) => {
                  blockRepeatedEnter(e);
                }}
                onClick={(e) => {
                  if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
                  const chosen = target();
                  ctrl.closeRowMenu();
                  void props.queue.editItem(chosen);
                }}
              >
                <span class={rows.rowLeft}>
                  <Pencil
                    size={15}
                    strokeWidth={1.85}
                    class={rows.rowIcon ?? ""}
                    aria-hidden="true"
                  />
                  <span class={rows.rowLabel}>{t("composer.queue.edit")}</span>
                </span>
              </BaseButton>
              <BaseButton
                role="menuitem"
                data-arm={target().id}
                data-selected-blink={
                  ctrl.rowMenuBlink.blinkingKey() === "remove" ? "true" : undefined
                }
                class={`${rows.row} ${confirming() ? rows.rowDanger : ""}`}
                onKeyDown={(e) => {
                  blockRepeatedEnter(e);
                }}
                onClick={(e) => ctrl.pressMenuRemove(target().id, e)}
                onBlur={ctrl.removal.blur}
              >
                <span class={rows.rowLeft}>
                  <X
                    size={15}
                    strokeWidth={1.85}
                    class={(confirming() ? "" : rows.rowIcon) ?? ""}
                    aria-hidden="true"
                  />
                  <span class={rows.rowLabel}>
                    {confirming()
                      ? t("composer.queue.confirmRemove")
                      : t("composer.attachments.remove")}
                  </span>
                </span>
              </BaseButton>
            </>
          );
        }}
      </MenuPopover>
    </>
  );
}

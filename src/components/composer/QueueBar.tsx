import { createMemo, Errored, lazy, Show, Loading, useContext } from "solid-js";
import type { RenAgent, RenAgentQueueItem } from "@ren/client";
import ArrowUp from "@lucide/solid/icons/arrow-up";
import Clock from "@lucide/solid/icons/clock";
import Ellipsis from "@lucide/solid/icons/ellipsis";
import Pencil from "@lucide/solid/icons/pencil";
import Play from "@lucide/solid/icons/play";
import X from "@lucide/solid/icons/x";
import { workflowWakeId } from "../../lib/workflows/workflow";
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
  queueSwitchTarget,
  type QueueBarQueue,
} from "../../lib/composer/queueBarController";
import { keyQueueAttachments } from "../../lib/composer/threadQueue";
import type { AccessorValues } from "../../lib/interaction/reactive";
import { hostIdFromKey, isRemoteHostKey, PrimaryHostContext } from "../../lib/daemon/hostRef";
import type { RegisteredAlternateAccount } from "../../lib/harnesses/accountRegistry";
import {
  formatTargetDisplayText,
  resolveModelBrand,
  resolveModelIconLabel,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import {
  blockRepeatedEnter,
  ignoreHeldKey,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import { placeMenu } from "../../lib/interaction/placement";
import { Keyed } from "../../lib/keyed";
import { isAbsoluteFsPath } from "../../lib/links";
import { imageZoomLabel, videoPlayLabel } from "../../lib/media/mediaViewerGallery";
import { glassSheen, glassSheenRef } from "../../lib/motion/glassSheen";
import { ownedRef } from "../../lib/ownedRef";
import { createDelayedPending } from "../../lib/pending";
import { createSenderModel } from "../../lib/threads/senderLookup";
import { formatThreadMessageText, type ThreadMessage } from "../../lib/timeline/timeline";
import {
  formatThreadMessageVerb,
  threadMessagePreview,
  threadSenderName,
} from "../../lib/timeline/turnCards";
import { AccountTag } from "../ui/AccountTag";
import { ArmedButton } from "../ui/ArmedButton";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { FileChip } from "../ui/FileChip";
import { HarnessIcon } from "../ui/HarnessIcon";
import { MenuPopover } from "../ui/MenuPopover";
import rows from "../ui/MenuRows.module.css";
import { ModelIcon } from "../ui/ModelIcon";
import { Pill } from "../ui/Pill";
import { ThreadLink } from "../ui/ThreadLink";
import styles from "./QueueBar.module.css";

const QueuedWorkflow = lazy(() =>
  import("../timeline/WorkflowRow").then((m) => ({ default: m.QueuedWorkflow })),
);
const QueuedPrWake = lazy(() =>
  import("../timeline/PrWatchRows").then((m) => ({ default: m.QueuedPrWake })),
);

type QueueBarOptions = Parameters<typeof createQueueBarController>[0];

export interface QueueBarProps extends AccessorValues<
  QueueBarOptions,
  "client" | "clientEpoch" | "threadId" | "connState"
> {
  threads: readonly RenAgent[];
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

function QueuedThreadMessage(
  props: Pick<QueueBarProps, "client" | "threads"> & {
    message: ThreadMessage;
    catalog: readonly HarnessCatalogEntry[];
  },
) {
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
                hostId={hostIdFromKey(id())}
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
  const queue = createMemo(() => props.queue);
  const ctrl = createQueueBarController({
    client: () => props.client,
    clientEpoch: () => props.clientEpoch,
    threadId: () => props.threadId,
    connState: () => props.connState,
    locked: () => Boolean(props.locked),
    queue,
    ghostClass: styles.ghost ?? "",
  });

  return (
    <>
      <Show when={ctrl.mounted()}>
        <div
          ref={ownedRef((el) => {
            ctrl.setZoneEl(el);
            return () => ctrl.clearZoneEl(el);
          })}
          class={`${styles.zone} ${queue().items().length === 0 ? styles.zoneEmpty : ""}`}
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
            ref={ownedRef((el) => {
              ctrl.setBarEl(el);
              return () => ctrl.clearBarEl(el);
            })}
            class={styles.surface}
          >
            <div
              ref={ownedRef((el) => {
                ctrl.setGhostLayerEl(el);
                return () => ctrl.clearGhostLayerEl(el);
              })}
              class={styles.ghostLayer}
              aria-hidden="true"
            />
            <Show when={ctrl.deck().expanded}>
              {(() => {
                const collapseBtnRef = ownedRef<HTMLButtonElement>((el) => {
                  ctrl.setCollapseBtnEl(el);
                  const stopSheen = glassSheen(el);
                  return () => {
                    stopSheen();
                    ctrl.clearCollapseBtnEl(el);
                  };
                });
                return (
                  <div class={styles.deckBar}>
                    <Button
                      ref={collapseBtnRef}
                      size="sm"
                      variant="ghost"
                      class={styles.deckToggle}
                      aria-expanded="true"
                      onClick={(e) => ctrl.collapseDeck(isKeyboardActivation(e))}
                    >
                      {t("composer.queue.collapseStack", { count: ctrl.deck().total })}
                    </Button>
                  </div>
                );
              })()}
            </Show>
            <div
              ref={ownedRef((el) => {
                ctrl.bindListEl(el);
                return () => ctrl.clearListEl(el);
              })}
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
                  const rowAction = () => queue().actionFor(item().id);
                  const busy = createMemo(() => ctrl.busy(item()));
                  const threadMessage = createMemo(() =>
                    queuedThreadMessage(item(), hostIdFromKey(props.threadId), primaryHostId()),
                  );
                  const removeArmed = () => ctrl.removal.isArmed(item().id);
                  const removePending = () => rowAction() === "remove";
                  const rowSlow = createDelayedPending(() => rowAction() !== null);
                  const workflow = createMemo(() => workflowWakeId(item().id));
                  const prWake = createMemo(() => parseWakeMessageId(item().id) !== null);
                  const switchTarget = createMemo(() =>
                    threadMessage()
                      ? null
                      : queueSwitchTarget(
                          item().providerSwitch,
                          props.harnessCatalog,
                          props.alternateAccounts,
                        ),
                  );
                  const editSlow = createMemo(() => rowSlow() && rowAction() === "edit");
                  const removeSlow = createMemo(() => rowSlow() && removePending());
                  const menuSlow = createMemo(() => rowSlow() && rowAction() !== "sendNow");
                  const removeDisabled = createMemo(() => busy() && !removePending());
                  const editable = () =>
                    !threadMessage() &&
                    !workflow() &&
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
                      <span ref={glassSheenRef()} class={styles.cardRim} aria-hidden="true" />
                      <Show when={isInteractiveFront() && !ctrl.locked()}>
                        {(() => {
                          const deckHitRef = ownedRef<HTMLButtonElement>((el) => {
                            ctrl.setDeckHitEl(el);
                            return () => ctrl.clearDeckHitEl(el);
                          });
                          return (
                            <BaseButton
                              ref={deckHitRef}
                              class={styles.deckHit}
                              aria-expanded="false"
                              aria-label={t("composer.queue.showAll", { count: ctrl.deck().total })}
                              onClick={(e) => {
                                e.stopPropagation();
                                ctrl.expandDeck(isKeyboardActivation(e));
                              }}
                            />
                          );
                        })()}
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
                          <Show when={workflow()}>
                            {(id) => (
                              <Errored fallback={null}>
                                <Loading>
                                  <QueuedWorkflow thread={props.threadId ?? null} id={id()} />
                                </Loading>
                              </Errored>
                            )}
                          </Show>
                          <Show when={prWake()}>
                            <Errored fallback={null}>
                              <Loading>
                                <QueuedPrWake
                                  messageId={item().id}
                                  hostId={hostIdFromKey(props.threadId)}
                                />
                              </Loading>
                            </Errored>
                          </Show>
                          <Show when={switchTarget()}>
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
                            <div class={styles.attachments} data-media-viewer-gallery="true">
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
                                            data-media-viewer-video-src={meta().videoSrc}
                                            data-media-viewer-video-label={meta().label}
                                            data-media-viewer-video-path={localVideoPath()}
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
                          <Show when={!threadMessage() && !workflow() && !prWake() && hasText()}>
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
                              pending={editSlow()}
                              onKeyDown={(e) => {
                                blockRepeatedEnter(e);
                              }}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
                                void queue().editItem(item());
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
                              aria-busy={isDispatching(item()) ? "true" : undefined}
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
                            disabled={removeDisabled()}
                            aria-disabled={removePending() ? "true" : undefined}
                            acting={removePending()}
                            pending={removeSlow()}
                            class={`${styles.removeBtn} ${removeArmed() || removePending() ? "" : styles.action} ${editable() ? styles.wideOnly : ""}`}
                          />
                          <Show when={editable()}>
                            <Button
                              icon
                              size="xs"
                              data-queue-action="menu"
                              class={`${styles.action} ${styles.narrowOnly}`}
                              disabled={busy()}
                              pending={menuSlow()}
                              aria-haspopup="menu"
                              aria-expanded={ctrl.rowMenu()?.id === item().id ? "true" : "false"}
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
        aria-label={t("composer.queue.actionsLabel")}
        listRef={ctrl.setRowMenuEl}
      >
        {(target) => {
          const confirming = () => ctrl.removal.isArmed(target().id);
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
                  void queue().editItem(chosen);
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

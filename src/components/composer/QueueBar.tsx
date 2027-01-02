import { HostRuntimeContext } from "../../lib/hostRuntime";
import { createMemo, Errored, Show, useContext } from "solid-js";
import type { Thread, ThreadQueueItem } from "../../lib/daemon/domain";
import ArrowUp from "@lucide/solid/icons/arrow-up";
import Clock from "@lucide/solid/icons/clock";
import Ellipsis from "@lucide/solid/icons/ellipsis";
import Pencil from "@lucide/solid/icons/pencil";
import Play from "@lucide/solid/icons/play";
import X from "@lucide/solid/icons/x";
import { swarmWakeId } from "../../lib/swarm/swarm";
import { workflowWakeId } from "../../lib/workflows/workflow";
import { parseWakeMessageId } from "@ren/protocol/ren/pr-watch";
import { stripMentionIdsForDisplay } from "../../lib/composer/mentionWire";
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
import { hostIdFromKey, isRemoteHostKey } from "../../lib/daemon/hostRef";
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
import { SCROLL_FADE_SM, scrollFadeRef } from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import { createDelayedPending } from "../../lib/pending";
import { createSenderModel } from "../../lib/threads/senderLookup";
import { formatThreadMessageText, type ThreadMessage } from "../../lib/timeline/timeline";
import {
  formatThreadMessageVerb,
  threadMessagePreview,
  threadSenderName,
} from "../../lib/timeline/turnCards";
import { AccountTag, ThreadLink } from "../shared/EntityTags";
import { HarnessIcon, ModelIcon } from "../shared/BrandIcons";
import { ArmedButton } from "../ui/ArmedButton";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { FileChip } from "../shared/FileChip";
import { MenuPopover } from "../ui/MenuPopover";
import rows from "../ui/MenuRows.module.css";
import { Pill } from "../ui/Pill";
import styles from "./QueueBar.module.css";

import { QueuedSwarm } from "../timeline/SwarmRow";
import { QueuedWorkflow } from "../timeline/WorkflowRow";
import { QueuedPrWake } from "../timeline/PrWatchRows";

type QueueBarOptions = Parameters<typeof createQueueBarController>[0];

export interface QueueBarProps extends AccessorValues<
  QueueBarOptions,
  "client" | "clientEpoch" | "threadId" | "connState"
> {
  threads: readonly Thread[];
  locked?: boolean;
  queue: QueueBarQueue;
  harnessCatalog?: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly RegisteredAlternateAccount[] | undefined;
}

function isDispatching(item: ThreadQueueItem): boolean {
  return item.state === "dispatching";
}

function queueCue(item: ThreadQueueItem): string {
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
          fallback={<ModelIcon brand="generic" label={name()} size={14} monochrome />}
        >
          {(model) => (
            <ModelIcon
              brand={resolveModelBrand(model().model, model().provider)}
              label={resolveModelIconLabel(props.catalog, model().provider, model().model)}
              size={14}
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
                <bdi>{name()}</bdi>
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
  const primaryHostId = useContext(HostRuntimeContext).primaryHostId;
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

  const expanded = createMemo(() => ctrl.deck().mode === "expanded");
  const collapsed = createMemo(() => ctrl.deck().mode === "collapsed");
  return (
    <>
      <Show when={ctrl.mounted()}>
        <div
          ref={ctrl.ref("zone")}
          class={`${styles.zone} ${queue().items().length === 0 ? styles.zoneEmpty : ""}`}
          style={{
            height:
              expanded() && ctrl.lockedHeight() !== null ? `${ctrl.lockedHeight()}px` : undefined,
          }}
          data-peek-count={collapsed() ? String(ctrl.deck().cards.length - 1) : undefined}
          data-expanded={expanded() ? "true" : undefined}
          data-locked={ctrl.locked() ? "true" : undefined}
          data-queue-empty={queue().items().length === 0 ? "true" : undefined}
          onKeyDown={ctrl.onZoneKeyDown}
        >
          <div ref={ctrl.ref("bar")} class={styles.surface} data-queue-surface="">
            <div ref={ctrl.ref("ghostLayer")} class={styles.ghostLayer} aria-hidden="true" />
            <Show when={expanded()}>
              {(() => {
                const collapseBtnRef = ctrl.ref("collapse", glassSheen);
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
              ref={ownedRef(ctrl.bindListEl)}
              class={`${styles.list} ${expanded() ? styles.listExpanded : ""}`}
            >
              <Keyed each={ctrl.deck().cards} by={(item) => item.id}>
                {(item, index) => {
                  const isFront = () => index() === 0;
                  const isPeek = () => collapsed() && !isFront();
                  const isInteractiveFront = () => collapsed() && isFront();
                  const displayText = () => stripMentionIdsForDisplay(item().text, props.threads);
                  const rowAction = () => queue().actionFor(item().id);
                  const busy = createMemo(() => ctrl.busy(item()));
                  const threadMessage = createMemo(() =>
                    queuedThreadMessage(item(), hostIdFromKey(props.threadId), primaryHostId()),
                  );
                  const removeArmed = () => ctrl.removal.isArmed(item().id);
                  const removePending = () => rowAction() === "remove";
                  const rowSlow = createDelayedPending(() => rowAction() !== null);
                  const swarm = createMemo(() => swarmWakeId(item().id));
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
                    !swarm() &&
                    !workflow() &&
                    !prWake() &&
                    canRoundTripEdit(
                      isDispatching(item()) ? { ...item(), state: "queued" } : item(),
                    );
                  const hasText = () => item().text.trim().length > 0;
                  const attachments = createMemo(() => keyQueueAttachments(item().attachments));
                  return (
                    <div
                      class={`${styles.card} ${isInteractiveFront() ? styles.cardInteractive : ""}`}
                      data-flip-key={item().id}
                      data-front={isInteractiveFront() ? "true" : undefined}
                      data-peek={isPeek() ? String(index()) : undefined}
                      aria-hidden={isPeek() ? "true" : undefined}
                      inert={isPeek()}
                      onClick={(e) => ctrl.onCardClick(e, isInteractiveFront())}
                    >
                      <span class={styles.glass} aria-hidden="true" />
                      <span
                        ref={glassSheenRef({ spot: true })}
                        class={styles.cardRim}
                        aria-hidden="true"
                      />
                      <Show when={isInteractiveFront() && !ctrl.locked()}>
                        {(() => {
                          const deckHitRef = ctrl.ref("deckHit");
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
                          <Show when={swarm()}>
                            {(id) => (
                              <Errored fallback={null}>
                                <QueuedSwarm thread={props.threadId ?? null} id={id()} />
                              </Errored>
                            )}
                          </Show>
                          <Show when={workflow()}>
                            {(id) => (
                              <Errored fallback={null}>
                                <QueuedWorkflow thread={props.threadId ?? null} id={id()} />
                              </Errored>
                            )}
                          </Show>
                          <Show when={prWake()}>
                            <Errored fallback={null}>
                              <QueuedPrWake
                                messageId={item().id}
                                hostId={hostIdFromKey(props.threadId)}
                              />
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
                            <div
                              ref={scrollFadeRef({ size: SCROLL_FADE_SM })}
                              class={styles.attachments}
                              data-media-viewer-gallery="true"
                            >
                              <Keyed each={attachments()} by={(att) => att.key}>
                                {(att) => {
                                  const meta = createMemo(() =>
                                    describeQueueAttachment(
                                      att().attachment,
                                      isRemoteHostKey(props.threadId),
                                    ),
                                  );
                                  const brokenKey = () => `${item().id}:${att().key}`;
                                  const imageSrc = createMemo(() => {
                                    const current = meta();
                                    return current.kind === "image" ? current.imageSrc : undefined;
                                  });
                                  const videoSrc = createMemo(() => {
                                    const current = meta();
                                    return current.kind === "video" ? current.videoSrc : undefined;
                                  });
                                  const showThumb = createMemo(
                                    () => Boolean(imageSrc()) && !ctrl.brokenImages()[brokenKey()],
                                  );
                                  const showVideo = createMemo(() => Boolean(videoSrc()));
                                  const localVideoPath = createMemo(() => {
                                    const raw = att().attachment;
                                    return !isRemoteHostKey(props.threadId) &&
                                      raw.type === "uploaded_file" &&
                                      isAbsoluteFsPath(raw.path)
                                      ? raw.path
                                      : undefined;
                                  });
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
                                              detail={meta().sizeLabel}
                                            />
                                          }
                                        >
                                          <FileChip
                                            interactive
                                            compact
                                            class={styles.attachmentChip}
                                            kind="video"
                                            label={meta().label}
                                            thumb={
                                              <span class={styles.videoThumb} aria-hidden="true">
                                                <Play
                                                  size={9}
                                                  fill="currentColor"
                                                  strokeWidth={0}
                                                  class={styles.videoThumbIcon ?? ""}
                                                />
                                              </span>
                                            }
                                            aria-label={videoPlayLabel(meta().label)}
                                            data-media-viewer-video-src={videoSrc()}
                                            data-media-viewer-video-label={meta().label}
                                            data-media-viewer-video-path={localVideoPath()}
                                            data-tooltip={meta().sizeLabel ?? meta().label}
                                            data-tooltip-overflow={
                                              meta().sizeLabel ? undefined : "true"
                                            }
                                            data-tooltip-overflow-text={
                                              meta().sizeLabel ? meta().label : undefined
                                            }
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
                                        thumb={
                                          <img
                                            src={imageSrc()}
                                            alt={meta().label}
                                            data-zoomable="true"
                                            decoding="async"
                                            onError={() => ctrl.markBrokenImage(brokenKey())}
                                          />
                                        }
                                        aria-label={imageZoomLabel(meta().label)}
                                        data-zoom-trigger="true"
                                        data-tooltip={meta().sizeLabel ?? meta().label}
                                        data-tooltip-overflow={
                                          meta().sizeLabel ? undefined : "true"
                                        }
                                        data-tooltip-overflow-text={
                                          meta().sizeLabel ? meta().label : undefined
                                        }
                                      />
                                    </Show>
                                  );
                                }}
                              </Keyed>
                            </div>
                          </Show>
                          <Show
                            when={
                              !threadMessage() && !swarm() && !workflow() && !prWake() && hasText()
                            }
                          >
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
                              <Pencil size={14} strokeWidth={1.85} />
                            </Button>
                          </Show>
                          <Show when={isFront()}>
                            <Button
                              icon
                              size="xs"
                              tone="accent"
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

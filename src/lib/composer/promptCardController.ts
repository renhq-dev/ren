import { createEffect, createMemo, createRenderEffect, onCleanup, untrack } from "solid-js";
import { observeSize } from "../motion/observeSize";
import type { RenAgent, RenAgentPermissionResponse } from "@ren/client";
import {
  findComposerInput,
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
} from "../interaction/focusHandoff";
import { t } from "../i18n/runtime";
import { announcePolite } from "../interaction/liveAnnouncement";
import { createEnterPhase, createPresenceValue, PRESENCE_EXIT_MS } from "../motion/presence";
import {
  describePrompt,
  readPlanText,
  readQuestions,
  type PromptAnswer,
  type PromptRequest,
} from "./prompts";
import type { RenDaemonClient } from "../daemon/daemon";

export interface PromptCardProps {
  threadId: string | null;
  hostId: string | null;
  readFile: RenDaemonClient["readFile"] | null;
  cwd: string | null;
  threads: readonly RenAgent[];
  requests: readonly PromptRequest[];
  disabled: boolean;
  onRespond: (requestId: string, response: RenAgentPermissionResponse) => Promise<void>;
}

export const answerDrafts = new Map<string, PromptAnswer[]>();

export function createPromptCardController(props: PromptCardProps) {
  let cardEl: HTMLDivElement | undefined;
  const activeRequest = createMemo<{ threadId: string | null; request: PromptRequest | null }>(
    (prev) => {
      const tid = props.threadId;
      const list = props.requests;
      if (list.length === 0) return { threadId: tid, request: null };
      const prevId = prev?.threadId === tid ? prev.request?.id : undefined;
      if (prevId !== undefined) {
        const pinned = list.find((item) => item.id === prevId);
        if (pinned) return { threadId: tid, request: pinned };
      }
      return { threadId: tid, request: list[0] ?? null };
    },
  );
  const presence = createPresenceValue(
    () => {
      const request = activeRequest().request;
      return request
        ? {
            request,
            total: props.requests.length,
            cwd: props.cwd,
            hostId: props.hostId,
            readFile: props.readFile,
          }
        : null;
    },
    PRESENCE_EXIT_MS,
    () => props.threadId,
  );
  const requestId = createMemo(() => presence.value()?.request.id ?? null);
  const entered = createEnterPhase({
    mounted: () => presence.value() !== null,
    visible: presence.visible,
    immediate: () => !presence.animated(),
  });

  let prevPromptId: string | null = null;
  let prevExiting = false;
  let handoffFrame = 0;
  let pendingFocusOwner: { requestId: string; scope: HTMLElement | null } | null = null;

  const onPendingFocusMove = (e: FocusEvent) => {
    if (!pendingFocusOwner) return;
    const next = e.target;
    if (next instanceof Node && cardEl?.contains(next)) return;
    pendingFocusOwner = null;
    document.removeEventListener("focusin", onPendingFocusMove, true);
  };

  const clearPendingFocusOwner = () => {
    pendingFocusOwner = null;
    document.removeEventListener("focusin", onPendingFocusMove, true);
  };

  const respondWithFocus: PromptCardProps["onRespond"] = (id, response) => {
    const card = cardEl;
    if (card?.contains(document.activeElement)) {
      pendingFocusOwner = {
        requestId: id,
        scope: card.closest<HTMLElement>('[role="dialog"]') ?? card.closest<HTMLElement>("main"),
      };
      document.addEventListener("focusin", onPendingFocusMove, true);
    }
    const result = props.onRespond(id, response);
    void result.catch(() => {
      if (pendingFocusOwner?.requestId === id) clearPendingFocusOwner();
    });
    return result;
  };

  onCleanup(() => {
    cancelAnimationFrame(handoffFrame);
    clearPendingFocusOwner();
  });

  createRenderEffect(
    () => ({ nextId: requestId(), nextExiting: presence.exiting() }),
    ({ nextId, nextExiting }) => {
      const previousId = prevPromptId;
      const replaced = previousId !== null && nextId !== previousId;
      const startedExit = nextExiting && !prevExiting;
      prevPromptId = nextId;
      prevExiting = nextExiting;
      if (!replaced && !startedExit) return;
      const card = cardEl;
      const directOwned = Boolean(card?.contains(document.activeElement));
      const pendingOwned = pendingFocusOwner?.requestId === previousId && isFocusLost(card);
      if (!directOwned && !pendingOwned) return;
      const scope =
        pendingFocusOwner?.scope ??
        card?.closest<HTMLElement>('[role="dialog"]') ??
        card?.closest<HTMLElement>("main") ??
        null;
      clearPendingFocusOwner();
      cancelAnimationFrame(handoffFrame);
      handoffFrame = requestAnimationFrame(() => {
        handoffFrame = 0;
        if (!isFocusLost(card)) return;
        const nextCard = cardEl;
        const hasLivePrompt = Boolean(
          nextCard?.isConnected && requestId() !== null && !presence.exiting(),
        );
        if (hasLivePrompt && nextCard) {
          const group = nextCard.querySelector<HTMLElement>('[role="group"][tabindex="-1"]');
          if (focusFirstAvailable([group, ...focusablesInScope(nextCard)], { reveal: true }))
            return;
        }
        const composer = findComposerInput(scope);
        const scrollRegion = scope?.querySelector<HTMLElement>("[data-timeline-scroll]") ?? null;
        focusFirstAvailable([composer, scrollRegion, scope]);
      });
    },
  );

  createEffect(requestId, (id) => {
    const card = cardEl;
    const group = id ? card?.querySelector<HTMLElement>('[role="group"]') : null;
    if (!card || !group) return undefined;
    const sync = () => {
      let floor = card.offsetHeight - card.clientHeight;
      for (const child of group.children) {
        const style = getComputedStyle(child);
        const height =
          style.flexShrink === "0" && child instanceof HTMLElement
            ? child.offsetHeight
            : parseFloat(style.minHeight) || 0;
        floor += height + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
      }
      card.style.setProperty("--prompt-floor", `${Math.ceil(floor)}px`);
    };
    const stop = observeSize([...group.children], sync, { immediate: false });
    sync();
    return stop;
  });

  let lastAnnouncedThreadId = untrack(() => props.threadId);
  let lastAnnouncedId = untrack(() => activeRequest().request?.id ?? null);
  createEffect(
    () => ({ tid: props.threadId, req: activeRequest().request }),
    ({ tid, req }) => {
      if (tid !== lastAnnouncedThreadId) {
        lastAnnouncedThreadId = tid;
        lastAnnouncedId = req?.id ?? null;
        return;
      }
      if (!req || req.id === lastAnnouncedId) {
        lastAnnouncedId = req?.id ?? null;
        return;
      }
      lastAnnouncedId = req.id;
      const questions = readQuestions(req);
      const label = untrack(() =>
        questions.length > 0
          ? t("composer.prompt.questions", { count: questions.length })
          : readPlanText(req)
            ? t("composer.prompt.reviewPlan")
            : describePrompt(req, props.cwd).title,
      );
      announcePolite(label);
    },
  );

  createEffect(
    () => {
      const permissionsOf = (thread: { pendingPermissions?: RenAgent["pendingPermissions"] }) =>
        thread.pendingPermissions ?? [];
      return new Set(
        [...props.requests, ...props.threads.flatMap(permissionsOf)].map((request) => request.id),
      );
    },
    (pending) => {
      for (const id of answerDrafts.keys()) {
        if (!pending.has(id)) answerDrafts.delete(id);
      }
    },
  );

  return {
    presence,
    entered,
    requestId,
    respondWithFocus,
    cardRef: (el: HTMLDivElement) => {
      cardEl = el;
    },
  };
}

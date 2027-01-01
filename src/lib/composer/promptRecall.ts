import { HostRuntimeContext } from "../hostRuntime";
import { createEffect, useContext } from "solid-js";
import { hostIdFromKey } from "../daemon/hostRef";
import type { ThreadLinkOrigin } from "../daemon/threadLinks";
import { isUnsupportedDaemonRequest, type RoutedRenDaemonClient } from "../daemon/client";
import { isPluginWake, type TimelineItem } from "../timeline/timeline";
import { isImeComposing } from "../interaction/inputGuards";

export interface RecallKey {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing: boolean;
  keyCode?: number;
}

interface RecallInput {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

interface RecallEntry {
  text: string;
}

interface RecallStep<T extends RecallEntry> {
  entry: T | null;
  index: number | null;
}

interface PromptRecall<T extends RecallEntry> {
  handleKey: (
    event: RecallKey,
    input: RecallInput,
    readAt: (index: number) => T | undefined,
  ) => RecallStep<T> | null;
  waitForPage: (page: Promise<boolean>, input: RecallInput, resume: () => void) => void;
  checkSelection: (input: RecallInput) => void;
  cancelPending: () => void;
  beginApply: () => void;
  endApply: () => void;
  noteEdit: () => void;
  reset: () => void;
}

function isCaretOnFirstLine(text: string, caret: number): boolean {
  return !text.slice(0, caret).includes("\n");
}

function isCaretOnLastLine(text: string, caret: number): boolean {
  return !text.slice(caret).includes("\n");
}

export function createPromptRecall<T extends RecallEntry>(
  blocked?: () => boolean,
): PromptRecall<T> {
  let recalled: { index: number; text: string } | null = null;
  let applying = 0;
  let pending: (RecallInput & { page: Promise<boolean> }) | null = null;
  const cancelPending = () => {
    pending = null;
  };

  if (blocked) {
    createEffect(blocked, (isBlocked) => {
      if (isBlocked) cancelPending();
    });
  }

  const isShowing = (text: string) => recalled?.text === text;

  const show = (readAt: (index: number) => T | undefined, index: number): RecallStep<T> | null => {
    const entry = readAt(index);
    if (entry === undefined) return null;
    cancelPending();
    recalled = { index, text: entry.text };
    return { entry, index };
  };

  return {
    handleKey(event, input, readAt) {
      if (event.key !== "ArrowUp") {
        cancelPending();
        if (event.key !== "ArrowDown") return null;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
      if (isImeComposing(event)) return null;
      const { text, selectionStart: caret, selectionEnd } = input;
      if (caret !== selectionEnd) return null;

      const current = isShowing(text) ? recalled : null;
      if (!current) {
        recalled = null;
        if (event.key !== "ArrowUp" || text.length > 0) return null;
        return show(readAt, 0);
      }

      if (event.key === "ArrowUp") {
        if (!isCaretOnFirstLine(text, caret)) return null;
        return show(readAt, current.index + 1);
      }
      if (!isCaretOnLastLine(text, caret)) return null;
      if (current.index === 0) {
        recalled = null;
        return { entry: null, index: null };
      }
      return show(readAt, current.index - 1);
    },
    waitForPage(page, input, resume) {
      if (pending?.page === page) return;
      const request = { ...input, page };
      pending = request;
      void page.then((loaded) => {
        if (pending !== request) return;
        cancelPending();
        if (loaded) resume();
      });
    },
    checkSelection(input) {
      if (
        pending &&
        (pending.text !== input.text ||
          pending.selectionStart !== input.selectionStart ||
          pending.selectionEnd !== input.selectionEnd)
      ) {
        cancelPending();
      }
    },
    cancelPending,
    beginApply() {
      applying += 1;
    },
    endApply() {
      applying = Math.max(0, applying - 1);
    },
    noteEdit() {
      cancelPending();
      if (applying === 0) recalled = null;
    },
    reset() {
      cancelPending();
      recalled = null;
    },
  };
}

interface SentPrompt {
  text: string;
  origin?: ThreadLinkOrigin;
}

function appendPrompt(prompts: SentPrompt[], next: SentPrompt) {
  const previous = prompts.at(-1);
  if (next.text === previous?.text) {
    const sameSource = (next.origin?.sourceHostId || "") === (previous.origin?.sourceHostId || "");
    if (sameSource || !/thread:\/\//i.test(next.text)) return;
  }
  prompts.push(next);
}

export function collectSentPrompts(
  items: readonly {
    type: TimelineItem["type"];
    text?: string;
    messageId?: string;
    seqStart?: number;
  }[],
  origin: ThreadLinkOrigin = { primaryHostId: null, sourceHostId: "" },
): SentPrompt[] {
  const prompts: SentPrompt[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item?.type !== "user_message" || isPluginWake(item)) continue;
    if (!item.text?.trim()) continue;
    appendPrompt(
      prompts,
      item.seqStart === undefined ? { text: item.text } : { text: item.text, origin },
    );
  }
  return prompts;
}

type PromptClient = Pick<RoutedRenDaemonClient, "fetchAgentPrompts">;
type PromptPage = Awaited<ReturnType<PromptClient["fetchAgentPrompts"]>>;

interface PromptSource {
  items: readonly TimelineItem[];
  epoch: string;
  version: string;
  beforeSeq: number | null;
  client: PromptClient | null;
  connection: string;
}

interface PromptCache {
  client: PromptClient;
  connection: string;
  epoch: string;
  version: string;
  start: number;
  beforeSeq: number | null;
  older: PromptPage["prompts"];
  loading: Promise<boolean> | null;
}

export type ReadSentPrompts = (
  threadId: string,
  index: number,
) => {
  prompts: readonly SentPrompt[];
  pending: Promise<boolean> | null;
} | null;

export function createPromptHistory(
  source: (threadId: string) => PromptSource | null,
): ReadSentPrompts {
  const primaryHostId = useContext(HostRuntimeContext).primaryHostId;
  const cache = new Map<string, PromptCache>();
  const unavailable = new WeakMap<PromptClient, string>();

  return (threadId, index) => {
    const local = source(threadId);
    if (!local) return null;
    const origin = { sourceHostId: hostIdFromKey(threadId) ?? "", primaryHostId: primaryHostId() };
    const prompts = collectSentPrompts(local.items, origin);
    const { client, connection, beforeSeq, epoch, version } = local;
    if (!client || beforeSeq === null || !epoch || unavailable.get(client) === connection) {
      return { prompts, pending: null };
    }
    const prior = cache.get(threadId);
    const entry: PromptCache =
      prior?.client === client &&
      prior.epoch === epoch &&
      prior.connection === connection &&
      prior.version === version &&
      prior.start >= beforeSeq
        ? prior
        : {
            client,
            connection,
            epoch,
            version,
            start: beforeSeq,
            beforeSeq,
            older: [],
            loading: null,
          };
    cache.delete(threadId);
    cache.set(threadId, entry);
    if (cache.size > 12) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }

    for (const row of entry.older) {
      if (row.seqStart >= beforeSeq) continue;
      appendPrompt(prompts, { text: row.text, origin });
    }

    const cursor = entry.beforeSeq === null ? null : Math.min(beforeSeq, entry.beforeSeq);
    if (
      cursor !== null &&
      !entry.loading &&
      ((index === 0 && cursor === entry.start) || index >= prompts.length - 5)
    ) {
      const load = async () => {
        try {
          const page = await client.fetchAgentPrompts({ agentId: threadId, beforeSeq: cursor });
          const current = source(threadId);
          if (
            cache.get(threadId) !== entry ||
            current?.epoch !== epoch ||
            current.version !== version ||
            current.client !== client ||
            current.connection !== connection
          ) {
            return false;
          }
          if (page.epoch !== epoch) {
            cache.delete(threadId);
            return false;
          }
          for (const row of page.prompts) {
            if (
              row.seqStart >= cursor ||
              !row.text.trim() ||
              (row.messageId && isPluginWake({ type: "user_message", messageId: row.messageId }))
            ) {
              continue;
            }
            entry.older.push(row);
          }
          const next = page.nextBeforeSeq;
          entry.beforeSeq = page.hasOlder && next !== null && next < cursor ? next : null;
          return true;
        } catch (error) {
          if (isUnsupportedDaemonRequest(error)) unavailable.set(client, connection);
          return false;
        }
      };
      entry.loading = load().finally(() => {
        entry.loading = null;
      });
    }
    return { prompts, pending: index >= prompts.length ? entry.loading : null };
  };
}

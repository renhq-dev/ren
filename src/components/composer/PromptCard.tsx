import { createEffect, createMemo, createSignal, For, Index, onCleanup, Show } from "solid-js";
import type { RenAgent, RenAgentPermissionResponse } from "@ren/client";
import { createEnterPhase } from "../../lib/interaction/dialog";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { createPresenceValue, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import {
  buildAnswerResponse,
  canSubmitAnswers,
  describePrompt,
  EMPTY_ANSWER,
  promptActions,
  readPlanText,
  readQuestions,
  type PromptAnswer,
  type PromptQuestion,
  type PromptRequest,
} from "../../lib/composer/prompts";
import { createDelayedPending } from "../../lib/pending";
import { haptic } from "../../lib/platform/platform";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { Markdown } from "../ui/Markdown";
import { Button } from "../ui/Button";
import { ChoiceRow } from "../ui/ChoiceRow";
import form from "../ui/FormControls.module.css";
import { AlertGlyph } from "../ui/StateGlyph";
import styles from "./PromptCard.module.css";
import { LinkPreview } from "../ui/LinkPreview";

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

const answerDrafts = new Map<string, PromptAnswer[]>();

interface PromptBodyProps {
  request: PromptRequest;
  cwd: string | null;
  hostId: string | null;
  readFile: RenDaemonClient["readFile"] | null;
  total: number;
  disabled: boolean;
  onRespond: PromptCardProps["onRespond"];
}

function PromptBody(props: PromptBodyProps) {
  const request = props.request;
  const questions = readQuestions(request);
  const planText = readPlanText(request);
  const summary = describePrompt(request, props.cwd);
  const actions = promptActions(request);
  const alwaysScope = actions.find((action) => action.scope)?.scope;
  const [busy, setBusy] = createSignal<string | null>(null);
  const slow = createDelayedPending(() => busy() !== null);
  const pendingFor = (key: string) => busy() === key && slow();
  const [answers, setAnswers] = createSignal<PromptAnswer[]>(
    answerDrafts.get(request.id) ?? questions.map(() => EMPTY_ANSWER),
  );

  const blocked = () => busy() !== null || props.disabled;

  const respond = async (key: string, response: RenAgentPermissionResponse) => {
    if (blocked()) return;
    haptic("commit");
    setBusy(key);
    try {
      await props.onRespond(request.id, response);
    } catch {
      setBusy(null);
    }
  };

  const updateAnswer = (index: number, next: PromptAnswer) => {
    const list = answers().map((answer, i) => (i === index ? next : answer));
    answerDrafts.set(request.id, list);
    setAnswers(list);
  };

  const toggleOption = (index: number, question: PromptQuestion, label: string) => {
    const current = answers()[index];
    if (!question.multiSelect) {
      updateAnswer(index, { selected: [label], other: "" });
      return;
    }
    updateAnswer(index, {
      ...current,
      selected: question.options
        .map((option) => option.label)
        .filter((l) =>
          l === label ? !current.selected.includes(l) : current.selected.includes(l),
        ),
    });
  };

  const setOther = (index: number, question: PromptQuestion, other: string) => {
    const current = answers()[index];
    updateAnswer(index, {
      selected: !question.multiSelect && other.trim() ? [] : current.selected,
      other,
    });
  };

  const submitAnswers = () => {
    if (!canSubmitAnswers(questions, answers())) return;
    void respond("send", buildAnswerResponse(request, questions, answers()));
  };

  const title = () => {
    if (questions.length > 0) {
      return questions.length === 1 ? "Question" : `${questions.length} questions`;
    }
    return planText ? "Review plan" : summary.title;
  };

  return (
    <div role="group" aria-label={title()} class={styles.body}>
      <div class={styles.header}>
        <span class={styles.headerIcon} aria-hidden="true">
          <AlertGlyph size={16} />
        </span>
        <div class={styles.headerMain}>
          <span class={styles.title}>{title()}</span>
          <Show when={props.total > 1}>
            <span class={styles.count}>1 of {props.total}</span>
          </Show>
        </div>
        <Show when={questions.length === 0 && !planText && summary.description}>
          <div class={styles.description}>{summary.description}</div>
        </Show>
      </div>

      <Show
        when={questions.length > 0}
        fallback={
          <>
            <Show
              when={planText}
              fallback={
                <Show when={summary.body}>
                  <div class={styles.codeFrame}>
                    <pre ref={attachScrollFade} class={styles.code} data-selectable="true">
                      {summary.body}
                    </pre>
                  </div>
                </Show>
              }
            >
              {(text) => (
                <div ref={attachScrollFade} class={styles.plan} data-selectable="true">
                  <Markdown text={text()} hostId={props.hostId} readFile={props.readFile} />
                </div>
              )}
            </Show>
            <Show when={alwaysScope}>
              <div
                ref={(el) => attachScrollFade(el, { observeMutations: false })}
                class={styles.scope}
                data-selectable="true"
              >
                Always allow covers {alwaysScope}
              </div>
            </Show>
            <div class={styles.footer}>
              <For each={actions}>
                {(action) => (
                  <Button
                    variant={action.variant}
                    class={`${styles.action} ${action.variant === "ghost" ? styles.actionStart : ""}`}
                    disabled={blocked()}
                    pending={pendingFor(action.id)}
                    aria-busy={busy() === action.id || undefined}
                    onClick={() => void respond(action.id, action.response)}
                  >
                    {action.label}
                  </Button>
                )}
              </For>
            </div>
          </>
        }
      >
        <div ref={attachScrollFade} class={styles.questions}>
          <Index each={questions}>
            {(question, index) => (
              <fieldset class={styles.question} disabled={blocked()}>
                <legend class={styles.legend}>
                  {question().question}
                  <Show when={question().multiSelect}>
                    <span class={styles.hint}>Choose any</span>
                  </Show>
                </legend>
                <div
                  ref={(el) => attachHoverGlide(el, { rows: "label:not(:has(:disabled))" })}
                  class={styles.options}
                >
                  <For each={question().options}>
                    {(option) => (
                      <ChoiceRow
                        type={question().multiSelect ? "checkbox" : "radio"}
                        name={`${request.id}:${index}`}
                        checked={answers()[index].selected.includes(option.label)}
                        label={option.label}
                        description={option.description}
                        onChange={() => toggleOption(index, question(), option.label)}
                      />
                    )}
                  </For>
                </div>
                <Show when={question().allowOther}>
                  <input
                    type={question().secret ? "password" : "text"}
                    class={`${form.input} ${styles.other}`}
                    aria-label={`Other answer: ${question().question}`}
                    placeholder={
                      question().placeholder ??
                      (question().options.length > 0 ? "Other…" : "Answer…")
                    }
                    autocomplete="off"
                    value={answers()[index].other}
                    onInput={(e) => setOther(index, question(), e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" || e.isComposing) return;
                      e.preventDefault();
                      submitAnswers();
                    }}
                  />
                </Show>
              </fieldset>
            )}
          </Index>
        </div>
        <div class={styles.footer}>
          <Button
            variant="secondary"
            class={styles.action}
            disabled={blocked()}
            pending={pendingFor("dismiss")}
            onClick={() => void respond("dismiss", { behavior: "deny" })}
          >
            Dismiss
          </Button>
          <Button
            variant="primary"
            class={styles.action}
            disabled={blocked() || !canSubmitAnswers(questions, answers())}
            pending={pendingFor("send")}
            aria-busy={busy() === "send" || undefined}
            onClick={submitAnswers}
          >
            Send
          </Button>
        </div>
      </Show>
    </div>
  );
}

export function PromptCard(props: PromptCardProps) {
  let cardEl: HTMLDivElement | undefined;
  const presence = createPresenceValue(
    () =>
      props.requests.length > 0
        ? {
            requests: props.requests,
            cwd: props.cwd,
            hostId: props.hostId,
            readFile: props.readFile,
          }
        : null,
    PRESENCE_EXIT_MS,
    () => props.threadId,
  );
  const requestId = createMemo(() => presence.value()?.requests[0].id ?? null);
  const entered = createEnterPhase({
    mounted: () => presence.value() !== null,
    visible: presence.visible,
    immediate: () => !presence.animated(),
  });

  createEffect(() => {
    const card = cardEl;
    const group = requestId() ? card?.querySelector<HTMLElement>('[role="group"]') : null;
    if (!card || !group) return;
    const sync = () => {
      let floor = card.offsetHeight - card.clientHeight;
      for (const child of group.children) {
        const style = getComputedStyle(child);
        const height =
          style.flexShrink === "0"
            ? (child as HTMLElement).offsetHeight
            : parseFloat(style.minHeight) || 0;
        floor += height + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
      }
      card.style.setProperty("--prompt-floor", `${Math.ceil(floor)}px`);
    };
    const observer = new ResizeObserver(sync);
    for (const child of group.children) observer.observe(child);
    sync();
    onCleanup(() => observer.disconnect());
  });

  createEffect(() => {
    const pending = new Set(
      [
        ...props.requests,
        ...props.threads.flatMap((thread) => thread.pendingPermissions ?? []),
      ].map((request) => request.id),
    );
    for (const id of answerDrafts.keys()) {
      if (!pending.has(id)) answerDrafts.delete(id);
    }
  });

  return (
    <Show when={requestId()}>
      <div
        ref={(el) => {
          cardEl = el;
        }}
        class={styles.card}
        data-state={entered() ? "open" : "closed"}
        data-enter={presence.animated() ? "true" : undefined}
        inert={presence.exiting()}
      >
        <Show when={requestId()} keyed>
          {(_id) => (
            <PromptBody
              request={presence.value()!.requests[0]}
              cwd={presence.value()!.cwd}
              hostId={presence.value()!.hostId}
              readFile={presence.value()!.readFile}
              total={presence.value()?.requests.length ?? 0}
              disabled={props.disabled}
              onRespond={props.onRespond}
            />
          )}
        </Show>
        <LinkPreview root={() => cardEl} />
      </div>
    </Show>
  );
}

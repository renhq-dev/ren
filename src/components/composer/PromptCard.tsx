import { createMemo, createSignal, For, Show, untrack } from "solid-js";
import type { ThreadPermissionResponse } from "../../lib/daemon/domain";
import { isFocusLost } from "../../lib/interaction/focusHandoff";
import { t } from "../../lib/i18n/runtime";
import { Keyed } from "../../lib/keyed";
import {
  blockRepeatedEnter,
  ignoreHeldKey,
  isImeKeyEvent,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import { hoverGlideRef } from "../../lib/motion/hoverGlide";
import {
  buildAnswerResponse,
  canSubmitAnswers,
  describePrompt,
  EMPTY_ANSWER,
  formatAlwaysAllowScopeParts,
  promptActions,
  readPlanText,
  readQuestions,
  segmentPlanMarkdown,
  type PromptAnswer,
  type PromptQuestion,
  type PromptRequest,
} from "../../lib/composer/prompts";
import { createDelayedPending } from "../../lib/pending";
import { haptic } from "../../lib/platform/platform";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { RenderedSegmentView } from "../timeline/RenderedSegmentView";
import { Button } from "../ui/Button";
import { ChoiceRow } from "../ui/ChoiceRow";
import { CopyButton } from "../ui/CopyButton";
import form from "../ui/FormControls.module.css";
import { AlertGlyph } from "../shared/StateGlyph";
import styles from "./PromptCard.module.css";
import {
  createPromptCardController,
  type PromptCardProps,
  answerDrafts,
} from "../../lib/composer/promptCardController";

interface PromptBodyProps extends Pick<
  PromptCardProps,
  "cwd" | "hostId" | "readFile" | "disabled" | "onRespond"
> {
  request: PromptRequest;
  total: number;
}

function reconcileAnswer(question: PromptQuestion, answer: PromptAnswer): PromptAnswer {
  const validOptions = new Set(question.options.map((option) => option.label));
  const selected = answer.selected.filter((label) => validOptions.has(label));
  const other = question.allowOther ? answer.other : "";
  if (question.multiSelect) return { selected, other };
  return other.trim() ? { selected: [], other } : { selected: selected.slice(0, 1), other };
}

function PromptBody(props: PromptBodyProps) {
  const request = createMemo(() => props.request);
  const onRespond = createMemo(() => props.onRespond);
  const questions = createMemo(() => readQuestions(request()));
  const planText = createMemo(() => readPlanText(request()));
  const planSegments = createMemo(() => {
    const text = planText();
    return text ? segmentPlanMarkdown(text, Boolean(props.hostId)) : [];
  });
  const summary = createMemo(() => describePrompt(request(), props.cwd));
  const actions = createMemo(() => promptActions(request()));
  const alwaysScopeParts = createMemo(() => {
    const entries = actions().find((action) => action.scopeEntries?.length)?.scopeEntries;
    return entries ? formatAlwaysAllowScopeParts(entries) : [];
  });
  const description = createMemo(() =>
    questions().length === 0 && !planText() ? summary().description : null,
  );
  const [busy, setBusy] = createSignal<string | null>(null);
  const slow = createDelayedPending(() => busy() !== null);
  const pendingFor = (key: string) => busy() === key && slow();
  const [answers, setAnswers] = createSignal<PromptAnswer[]>(
    untrack(() => answerDrafts.get(props.request.id) ?? questions().map(() => EMPTY_ANSWER)),
  );
  const currentAnswers = createMemo(() =>
    questions().map((question, i) => reconcileAnswer(question, answers()[i] ?? EMPTY_ANSWER)),
  );
  const answerAt = (index: number) => currentAnswers()[index] ?? EMPTY_ANSWER;

  const blocked = () => busy() !== null || props.disabled;
  const inFlight = () => busy() !== null;
  const sendDisabled = createMemo(
    () => props.disabled || (!inFlight() && !canSubmitAnswers(questions(), currentAnswers())),
  );

  let submitting = false;
  const respond = async (
    key: string,
    response: ThreadPermissionResponse,
    byKeyboard = false,
    trigger?: HTMLElement | null,
  ) => {
    if (blocked() || submitting) return;
    if (byKeyboard) ignoreHeldKey("Enter");
    const initiator =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    haptic("commit");
    submitting = true;
    try {
      const pending = onRespond()(request().id, response);
      setBusy(key);
      await pending;
    } catch {
      setBusy(null);
      if (initiator?.isConnected && isFocusLost()) {
        initiator.focus({ preventScroll: true });
      }
    } finally {
      submitting = false;
    }
  };

  const updateAnswer = (index: number, next: PromptAnswer) => {
    const current = currentAnswers();
    const list = questions().map((_, i) => (i === index ? next : (current[i] ?? EMPTY_ANSWER)));
    answerDrafts.set(request().id, list);
    setAnswers(list);
  };

  const toggleOption = (index: number, question: PromptQuestion, label: string) => {
    if (blocked()) return;
    const current = answerAt(index);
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
    if (blocked()) return;
    const current = answerAt(index);
    updateAnswer(index, {
      selected: !question.multiSelect && other.trim() ? [] : current.selected,
      other,
    });
  };

  const submitAnswers = (byKeyboard = false, trigger?: HTMLElement | null) => {
    const currentQuestions = questions();
    const resolved = currentAnswers();
    if (!canSubmitAnswers(currentQuestions, resolved)) return;
    void respond(
      "send",
      buildAnswerResponse(request(), currentQuestions, resolved),
      byKeyboard,
      trigger,
    );
  };

  const title = createMemo(() => {
    const count = questions().length;
    if (count > 0) {
      return t("composer.prompt.questions", { count });
    }
    return planText() ? t("composer.prompt.reviewPlan") : summary().title;
  });

  return (
    <div role="group" aria-label={title()} tabindex={-1} class={styles.body}>
      <div class={styles.header}>
        <span class={styles.headerIcon} aria-hidden="true">
          <AlertGlyph size={16} />
        </span>
        <div class={styles.headerMain}>
          <span class={styles.title}>{title()}</span>
          <Show when={props.total > 1}>
            <span class={styles.count}>{t("composer.prompt.counter", { total: props.total })}</span>
          </Show>
        </div>
        <Show when={description()}>{(text) => <div class={styles.description}>{text()}</div>}</Show>
      </div>

      <Show
        when={questions().length > 0}
        fallback={
          <>
            <Show
              when={planText()}
              fallback={
                <Show when={summary().body}>
                  {(body) => (
                    <div class={styles.codeFrame}>
                      <pre
                        ref={scrollFadeRef()}
                        class={styles.code}
                        tabindex={0}
                        role="region"
                        aria-label={t("composer.prompt.permissionDetails")}
                        data-selectable="true"
                        translate="no"
                      >
                        {body()}
                      </pre>
                      <CopyButton
                        text={body()}
                        copyKey={body()}
                        label={t("common.actions.copy")}
                        class={styles.codeCopy}
                      />
                    </div>
                  )}
                </Show>
              }
            >
              <div
                ref={scrollFadeRef()}
                class={styles.plan}
                tabindex={0}
                role="region"
                aria-label={t("composer.prompt.planPreview")}
                data-selectable="true"
              >
                <div class={styles.planSegments}>
                  <Keyed each={planSegments()} by={(seg) => seg.key}>
                    {(seg) => (
                      <RenderedSegmentView
                        segment={seg()}
                        compact
                        hostId={props.hostId}
                        readFile={props.readFile}
                      />
                    )}
                  </Keyed>
                </div>
              </div>
            </Show>
            <Show when={alwaysScopeParts().length > 0}>
              <div
                ref={scrollFadeRef({
                  observeMutations: false,
                  focusLabel: t("composer.prompt.alwaysAllowScopeLabel"),
                })}
                class={styles.scope}
                data-selectable="true"
                translate="no"
              >
                <For keyed={false} each={alwaysScopeParts()}>
                  {(part) => (
                    <Show when={part().translate} fallback={part().text}>
                      <span translate="yes">{part().text}</span>
                    </Show>
                  )}
                </For>
              </div>
            </Show>
            <div class={styles.footer}>
              <Keyed each={actions()} by={(action) => action.id}>
                {(action) => (
                  <Button
                    variant={action().variant}
                    class={`${styles.action} ${action().variant === "ghost" ? styles.actionStart : ""}`}
                    disabled={props.disabled}
                    aria-disabled={inFlight() ? "true" : undefined}
                    pending={pendingFor(action().id)}
                    aria-busy={busy() === action().id ? "true" : undefined}
                    onKeyDown={(e) => {
                      blockRepeatedEnter(e);
                    }}
                    onClick={(e) =>
                      void respond(
                        action().id,
                        action().response,
                        isKeyboardActivation(e),
                        e.currentTarget,
                      )
                    }
                  >
                    {action().label}
                  </Button>
                )}
              </Keyed>
            </div>
          </>
        }
      >
        <div
          ref={scrollFadeRef({
            focusLabel: () => t("composer.prompt.questions", { count: questions().length }),
          })}
          class={styles.questions}
        >
          <For keyed={false} each={questions()}>
            {(question, index) => (
              <fieldset
                class={styles.question}
                disabled={props.disabled}
                aria-disabled={inFlight() ? "true" : undefined}
              >
                <legend class={styles.legend}>
                  {question().question}
                  <Show when={question().multiSelect}>
                    <span class={styles.hint}>{t("composer.prompt.chooseAny")}</span>
                  </Show>
                </legend>
                <div
                  ref={hoverGlideRef({
                    rows: 'label:not(:has(:disabled, [aria-disabled="true"]))',
                  })}
                  class={styles.options}
                >
                  <Keyed each={question().options} by={(option) => option.label}>
                    {(option) => (
                      <ChoiceRow
                        type={question().multiSelect ? "checkbox" : "radio"}
                        name={`${request().id}:${index}`}
                        checked={answerAt(index).selected.includes(option().label)}
                        aria-disabled={inFlight() ? "true" : undefined}
                        label={option().label}
                        description={option().description}
                        onChange={() => toggleOption(index, question(), option().label)}
                      />
                    )}
                  </Keyed>
                </div>
                <Show when={question().allowOther}>
                  <input
                    type={question().secret ? "password" : "text"}
                    name={`prompt-answer-${index}`}
                    class={`${form.input} ${styles.other}`}
                    aria-label={t("composer.prompt.otherAnswerLabel", {
                      question: question().question,
                    })}
                    placeholder={
                      question().placeholder ??
                      (question().options.length > 0
                        ? t("composer.prompt.otherPlaceholder")
                        : t("composer.prompt.answerPlaceholder"))
                    }
                    autocomplete={question().secret ? "new-password" : "off"}
                    autocapitalize={question().secret ? "off" : undefined}
                    autocorrect={question().secret ? "off" : undefined}
                    spellcheck={question().secret ? "false" : undefined}
                    enterkeyhint="send"
                    readonly={inFlight()}
                    aria-disabled={inFlight() ? "true" : undefined}
                    value={answerAt(index).other}
                    onInput={(e) => setOther(index, question(), e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" || isImeKeyEvent(e)) return;
                      e.preventDefault();
                      if (e.repeat || blocked()) return;
                      submitAnswers(true, e.currentTarget);
                    }}
                  />
                </Show>
              </fieldset>
            )}
          </For>
        </div>
        <div class={styles.footer}>
          <Button
            variant="secondary"
            class={styles.action}
            disabled={props.disabled}
            aria-disabled={inFlight() ? "true" : undefined}
            pending={pendingFor("dismiss")}
            onKeyDown={(e) => {
              blockRepeatedEnter(e);
            }}
            onClick={(e) =>
              void respond(
                "dismiss",
                { behavior: "deny" },
                isKeyboardActivation(e),
                e.currentTarget,
              )
            }
          >
            {t("composer.prompt.dismiss")}
          </Button>
          <Button
            variant="primary"
            class={styles.action}
            disabled={sendDisabled()}
            aria-disabled={inFlight() ? "true" : undefined}
            pending={pendingFor("send")}
            aria-busy={busy() === "send" ? "true" : undefined}
            onKeyDown={(e) => {
              blockRepeatedEnter(e);
            }}
            onClick={(e) => submitAnswers(isKeyboardActivation(e), e.currentTarget)}
          >
            {t("composer.prompt.send")}
          </Button>
        </div>
      </Show>
    </div>
  );
}

export function PromptCard(props: PromptCardProps) {
  const { presence, entered, requestId, respondWithFocus, cardRef } =
    createPromptCardController(props);
  return (
    <Show when={requestId()}>
      <div
        ref={cardRef}
        class={styles.card}
        data-state={entered() ? "open" : "closed"}
        data-enter={presence.animated() ? "true" : undefined}
        inert={presence.exiting()}
      >
        <Show when={requestId()} keyed>
          {(_id) => (
            <Show when={presence.value()}>
              {(snap) => (
                <PromptBody
                  request={snap().request}
                  cwd={snap().cwd}
                  hostId={snap().hostId}
                  readFile={snap().readFile}
                  total={snap().total}
                  disabled={props.disabled}
                  onRespond={respondWithFocus}
                />
              )}
            </Show>
          )}
        </Show>
      </div>
    </Show>
  );
}

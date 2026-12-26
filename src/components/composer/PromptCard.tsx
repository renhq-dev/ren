import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  Index,
  Match,
  onCleanup,
  Show,
  Switch,
  untrack,
} from "solid-js";
import type { RenAgent, RenAgentPermissionResponse } from "@ren/client";
import {
  findComposerInput,
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
} from "../../lib/interaction/focusHandoff";
import { t } from "../../lib/i18n/runtime";
import { Keyed } from "../../lib/keyed";
import {
  blockRepeatedEnter,
  isImeKeyEvent,
  isKeyboardActivation,
} from "../../lib/interaction/keyGuards";
import { ignoreHeldKey } from "../../lib/interaction/heldEnter";
import { announcePolite } from "../../lib/interaction/liveAnnouncement";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { createEnterPhase, createPresenceValue, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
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
import { parseMessageSegments } from "../../lib/timeline/segments";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { CodeBlock } from "../timeline/CodeBlock";
import { Markdown } from "../ui/Markdown";
import { Button } from "../ui/Button";
import { ChoiceRow } from "../ui/ChoiceRow";
import { CopyButton } from "../ui/CopyButton";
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

type PlanSegment =
  | { kind: "markdown"; key: string; text: string }
  | { kind: "code"; key: string; lang: string; code: string };

function segmentPlanMarkdown(text: string): PlanSegment[] {
  const out: PlanSegment[] = [];
  let mdParts: string[] = [];
  let mdIndex = 0;

  const flushMarkdown = () => {
    if (mdParts.length === 0) return;
    out.push({ kind: "markdown", key: `md:${mdIndex++}`, text: mdParts.join("\n\n") });
    mdParts = [];
  };

  for (const seg of parseMessageSegments(text)) {
    if (seg.kind === "code") {
      flushMarkdown();
      out.push({ kind: "code", key: seg.key, lang: seg.lang, code: seg.code });
    } else if (seg.kind === "markdown") {
      mdParts.push(seg.text);
    } else if (seg.kind === "image") {
      mdParts.push(`![${seg.alt}](${seg.src})`);
    } else if (seg.kind === "visual") {
      mdParts.push(`[${seg.title}](file://${encodeURI(seg.path)})`);
    } else {
      mdParts.push(`[${seg.caption || seg.src}](${seg.src})`);
    }
  }
  flushMarkdown();
  return out;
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
    return text ? segmentPlanMarkdown(text) : [];
  });
  const summary = createMemo(() => describePrompt(request(), props.cwd));
  const actions = createMemo(() => promptActions(request()));
  const alwaysScope = createMemo(() => actions().find((action) => action.scope)?.scope);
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
    response: RenAgentPermissionResponse,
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
    <div role="group" aria-label={title()} tabIndex={-1} class={styles.body}>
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
                        ref={attachScrollFade}
                        class={styles.code}
                        tabIndex={0}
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
                ref={attachScrollFade}
                class={styles.plan}
                tabIndex={0}
                role="region"
                aria-label={t("composer.prompt.planPreview")}
                data-selectable="true"
              >
                <div class={styles.planSegments}>
                  <Keyed each={planSegments()} by={(seg) => seg.key}>
                    {(seg) => (
                      <Switch>
                        <Match when={seg().kind === "code"}>
                          <CodeBlock
                            lang={(seg() as Extract<PlanSegment, { kind: "code" }>).lang}
                            code={(seg() as Extract<PlanSegment, { kind: "code" }>).code}
                          />
                        </Match>
                        <Match when={seg().kind === "markdown"}>
                          <Markdown
                            compact
                            segment
                            text={(seg() as Extract<PlanSegment, { kind: "markdown" }>).text}
                            listCode={(block) => <CodeBlock lang={block.lang} code={block.code} />}
                            hostId={props.hostId}
                            readFile={props.readFile}
                          />
                        </Match>
                      </Switch>
                    )}
                  </Keyed>
                </div>
              </div>
            </Show>
            <Show when={alwaysScope()}>
              {(scope) => (
                <div
                  ref={(el) =>
                    attachScrollFade(el, {
                      observeMutations: false,
                      focusLabel: t("composer.prompt.alwaysAllowScopeLabel"),
                    })
                  }
                  class={styles.scope}
                  data-selectable="true"
                  translate="no"
                >
                  {t("composer.prompt.alwaysAllowCovers", { scope: scope() })}
                </div>
              )}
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
                    aria-busy={busy() === action().id || undefined}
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
          ref={(el) =>
            attachScrollFade(el, {
              focusLabel: () => t("composer.prompt.questions", { count: questions().length }),
            })
          }
          class={styles.questions}
        >
          <Index each={questions()}>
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
                  ref={(el) =>
                    attachHoverGlide(el, {
                      rows: 'label:not(:has(:disabled, [aria-disabled="true"]))',
                    })
                  }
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
                    autocomplete="off"
                    autocapitalize={question().secret ? "off" : undefined}
                    autocorrect={question().secret ? "off" : undefined}
                    spellcheck={question().secret ? false : undefined}
                    enterkeyhint="send"
                    readOnly={inFlight()}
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
          </Index>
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
            aria-busy={busy() === "send" || undefined}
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

  createComputed(() => {
    const nextId = requestId();
    const nextExiting = presence.exiting();
    untrack(() => {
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
    });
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

  let lastAnnouncedThreadId = untrack(() => props.threadId);
  let lastAnnouncedId = untrack(() => activeRequest().request?.id ?? null);
  createEffect(() => {
    const tid = props.threadId;
    const req = activeRequest().request;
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
    const label =
      questions.length > 0
        ? t("composer.prompt.questions", { count: questions.length })
        : readPlanText(req)
          ? t("composer.prompt.reviewPlan")
          : describePrompt(req, props.cwd).title;
    announcePolite(label);
  });

  createEffect(() => {
    const permissionsOf = (thread: { pendingPermissions?: RenAgent["pendingPermissions"] }) =>
      thread.pendingPermissions ?? [];
    const pending = new Set(
      [...props.requests, ...props.threads.flatMap(permissionsOf)].map((request) => request.id),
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
        <LinkPreview root={() => cardEl} />
      </div>
    </Show>
  );
}

import { createMemo, createRenderEffect, createSignal, For, onCleanup, untrack } from "solid-js";
import { createCodeBlockLines } from "../../lib/timeline/codeLines";
import { shortTooltip } from "../../lib/timeline/tooltip";
import { t } from "../../lib/i18n/runtime";
import { normalizeLanguage, type CodeToken } from "../../lib/timeline/highlight";
import { preserveRowTextSelection } from "../../lib/timeline/rowSelection";
import {
  createVisibleLinePainter,
  VISIBLE_PAINT_MIN_LINES,
  type VisibleLinePainter,
} from "../../lib/timeline/visibleLinePaint";
import type { MarkdownCodeProps } from "../shared/Markdown";
import { CopyButton } from "../ui/CopyButton";
import styles from "./CodeBlock.module.css";

interface CodeBlockProps extends MarkdownCodeProps {
  arrive?: boolean;
  streaming?: boolean;
  hydrating?: boolean | undefined;
}

function diffLineKind(tokens: readonly CodeToken[], isDiff: boolean): 1 | -1 | 0 {
  const first = tokens[0];
  if (!first) return 0;
  if (first.kind === "addition") return 1;
  if (first.kind === "deletion") return -1;
  if (!isDiff || first.kind !== null) return 0;
  if (first.text.startsWith("+") && !first.text.startsWith("+++")) return 1;
  if (first.text.startsWith("-") && !first.text.startsWith("---")) return -1;
  return 0;
}

function splitTrailingNewline(tokens: readonly CodeToken[]): {
  tokens: readonly CodeToken[];
  trailingNewline: boolean;
} {
  const last = tokens.at(-1);
  if (!last?.text.endsWith("\n")) return { tokens, trailingNewline: false };
  const trimmed = last.text.slice(0, -1);
  const head = tokens.slice(0, -1);
  return {
    tokens: trimmed ? [...head, { kind: last.kind, text: trimmed }] : head,
    trailingNewline: true,
  };
}

function joinTokenText(tokens: readonly CodeToken[]): string {
  if (tokens.length === 1) return tokens[0]?.text ?? "";
  let out = "";
  for (const token of tokens) out += token.text;
  return out;
}

function isPlainTokens(tokens: readonly CodeToken[], isDiff: boolean): boolean {
  return !isDiff && tokens.length <= 1 && !tokens[0]?.kind;
}

function appendTokens(target: Node, tokens: readonly CodeToken[]): void {
  const doc = target.ownerDocument ?? document;
  for (const token of tokens) {
    const cls = token.kind ? styles[token.kind] : undefined;
    if (cls) {
      const span = doc.createElement("span");
      span.className = cls;
      span.textContent = token.text;
      target.appendChild(span);
    } else {
      target.appendChild(doc.createTextNode(token.text));
    }
  }
}

function appendEol(target: Node, doc: Document): void {
  const eol = doc.createElement("span");
  eol.className = styles.eol ?? "";
  eol.textContent = "\n";
  target.appendChild(eol);
}

function renderPlainBlockLine(el: HTMLSpanElement, text: string): void {
  delete el.dataset.diff;
  if (text === "" || text === "\n") {
    el.textContent = text;
    return;
  }
  const hasNewline = text.endsWith("\n");
  if (!hasNewline) {
    el.textContent = text;
    return;
  }
  const doc = el.ownerDocument;
  const body = text.slice(0, -1);
  if (!el.firstChild && !el.isConnected) {
    el.appendChild(doc.createTextNode(body));
    appendEol(el, doc);
    return;
  }
  const frag = doc.createDocumentFragment();
  frag.appendChild(doc.createTextNode(body));
  appendEol(frag, doc);
  el.replaceChildren(frag);
}

function renderCodeLineDom(
  el: HTMLSpanElement,
  tokens: readonly CodeToken[],
  isDiff: boolean,
): void {
  const kind = diffLineKind(tokens, isDiff);
  if (kind === 1) el.dataset.diff = "add";
  else if (kind === -1) el.dataset.diff = "del";
  else delete el.dataset.diff;

  if (!isDiff && isPlainTokens(tokens, false)) {
    renderPlainBlockLine(el, tokens[0]?.text ?? "");
    return;
  }

  const doc = el.ownerDocument;
  const { tokens: bodyTokens, trailingNewline } = splitTrailingNewline(tokens);
  if (bodyTokens.length === 0 && trailingNewline) {
    el.textContent = "\n";
    return;
  }

  const build = (target: Node) => {
    if (isDiff && kind !== 0) {
      const text = joinTokenText(bodyTokens);
      const signSpan = doc.createElement("span");
      signSpan.className = (kind === 1 ? styles.addition : styles.deletion) ?? "";
      signSpan.textContent = text.slice(0, 1);
      target.appendChild(signSpan);
      if (text.length > 1) target.appendChild(doc.createTextNode(text.slice(1)));
    } else {
      appendTokens(target, bodyTokens);
    }
    if (trailingNewline) appendEol(target, doc);
  };

  if (!el.firstChild && !el.isConnected) {
    build(el);
    return;
  }
  const frag = doc.createDocumentFragment();
  build(frag);
  el.replaceChildren(frag);
}

function CodeLine(props: {
  tokens: readonly CodeToken[];
  arrive: boolean;
  isDiff: boolean;
  shouldDeferOffscreen: () => boolean;
  painter: VisibleLinePainter;
}) {
  const arrival = untrack(() => props.arrive)
    ? (() => {
        const [fading, setFading] = createSignal(true);
        const settle = (e: AnimationEvent) => {
          if (e.target === e.currentTarget) setFading(false);
        };
        return { fading, settle };
      })()
    : null;
  const painter = untrack(() => props.painter);
  const shouldDeferOffscreen = untrack(() => props.shouldDeferOffscreen);
  let lineEl: HTMLSpanElement | undefined;
  let renderedText: string | null = null;

  onCleanup(() => {
    if (lineEl) painter.clear(lineEl);
  });

  const applyTokens = (el: HTMLSpanElement, tokens: readonly CodeToken[], isDiff: boolean) => {
    const nextText = joinTokenText(tokens);
    if (!shouldDeferOffscreen() || isPlainTokens(tokens, isDiff)) {
      painter.clear(el);
      renderedText = nextText;
      preserveRowTextSelection(el, el, () => renderCodeLineDom(el, tokens, isDiff));
      return;
    }
    if (renderedText !== nextText) {
      renderedText = nextText;
      preserveRowTextSelection(el, el, () => renderPlainBlockLine(el, nextText));
    }
    painter.enqueue(el, () => {
      preserveRowTextSelection(el, el, () => renderCodeLineDom(el, tokens, isDiff));
    });
  };

  createRenderEffect(
    () => [props.tokens, props.isDiff] as const,
    ([tokens, isDiff]) => {
      if (lineEl) applyTokens(lineEl, tokens, isDiff);
    },
    { defer: true },
  );

  return (
    <span
      ref={(el) => {
        lineEl = el;
        applyTokens(
          el,
          untrack(() => props.tokens),
          untrack(() => props.isDiff),
        );
      }}
      class={styles.line}
      data-arrive={arrival?.fading() ? "materialize" : undefined}
      onAnimationEnd={arrival?.settle}
      onAnimationCancel={arrival?.settle}
    />
  );
}

export function CodeBlock(props: CodeBlockProps) {
  const language = createMemo(() => normalizeLanguage(props.lang));
  const isDiff = createMemo(() => language() === "diff");
  const langLabel = createMemo(() => props.lang.trim());
  const langTooltip = createMemo(() => shortTooltip(langLabel()));
  const regionLabel = createMemo(() =>
    langLabel() ? t("timeline.code.regionLang", { lang: langLabel() }) : t("timeline.code.region"),
  );
  const copyAriaLabel = createMemo(() =>
    langLabel() ? t("timeline.code.copyLang", { lang: langLabel() }) : t("timeline.code.copy"),
  );
  const copiedAriaLabel = createMemo(() =>
    langLabel() ? t("timeline.code.copiedLang", { lang: langLabel() }) : t("timeline.code.copied"),
  );
  const arrive = untrack(() => Boolean(props.arrive));
  const state = createCodeBlockLines({
    code: () => props.code,
    language,
    streaming: () => Boolean(props.streaming),
    hydrating: () => Boolean(props.hydrating),
    arrive,
  });
  const shouldDeferOffscreen = () => untrack(state.lines).length > VISIBLE_PAINT_MIN_LINES;
  let codeEl: HTMLElement | undefined;
  const painter = createVisibleLinePainter(() => codeEl);
  onCleanup(() => painter.dispose());

  return (
    <div
      class={styles.card}
      role="region"
      aria-label={regionLabel()}
      data-arrive={state.arriving() ? "materialize" : undefined}
      onAnimationEnd={state.settle}
      onAnimationCancel={state.settle}
    >
      <div class={styles.header} data-search-skip="">
        <span
          class={styles.lang}
          aria-hidden="true"
          translate={langLabel() ? "no" : undefined}
          data-tooltip={langTooltip()}
          data-tooltip-overflow={langTooltip() ? "true" : undefined}
        >
          {langLabel() || t("timeline.code.plainText")}
        </span>
        <CopyButton
          text={props.code}
          label={t("timeline.code.copy")}
          aria-label={copyAriaLabel()}
          copiedLabel={copiedAriaLabel()}
        />
      </div>
      <pre
        class={styles.pre}
        data-diff={isDiff() ? "true" : undefined}
        data-selectable="true"
        data-search-text=""
        translate="no"
      >
        <code
          ref={(el) => {
            codeEl = el;
          }}
          class={styles.code}
        >
          <For keyed={false} each={state.lines()}>
            {(line, index) => (
              <CodeLine
                tokens={line()}
                arrive={state.shouldFadeLine(index)}
                isDiff={isDiff()}
                shouldDeferOffscreen={shouldDeferOffscreen}
                painter={painter}
              />
            )}
          </For>
        </code>
      </pre>
    </div>
  );
}

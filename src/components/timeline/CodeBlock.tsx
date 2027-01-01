import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import { createCodeBlockLines } from "../../lib/timeline/codeLines";
import { shortTooltip } from "../../lib/timeline/tooltip";
import { t } from "../../lib/i18n/runtime";
import { loadLanguage, normalizeLanguage, type CodeToken } from "../../lib/timeline/highlight";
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

function CodeLine(props: { tokens: readonly CodeToken[]; arrive: boolean; isDiff: boolean }) {
  const arrival = untrack(() => props.arrive)
    ? (() => {
        const [fading, setFading] = createSignal(true);
        const settle = (e: AnimationEvent) => {
          if (e.target === e.currentTarget) setFading(false);
        };
        return { fading, settle };
      })()
    : null;
  const diffKind = createMemo(() => diffLineKind(props.tokens, props.isDiff));
  const display = createMemo(() =>
    props.isDiff
      ? splitTrailingNewline(props.tokens)
      : { tokens: props.tokens, trailingNewline: false },
  );
  const diffParts = createMemo(() => {
    const kind = diffKind();
    if (!kind) return null;
    const text = display()
      .tokens.map((token) => token.text)
      .join("");
    return {
      kind,
      sign: text.slice(0, 1),
      rest: text.slice(1),
    };
  });

  return (
    <span
      class={styles.line}
      data-diff={diffKind() === 1 ? "add" : diffKind() === -1 ? "del" : undefined}
      data-arrive={arrival?.fading() ? "materialize" : undefined}
      onAnimationEnd={arrival?.settle}
      onAnimationCancel={arrival?.settle}
    >
      <Show
        when={diffParts()}
        fallback={
          <For keyed={false} each={display().tokens}>
            {(token) => {
              const tokenClass = () => {
                const { kind } = token();
                return kind ? styles[kind] : undefined;
              };
              return <span class={tokenClass()}>{token().text}</span>;
            }}
          </For>
        }
      >
        {(parts) => (
          <>
            <span class={parts().kind === 1 ? styles.addition : styles.deletion}>
              {parts().sign}
            </span>
            {parts().rest}
          </>
        )}
      </Show>
      <Show when={display().trailingNewline}>
        <span class={styles.eol}>{"\n"}</span>
      </Show>
    </span>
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

  createEffect(
    () => (state.loadedLanguage() ? null : language()),
    (wanted) => {
      if (wanted) void loadLanguage(wanted);
    },
  );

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
        <code class={styles.code}>
          <For keyed={false} each={state.lines()}>
            {(line, index) => (
              <CodeLine tokens={line()} arrive={state.shouldFadeLine(index)} isDiff={isDiff()} />
            )}
          </For>
        </code>
      </pre>
    </div>
  );
}

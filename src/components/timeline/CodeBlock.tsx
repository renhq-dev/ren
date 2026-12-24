import { createEffect, createMemo, createSignal, Index, untrack } from "solid-js";
import { createCodeBlockLines } from "../../lib/timeline/codeLines";
import { loadLanguage, normalizeLanguage, type CodeToken } from "../../lib/timeline/highlight";
import { CopyButton } from "../ui/CopyButton";
import styles from "./CodeBlock.module.css";

interface CodeBlockProps {
  lang: string;
  code: string;
  arrive?: boolean;
  streaming?: boolean;
  hydrating?: boolean;
}

function CodeLine(props: { tokens: readonly CodeToken[]; arrive: boolean }) {
  const [fading, setFading] = createSignal(untrack(() => props.arrive));
  const settle = (e: AnimationEvent) => {
    if (e.target === e.currentTarget) setFading(false);
  };
  return (
    <span
      class={styles.line}
      data-arrive={fading() ? "materialize" : undefined}
      onAnimationEnd={settle}
      onAnimationCancel={settle}
    >
      <Index each={props.tokens}>
        {(token) => {
          const tokenClass = () => {
            const { kind } = token();
            return kind ? styles[kind] : undefined;
          };
          return <span class={tokenClass()}>{token().text}</span>;
        }}
      </Index>
    </span>
  );
}

export function CodeBlock(props: CodeBlockProps) {
  const language = createMemo(() => normalizeLanguage(props.lang));
  const state = createCodeBlockLines({
    code: () => props.code,
    language,
    streaming: () => Boolean(props.streaming),
    hydrating: () => Boolean(props.hydrating),
    arrive: untrack(() => Boolean(props.arrive)),
  });

  createEffect(() => {
    const wanted = language();
    if (wanted && !state.loadedLanguage()) void loadLanguage(wanted);
  });

  return (
    <div
      class={styles.card}
      data-arrive={state.arriving() ? "materialize" : undefined}
      onAnimationEnd={state.settle}
      onAnimationCancel={state.settle}
    >
      <div class={styles.header} data-search-skip="">
        <span
          class={styles.lang}
          data-tooltip={props.lang || undefined}
          data-tooltip-overflow="true"
        >
          {props.lang || "text"}
        </span>
        <CopyButton text={props.code} label="Copy code" />
      </div>
      <pre class={styles.pre} data-selectable="true" data-search-text="">
        <code class={styles.code}>
          <Index each={state.lines()}>
            {(line, index) => <CodeLine tokens={line()} arrive={state.shouldFadeLine(index)} />}
          </Index>
        </code>
      </pre>
    </div>
  );
}

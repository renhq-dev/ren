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
  hydrating?: boolean | undefined;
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
  const langLabel = createMemo(() => props.lang.trim());
  const regionLabel = createMemo(() => (langLabel() ? `${langLabel()} code` : "Code"));
  const copyAriaLabel = createMemo(() => (langLabel() ? `Copy ${langLabel()} code` : "Copy code"));
  const copiedAriaLabel = createMemo(() =>
    langLabel() ? `Copied ${langLabel()} code` : "Copied code",
  );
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
          translate="no"
          data-tooltip={langLabel() || undefined}
          data-tooltip-overflow="true"
        >
          {langLabel() || "text"}
        </span>
        <CopyButton
          text={props.code}
          label="Copy code"
          aria-label={copyAriaLabel()}
          copiedLabel={copiedAriaLabel()}
        />
      </div>
      <pre class={styles.pre} data-selectable="true" data-search-text="" translate="no">
        <code class={styles.code}>
          <Index each={state.lines()}>
            {(line, index) => <CodeLine tokens={line()} arrive={state.shouldFadeLine(index)} />}
          </Index>
        </code>
      </pre>
    </div>
  );
}

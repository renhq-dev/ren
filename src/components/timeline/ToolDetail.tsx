import { createMemo, createRenderEffect, For, onMount, Show, untrack } from "solid-js";
import { attachScrollFade, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import { t } from "../../lib/i18n/runtime";
import type { DiffLine } from "../../lib/git/lineDiff";
import { Keyed } from "../../lib/keyed";
import { syncTextNode } from "../../lib/timeline/textAppend";
import {
  reconcileToolSections,
  toolSectionKeys,
  type ToolSection,
} from "../../lib/timeline/toolCalls";
import styles from "./ToolDetail.module.css";

const SIGNS: Record<Exclude<DiffLine["kind"], "gap">, string> = {
  add: "+ ",
  remove: "- ",
  context: "  ",
  note: "",
};

export function DiffRow(props: { line: DiffLine }) {
  return (
    <div
      class={styles.line}
      data-kind={props.line.kind}
      translate={props.line.kind === "gap" ? undefined : "no"}
    >
      {props.line.kind === "gap"
        ? t("timeline.diff.unchangedLines", { count: props.line.count })
        : `${SIGNS[props.line.kind]}${props.line.text}`}
    </div>
  );
}

export function DiffLines(props: { lines: readonly DiffLine[] }) {
  return <For each={props.lines}>{(line) => <DiffRow line={line} />}</For>;
}

function AppendingText(props: { text: string }) {
  const node = document.createTextNode("");
  createRenderEffect(() => syncTextNode(node, props.text));
  return node;
}

interface ToolDetailProps {
  sections: readonly ToolSection[];
  startAtEnd: boolean;
}

export function ToolDetail(props: ToolDetailProps) {
  let scrollEl: HTMLDivElement | undefined;
  const slots = createMemo<readonly ToolSection[]>(
    (prev) => reconcileToolSections(prev, props.sections),
    [],
  );
  const keyed = createMemo(() => {
    const list = slots();
    const keys = toolSectionKeys(list);
    return list.map((section, i) => ({ key: keys[i] ?? `${section.kind}:${i}`, section }));
  });

  onMount(() => {
    if (scrollEl && props.startAtEnd) scrollEl.scrollTop = scrollEl.scrollHeight;
  });

  return (
    <div
      ref={(el) => {
        scrollEl = el;
        attachScrollFade(el, { size: SCROLL_FADE_SM });
      }}
      class={styles.detail}
      tabIndex={0}
      role="region"
      aria-label={t("timeline.steps.detailsLabel")}
      data-selectable="true"
    >
      <Show
        when={keyed().length > 0}
        fallback={<div class={styles.empty}>{t("timeline.steps.noDetails")}</div>}
      >
        <Keyed each={keyed()} by={(slot) => slot.key}>
          {(slot) => {
            const section = () => slot().section;
            const kind = untrack(section).kind;
            const text = () => {
              const s = section();
              return "text" in s ? s.text : "";
            };
            const lines = () => {
              const s = section();
              return s.kind === "diff" ? s.lines : [];
            };
            const fields = () => {
              const s = section();
              return s.kind === "fields" ? s.fields : [];
            };
            const body =
              kind === "diff" ? (
                <DiffLines lines={lines()} />
              ) : kind === "fields" ? (
                <For each={fields()}>
                  {([key, value]) => (
                    <div>
                      <span class={styles.key}>{key}:</span>
                      <Show when={value.includes("\n")} fallback=" ">
                        <br />
                      </Show>
                      {value}
                    </div>
                  )}
                </For>
              ) : (
                <AppendingText text={text()} />
              );
            return (
              <div class={styles.section} data-kind={kind} translate="no">
                {body}
              </div>
            );
          }}
        </Keyed>
      </Show>
    </div>
  );
}

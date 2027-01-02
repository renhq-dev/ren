import {
  createMemo,
  createRenderEffect,
  For,
  onSettled,
  Show,
  untrack,
  type Accessor,
} from "solid-js";
import { ownedRef } from "../../lib/ownedRef";
import { attachScrollFade, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import { t } from "../../lib/i18n/runtime";
import type { DiffLine } from "../../lib/git/lineDiff";
import { Keyed } from "../../lib/keyed";
import { toolSectionKeys, type ToolSection } from "../../lib/timeline/toolCalls";
import { CopyButton } from "../ui/CopyButton";
import styles from "./ToolDetail.module.css";

const SIGNS: Record<Exclude<DiffLine["kind"], "gap">, string> = {
  add: "+ ",
  remove: "- ",
  context: "  ",
  note: "",
};

function formatToolSectionsForCopy(sections: readonly ToolSection[]): string {
  return sections
    .map((section) => {
      if (section.kind === "diff") {
        return section.lines
          .map((line) =>
            line.kind === "gap"
              ? t("timeline.diff.unchangedLines", { count: line.count })
              : [SIGNS[line.kind], line.text].join(""),
          )
          .join("\n");
      }
      if (section.kind === "fields") {
        return section.fields
          .map(([key, value]) => [key, ":", value.includes("\n") ? "\n" : " ", value].join(""))
          .join("\n");
      }
      return section.text;
    })
    .filter((part) => part.length > 0)
    .join("\n\n");
}

function setElementText(el: HTMLElement, text: string): void {
  const first = el.firstChild;
  if (first?.nodeType === 3 && !first.nextSibling) {
    if (first.nodeValue !== text) first.nodeValue = text;
  } else {
    el.textContent = text;
  }
}

function patchDiffTextNode(
  parent: HTMLDivElement,
  cursor: ChildNode | null,
  text: string,
): ChildNode | null {
  if (cursor?.nodeType === 3) {
    if (cursor.nodeValue !== text) cursor.nodeValue = text;
    return cursor.nextSibling;
  }
  const node = parent.ownerDocument.createTextNode(text);
  if (cursor) {
    const next = cursor.nextSibling;
    parent.replaceChild(node, cursor);
    return next;
  }
  parent.appendChild(node);
  return null;
}

function patchDiffElementNode(
  parent: HTMLDivElement,
  cursor: ChildNode | null,
  tag: "SPAN" | "MARK",
  className: string,
  text: string,
): ChildNode | null {
  if (cursor instanceof HTMLElement && cursor.nodeName === tag) {
    if (cursor.className !== className) cursor.className = className;
    setElementText(cursor, text);
    return cursor.nextSibling;
  }
  const el = parent.ownerDocument.createElement(tag === "SPAN" ? "span" : "mark");
  el.className = className;
  el.textContent = text;
  if (cursor) {
    const next = cursor.nextSibling;
    parent.replaceChild(el, cursor);
    return next;
  }
  parent.appendChild(el);
  return null;
}

interface DiffRowState {
  row: DiffLine | undefined;
  gapText: string | undefined;
  kind: DiffLine["kind"] | undefined;
  paired: boolean;
  noTranslate: boolean;
}

function fillDiffRow(
  el: HTMLDivElement,
  row: DiffLine,
  gapText: string | undefined,
  state: DiffRowState,
): void {
  if (state.kind !== row.kind) {
    state.kind = row.kind;
    el.setAttribute("data-kind", row.kind);
  }
  if (row.kind === "gap") {
    if (state.paired) {
      state.paired = false;
      el.removeAttribute("data-paired");
    }
    if (state.noTranslate) {
      state.noTranslate = false;
      el.removeAttribute("translate");
    }
    setElementText(el, gapText ?? "");
    return;
  }
  const nextPaired = Boolean(row.segments);
  if (state.paired !== nextPaired) {
    state.paired = nextPaired;
    if (nextPaired) el.setAttribute("data-paired", "true");
    else el.removeAttribute("data-paired");
  }
  if (!state.noTranslate) {
    state.noTranslate = true;
    el.setAttribute("translate", "no");
  }

  const hasSign = row.kind !== "note";
  const segments = row.segments;
  if (!hasSign && (!segments || segments.length === 0)) {
    setElementText(el, row.text);
    return;
  }
  if (!el.firstChild && !el.isConnected) {
    const doc = el.ownerDocument;
    if (hasSign) {
      const sign = doc.createElement("span");
      sign.className = styles.sign ?? "";
      sign.textContent = SIGNS[row.kind];
      el.appendChild(sign);
    }
    if (segments && segments.length > 0) {
      for (const part of segments) {
        if (part.changed) {
          const mark = doc.createElement("mark");
          mark.className = styles.mark ?? "";
          mark.textContent = part.text;
          el.appendChild(mark);
        } else {
          el.appendChild(doc.createTextNode(part.text));
        }
      }
    } else {
      el.appendChild(doc.createTextNode(row.text));
    }
    return;
  }

  let cursor = el.firstChild;
  if (hasSign) {
    cursor = patchDiffElementNode(el, cursor, "SPAN", styles.sign ?? "", SIGNS[row.kind]);
  }
  if (segments && segments.length > 0) {
    for (const part of segments) {
      cursor = part.changed
        ? patchDiffElementNode(el, cursor, "MARK", styles.mark ?? "", part.text)
        : patchDiffTextNode(el, cursor, part.text);
    }
  } else {
    cursor = patchDiffTextNode(el, cursor, row.text);
  }
  while (cursor) {
    const next = cursor.nextSibling;
    el.removeChild(cursor);
    cursor = next;
  }
}

export function renderDiffRow(line: Accessor<DiffLine>) {
  let el: HTMLDivElement | undefined;
  const state: DiffRowState = {
    row: undefined,
    gapText: undefined,
    kind: undefined,
    paired: false,
    noTranslate: false,
  };
  const sync = (row: DiffLine, gapText: string | undefined) => {
    if (!el || (state.row === row && state.gapText === gapText)) return;
    state.row = row;
    state.gapText = gapText;
    fillDiffRow(el, row, gapText, state);
  };
  createRenderEffect(
    () => {
      const row = line();
      return row.kind === "gap" ? t("timeline.diff.unchangedLines", { count: row.count }) : row;
    },
    (value) => {
      if (typeof value === "string") sync(untrack(line), value);
      else sync(value, undefined);
    },
    { defer: true },
  );
  return (
    <div
      ref={(node) => {
        el = node;
        untrack(() => {
          const row = line();
          const gapText =
            row.kind === "gap"
              ? t("timeline.diff.unchangedLines", { count: row.count })
              : undefined;
          sync(row, gapText);
        });
      }}
      class={styles.line}
    />
  );
}

function DiffLines(props: { lines: readonly DiffLine[] }) {
  return (
    <For keyed={false} each={props.lines}>
      {renderDiffRow}
    </For>
  );
}

export function syncTextNode(node: Pick<Text, "data" | "appendData">, next: string): void {
  const prev = node.data;
  if (prev === next) return;
  if (next.length > prev.length && next.startsWith(prev)) {
    node.appendData(next.slice(prev.length));
  } else {
    node.data = next;
  }
}

function AppendingText(props: { text: string }) {
  const node = document.createTextNode("");
  createRenderEffect(
    () => props.text,
    (text) => syncTextNode(node, text),
  );
  return node;
}

interface ToolDetailProps {
  sections: readonly ToolSection[];
  startAtEnd: boolean;
}

const MAX_HEADER_HEADING_CHARS = 240;

export function ToolDetail(props: ToolDetailProps) {
  let scrollEl: HTMLDivElement | undefined;
  const sections = createMemo(() => props.sections);
  const keyed = createMemo(() => {
    const list = sections();
    const keys = toolSectionKeys(list);
    return list.map((section, i) => ({ key: keys[i] ?? `${section.kind}:${i}`, section }));
  });
  const copyText = createMemo(() => formatToolSectionsForCopy(sections()));
  const headerHeading = createMemo(() => {
    const first = sections()[0];
    return first?.kind === "heading" &&
      !first.text.includes("\n") &&
      first.text.length <= MAX_HEADER_HEADING_CHARS
      ? first.text
      : null;
  });
  const bodyKeyed = createMemo(() => (headerHeading() !== null ? keyed().slice(1) : keyed()));
  const showDetail = createMemo(() => keyed().length === 0 || bodyKeyed().length > 0);

  onSettled(() => {
    if (scrollEl && props.startAtEnd) scrollEl.scrollTop = scrollEl.scrollHeight;
  });

  return (
    <div
      class={styles.wrap}
      role={showDetail() ? undefined : "region"}
      aria-label={showDetail() ? undefined : t("timeline.steps.detailsLabel")}
    >
      <Show when={copyText()}>
        {(text) => (
          <div class={styles.header}>
            <Show
              when={headerHeading()}
              fallback={
                <span class={styles.headerLabel} aria-hidden="true">
                  {t("timeline.steps.detailsLabel")}
                </span>
              }
            >
              {(heading) => (
                <div
                  class={styles.headerHeading}
                  data-kind="heading"
                  translate="no"
                  data-selectable="true"
                >
                  <AppendingText text={heading()} />
                </div>
              )}
            </Show>
            <div class={styles.headerActions}>
              <CopyButton
                text={text()}
                label={t("timeline.steps.copyDetails")}
                copiedLabel={t("timeline.steps.copiedDetails")}
              />
            </div>
          </div>
        )}
      </Show>
      <Show when={showDetail()}>
        <div
          ref={(el) => {
            scrollEl = el;
          }}
          class={styles.detail}
          tabindex={0}
          role="region"
          aria-label={t("timeline.steps.detailsLabel")}
          data-selectable="true"
        >
          <div
            ref={ownedRef((el) => {
              const fade =
                scrollEl && attachScrollFade(scrollEl, { size: SCROLL_FADE_SM, contentEl: el });
              return () => fade?.stop();
            })}
          >
            <Show
              when={bodyKeyed().length > 0}
              fallback={<div class={styles.empty}>{t("timeline.steps.noDetails")}</div>}
            >
              <Keyed each={bodyKeyed()} by={(slot) => slot.key}>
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
                      <For keyed={false} each={fields()}>
                        {(field) => (
                          <div>
                            <span class={styles.key}>{field()[0]}:</span>
                            <Show when={field()[1].includes("\n")} fallback=" ">
                              <br />
                            </Show>
                            {field()[1]}
                          </div>
                        )}
                      </For>
                    ) : (
                      <AppendingText text={text()} />
                    );
                  return (
                    <div
                      class={styles.section}
                      data-kind={kind}
                      translate={kind === "diff" ? undefined : "no"}
                    >
                      {body}
                    </div>
                  );
                }}
              </Keyed>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  );
}

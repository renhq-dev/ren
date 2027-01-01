import {
  createEffect,
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  getOwner,
  onCleanup,
  runWithOwner,
  untrack,
  type Component,
} from "solid-js";
import { insert } from "@solidjs/web";
import {
  renderMarkdownBlocks,
  renderStreamingMarkdownBlocks,
  type StreamingMarkdownState,
} from "../../lib/timeline/markdown";
import type { MarkdownCodeSegment } from "../../lib/timeline/segments";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { t } from "../../lib/i18n/runtime";
import {
  attachScrollFade,
  SCROLL_FADE_SM,
  type ScrollFadeHandle,
} from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import {
  createBlockPatcher,
  mountedContent,
  resolveMarkdownStreamed,
} from "../../lib/timeline/streamFade";
import { completeStreamingMarkdown } from "../../lib/timeline/streamingMarkdown";
import { ImageFrame } from "./ImageFrame";
import styles from "./Markdown.module.css";

export type MarkdownCodeProps = Pick<
  Extract<MarkdownCodeSegment, { kind: "code" }>,
  "lang" | "code"
>;

type ListCode = Component<MarkdownCodeProps>;

interface MarkdownProps {
  text?: string;
  blocks?: readonly string[];
  streaming?: boolean;
  liveArrival?: boolean;
  hydrating?: boolean | undefined;
  compact?: boolean;
  segment?: boolean;
  listCode?: ListCode;
  cwd?: string | null | undefined;
  hostId?: string | null | undefined;
  readFile?: RenDaemonClient["readFile"] | null;
  connected?: boolean | undefined;
}

const FADE_ATTRS = new Set(["style", "data-scroll-fade", "tabindex", "role", "aria-label"]);

const INLINE_IMAGE_CLASSES = {
  frame: styles.inlineImageFrame ?? "",
  trigger: styles.inlineImgTrigger ?? "",
  img: styles.inlineImg ?? "",
  imgHidden: styles.inlineImgHidden ?? "",
  loading: styles.inlineImageLoading ?? "",
};

interface MountedInlineImage {
  sig: string;
  host: HTMLSpanElement;
  dispose: () => void;
}

function* descendants<T extends HTMLElement>(blocks: Element[], selector: string) {
  for (const block of blocks) yield* block.querySelectorAll<T>(selector);
}

function createMarkdownImages(
  hostId: () => string | null | undefined,
  readFile: () => RenDaemonClient["readFile"] | null | undefined,
  connected: () => boolean,
) {
  const owner = getOwner();
  const mounted = new Set<MountedInlineImage>();
  onCleanup(() => {
    for (const entry of mounted) entry.dispose();
    mounted.clear();
  });

  return (root: HTMLElement, changed: Element[]) => {
    const detachedBySig = new Map<string, MountedInlineImage[]>();
    for (const entry of mounted) {
      if (root.contains(entry.host)) continue;
      const bucket = detachedBySig.get(entry.sig);
      if (bucket) bucket.push(entry);
      else detachedBySig.set(entry.sig, [entry]);
    }

    for (const img of descendants<HTMLImageElement>(changed, "img")) {
      if (img.closest("[data-md-image-host]")) continue;
      const srcAttr = img.getAttribute("src") ?? "";
      const remotePath = img.dataset.remoteImagePath || null;
      const blocked = img.dataset.imageBlocked === "true";
      if (!srcAttr && !remotePath && !blocked) continue;
      const linked = Boolean(img.closest("a, button, [data-file-path]"));
      const alt = img.getAttribute("alt") ?? "";
      const widthAttr = img.getAttribute("width") ?? "";
      const heightAttr = img.getAttribute("height") ?? "";
      const sig = `${srcAttr}\0${remotePath ?? ""}\0${blocked ? "1" : "0"}\0${linked ? "1" : "0"}\0${alt}\0${widthAttr}\0${heightAttr}`;
      const reused = detachedBySig.get(sig)?.shift();
      if (reused) {
        img.replaceWith(reused.host);
        continue;
      }
      const host = document.createElement("span");
      host.className = styles.inlineImageHost ?? "";
      host.dataset.mdImageHost = "";
      img.replaceWith(host);
      const mountSubtree = () =>
        createRoot((disposeRoot) => {
          insert(host, () => (
            <ImageFrame
              inline
              src={srcAttr}
              remotePath={remotePath}
              alt={alt}
              loadingLabel={t("ui.markdown.loadingImage")}
              classes={INLINE_IMAGE_CLASSES}
              blocked={blocked}
              linked={linked}
              width={widthAttr || undefined}
              height={heightAttr || undefined}
              hostId={hostId()}
              readFile={readFile()}
              connected={connected()}
            />
          ));
          return disposeRoot;
        });
      const dispose = owner ? runWithOwner(owner, mountSubtree) : mountSubtree();
      mounted.add({ sig, host, dispose });
    }

    for (const bucket of detachedBySig.values()) {
      for (const entry of bucket) {
        entry.dispose();
        mounted.delete(entry);
      }
    }
  };
}

function createTableFades(getRoot: () => HTMLElement | undefined) {
  const fades = new Map<HTMLElement, ScrollFadeHandle>();
  onCleanup(() => {
    for (const fade of fades.values()) fade.stop();
  });

  const ignoredAttrsFor = (el: HTMLElement) => (fades.has(el) ? FADE_ATTRS : undefined);

  const attachWrap = (wrap: HTMLElement, focusLabel: string) =>
    attachScrollFade(wrap, {
      axis: "x",
      size: SCROLL_FADE_SM,
      contentEl: wrap.querySelector("table"),
      observeMutations: false,
      focusLabel,
    });

  createEffect(
    () => t("ui.markdown.scrollableTable"),
    (focusLabel) => {
      const root = untrack(getRoot);
      for (const [wrap, fade] of Array.from(fades)) {
        fade.stop();
        fades.delete(wrap);
        if (!root?.contains(wrap)) continue;
        fades.set(wrap, attachWrap(wrap, focusLabel));
      }
    },
    { defer: true },
  );

  const sync = (root: HTMLElement, changed: Element[]) => {
    for (const [wrap, fade] of fades) {
      if (!root.contains(wrap)) {
        fade.stop();
        fades.delete(wrap);
      }
    }
    const focusLabel = untrack(() => t("ui.markdown.scrollableTable"));
    for (const wrap of descendants(changed, ".ren-table-wrap")) {
      const existing = fades.get(wrap);
      if (existing) {
        existing.update();
        continue;
      }
      fades.set(wrap, attachWrap(wrap, focusLabel));
    }
  };

  return { sync, ignoredAttrsFor };
}

function createListCode(Code: ListCode) {
  const owner = getOwner();
  const mounted = new Map<HTMLElement, () => void>();
  onCleanup(() => {
    for (const dispose of mounted.values()) dispose();
  });

  return (root: HTMLElement, changed: Element[]) => {
    for (const [host, dispose] of mounted) {
      if (root.contains(host)) continue;
      dispose();
      mounted.delete(host);
    }
    for (const host of descendants(changed, ".ren-list-code")) {
      if (mounted.has(host)) continue;
      const codeOf = (el: ParentNode) =>
        el.querySelector("code")?.textContent.replace(/\n$/, "") ?? "";
      const [code, setCode] = createSignal(codeOf(host));
      host.replaceChildren();
      const mountCode = () =>
        createRoot((disposeRoot) => {
          insert(host, () => <Code lang={host.dataset.lang ?? ""} code={code()} />);
          return disposeRoot;
        });
      mounted.set(host, owner ? runWithOwner(owner, mountCode) : mountCode());
      mountedContent.set(host, (next) => setCode(codeOf(next)));
    }
  };
}

export function Markdown(props: MarkdownProps) {
  let streamState: StreamingMarkdownState | null = null;
  const blocks = createMemo(() => {
    if (props.blocks) {
      streamState = null;
      return props.blocks;
    }
    const text = props.text ?? "";
    const options = { remote: Boolean(props.hostId), cwd: props.cwd };
    if (props.streaming) {
      streamState = renderStreamingMarkdownBlocks(
        streamState,
        completeStreamingMarkdown(text),
        options,
      );
      return streamState.blocks;
    }
    streamState = null;
    return renderMarkdownBlocks(text, options);
  });
  let streamed = false;
  const [rootEl, setRootEl] = createSignal<HTMLDivElement>();
  const tableFades = createTableFades(rootEl);
  let patcher: ReturnType<typeof createBlockPatcher> | null = null;
  let prevStaticBlocks: readonly string[] | null = null;
  const blockClass = styles.block ?? "";
  onCleanup(() => patcher?.dispose());
  const listCode = untrack(() => props.listCode);
  const mountListCode = listCode ? createListCode(listCode) : undefined;
  const syncImages = createMarkdownImages(
    () => props.hostId,
    () => props.readFile,
    () => props.connected ?? true,
  );
  const sameBlocks = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((html, i) => html === b[i]);
  const mountStatic = (root: HTMLElement, next: readonly string[]) => {
    for (let i = 0; i < next.length; i++) {
      const el =
        (root.children[i] as HTMLElement | undefined) ??
        root.appendChild(document.createElement("div"));
      el.className = blockClass;
      el.innerHTML = next[i] ?? "";
    }
    while (root.children.length > next.length) {
      root.lastElementChild?.remove();
    }
    prevStaticBlocks = next;
  };

  createRenderEffect(
    () => {
      const root = rootEl();
      if (!root) return null;
      return { root, next: blocks(), streaming: Boolean(props.streaming) };
    },
    (state) => {
      if (!state) return;
      const { root, next, streaming } = state;
      const hydrating = Boolean(untrack(() => props.hydrating));
      streamed = resolveMarkdownStreamed(
        streamed,
        hydrating,
        streaming,
        Boolean(untrack(() => props.liveArrival)),
      );
      let changed: Element[];
      if (!patcher && (hydrating || !streamed) && !prevStaticBlocks) {
        mountStatic(root, next);
        changed = Array.from(root.children);
      } else {
        if (prevStaticBlocks && !streamed && sameBlocks(prevStaticBlocks, next)) return;
        patcher ??= createBlockPatcher(
          root,
          blockClass,
          styles.newWord ?? "",
          styles.newChrome ?? "",
          tableFades.ignoredAttrsFor,
          prevStaticBlocks ?? undefined,
        );
        prevStaticBlocks = null;
        changed = patcher(next, hydrating || !streamed, streaming);
      }
      tableFades.sync(root, changed);
      mountListCode?.(root, changed);
      syncImages(root, changed);
    },
  );

  const rootRef = ownedRef<HTMLDivElement>((el) => {
    setRootEl(el);
    return () => {
      if (untrack(rootEl) === el) setRootEl(undefined);
    };
  });

  return (
    <div
      ref={rootRef}
      class={`${styles.prose} ${props.compact ? styles.proseCompact : ""} ${props.segment ? styles.segment : ""}`}
      data-selectable="true"
      data-search-text=""
      data-markdown-blocks=""
    />
  );
}

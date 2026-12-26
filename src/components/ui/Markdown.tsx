import {
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  getOwner,
  on,
  onCleanup,
  runWithOwner,
  Show,
  untrack,
  type Component,
} from "solid-js";
import { render } from "solid-js/web";
import {
  renderMarkdownBlocks,
  renderStreamingMarkdownBlocks,
  type StreamingMarkdownState,
} from "../../lib/timeline/markdown";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { t } from "../../lib/i18n/runtime";
import { createImageLoad, imageAltDetail } from "../../lib/media/imageLoad";
import { getCachedImageDims, setCachedImageDims, type ImageDims } from "../../lib/media/mediaCache";
import {
  attachScrollFade,
  SCROLL_FADE_SM,
  type ScrollFadeHandle,
} from "../../lib/motion/scrollFade";
import { imageErrorLayout } from "../../lib/timeline/imageErrorLayout";
import {
  createBlockPatcher,
  mountedContent,
  resolveMarkdownStreamed,
} from "../../lib/timeline/streamFade";
import { completeStreamingMarkdown } from "../../lib/timeline/streamingMarkdown";
import { ImageErrorTile } from "./ImageErrorTile";
import { ImageZoomTrigger } from "./ImageZoomTrigger";
import { DelayedSpinner } from "./States";
import styles from "./Markdown.module.css";

type ListCode = Component<{ lang: string; code: string }>;

interface MarkdownProps {
  text?: string;
  blocks?: readonly string[];
  streaming?: boolean;
  liveArrival?: boolean;
  hydrating?: boolean | undefined;
  compact?: boolean;
  segment?: boolean;
  listCode?: ListCode;
  hostId?: string | null | undefined;
  readFile?: RenDaemonClient["readFile"] | null;
  connected?: boolean | undefined;
}

const FADE_ATTRS = new Set(["style", "data-scroll-fade", "tabindex", "role", "aria-label"]);

function inlineReserveStyle(
  dims: ImageDims | null,
): { width: string; "aspect-ratio": string; "--media-ratio": string } | undefined {
  if (!dims || dims.w <= 0 || dims.h <= 0) return undefined;
  return {
    width: `${dims.w}px`,
    "aspect-ratio": `${dims.w} / ${dims.h}`,
    "--media-ratio": String(dims.w / dims.h),
  };
}

function syncInlineLoadedStyle(img: HTMLImageElement, src: string): ImageDims | null {
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  setCachedImageDims(src, nw, nh);
  const dims = nw > 0 && nh > 0 ? { w: nw, h: nh } : null;
  const next = inlineReserveStyle(dims);
  img.style.width = next ? next.width : "";
  img.style.aspectRatio = next ? next["aspect-ratio"] : "";
  if (next) img.style.setProperty("--media-ratio", next["--media-ratio"]);
  else img.style.removeProperty("--media-ratio");
  return dims;
}

function parseDimensionAttr(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/i.exec(value);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function InlineMarkdownImage(props: {
  src: string;
  remotePath: string | null;
  alt: string;
  blocked?: boolean | undefined;
  linked?: boolean | undefined;
  width?: string | undefined;
  height?: string | undefined;
  hostId: () => string | null | undefined;
  readFile: () => RenDaemonClient["readFile"] | null | undefined;
  connected: () => boolean;
}) {
  const isBlocked = createMemo(() => Boolean(props.blocked));
  const image = createImageLoad({
    src: () => (props.blocked ? "" : props.src),
    remotePath: () => (props.blocked ? null : props.remotePath),
    hostId: () => props.hostId(),
    readFile: () => props.readFile(),
    connected: () => props.connected(),
  });
  const authoredWidth = createMemo(() => parseDimensionAttr(props.width));
  const authoredHeight = createMemo(() => parseDimensionAttr(props.height));
  const hasAuthoredSize = createMemo(() => Boolean(props.width || props.height));
  const authoredDims = createMemo<ImageDims | null>(() => {
    const w = authoredWidth();
    const h = authoredHeight();
    return w && h ? { w, h } : null;
  });
  const cachedDims = createMemo(() =>
    hasAuthoredSize() || isBlocked() ? null : getCachedImageDims(image.canonicalSrc()),
  );
  const [loadedDims, setLoadedDims] = createSignal<ImageDims | null>(null);
  createEffect(
    on(
      () => props.src,
      () => setLoadedDims(null),
      { defer: true },
    ),
  );
  const exactDims = createMemo(() => authoredDims() ?? loadedDims() ?? cachedDims());
  const canReserveErrorBox = createMemo(() => {
    const d = exactDims();
    if (!d) return false;
    return d.w >= 32 && d.h >= 32;
  });
  const frameReserve = createMemo(() => {
    if (isBlocked()) return undefined;
    const exact = exactDims();
    if (image.isLoaded()) {
      return exact && exact.w > 0 && exact.h > 0
        ? { "--media-ratio": String(exact.w / exact.h) }
        : undefined;
    }
    if (image.isError()) {
      return canReserveErrorBox() ? inlineReserveStyle(exact) : undefined;
    }
    if (exact) return inlineReserveStyle(exact);
    const w = authoredWidth();
    if (w && w >= 64) return { width: `${w}px` };
    return undefined;
  });
  const imgReserve = createMemo(() =>
    !hasAuthoredSize() && image.isLoaded()
      ? inlineReserveStyle(loadedDims() ?? cachedDims())
      : undefined,
  );
  const errorDetail = createMemo(() =>
    imageAltDetail(props.alt, image.canonicalSrc() || props.src, image.remotePath()),
  );
  const [frameWidth, setFrameWidth] = createSignal(0);
  const errorLayout = createMemo(() =>
    imageErrorLayout(
      isBlocked() || !canReserveErrorBox() ? null : exactDims(),
      false,
      frameWidth(),
    ),
  );
  const fillErrorBox = createMemo(() => !isBlocked() && canReserveErrorBox());
  const isLoaded = createMemo(() => !isBlocked() && image.isLoaded());
  const isLoading = createMemo(() => !isBlocked() && image.isLoading());
  const isError = createMemo(() => isBlocked() || image.isError());
  const statusAttr = createMemo(() => (isBlocked() ? "error" : image.status()));
  const isManualRetrying = createMemo(() => image.isManualRetrying());
  const retryInline = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    image.retry();
  };
  const onErrorRetry = createMemo(() => (isBlocked() ? undefined : retryInline));
  const imgClass = createMemo(() =>
    [styles.inlineImg, !isLoaded() ? styles.inlineImgHidden : ""].filter(Boolean).join(" "),
  );

  let frameEl: HTMLSpanElement | undefined;
  let imgEl: HTMLImageElement | undefined;
  createEffect(() => {
    if (!isError() || !canReserveErrorBox() || isBlocked() || !frameEl) {
      setFrameWidth(0);
      return;
    }
    const el = frameEl;
    const update = () => setFrameWidth(el.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  });
  const syncNaturalDims = (
    el: HTMLImageElement,
    canonical: string,
    authored: boolean,
    hasExactAuthored: boolean,
  ) => {
    if (!authored) {
      setLoadedDims(syncInlineLoadedStyle(el, canonical));
      return;
    }
    if (!hasExactAuthored && el.naturalWidth > 0 && el.naturalHeight > 0) {
      setLoadedDims({ w: el.naturalWidth, h: el.naturalHeight });
    }
  };

  createEffect(() => {
    if (isBlocked()) return;
    const key = image.imgMountKey();
    const src = image.displaySrc();
    if (!key || !src || !imgEl) return;
    const el = imgEl;
    const canonical = image.canonicalSrc();
    const authored = hasAuthoredSize();
    const hasExactAuthored = Boolean(authoredDims());
    image.syncMountedImg(key, el, () => syncNaturalDims(el, canonical, authored, hasExactAuthored));
  });

  const renderImg = (mountKey: string) => (
    <img
      ref={(el) => {
        imgEl = el;
      }}
      src={image.displaySrc() || undefined}
      alt={props.alt}
      width={props.width}
      height={props.height}
      class={imgClass()}
      style={imgReserve()}
      data-remote-image-path={props.remotePath ?? undefined}
      data-image-state={image.status()}
      data-zoomable={isLoaded() ? "true" : undefined}
      data-reveal={image.reveal() === "shown" ? undefined : image.reveal()}
      aria-hidden={!isLoaded() ? "true" : undefined}
      decoding="async"
      onLoad={(e) => {
        const target = e.currentTarget;
        const canonical = image.canonicalSrc();
        const authored = hasAuthoredSize();
        const hasExactAuthored = Boolean(authoredDims());
        image.handleLoad(mountKey, () =>
          syncNaturalDims(target, canonical, authored, hasExactAuthored),
        );
      }}
      onError={() => image.handleError(mountKey)}
    />
  );

  return (
    <span
      ref={(el) => {
        frameEl = el;
      }}
      class={styles.inlineImageFrame}
      data-image-state={statusAttr()}
      data-sized={
        !isBlocked() && (image.isError() ? canReserveErrorBox() : Boolean(exactDims()))
          ? "true"
          : undefined
      }
      style={frameReserve()}
      on:click={(e) => {
        if (isLoaded()) return;
        const innerButton = (e.target as Element | null)?.closest("button");
        if (innerButton && e.currentTarget.contains(innerButton)) return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <Show when={!isBlocked() ? image.imgMountKey() : null} keyed>
        {(mountKey) => (
          <Show when={!props.linked} fallback={renderImg(mountKey)}>
            <ImageZoomTrigger active={isLoaded()} alt={props.alt} class={styles.inlineImgTrigger}>
              {renderImg(mountKey)}
            </ImageZoomTrigger>
          </Show>
        )}
      </Show>
      <Show when={isLoading()}>
        <span class={styles.inlineImageLoading} aria-busy="true">
          <DelayedSpinner size={18} label={t("ui.markdown.loadingImage")} />
        </span>
      </Show>
      <Show when={isError()}>
        <ImageErrorTile
          layout={errorLayout()}
          detail={errorDetail()}
          retrying={isManualRetrying()}
          bordered
          fill={fillErrorBox()}
          onRetry={onErrorRetry()}
        />
      </Show>
    </span>
  );
}

interface MountedInlineImage {
  sig: string;
  host: HTMLSpanElement;
  dispose: () => void;
}

function createMarkdownImages(
  root: HTMLElement,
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

  return () => {
    const detachedBySig = new Map<string, MountedInlineImage[]>();
    for (const entry of mounted) {
      if (root.contains(entry.host)) continue;
      const bucket = detachedBySig.get(entry.sig);
      if (bucket) bucket.push(entry);
      else detachedBySig.set(entry.sig, [entry]);
    }

    const rawImgs = Array.from(root.querySelectorAll<HTMLImageElement>("img")).filter(
      (img) => !img.closest("[data-md-image-host]"),
    );

    for (const img of rawImgs) {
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
      const dispose = render(
        () => (
          <InlineMarkdownImage
            src={srcAttr}
            remotePath={remotePath}
            alt={alt}
            blocked={blocked}
            linked={linked}
            width={widthAttr || undefined}
            height={heightAttr || undefined}
            hostId={hostId}
            readFile={readFile}
            connected={connected}
          />
        ),
        host,
        undefined,
        { owner },
      );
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

function createTableFades(root: HTMLElement) {
  const fades = new Map<HTMLElement, ScrollFadeHandle>();
  onCleanup(() => {
    for (const fade of fades.values()) fade.stop();
  });

  const ignoredAttrsFor = (el: HTMLElement) => (fades.has(el) ? FADE_ATTRS : undefined);

  const attachWrap = (wrap: HTMLElement, focusLabel: string) =>
    runWithOwner(null, () =>
      attachScrollFade(wrap, {
        axis: "x",
        size: SCROLL_FADE_SM,
        contentEl: wrap.querySelector("table"),
        observeMutations: false,
        focusLabel,
      }),
    );

  createEffect(
    on(
      () => t("ui.markdown.scrollableTable"),
      (focusLabel) => {
        for (const [wrap, fade] of Array.from(fades)) {
          fade.stop();
          fades.delete(wrap);
          if (!root.contains(wrap)) continue;
          const next = attachWrap(wrap, focusLabel);
          if (next) fades.set(wrap, next);
        }
      },
      { defer: true },
    ),
  );

  const keep = (patch: () => void) => {
    patch();
    for (const [wrap, fade] of fades) {
      if (!root.contains(wrap)) {
        fade.stop();
        fades.delete(wrap);
      } else {
        fade.update();
      }
    }
    const focusLabel = untrack(() => t("ui.markdown.scrollableTable"));
    for (const wrap of root.querySelectorAll<HTMLElement>(".ren-table-wrap")) {
      if (fades.has(wrap)) continue;
      const fade = attachWrap(wrap, focusLabel);
      if (fade) fades.set(wrap, fade);
    }
  };

  return { keep, ignoredAttrsFor };
}

function createListCode(root: HTMLElement, Code: ListCode) {
  const owner = getOwner();
  const mounted = new Map<HTMLElement, () => void>();
  onCleanup(() => {
    for (const dispose of mounted.values()) dispose();
  });

  return () => {
    for (const [host, dispose] of mounted) {
      if (root.contains(host)) continue;
      dispose();
      mounted.delete(host);
    }
    for (const host of root.querySelectorAll<HTMLElement>(".ren-list-code")) {
      if (mounted.has(host)) continue;
      const codeOf = (el: ParentNode) =>
        el.querySelector("code")?.textContent.replace(/\n$/, "") ?? "";
      const [code, setCode] = createSignal(codeOf(host));
      host.replaceChildren();
      mounted.set(
        host,
        render(() => <Code lang={host.dataset.lang ?? ""} code={code()} />, host, undefined, {
          owner,
        }),
      );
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
    const remote = Boolean(props.hostId);
    if (props.streaming) {
      streamState = renderStreamingMarkdownBlocks(streamState, completeStreamingMarkdown(text), {
        remote,
      });
      return streamState.blocks;
    }
    streamState = null;
    return renderMarkdownBlocks(text, { remote });
  });
  let streamed = false;

  return (
    <div
      ref={(root) => {
        const tableFades = createTableFades(root);
        let patcher: ReturnType<typeof createBlockPatcher> | null = null;
        let prevStaticBlocks: readonly string[] | null = null;
        const blockClass = styles.block ?? "";
        onCleanup(() => patcher?.dispose());
        const listCode = untrack(() => props.listCode);
        const mountListCode = listCode && createListCode(root, listCode);
        const syncImages = createMarkdownImages(
          root,
          () => props.hostId,
          () => props.readFile,
          () => props.connected ?? true,
        );
        const sameBlocks = (a: readonly string[], b: readonly string[]) =>
          a.length === b.length && a.every((html, i) => html === b[i]);
        const mountStatic = (next: readonly string[]) => {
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
        createRenderEffect(() => {
          const next = blocks();
          const streaming = Boolean(props.streaming);
          const hydrating = Boolean(untrack(() => props.hydrating));
          streamed = resolveMarkdownStreamed(
            streamed,
            hydrating,
            streaming,
            Boolean(untrack(() => props.liveArrival)),
          );
          if (!patcher && (hydrating || !streamed)) {
            if (!prevStaticBlocks) {
              tableFades.keep(() => mountStatic(next));
              mountListCode?.();
              syncImages();
              return;
            }
            if (sameBlocks(prevStaticBlocks, next)) {
              mountListCode?.();
              syncImages();
              return;
            }
          }
          tableFades.keep(() => {
            if (!patcher) {
              patcher = createBlockPatcher(
                root,
                blockClass,
                styles.newWord ?? "",
                styles.newChrome ?? "",
                tableFades.ignoredAttrsFor,
              );
              if (prevStaticBlocks) {
                patcher(prevStaticBlocks, true, false);
                prevStaticBlocks = null;
              }
            }
            patcher(next, hydrating || !streamed, streaming);
          });
          mountListCode?.();
          syncImages();
        });
      }}
      class={`${styles.prose} ${props.compact ? styles.proseCompact : ""} ${props.segment ? styles.segment : ""}`}
      data-selectable="true"
      data-search-text=""
    />
  );
}

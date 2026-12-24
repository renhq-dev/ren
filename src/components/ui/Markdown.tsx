import {
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  getOwner,
  onCleanup,
  runWithOwner,
  Show,
  untrack,
  type Component,
} from "solid-js";
import { render } from "solid-js/web";
import ImageOff from "lucide-solid/icons/image-off";
import {
  renderMarkdownBlocks,
  renderStreamingMarkdownBlocks,
  type StreamingMarkdownState,
} from "../../lib/timeline/markdown";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { createImageLoad, imageAltDetail } from "../../lib/media/imageLoad";
import { getCachedImageDims, setCachedImageDims, type ImageDims } from "../../lib/media/mediaCache";
import {
  attachScrollFade,
  SCROLL_FADE_SM,
  type ScrollFadeHandle,
} from "../../lib/motion/scrollFade";
import {
  createBlockPatcher,
  mountedContent,
  resolveMarkdownStreamed,
} from "../../lib/timeline/streamFade";
import { completeStreamingMarkdown } from "../../lib/timeline/streamingMarkdown";
import { BaseButton } from "./BaseButton";
import { Button } from "./Button";
import { Spinner } from "./Spinner";
import { DelayedSpinner } from "./States";
import styles from "./Markdown.module.css";

type ListCode = Component<{ lang: string; code: string }>;

interface MarkdownProps {
  text?: string;
  blocks?: readonly string[];
  streaming?: boolean;
  liveArrival?: boolean;
  hydrating?: boolean;
  compact?: boolean;
  segment?: boolean;
  listCode?: ListCode;
  hostId?: string | null;
  readFile?: RenDaemonClient["readFile"] | null;
  connected?: boolean;
}

const FADE_ATTRS = ["style", "data-scroll-fade"];

function inlineReserveStyle(dims: ImageDims | null): Record<string, string> | undefined {
  if (!dims) return undefined;
  return { width: `${dims.w}px`, "aspect-ratio": `${dims.w} / ${dims.h}` };
}

function syncInlineLoadedStyle(img: HTMLImageElement, src: string) {
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  setCachedImageDims(src, nw, nh);
  const next = inlineReserveStyle(nw > 0 && nh > 0 ? { w: nw, h: nh } : null);
  img.style.width = next ? next.width : "";
  img.style.aspectRatio = next ? next["aspect-ratio"] : "";
}

function parseDimensionAttr(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/i.exec(value);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function inlineErrorLayout(dims: ImageDims | null): "full" | "compact" | "bar" | "tile" {
  if (!dims) return "full";
  if (dims.h < 44 || (dims.w < 220 && dims.h < 120)) return "tile";
  if (dims.h < 140 || dims.w / dims.h > 2.4) return dims.w < 220 ? "tile" : "bar";
  if (dims.w < 220) return dims.w < 140 ? "tile" : "compact";
  return "full";
}

function InlineMarkdownImage(props: {
  src: string;
  remotePath: string | null;
  alt: string;
  blocked?: boolean;
  width?: string;
  height?: string;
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
  const exactDims = createMemo(() => authoredDims() ?? cachedDims());
  const canReserveErrorBox = createMemo(() => {
    const d = exactDims();
    if (!d) return false;
    return d.w >= 32 && d.h >= 32;
  });
  const frameReserve = createMemo(() => {
    if (isBlocked() || image.isLoaded()) return undefined;
    const exact = exactDims();
    if (image.isError()) {
      return canReserveErrorBox() ? inlineReserveStyle(exact) : undefined;
    }
    if (exact) return inlineReserveStyle(exact);
    const w = authoredWidth();
    if (w && w >= 64) return { width: `${w}px` };
    return undefined;
  });
  const imgReserve = createMemo(() =>
    !hasAuthoredSize() && image.isLoaded() ? inlineReserveStyle(cachedDims()) : undefined,
  );
  const errorDetail = createMemo(() =>
    imageAltDetail(props.alt, image.canonicalSrc() || props.src, image.remotePath()),
  );
  const errorLayout = createMemo(() =>
    inlineErrorLayout(canReserveErrorBox() ? exactDims() : null),
  );
  const showErrorDetail = createMemo(() => errorLayout() === "full" && Boolean(errorDetail()));
  const isLoaded = createMemo(() => !isBlocked() && image.isLoaded());
  const isLoading = createMemo(() => !isBlocked() && image.isLoading());
  const isError = createMemo(() => isBlocked() || image.isError());
  const statusAttr = createMemo(() => (isBlocked() ? "error" : image.status()));
  const isManualRetrying = createMemo(() => image.isManualRetrying());
  const imgClass = createMemo(() =>
    [styles.inlineImg, !isLoaded() ? styles.inlineImgHidden : ""].filter(Boolean).join(" "),
  );

  let imgEl: HTMLImageElement | undefined;
  createEffect(() => {
    if (isBlocked()) return;
    const key = image.imgMountKey();
    const src = image.displaySrc();
    if (!key || !src || !imgEl) return;
    const el = imgEl;
    const authored = hasAuthoredSize();
    const canonical = image.canonicalSrc();
    image.syncMountedImg(key, el, () => {
      if (!authored) syncInlineLoadedStyle(el, canonical);
    });
  });

  return (
    <span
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
              const authored = hasAuthoredSize();
              const canonical = image.canonicalSrc();
              image.handleLoad(mountKey, () => {
                if (!authored) syncInlineLoadedStyle(target, canonical);
              });
            }}
            onError={() => image.handleError(mountKey)}
          />
        )}
      </Show>
      <Show when={isLoading()}>
        <span class={styles.inlineImageLoading} aria-busy="true">
          <DelayedSpinner size={18} label="Loading image" />
        </span>
      </Show>
      <Show when={isError()}>
        <Show
          when={!isBlocked() && errorLayout() === "tile"}
          fallback={
            <span
              class={`${styles.inlineImageError} ${errorLayout() === "compact" ? styles.inlineImageErrorCompact : ""} ${errorLayout() === "bar" ? styles.inlineImageErrorBar : ""}`}
              role="status"
            >
              <span class={styles.inlineImageErrorIcon} aria-hidden="true">
                <ImageOff size={errorLayout() === "full" ? 18 : 16} strokeWidth={1.85} />
              </span>
              <span class={styles.inlineImageErrorTitle}>Couldn't load image</span>
              <Show when={showErrorDetail() ? errorDetail() : null}>
                {(detail) => (
                  <span
                    class={styles.inlineImageErrorDetail}
                    data-tooltip={detail()}
                    data-tooltip-overflow="true"
                  >
                    {detail()}
                  </span>
                )}
              </Show>
              <Show when={!isBlocked()}>
                <Button
                  variant="secondary"
                  size="xs"
                  class={styles.inlineImageErrorAction}
                  disabled={isManualRetrying()}
                  pending={isManualRetrying()}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    image.retry();
                  }}
                >
                  Retry
                </Button>
              </Show>
            </span>
          }
        >
          <BaseButton
            class={styles.inlineImageErrorTile}
            disabled={isManualRetrying()}
            aria-busy={isManualRetrying() || undefined}
            aria-label="Retry loading image"
            data-tooltip="Couldn't load image"
            data-tooltip-detail="Click to retry"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              image.retry();
            }}
          >
            <Show
              when={isManualRetrying()}
              fallback={<ImageOff size={16} strokeWidth={1.85} aria-hidden="true" />}
            >
              <Spinner size={14} inheritColor />
            </Show>
          </BaseButton>
        </Show>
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
      const alt = img.getAttribute("alt") ?? "";
      const widthAttr = img.getAttribute("width") ?? "";
      const heightAttr = img.getAttribute("height") ?? "";
      const sig = `${srcAttr}\0${remotePath ?? ""}\0${blocked ? "1" : "0"}\0${alt}\0${widthAttr}\0${heightAttr}`;
      const reused = detachedBySig.get(sig)?.shift();
      if (reused) {
        img.replaceWith(reused.host);
        continue;
      }
      const host = document.createElement("span");
      host.className = styles.inlineImageHost;
      host.dataset.mdImageHost = "";
      img.replaceWith(host);
      const dispose = render(
        () => (
          <InlineMarkdownImage
            src={srcAttr}
            remotePath={remotePath}
            alt={alt}
            blocked={blocked}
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

  return (patch: () => void) => {
    const painted = Array.from(fades.keys(), (wrap) => {
      const values = FADE_ATTRS.map((name) => wrap.getAttribute(name));
      for (const name of FADE_ATTRS) wrap.removeAttribute(name);
      return { wrap, values };
    });
    patch();
    for (const { wrap, values } of painted) {
      if (!root.contains(wrap)) {
        fades.get(wrap)?.stop();
        fades.delete(wrap);
        continue;
      }
      FADE_ATTRS.forEach((name, i) => {
        const value = values[i];
        if (value !== null) wrap.setAttribute(name, value);
      });
    }
    for (const wrap of root.querySelectorAll<HTMLElement>(".ren-table-wrap")) {
      if (fades.has(wrap)) continue;
      const fade = runWithOwner(null, () =>
        attachScrollFade(wrap, {
          axis: "x",
          size: SCROLL_FADE_SM,
          contentEl: wrap.querySelector("table"),
          observeMutations: false,
        }),
      );
      if (fade) fades.set(wrap, fade);
    }
  };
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
        const patch = createBlockPatcher(root, styles.block, styles.newWord, styles.newChrome);
        onCleanup(patch.dispose);
        const keepTableFades = createTableFades(root);
        const listCode = untrack(() => props.listCode);
        const mountListCode = listCode && createListCode(root, listCode);
        const syncImages = createMarkdownImages(
          root,
          () => props.hostId,
          () => props.readFile,
          () => props.connected ?? true,
        );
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
          keepTableFades(() => patch(next, hydrating || !streamed, streaming));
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

import { createMemo, createSignal, Show, untrack } from "solid-js";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import { createImageLoad, imageAltDetail } from "../../lib/media/imageLoad";
import { getCachedImageDims, setCachedImageDims, type ImageDims } from "../../lib/media/mediaCache";
import { ownedRef } from "../../lib/ownedRef";
import { imageErrorLayout } from "../../lib/timeline/imageErrorLayout";
import { ImageErrorTile } from "./ImageErrorTile";
import { ImageZoomTrigger } from "./ImageZoomTrigger";
import { DelayedSpinner } from "./States";

function imageReserveStyle(
  dims: ImageDims | null,
): { width: string; "aspect-ratio": string; "--media-ratio": string } | undefined {
  if (!dims || dims.w <= 0 || dims.h <= 0) return undefined;
  return {
    width: `${dims.w}px`,
    "aspect-ratio": `${dims.w} / ${dims.h}`,
    "--media-ratio": String(dims.w / dims.h),
  };
}

function syncLoadedImageStyle(img: HTMLImageElement, src: string): ImageDims | null {
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  setCachedImageDims(src, nw, nh);
  const dims = nw > 0 && nh > 0 ? { w: nw, h: nh } : null;
  const next = imageReserveStyle(dims);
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

interface ImageFrameClasses {
  frame: string;
  trigger: string;
  img: string;
  imgHidden: string;
  loading: string;
}

export interface ImageFrameProps {
  src: string;
  alt: string;
  loadingLabel: string;
  classes: ImageFrameClasses;
  inline?: boolean | undefined;
  remotePath?: string | null | undefined;
  blocked?: boolean | undefined;
  linked?: boolean | undefined;
  contain?: boolean | undefined;
  width?: string | undefined;
  height?: string | undefined;
  hostId?: string | null | undefined;
  readFile?: RenDaemonClient["readFile"] | null | undefined;
  connected?: boolean | undefined;
}

export function ImageFrame(props: ImageFrameProps) {
  const inline = createMemo(() => Boolean(props.inline));
  const contain = createMemo(() => Boolean(props.contain));
  const isBlocked = createMemo(() => Boolean(props.blocked));
  const image = createImageLoad({
    src: () => (props.blocked ? "" : props.src),
    remotePath: () => (props.blocked ? null : props.remotePath),
    hostId: () => props.hostId,
    readFile: () => props.readFile,
    connected: () => props.connected ?? true,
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
    contain() || hasAuthoredSize() || isBlocked() ? null : getCachedImageDims(image.canonicalSrc()),
  );
  const [loadedDims, setLoadedDims] = createKeyedSignal<ImageDims | null, string>(
    () => props.src,
    () => null,
  );
  const exactDims = createMemo(() => authoredDims() ?? loadedDims() ?? cachedDims());
  const canReserveErrorBox = createMemo(() => {
    if (contain() || isBlocked()) return false;
    const d = exactDims();
    if (!d) return false;
    return inline() ? d.w >= 32 && d.h >= 32 : true;
  });
  const frameReserve = createMemo(() => {
    if (contain() || isBlocked()) return undefined;
    const exact = exactDims();
    if (image.isLoaded()) {
      return exact && exact.w > 0 && exact.h > 0
        ? { "--media-ratio": String(exact.w / exact.h) }
        : undefined;
    }
    if (image.isError()) {
      return canReserveErrorBox() ? imageReserveStyle(exact) : undefined;
    }
    if (exact) return imageReserveStyle(exact);
    const w = authoredWidth();
    if (w && w >= 64) return { width: `${w}px` };
    return undefined;
  });
  const imgReserve = createMemo(() =>
    !contain() && !hasAuthoredSize() && image.isLoaded()
      ? imageReserveStyle(loadedDims() ?? cachedDims())
      : undefined,
  );
  const errorDetail = createMemo(() =>
    imageAltDetail(props.alt, image.canonicalSrc() || props.src, image.remotePath()),
  );
  const [frameWidth, setFrameWidth] = createSignal(0);
  const errorLayout = createMemo(() =>
    imageErrorLayout(
      isBlocked() || !canReserveErrorBox() ? null : exactDims(),
      contain(),
      frameWidth(),
    ),
  );
  const isLoaded = createMemo(() => !isBlocked() && image.isLoaded());
  const isLoading = createMemo(() => !isBlocked() && image.isLoading());
  const isError = createMemo(() => isBlocked() || image.isError());
  const statusAttr = createMemo(() => (isBlocked() ? "error" : image.status()));
  const sizedAttr = createMemo(() => {
    if (isBlocked()) return undefined;
    if (inline()) {
      return (image.isError() ? canReserveErrorBox() : Boolean(exactDims())) ? "true" : undefined;
    }
    return cachedDims() ? "true" : undefined;
  });
  const isManualRetrying = createMemo(() => image.isManualRetrying());
  const retry = (e?: MouseEvent) => {
    if (untrack(inline)) {
      e?.preventDefault();
      e?.stopPropagation();
    }
    image.retry();
  };
  const onErrorRetry = createMemo(() => (isBlocked() ? undefined : retry));
  const imgClass = createMemo(() =>
    [props.classes.img, !isLoaded() ? props.classes.imgHidden : ""].filter(Boolean).join(" "),
  );
  const activeMountKey = createMemo(() => (isBlocked() ? null : image.imgMountKey()));
  const spinnerSize = createMemo(() => (contain() ? 16 : 18));

  const [frameEl, setFrameEl] = createSignal<HTMLElement>();
  bindObserver(
    () => (isError() && canReserveErrorBox() ? frameEl() : null),
    (el) => {
      const update = () => setFrameWidth(el.clientWidth);
      update();
      if (typeof ResizeObserver === "undefined") return () => setFrameWidth(0);
      const observer = new ResizeObserver(update);
      observer.observe(el);
      return () => {
        observer.disconnect();
        setFrameWidth(0);
      };
    },
  );

  const syncNaturalDims = (el: HTMLImageElement) => {
    if (untrack(contain)) return;
    if (!untrack(hasAuthoredSize)) {
      setLoadedDims(syncLoadedImageStyle(el, untrack(image.canonicalSrc)));
      return;
    }
    if (!untrack(authoredDims) && el.naturalWidth > 0 && el.naturalHeight > 0) {
      setLoadedDims({ w: el.naturalWidth, h: el.naturalHeight });
    }
  };

  const renderImg = (mountKey: string) => (
    <img
      ref={image.imgRef(syncNaturalDims)}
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
        image.handleLoad(mountKey, () => syncNaturalDims(target));
      }}
      onError={() => image.handleError(mountKey)}
    />
  );

  const onInlineClick = (e: MouseEvent) => {
    if (isLoaded()) return;
    const innerButton = (e.target as Element | null)?.closest("button");
    if (innerButton && (e.currentTarget as Element).contains(innerButton)) return;
    e.preventDefault();
    e.stopPropagation();
  };

  const setRef = ownedRef<HTMLElement>((el) => {
    setFrameEl(el);
    return () => setFrameEl((cur) => (cur === el ? undefined : cur));
  });

  const inlineClickRef = ownedRef<HTMLSpanElement>((el) => {
    el.addEventListener("click", onInlineClick);
    return () => el.removeEventListener("click", onInlineClick);
  });

  const frameContent = () => (
    <>
      <Show when={activeMountKey()} keyed>
        {(mountKey) => (
          <Show when={!props.linked} fallback={renderImg(mountKey)}>
            <ImageZoomTrigger active={isLoaded()} alt={props.alt} class={props.classes.trigger}>
              {renderImg(mountKey)}
            </ImageZoomTrigger>
          </Show>
        )}
      </Show>
      <Show when={isLoading()}>
        <Show
          when={inline()}
          fallback={
            <div class={props.classes.loading} aria-busy="true">
              <DelayedSpinner size={spinnerSize()} label={props.loadingLabel} />
            </div>
          }
        >
          <span class={props.classes.loading} aria-busy="true">
            <DelayedSpinner size={spinnerSize()} label={props.loadingLabel} />
          </span>
        </Show>
      </Show>
      <Show when={isError()}>
        <ImageErrorTile
          layout={errorLayout()}
          detail={errorDetail()}
          retrying={isManualRetrying()}
          bordered
          fill={canReserveErrorBox()}
          onRetry={onErrorRetry()}
        />
      </Show>
    </>
  );

  return (
    <Show
      when={inline()}
      fallback={
        <div
          ref={setRef}
          class={props.classes.frame}
          data-image-state={statusAttr()}
          data-sized={sizedAttr()}
          style={frameReserve()}
        >
          {frameContent()}
        </div>
      }
    >
      <span
        ref={[setRef, inlineClickRef]}
        class={props.classes.frame}
        data-image-state={statusAttr()}
        data-sized={sizedAttr()}
        style={frameReserve()}
      >
        {frameContent()}
      </span>
    </Show>
  );
}

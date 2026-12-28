import { t } from "../i18n/runtime";
import { fileBaseName } from "../links";
import { fileOriginFromDom, type FilePreviewTarget } from "./filePreview";
import { isLocalVideoUrl, stripImageRetryParam } from "../platform/edgeContract";
import type { MediaKind } from "./saveMedia";

export type ImageFileTarget = Pick<FilePreviewTarget, "path" | "origin">;

export interface MediaViewerItem {
  kind?: MediaKind;
  src: string;
  alt?: string;
  sourceEl?: HTMLImageElement | null;
  file?: ImageFileTarget;
}

export interface MediaViewerGallery {
  items: MediaViewerItem[];
  index: number;
}

export function isMediaViewerVideo(
  item: Pick<MediaViewerItem, "kind"> | null | undefined,
): boolean {
  return item?.kind === "video";
}

export function imageFileGallery(file: ImageFileTarget): MediaViewerGallery {
  return { items: [{ src: "", alt: fileBaseName(file.path), file }], index: 0 };
}

const GALLERY_SCOPE = "[data-media-viewer-gallery], [data-timeline-key]";
const GALLERY_IMG =
  'img[src][data-zoomable="true"], [data-selectable="true"] img[src]:not([data-image-state]), img[src][data-media-viewer-thumb="true"]';
const GALLERY_VIDEO = '[data-media-viewer-video-src]:not([data-media-viewer-video-src=""])';
const GALLERY_MEDIA = `${GALLERY_IMG}, ${GALLERY_VIDEO}`;

export function isZoomableImage(img: HTMLImageElement | null | undefined): img is HTMLImageElement {
  if (!img?.src) return false;
  if (img.dataset.zoomable === "true") return true;
  return img.dataset.imageState === undefined && Boolean(img.closest("[data-selectable='true']"));
}

function elementDataset(el: HTMLElement): DOMStringMap | undefined {
  return (el as { dataset?: DOMStringMap }).dataset;
}

function isAllowedVideoSource(el: HTMLElement): boolean {
  const src = elementDataset(el)?.mediaViewerVideoSrc?.trim();
  if (!src) return false;
  const origin = fileOriginFromDom(el);
  if (origin.kind !== "local" && isLocalVideoUrl(src)) return false;
  return true;
}

function isZoomableVideo(el: Element | null | undefined): el is HTMLElement {
  return Boolean(el && isAllowedVideoSource(el as HTMLElement));
}

export function imageZoomLabel(alt?: string | null): string {
  const label = alt?.trim();
  return label ? t("timeline.media.viewTarget", { label }) : t("timeline.media.viewImage");
}

export function videoPlayLabel(label?: string | null): string {
  const name = label?.trim();
  return name ? t("timeline.media.playTarget", { label: name }) : t("timeline.media.playVideo");
}

export function resolveZoomableImage(target: Element | null): HTMLImageElement | null {
  if (!target) return null;
  const direct = target.closest<HTMLImageElement>("img");
  if (isZoomableImage(direct)) return direct;
  const trigger = target.closest<HTMLElement>('[data-zoom-trigger="true"]');
  if (!trigger) return null;
  const img = trigger.querySelector<HTMLImageElement>("img");
  return isZoomableImage(img) ? img : null;
}

export function resolveZoomableMedia(target: Element | null): HTMLElement | null {
  if (!target) return null;
  const img = resolveZoomableImage(target);
  if (img) return img;
  const video = target.closest<HTMLElement>(GALLERY_VIDEO);
  return isZoomableVideo(video) ? video : null;
}

function isHtmlImage(node: HTMLElement): node is HTMLImageElement {
  return node.tagName === "IMG" || (!elementDataset(node)?.mediaViewerVideoSrc && "src" in node);
}

function galleryItem(node: HTMLElement): MediaViewerItem {
  if (isHtmlImage(node)) {
    return {
      kind: "image",
      src: stripImageRetryParam(node.src),
      ...(node.alt ? { alt: node.alt } : {}),
      sourceEl: node,
    };
  }
  const dataset = elementDataset(node);
  const rawSrc = dataset?.mediaViewerVideoSrc?.trim() ?? "";
  const alt = dataset?.mediaViewerVideoLabel?.trim() || undefined;
  const rawPath = dataset?.mediaViewerVideoPath?.trim();
  const origin = fileOriginFromDom(node);
  const src = origin.kind !== "local" && isLocalVideoUrl(rawSrc) ? "" : rawSrc;
  const file: ImageFileTarget | undefined =
    rawPath && origin.kind === "local" ? { path: rawPath, origin } : undefined;
  return {
    kind: "video",
    src,
    ...(alt !== undefined ? { alt } : {}),
    ...(file ? { file } : {}),
  };
}

export function collectMediaViewerGallery(clicked: HTMLElement): MediaViewerGallery {
  const fallback = galleryItem(clicked);
  const scope = clicked.closest(GALLERY_SCOPE);
  if (!scope) return { items: [fallback], index: 0 };
  const nodes = Array.from(scope.querySelectorAll<HTMLElement>(GALLERY_MEDIA)).filter((node) => {
    if (node.closest(GALLERY_SCOPE) !== scope) return false;
    return isHtmlImage(node) ? Boolean(node.src) : isAllowedVideoSource(node);
  });
  const index = nodes.indexOf(clicked);
  if (index < 0) return { items: [fallback], index: 0 };
  return {
    items: nodes.map(galleryItem),
    index,
  };
}

import { fileBaseName } from "../links";
import type { FilePreviewTarget } from "./filePreview";
import { stripImageRetryParam } from "./imageLoad";

export type ImageFileTarget = Pick<FilePreviewTarget, "path" | "hostId" | "local">;

export interface LightboxImage {
  src: string;
  alt?: string;
  sourceEl?: HTMLImageElement | null;
  file?: ImageFileTarget;
}

export interface LightboxGallery {
  items: LightboxImage[];
  index: number;
}

export function imageFileGallery(file: ImageFileTarget): LightboxGallery {
  return { items: [{ src: "", alt: fileBaseName(file.path), file }], index: 0 };
}

const GALLERY_SCOPE = "[data-lightbox-gallery], [data-timeline-key]";
const GALLERY_IMG =
  'img[src][data-zoomable="true"], [data-selectable="true"] img[src]:not([data-image-state]), img[src][data-lightbox-thumb="true"]';

export function isZoomableImage(img: HTMLImageElement | null | undefined): img is HTMLImageElement {
  if (!img?.src) return false;
  if (img.dataset.zoomable === "true") return true;
  return img.dataset.imageState === undefined && Boolean(img.closest("[data-selectable='true']"));
}

function galleryItem(img: HTMLImageElement): LightboxImage {
  return {
    src: stripImageRetryParam(img.src),
    alt: img.alt || undefined,
    sourceEl: img,
  };
}

export function collectLightboxGallery(clicked: HTMLImageElement): LightboxGallery {
  const fallback = galleryItem(clicked);
  const scope = clicked.closest(GALLERY_SCOPE);
  if (!scope) return { items: [fallback], index: 0 };
  const nodes = Array.from(scope.querySelectorAll<HTMLImageElement>(GALLERY_IMG)).filter(
    (img) => Boolean(img.src) && img.closest(GALLERY_SCOPE) === scope,
  );
  const index = nodes.indexOf(clicked);
  if (index < 0) return { items: [fallback], index: 0 };
  return {
    items: nodes.map(galleryItem),
    index,
  };
}

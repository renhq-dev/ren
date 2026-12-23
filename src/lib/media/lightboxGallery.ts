import { fileBaseName } from "../links";
import type { FilePreviewTarget } from "./filePreview";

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
  'img[src][data-zoomable="true"], [data-selectable="true"] img[src], img[src][data-lightbox-thumb="true"]';

export function collectLightboxGallery(clicked: HTMLImageElement): LightboxGallery {
  const fallback: LightboxImage = {
    src: clicked.src,
    alt: clicked.alt || undefined,
    sourceEl: clicked,
  };
  const scope = clicked.closest(GALLERY_SCOPE);
  if (!scope) return { items: [fallback], index: 0 };
  const nodes = Array.from(scope.querySelectorAll<HTMLImageElement>(GALLERY_IMG)).filter(
    (img) => Boolean(img.src) && img.closest(GALLERY_SCOPE) === scope,
  );
  const index = nodes.indexOf(clicked);
  if (index < 0) return { items: [fallback], index: 0 };
  return {
    items: nodes.map((img) => ({
      src: img.src,
      alt: img.alt || undefined,
      sourceEl: img,
    })),
    index,
  };
}

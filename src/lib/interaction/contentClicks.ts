import type { FilePreviewTarget } from "../media/filePreview";
import { contentHostId } from "../daemon/hostRef";
import {
  collectLightboxGallery,
  imageFileGallery,
  isZoomableImage,
  type LightboxGallery,
} from "../media/lightboxGallery";
import { isImageFilePath, openExternalUrl, opensLinksOutside } from "../links";

interface ContentClicksOptions {
  stageHostId: () => string | null;
  openFilePreview: (target: FilePreviewTarget) => void;
  openLightbox: (gallery: LightboxGallery) => void;
}

export function createContentClicks(options: ContentClicksOptions) {
  const openLink = (e: MouseEvent): boolean => {
    const anchor = (e.target as HTMLElement | null)?.closest("a[href]");
    if (!anchor) return false;
    const href = anchor.getAttribute("href") ?? "";
    if (opensLinksOutside() && /^https?:\/\//i.test(href)) {
      e.preventDefault();
      openExternalUrl(href);
    }
    return true;
  };

  const openFile = (e: MouseEvent): boolean => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('[data-image-state]:not([data-image-state="loaded"])')) return false;
    const chip = target?.closest<HTMLElement>("[data-file-path]");
    const filePath = chip?.dataset.filePath;
    if (!filePath) return false;
    e.preventDefault();
    const contentHost = contentHostId(chip);
    const file = {
      path: filePath,
      hostId: contentHost === undefined ? options.stageHostId() : contentHost,
      local: contentHost === null,
    };
    if (isImageFilePath(filePath)) {
      options.openLightbox(imageFileGallery(file));
      return true;
    }
    options.openFilePreview({
      ...file,
      line: Number(chip.dataset.fileLine) || null,
      endLine: Number(chip.dataset.fileLineEnd) || null,
    });
    return true;
  };

  const onDialogClick = (e: MouseEvent) => {
    if (!openFile(e)) openLink(e);
  };

  const onMainClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    if (!target || openFile(e) || openLink(e)) return;
    const img = target.closest<HTMLImageElement>("img");
    if (isZoomableImage(img)) {
      e.preventDefault();
      options.openLightbox(collectLightboxGallery(img));
    }
  };

  return { onDialogClick, onMainClick };
}

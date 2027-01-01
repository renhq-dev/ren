import { fileOriginFromDom, type FilePreviewTarget } from "../media/filePreview";
import type { HostIdInput } from "../daemon/hostRef";
import {
  collectMediaViewerGallery,
  imageFileGallery,
  resolveZoomableMedia,
  type MediaViewerGallery,
} from "../media/mediaViewerGallery";
import { isImageFilePath, openExternalUrl, opensLinksOutside } from "../links";
import { isKeyboardActivation } from "../interaction/inputGuards";

interface ContentClicksOptions {
  stageHostId: () => HostIdInput | null;
  openFilePreview: (target: FilePreviewTarget, byKeyboard?: boolean) => void;
  openMediaViewer: (gallery: MediaViewerGallery) => void;
}

export function createContentClickHandler(options: ContentClicksOptions) {
  return (event: MouseEvent) => {
    const { target } = event;
    if (!(target instanceof Element)) return;
    const chip = target.closest('[data-image-state]:not([data-image-state="loaded"])')
      ? null
      : target.closest<HTMLElement>("[data-file-path]");
    const path = chip?.dataset.filePath;
    if (path) {
      event.preventDefault();
      const file = { path, origin: fileOriginFromDom(chip, options.stageHostId()) };
      if (isImageFilePath(path)) {
        options.openMediaViewer(imageFileGallery(file));
        return;
      }
      const preview = {
        ...file,
        line: Number(chip.dataset.fileLine) || null,
        endLine: Number(chip.dataset.fileLineEnd) || null,
      };
      if (isKeyboardActivation(event)) options.openFilePreview(preview, true);
      else options.openFilePreview(preview);
      return;
    }

    const href = target.closest("a[href]")?.getAttribute("href");
    if (href != null) {
      if (opensLinksOutside() && /^https?:\/\//i.test(href)) {
        event.preventDefault();
        openExternalUrl(href);
      }
      return;
    }
    const media = resolveZoomableMedia(target);
    if (media) {
      event.preventDefault();
      options.openMediaViewer(collectMediaViewerGallery(media));
    }
  };
}

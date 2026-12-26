import { fileOriginFromDom, type FilePreviewTarget } from "../media/filePreview";
import type { HostIdInput } from "../daemon/hostRef";
import {
  collectLightboxGallery,
  imageFileGallery,
  resolveZoomableMedia,
  type LightboxGallery,
} from "../media/lightboxGallery";
import { isImageFilePath, openExternalUrl, opensLinksOutside } from "../links";
import { isKeyboardActivation } from "../interaction/inputGuards";
interface ContentClicksOptions {
  stageHostId: () => HostIdInput | null;
  openFilePreview: (target: FilePreviewTarget, byKeyboard?: boolean) => void;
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
    const origin = fileOriginFromDom(chip, options.stageHostId());
    const file = {
      path: filePath,
      origin,
    };
    if (isImageFilePath(filePath)) {
      options.openLightbox(imageFileGallery(file));
      return true;
    }
    const targetFile: FilePreviewTarget = {
      ...file,
      line: Number(chip.dataset.fileLine) || null,
      endLine: Number(chip.dataset.fileLineEnd) || null,
    };
    if (isKeyboardActivation(e)) options.openFilePreview(targetFile, true);
    else options.openFilePreview(targetFile);
    return true;
  };

  const onContentClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    if (!target || openFile(e) || openLink(e)) return;
    const media = resolveZoomableMedia(target);
    if (media) {
      e.preventDefault();
      options.openLightbox(collectLightboxGallery(media));
    }
  };

  return { onDialogClick: onContentClick, onMainClick: onContentClick };
}

import { createMemo, For, Show } from "solid-js";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { Keyed } from "../../lib/keyed";
import { t } from "../../lib/i18n/runtime";
import { fileBaseName, isImageFilePath, openExternalUrl, opensLinksOutside } from "../../lib/links";
import {
  fileReadHostId,
  previewCacheKey,
  type FilePreviewTarget,
} from "../../lib/media/filePreview";
import {
  collectMediaViewerGallery,
  imageFileGallery,
  resolveZoomableImage,
  type MediaViewerGallery,
} from "../../lib/media/mediaViewerGallery";
import { renderMarkdownDocument } from "../../lib/media/markdownDocument";
import { createMarkdownScroll } from "../../lib/media/markdownScroll";
import { RenderedSegmentView } from "./RenderedSegmentView";
import styles from "./FilePreviewMarkdown.module.css";

export interface FilePreviewMarkdownProps {
  text: string;
  target: FilePreviewTarget;
  readFile: RenDaemonClient["readFile"] | null;
  onOpen: (target: FilePreviewTarget) => void;
  onOpenMediaViewer: (gallery: MediaViewerGallery) => void;
}

export function FilePreviewMarkdown(props: FilePreviewMarkdownProps) {
  const text = createMemo(() => props.text);
  const filePath = createMemo(() => props.target.path);
  const origin = createMemo(() => props.target.origin, {
    equals: (a, b) => a.kind === b.kind && fileReadHostId(a) === fileReadHostId(b),
  });
  const doc = createMemo(() =>
    renderMarkdownDocument(text(), { filePath: filePath(), origin: origin() }),
  );
  const fileIdentity = createMemo(() => previewCacheKey(filePath(), fileReadHostId(origin())));
  const remoteHostId = createMemo(() => {
    const source = origin();
    return source.kind === "remote" ? source.hostId : null;
  });
  const fragment = createMemo(() => props.target.fragment ?? null);
  const regionLabel = createMemo(() =>
    t("timeline.preview.markdownRegion", { name: fileBaseName(filePath()) }),
  );
  const scroll = createMarkdownScroll(doc, fileIdentity, fragment);
  const onContentClick = (e: MouseEvent) => {
    const { target } = e;
    if (!(target instanceof Element)) return;
    if (target.closest('[data-image-state]:not([data-image-state="loaded"])')) return;

    const img = resolveZoomableImage(target);
    if (img) {
      e.preventDefault();
      e.stopPropagation();
      props.onOpenMediaViewer(collectMediaViewerGallery(img));
      return;
    }

    const chip = target.closest<HTMLElement>("[data-file-path]");
    const filePath = chip?.dataset.filePath;
    if (filePath) {
      e.preventDefault();
      e.stopPropagation();
      const file = {
        path: filePath,
        origin: origin(),
      };
      if (isImageFilePath(filePath)) {
        props.onOpenMediaViewer(imageFileGallery(file));
        return;
      }
      props.onOpen({
        ...file,
        line: Number(chip.dataset.fileLine) || null,
        endLine: Number(chip.dataset.fileLineEnd) || null,
        fragment: chip.dataset.fileFragment || null,
      });
      return;
    }

    const anchor = target.closest<HTMLAnchorElement>("a[href]");
    if (anchor) {
      const href = anchor.getAttribute("href") ?? "";
      if (href.startsWith("#")) {
        e.preventDefault();
        e.stopPropagation();
        scroll.follow(href);
        return;
      }
      if (opensLinksOutside() && /^https?:\/\//i.test(href)) {
        e.preventDefault();
        e.stopPropagation();
        openExternalUrl(href);
      }
    }
  };

  return (
    <div class={styles.scrollerFrame}>
      <div
        ref={scroll.ref}
        class={styles.scroller}
        tabindex={0}
        role="region"
        aria-label={regionLabel()}
        data-selectable="true"
        data-media-viewer-gallery=""
        onClick={onContentClick}
      >
        <div class={styles.doc}>
          <Show when={doc().frontmatter.length > 0}>
            <dl class={styles.frontmatter} aria-label={t("timeline.preview.metadataLabel")}>
              <For keyed={false} each={doc().frontmatter}>
                {(entry) => (
                  <div class={styles.metaEntry}>
                    <dt class={styles.metaKey}>{entry().key}</dt>
                    <dd class={styles.metaValue} translate="no">
                      {entry().value}
                    </dd>
                  </div>
                )}
              </For>
            </dl>
          </Show>
          <div class={styles.segments}>
            <Keyed each={doc().segments} by={(seg) => `${fileIdentity()}\0${seg.key}`}>
              {(seg) => (
                <RenderedSegmentView
                  segment={seg()}
                  hostId={remoteHostId()}
                  readFile={props.readFile}
                />
              )}
            </Keyed>
          </div>
        </div>
      </div>
    </div>
  );
}

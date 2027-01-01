import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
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
import { findHeadingElement, renderMarkdownDocument } from "../../lib/media/markdownDocument";
import { attachScrollFade, type ScrollFadeHandle } from "../../lib/motion/scrollFade";
import { RenderedSegmentView } from "./RenderedSegmentView";
import styles from "./FilePreviewMarkdown.module.css";

export interface FilePreviewMarkdownProps {
  text: string;
  target: FilePreviewTarget;
  readFile: RenDaemonClient["readFile"] | null;
  onOpen: (target: FilePreviewTarget) => void;
  onOpenMediaViewer: (gallery: MediaViewerGallery) => void;
}

const HEADING_SCROLL_OFFSET_PX = 16;

function offsetInScroller(el: HTMLElement, root: HTMLElement): number {
  let y = 0;
  let node: Element | null = el;
  while (node instanceof HTMLElement && node !== root) {
    y += node.offsetTop;
    node = node.offsetParent;
  }
  return y;
}

function scrollToHeading(scroller: HTMLElement, heading: HTMLElement) {
  const scrollerRect = scroller.getBoundingClientRect();
  const headingRect = heading.getBoundingClientRect();
  const rectDelta = headingRect.top - scrollerRect.top;
  const offset =
    rectDelta !== 0 || heading.offsetTop === 0
      ? scroller.scrollTop + rectDelta
      : offsetInScroller(heading, scroller);
  scroller.scrollTop = Math.max(0, Math.round(offset - HEADING_SCROLL_OFFSET_PX));
}

function focusHeading(heading: HTMLElement) {
  if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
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
  let scroller: HTMLDivElement | undefined;
  const [fadeHandle, setFadeHandle] = createSignal<ScrollFadeHandle | null>(null);

  onSettled(() => {
    if (!scroller) return undefined;
    const fade = attachScrollFade(scroller, { observeMutations: false });
    setFadeHandle(fade);
    return () => {
      setFadeHandle(null);
      fade.stop();
    };
  });

  createEffect(
    () => ({ doc: doc(), fade: fadeHandle() }),
    ({ fade }) => fade?.update(),
    { defer: true },
  );

  createEffect(
    () => ({ identity: fileIdentity(), fragment: fragment(), doc: doc() }),
    ({ identity, fragment: activeFragment }, previous) => {
      if (!scroller) return;
      const fileChanged = previous !== undefined && previous.identity !== identity;
      if (activeFragment) {
        const heading = findHeadingElement(scroller, activeFragment);
        if (heading) {
          scrollToHeading(scroller, heading);
          return;
        }
      }
      if (fileChanged) scroller.scrollTop = 0;
    },
  );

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
        const heading = scroller ? findHeadingElement(scroller, href) : null;
        if (heading && scroller) {
          scrollToHeading(scroller, heading);
          focusHeading(heading);
        }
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
        ref={(el) => (scroller = el)}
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

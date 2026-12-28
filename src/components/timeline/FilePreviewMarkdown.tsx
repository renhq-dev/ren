import {
  createEffect,
  createMemo,
  For,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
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
import {
  findHeadingElement,
  renderMarkdownDocument,
  type DocumentSegment,
} from "../../lib/media/markdownDocument";
import { attachScrollFade, type ScrollFadeHandle } from "../../lib/motion/scrollFade";
import { Markdown } from "../ui/Markdown";
import { CodeBlock } from "./CodeBlock";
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
  const doc = createMemo(() =>
    renderMarkdownDocument(props.text, {
      filePath: props.target.path,
      origin: props.target.origin,
    }),
  );
  const fileIdentity = createMemo(() =>
    previewCacheKey(props.target.path, fileReadHostId(props.target.origin)),
  );
  const remoteHostId = createMemo(() =>
    props.target.origin.kind === "remote" ? props.target.origin.hostId : null,
  );
  const fragment = createMemo(() => props.target.fragment ?? null);
  const regionLabel = createMemo(() =>
    t("timeline.preview.markdownRegion", { name: fileBaseName(props.target.path) }),
  );
  let scroller: HTMLDivElement | undefined;
  let fadeHandle: ScrollFadeHandle | null = null;

  onMount(() => {
    if (!scroller) return;
    const fade = attachScrollFade(scroller, { observeMutations: false });
    fadeHandle = fade;
    onCleanup(() => {
      fadeHandle = null;
      fade.stop();
    });
  });

  createEffect(on(doc, () => fadeHandle?.update(), { defer: true }));

  createEffect(
    on(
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
    ),
  );

  const onContentClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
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
        origin: props.target.origin,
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
        tabIndex={0}
        role="region"
        aria-label={regionLabel()}
        data-selectable="true"
        data-media-viewer-gallery=""
        onClick={onContentClick}
      >
        <div class={styles.doc}>
          <Show when={doc().frontmatter.length > 0}>
            <dl class={styles.frontmatter} aria-label={t("timeline.preview.metadataLabel")}>
              <For each={doc().frontmatter}>
                {(entry) => (
                  <div class={styles.metaEntry}>
                    <dt class={styles.metaKey}>{entry.key}</dt>
                    <dd class={styles.metaValue} translate="no">
                      {entry.value}
                    </dd>
                  </div>
                )}
              </For>
            </dl>
          </Show>
          <div class={styles.segments}>
            <Keyed each={doc().segments} by={(seg) => `${fileIdentity()}\0${seg.key}`}>
              {(seg) => (
                <Switch>
                  <Match when={seg().kind === "code"}>
                    <CodeBlock
                      lang={(seg() as Extract<DocumentSegment, { kind: "code" }>).lang}
                      code={(seg() as Extract<DocumentSegment, { kind: "code" }>).code}
                    />
                  </Match>
                  <Match when={seg().kind === "markdown"}>
                    <Markdown
                      segment
                      blocks={(seg() as Extract<DocumentSegment, { kind: "markdown" }>).blocks}
                      listCode={(block) => <CodeBlock lang={block.lang} code={block.code} />}
                      hostId={remoteHostId()}
                      readFile={props.readFile}
                    />
                  </Match>
                </Switch>
              )}
            </Keyed>
          </div>
        </div>
      </div>
    </div>
  );
}

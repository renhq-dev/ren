import {
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  getOwner,
  onCleanup,
  runWithOwner,
  untrack,
  type Component,
} from "solid-js";
import ExternalLink from "@lucide/solid/icons/external-link";
import { insert } from "@solidjs/web";
import {
  renderMarkdownBlocks,
  renderStreamingMarkdownBlocks,
  type StreamingMarkdownState,
} from "../../lib/timeline/markdown";
import type { MarkdownCodeSegment } from "../../lib/timeline/segments";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { t } from "../../lib/i18n/runtime";
import { createTableFades, descendants } from "../../lib/timeline/markdownDom";
import { ownedRef } from "../../lib/ownedRef";
import {
  createBlockPatcher,
  mountedContent,
  resolveMarkdownStreamed,
} from "../../lib/timeline/streamFade";
import { completeStreamingMarkdown } from "../../lib/timeline/streamingMarkdown";
import { fileLinkIcon } from "./fileLinkIcons";
import { ImageFrame } from "./ImageFrame";
import styles from "./Markdown.module.css";

export type MarkdownCodeProps = Pick<
  Extract<MarkdownCodeSegment, { kind: "code" }>,
  "lang" | "code"
>;

type ListCode = Component<MarkdownCodeProps>;

interface MarkdownProps {
  text?: string;
  blocks?: readonly string[];
  streaming?: boolean;
  liveArrival?: boolean;
  hydrating?: boolean | undefined;
  compact?: boolean;
  segment?: boolean;
  listCode?: ListCode;
  cwd?: string | null | undefined;
  hostId?: string | null | undefined;
  readFile?: RenDaemonClient["readFile"] | null;
  connected?: boolean | undefined;
}

const INLINE_IMAGE_CLASSES = {
  frame: styles.inlineImageFrame ?? "",
  trigger: styles.inlineImgTrigger ?? "",
  img: styles.inlineImg ?? "",
  imgHidden: styles.inlineImgHidden ?? "",
  loading: styles.inlineImageLoading ?? "",
};

interface MountedInlineImage {
  sig: string;
  host: HTMLSpanElement;
  dispose: () => void;
}

function syncLinkIcons(changed: Element[]) {
  for (const link of descendants(changed, 'button.ren-file-link,a[target="_blank"]')) {
    const existing = link.querySelector(":scope > [data-ren-link-icon]");
    if (link.querySelector("img, [data-md-image-host]")) {
      existing?.remove();
      continue;
    }
    if (existing) continue;
    const external = link instanceof HTMLAnchorElement;
    const Icon = external ? ExternalLink : fileLinkIcon(link.dataset.fileKind);
    insert(
      link,
      <Icon
        size={12}
        strokeWidth={2}
        aria-hidden="true"
        data-ren-link-icon={external ? "end" : "start"}
      />,
      external ? null : link.firstChild,
    );
  }
}

const EMPTY_ELEMENTS: Element[] = [];

function createMarkdownImages(
  hostId: () => string | null | undefined,
  readFile: () => RenDaemonClient["readFile"] | null | undefined,
  connected: () => boolean,
) {
  const owner = getOwner();
  const mounted = new Set<MountedInlineImage>();
  onCleanup(() => {
    for (const entry of mounted) entry.dispose();
    mounted.clear();
  });

  const sync = (root: HTMLElement, changed: Element[]) => {
    const detachedBySig = new Map<string, MountedInlineImage[]>();
    for (const entry of mounted) {
      if (root.contains(entry.host)) continue;
      const bucket = detachedBySig.get(entry.sig);
      if (bucket) bucket.push(entry);
      else detachedBySig.set(entry.sig, [entry]);
    }

    if (changed.length > 0) {
      for (const img of descendants<HTMLImageElement>(changed, "img")) {
        if (img.closest("[data-md-image-host]")) continue;
        const srcAttr = img.getAttribute("src") ?? "";
        const remotePath = img.dataset.remoteImagePath || null;
        const blocked = img.dataset.imageBlocked === "true";
        if (!srcAttr && !remotePath && !blocked) continue;
        const linked = Boolean(img.closest("a, button, [data-file-path]"));
        const alt = img.getAttribute("alt") ?? "";
        const widthAttr = img.getAttribute("width") ?? "";
        const heightAttr = img.getAttribute("height") ?? "";
        const sig = `${srcAttr}\0${remotePath ?? ""}\0${blocked ? "1" : "0"}\0${linked ? "1" : "0"}\0${alt}\0${widthAttr}\0${heightAttr}`;
        const reused = detachedBySig.get(sig)?.shift();
        if (reused) {
          img.replaceWith(reused.host);
          continue;
        }
        const host = document.createElement("span");
        host.className = styles.inlineImageHost ?? "";
        host.dataset.mdImageHost = "";
        img.replaceWith(host);
        const mountSubtree = () =>
          createRoot((disposeRoot) => {
            insert(host, () => (
              <ImageFrame
                inline
                src={srcAttr}
                remotePath={remotePath}
                alt={alt}
                loadingLabel={t("ui.markdown.loadingImage")}
                classes={INLINE_IMAGE_CLASSES}
                blocked={blocked}
                linked={linked}
                width={widthAttr || undefined}
                height={heightAttr || undefined}
                hostId={hostId()}
                readFile={readFile()}
                connected={connected()}
              />
            ));
            return disposeRoot;
          });
        const dispose = owner ? runWithOwner(owner, mountSubtree) : mountSubtree();
        mounted.add({ sig, host, dispose });
      }
    }

    for (const bucket of detachedBySig.values()) {
      for (const entry of bucket) {
        entry.dispose();
        mounted.delete(entry);
      }
    }
  };

  return { sync, hasActive: () => mounted.size > 0 };
}

function createListCode(Code: ListCode) {
  const owner = getOwner();
  const mounted = new Map<HTMLElement, () => void>();
  onCleanup(() => {
    for (const dispose of mounted.values()) dispose();
  });

  const sync = (root: HTMLElement, changed: Element[]) => {
    for (const [host, dispose] of mounted) {
      if (root.contains(host)) continue;
      dispose();
      mounted.delete(host);
    }
    if (changed.length === 0) return;
    for (const host of descendants(changed, ".ren-list-code")) {
      if (mounted.has(host)) continue;
      const codeOf = (el: ParentNode) =>
        el.querySelector("code")?.textContent.replace(/\n$/, "") ?? "";
      const [code, setCode] = createSignal(codeOf(host));
      host.replaceChildren();
      const mountCode = () =>
        createRoot((disposeRoot) => {
          insert(host, () => <Code lang={host.dataset.lang ?? ""} code={code()} />);
          return disposeRoot;
        });
      mounted.set(host, owner ? runWithOwner(owner, mountCode) : mountCode());
      mountedContent.set(host, (next) => setCode(codeOf(next)));
    }
  };

  return { sync, hasActive: () => mounted.size > 0 };
}

export function Markdown(props: MarkdownProps) {
  let streamState: StreamingMarkdownState | null = null;
  const blocks = createMemo(() => {
    if (props.blocks) {
      streamState = null;
      return props.blocks;
    }
    const text = props.text ?? "";
    const options = { remote: Boolean(props.hostId), cwd: props.cwd };
    if (props.streaming) {
      streamState = renderStreamingMarkdownBlocks(
        streamState,
        completeStreamingMarkdown(text),
        options,
      );
      return streamState.blocks;
    }
    streamState = null;
    return renderMarkdownBlocks(text, options);
  });
  let streamed = false;
  const [rootEl, setRootEl] = createSignal<HTMLDivElement>();
  const owner = getOwner();
  const tableFades = createTableFades(rootEl);
  let patcher: ReturnType<typeof createBlockPatcher> | null = null;
  let prevStaticBlocks: readonly string[] | null = null;
  const blockClass = styles.block ?? "";
  onCleanup(() => patcher?.dispose());
  const listCode = untrack(() => props.listCode);
  const mountListCode = listCode ? createListCode(listCode) : undefined;
  const syncImages = createMarkdownImages(
    () => props.hostId,
    () => props.readFile,
    () => props.connected ?? true,
  );
  const sameBlocks = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((html, i) => html === b[i]);
  const syncMounted = (
    root: HTMLElement,
    table: Element[],
    listCode: Element[],
    link: Element[],
    img: Element[],
  ) => {
    if (table.length > 0 || tableFades.hasActive()) tableFades.sync(root, table);
    if (mountListCode && (listCode.length > 0 || mountListCode.hasActive())) {
      mountListCode.sync(root, listCode);
    }
    if (link.length > 0) runWithOwner(owner, () => syncLinkIcons(link));
    if (img.length > 0 || syncImages.hasActive()) syncImages.sync(root, img);
  };

  const mountStatic = (root: HTMLElement, next: readonly string[]) => {
    const hits = {
      table: EMPTY_ELEMENTS,
      listCode: EMPTY_ELEMENTS,
      link: EMPTY_ELEMENTS,
      img: EMPTY_ELEMENTS,
    };
    const pushHit = (key: keyof typeof hits, el: Element) => {
      if (hits[key] === EMPTY_ELEMENTS) hits[key] = [el];
      else hits[key].push(el);
    };
    const classify = (el: Element, html: string) => {
      if (html.includes("ren-table-wrap")) pushHit("table", el);
      if (mountListCode && html.includes("ren-list-code")) pushHit("listCode", el);
      if (html.includes("ren-file-link") || html.includes("_blank")) pushHit("link", el);
      if (html.includes("<img") || html.includes("<IMG")) pushHit("img", el);
    };
    if (root.childNodes.length === 0 && next.length > 0) {
      if (next.length === 1) {
        const html = next[0] ?? "";
        const el = document.createElement("div");
        el.className = blockClass;
        el.innerHTML = html;
        classify(el, html);
        root.appendChild(el);
      } else {
        const frag = document.createDocumentFragment();
        for (let i = 0; i < next.length; i++) {
          const html = next[i] ?? "";
          const el = document.createElement("div");
          el.className = blockClass;
          el.innerHTML = html;
          classify(el, html);
          frag.appendChild(el);
        }
        root.appendChild(frag);
      }
    } else {
      for (let i = 0; i < next.length; i++) {
        const html = next[i] ?? "";
        const existing = root.children.item(i);
        const el = existing ?? document.createElement("div");
        el.className = blockClass;
        el.innerHTML = html;
        if (!existing) root.appendChild(el);
        classify(el, html);
      }
      while (root.children.length > next.length) {
        root.lastElementChild?.remove();
      }
    }
    prevStaticBlocks = next;
    return hits;
  };

  createRenderEffect(
    () => {
      const root = rootEl();
      if (!root) return null;
      return { root, next: blocks(), streaming: Boolean(props.streaming) };
    },
    (state) => {
      if (!state) return;
      const { root, next, streaming } = state;
      const hydrating = Boolean(untrack(() => props.hydrating));
      streamed = resolveMarkdownStreamed(
        streamed,
        hydrating,
        streaming,
        Boolean(untrack(() => props.liveArrival)),
      );
      if (!patcher && (hydrating || !streamed) && !prevStaticBlocks) {
        const hits = mountStatic(root, next);
        syncMounted(root, hits.table, hits.listCode, hits.link, hits.img);
        return;
      }
      if (prevStaticBlocks && !streamed && sameBlocks(prevStaticBlocks, next)) return;
      patcher ??= createBlockPatcher(
        root,
        blockClass,
        styles.newWord ?? "",
        styles.newChrome ?? "",
        tableFades.ignoredAttrsFor,
        prevStaticBlocks ?? undefined,
      );
      prevStaticBlocks = null;
      const changed = patcher(next, hydrating || !streamed, streaming);
      syncMounted(root, changed, changed, changed, changed);
    },
  );

  const rootRef = ownedRef<HTMLDivElement>((el) => {
    setRootEl(el);
    return () => {
      if (untrack(rootEl) === el) setRootEl(undefined);
    };
  });

  return (
    <div
      ref={rootRef}
      class={`${styles.prose} ${props.compact ? styles.proseCompact : ""} ${props.segment ? styles.segment : ""}`}
      data-selectable="true"
      data-search-text=""
      data-markdown-blocks=""
    />
  );
}

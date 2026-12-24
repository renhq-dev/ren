import {
  createMemo,
  createRenderEffect,
  createSignal,
  getOwner,
  onCleanup,
  runWithOwner,
  untrack,
  type Component,
} from "solid-js";
import { render } from "solid-js/web";
import {
  renderMarkdownBlocks,
  renderStreamingMarkdownBlocks,
  type StreamingMarkdownState,
} from "../../lib/timeline/markdown";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { loadRemoteImage, peekRemoteImage, pinRemoteImage } from "../../lib/media/remoteMedia";
import {
  attachScrollFade,
  SCROLL_FADE_SM,
  type ScrollFadeHandle,
} from "../../lib/motion/scrollFade";
import {
  createBlockPatcher,
  mountedContent,
  resolveMarkdownStreamed,
} from "../../lib/timeline/streamFade";
import { completeStreamingMarkdown } from "../../lib/timeline/streamingMarkdown";
import styles from "./Markdown.module.css";

type ListCode = Component<{ lang: string; code: string }>;

interface MarkdownProps {
  text?: string;
  blocks?: readonly string[];
  streaming?: boolean;
  liveArrival?: boolean;
  hydrating?: boolean;
  compact?: boolean;
  segment?: boolean;
  listCode?: ListCode;
  hostId?: string | null;
  readFile?: RenDaemonClient["readFile"] | null;
}

const FADE_ATTRS = ["style", "data-scroll-fade"];

function createTableFades(root: HTMLElement) {
  const fades = new Map<HTMLElement, ScrollFadeHandle>();
  onCleanup(() => {
    for (const fade of fades.values()) fade.stop();
  });

  return (patch: () => void) => {
    const painted = Array.from(fades.keys(), (wrap) => {
      const values = FADE_ATTRS.map((name) => wrap.getAttribute(name));
      for (const name of FADE_ATTRS) wrap.removeAttribute(name);
      return { wrap, values };
    });
    patch();
    for (const { wrap, values } of painted) {
      if (!root.contains(wrap)) {
        fades.get(wrap)?.stop();
        fades.delete(wrap);
        continue;
      }
      FADE_ATTRS.forEach((name, i) => {
        const value = values[i];
        if (value !== null) wrap.setAttribute(name, value);
      });
    }
    for (const wrap of root.querySelectorAll<HTMLElement>(".ren-table-wrap")) {
      if (fades.has(wrap)) continue;
      const fade = runWithOwner(null, () =>
        attachScrollFade(wrap, {
          axis: "x",
          size: SCROLL_FADE_SM,
          contentEl: wrap.querySelector("table"),
          observeMutations: false,
        }),
      );
      if (fade) fades.set(wrap, fade);
    }
  };
}

function createListCode(root: HTMLElement, Code: ListCode) {
  const owner = getOwner();
  const mounted = new Map<HTMLElement, () => void>();
  onCleanup(() => {
    for (const dispose of mounted.values()) dispose();
  });

  return () => {
    for (const [host, dispose] of mounted) {
      if (root.contains(host)) continue;
      dispose();
      mounted.delete(host);
    }
    for (const host of root.querySelectorAll<HTMLElement>(".ren-list-code")) {
      if (mounted.has(host)) continue;
      const codeOf = (el: ParentNode) =>
        el.querySelector("code")?.textContent.replace(/\n$/, "") ?? "";
      const [code, setCode] = createSignal(codeOf(host));
      host.replaceChildren();
      mounted.set(
        host,
        render(() => <Code lang={host.dataset.lang ?? ""} code={code()} />, host, undefined, {
          owner,
        }),
      );
      mountedContent.set(host, (next) => setCode(codeOf(next)));
    }
  };
}

export function Markdown(props: MarkdownProps) {
  let streamState: StreamingMarkdownState | null = null;
  const blocks = createMemo(() => {
    if (props.blocks) {
      streamState = null;
      return props.blocks;
    }
    const text = props.text ?? "";
    const remote = Boolean(props.hostId);
    if (props.streaming) {
      streamState = renderStreamingMarkdownBlocks(streamState, completeStreamingMarkdown(text), {
        remote,
      });
      return streamState.blocks;
    }
    streamState = null;
    return renderMarkdownBlocks(text, { remote });
  });
  let streamed = false;

  const hydrateRemoteImages = (
    root: HTMLElement,
    hostId: string | null | undefined,
    readFile: RenDaemonClient["readFile"] | null | undefined,
    pinned: Map<string, () => void>,
  ) => {
    const activeKeys = new Set<string>();
    if (hostId) {
      for (const img of root.querySelectorAll<HTMLImageElement>("img[data-remote-image-path]")) {
        const path = img.dataset.remoteImagePath;
        if (!path) continue;
        const pinKey = `${hostId}\0${path}`;
        activeKeys.add(pinKey);
        if (!pinned.has(pinKey)) pinned.set(pinKey, pinRemoteImage(hostId, path));
        const cached = peekRemoteImage(hostId, path);
        if (cached) {
          if (img.getAttribute("src") !== cached) img.src = cached;
          continue;
        }
        if (!readFile || img.dataset.remoteImageLoading === "true") continue;
        img.dataset.remoteImageLoading = "true";
        void loadRemoteImage(hostId, path, readFile).then((url) => {
          if (img.dataset.remoteImagePath !== path) return;
          delete img.dataset.remoteImageLoading;
          if (url && img.isConnected) img.src = url;
        });
      }
    }
    for (const [key, release] of pinned) {
      if (activeKeys.has(key)) continue;
      pinned.delete(key);
      release();
    }
  };

  return (
    <div
      ref={(root) => {
        const pinnedRemoteImages = new Map<string, () => void>();
        onCleanup(() => {
          for (const release of pinnedRemoteImages.values()) release();
          pinnedRemoteImages.clear();
        });
        const patch = createBlockPatcher(root, styles.block, styles.newWord, styles.newChrome);
        onCleanup(patch.dispose);
        const keepTableFades = createTableFades(root);
        const listCode = untrack(() => props.listCode);
        const mountListCode = listCode && createListCode(root, listCode);
        createRenderEffect(() => {
          const next = blocks();
          const hostId = props.hostId;
          const readFile = props.readFile;
          const streaming = Boolean(props.streaming);
          const hydrating = Boolean(untrack(() => props.hydrating));
          streamed = resolveMarkdownStreamed(
            streamed,
            hydrating,
            streaming,
            Boolean(untrack(() => props.liveArrival)),
          );
          keepTableFades(() => patch(next, hydrating || !streamed, streaming));
          mountListCode?.();
          hydrateRemoteImages(root, hostId, readFile, pinnedRemoteImages);
        });
      }}
      class={`${styles.prose} ${props.compact ? styles.proseCompact : ""} ${props.segment ? styles.segment : ""}`}
      data-selectable="true"
      data-search-text=""
    />
  );
}

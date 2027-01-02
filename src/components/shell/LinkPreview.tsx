import { createMemo, createSignal, flush, Match, onSettled, Show, Switch, untrack } from "solid-js";
import { observeSize } from "../../lib/motion/observeSize";
import { Portal } from "@solidjs/web";
import ExternalLink from "@lucide/solid/icons/external-link";
import FileIcon from "@lucide/solid/icons/file";
import Folder from "@lucide/solid/icons/folder";
import { asHostId, type HostId } from "../../lib/daemon/hostRef";
import { clipsAround, createHoverSurface } from "../../lib/interaction/hoverSurface";
import { isImeKeyEvent } from "../../lib/interaction/inputGuards";
import {
  createPreviewIntent,
  describeExternalLink,
  describeFileLink,
  describeThreadPreview,
  findLinkPreviewTarget,
  isVisibleWithin,
  placeLinkPreview,
  SHARED_HOVER_CHANNEL,
  type ClipBox,
  type LinkPreviewText,
} from "../../lib/interaction/linkPreview";
import { createPresenceValue } from "../../lib/motion/presence";
import { ownedRef } from "../../lib/ownedRef";
import { claimTooltipEscape, TOOLTIP_EXIT_MS } from "../../lib/interaction/tooltip";
import { hasAnyHover } from "../../lib/platform/media";
import {
  describeThreadLink,
  threadLinkSource,
  type ThreadLinkSource,
} from "../../lib/threads/threadLinks";
import { HostTag } from "../shared/EntityTags";
import { StateGlyph } from "../shared/StateGlyph";
import styles from "./LinkPreview.module.css";

export interface LinkPreviewInitialTrigger {
  link: HTMLElement;
  pointerY: number | null;
}

interface LinkPreviewProps {
  root?: (() => HTMLElement | undefined) | undefined;
  initialTrigger?: (() => LinkPreviewInitialTrigger | null) | undefined;
}

type PreviewSource = LinkPreviewText | { threadRef: string; threadSource: ThreadLinkSource };

function describeThread(threadRef: string, threadSource: ThreadLinkSource): LinkPreviewText | null {
  const info = describeThreadLink(threadRef, threadSource);
  return info ? describeThreadPreview(info) : null;
}

function previewSource(link: HTMLElement): PreviewSource | null {
  const threadRef = link.dataset.threadId;
  if (threadRef) {
    return { threadRef, threadSource: threadLinkSource(link) };
  }
  const filePath = link.dataset.filePath;
  if (filePath) {
    return describeFileLink(
      {
        path: filePath,
        line: Number(link.dataset.fileLine) || null,
        endLine: Number(link.dataset.fileLineEnd) || null,
      },
      link.hasAttribute("data-file-folder"),
    );
  }
  return describeExternalLink(link.getAttribute("href") ?? "");
}

function fragmentAt(link: HTMLElement, pointerY: number | null): number {
  if (pointerY === null) return 0;
  const index = Array.from(link.getClientRects()).findIndex(
    (r) => pointerY >= r.top && pointerY <= r.bottom,
  );
  return Math.max(0, index);
}

function fragmentRect(link: HTMLElement, fragment: number): DOMRect {
  const rects = Array.from(link.getClientRects());
  return (
    (fragment >= 0 ? rects.at(fragment) : undefined) ?? rects.at(0) ?? link.getBoundingClientRect()
  );
}

export function LinkPreview(props: LinkPreviewProps = {}) {
  const [source, setSource] = createSignal<PreviewSource | null>(null);
  const [instant, setInstant] = createSignal(false);
  const presence = createPresenceValue(source, () => (instant() ? 0 : TOOLTIP_EXIT_MS));
  const text = createMemo(() => {
    const current = presence.value();
    return current && "threadRef" in current
      ? describeThread(current.threadRef, current.threadSource)
      : current;
  });
  const previewHostId = createMemo<HostId | null | undefined>(() => {
    const id = text()?.hostId;
    if (id === undefined) return undefined;
    return id ? asHostId(id) : null;
  });
  const [state, setState] = createSignal<"open" | "closed">("closed");
  let el: HTMLDivElement | undefined;
  let anchor: { link: HTMLElement; fragment: number; top: number; left: number } | null = null;
  let stopTracking = () => {};
  let trackRaf = 0;

  const place = (link: HTMLElement, fragment: number) => {
    if (!el) return;
    const rect = fragmentRect(link, fragment);
    const placement = placeLinkPreview(
      { left: rect.left, top: rect.top, bottom: rect.bottom },
      { width: el.offsetWidth, height: el.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    );
    el.style.left = `${placement.left}px`;
    el.style.top = `${placement.top}px`;
    el.style.transformOrigin = `${placement.originX}px ${placement.side === "above" ? "bottom" : "top"}`;
    el.dataset.side = placement.side;
    anchor = { link, fragment, top: rect.top, left: rect.left };
  };

  const bubbleBox = (): ClipBox | null => {
    if (!el || !el.isConnected || untrack(state) !== "open") return null;
    return el.getBoundingClientRect();
  };

  const anchorBox = (link: HTMLElement): ClipBox =>
    anchor?.link === link ? fragmentRect(link, anchor.fragment) : link.getBoundingClientRect();

  const surface = createHoverSurface({
    root: props.root,
    intent: () => intent,
    bubbleBox,
    anchorBox,
    ignorePointer: (e) => e.pointerType !== "mouse",
    findTarget: (node, root) => findLinkPreviewTarget(node, root),
    findOutTarget: (node, root) => findLinkPreviewTarget(node, root),
    findFocusTarget: (node, root) => {
      const link = findLinkPreviewTarget(node, root);
      return link?.matches(":focus-visible") ? link : null;
    },
    onFocusOut: (e, root) => {
      const link = findLinkPreviewTarget(e.target, root);
      if (!link || (e.relatedTarget instanceof Node && link.contains(e.relatedTarget))) return;
      intent.leave(link);
    },
    onKeyDown: (e) => {
      if (e.key !== "Escape" || e.defaultPrevented || isImeKeyEvent(e)) return;
      if (intent.dismiss()) claimTooltipEscape(e);
    },
  });

  const track = () => {
    trackRaf = 0;
    if (!anchor) return;
    const { link, fragment } = anchor;
    const root = props.root?.();
    if (!link.isConnected || (root && !root.contains(link)) || link.closest("[inert]")) {
      intent.dismiss();
      return;
    }
    const rect = fragmentRect(link, fragment);
    if (!isVisibleWithin(rect, clipsAround(link))) {
      intent.dismiss();
      return;
    }
    if (Math.abs(rect.top - anchor.top) > 0.5 || Math.abs(rect.left - anchor.left) > 0.5) {
      setInstant(true);
      place(link, fragment);
    }
  };

  const requestTrack = () => {
    if (!trackRaf) trackRaf = requestAnimationFrame(track);
  };

  const startTracking = (link: HTMLElement) => {
    stopTracking();
    const scope =
      props.root?.() ??
      link.closest<HTMLElement>(
        "[data-timeline-scroll], [role='dialog'], main, aside, header, footer",
      ) ??
      document.body;
    const mutations = new MutationObserver((records) => {
      if (el && records.every((record) => el?.contains(record.target))) return;
      requestTrack();
    });
    mutations.observe(scope, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    const stopResize = observeSize(link === scope ? [scope] : [scope, link], requestTrack, {
      immediate: false,
    });
    scope.addEventListener("load", requestTrack, { passive: true, capture: true });
    surface.startPointerTracking();

    stopTracking = () => {
      mutations.disconnect();
      stopResize();
      scope.removeEventListener("load", requestTrack, { capture: true });
      surface.stopPointerTracking();
      cancelAnimationFrame(trackRaf);
      trackRaf = 0;
      stopTracking = () => {};
    };
  };

  const close = (immediate: boolean) => {
    stopTracking();
    anchor = null;
    surface.clearLastPointer();
    setInstant(immediate);
    setState("closed");
    setSource(null);
  };

  const intent = createPreviewIntent<HTMLElement>({
    open: (link, immediate, pointerY) => {
      if (surface.isScrolling() && pointerY !== null) return false;
      if (pointerY !== null && !hasAnyHover()) return false;
      const next = link.isConnected && !link.closest("[inert]") ? previewSource(link) : null;
      if (!next) return false;
      const resolved =
        "threadRef" in next ? describeThread(next.threadRef, next.threadSource) : next;
      if (!resolved) return false;
      setSource(next);
      if (untrack(state) === "open") {
        flush();
        place(link, fragmentAt(link, pointerY));
      } else {
        setInstant(true);
        flush();
        place(link, fragmentAt(link, pointerY));
        if (el) getComputedStyle(el).getPropertyValue("transform");
      }
      setInstant(immediate);
      setState("open");
      startTracking(link);
      return true;
    },
    close,
    stillFocused: (link) => document.activeElement === link && link.matches(":focus-visible"),
    stillHovered: (link) => {
      const point = surface.lastPointer();
      return point !== null && surface.isPointInActiveSurface(link, point);
    },
    isPointInBubble: surface.isPointInActiveSurface,
    setTimer: (run, ms) => window.setTimeout(run, ms),
    clearTimer: (id) => window.clearTimeout(id),
    now: () => performance.now(),
    channel: SHARED_HOVER_CHANNEL,
  });

  onSettled(() => {
    const unmountSurface = surface.mount();
    const initial = untrack(() => props.initialTrigger?.() ?? null);
    if (initial?.link.isConnected) {
      if (initial.pointerY !== null) {
        if (initial.link.matches(":hover")) intent.hover(initial.link, initial.pointerY);
      } else if (
        document.activeElement === initial.link &&
        initial.link.matches(":focus-visible")
      ) {
        intent.focus(initial.link);
      }
    }
    return () => {
      unmountSurface();
      stopTracking();
    };
  });

  return (
    <Show when={presence.value()}>
      {(_mounted) => {
        const previewRef = ownedRef<HTMLDivElement>((node) => {
          el = node;
          return () => {
            if (el === node) el = undefined;
          };
        });
        return (
          <Portal>
            <div
              ref={previewRef}
              class={styles.preview}
              data-state={state()}
              data-kind={text()?.kind}
              data-instant={instant() ? "" : undefined}
              aria-hidden="true"
              inert
            >
              <span class={styles.glass} aria-hidden="true" />
              <span class={styles.content}>
                <Switch
                  fallback={<ExternalLink size={11} strokeWidth={2} class={styles.icon ?? ""} />}
                >
                  <Match when={text()?.kind === "thread"}>
                    <Show when={text()?.glyph}>
                      {(glyph) => (
                        <StateGlyph
                          kind={glyph().kind}
                          model={glyph().model}
                          harness={glyph().harness}
                        />
                      )}
                    </Show>
                  </Match>
                  <Match when={text()?.kind === "folder"}>
                    <Folder size={11} strokeWidth={2} class={styles.icon ?? ""} />
                  </Match>
                  <Match when={text()?.kind === "file"}>
                    <FileIcon size={11} strokeWidth={2} class={styles.icon ?? ""} />
                  </Match>
                </Switch>
                <span class={styles.target}>
                  <Show when={text()?.head}>
                    <span class={styles.head}>{text()?.head}</span>
                  </Show>
                  <Show when={text()?.tail}>
                    <span class={styles.tail}>{text()?.tail}</span>
                  </Show>
                </span>
                <Show when={text()?.kind === "thread" && text()?.hostLabel}>
                  {(hostLabel) => (
                    <HostTag
                      size="compact"
                      class={styles.hostTag}
                      hostId={previewHostId()}
                      label={hostLabel()}
                      tooltip={false}
                    />
                  )}
                </Show>
              </span>
            </div>
          </Portal>
        );
      }}
    </Show>
  );
}

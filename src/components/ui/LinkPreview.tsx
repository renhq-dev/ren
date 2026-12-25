import {
  createMemo,
  createSignal,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { Portal } from "solid-js/web";
import ExternalLink from "lucide-solid/icons/external-link";
import FileIcon from "lucide-solid/icons/file";
import { isImeKeyEvent } from "../../lib/interaction/keyGuards";
import {
  createPreviewIntent,
  describeExternalLink,
  isPointInBox,
  isPointInHoverBridge,
  isVisibleWithin,
  type ClipBox,
  type PointerPoint,
  describeFileLink,
  describeThreadPreview,
  placeLinkPreview,
  SHARED_HOVER_CHANNEL,
  type LinkPreviewText,
} from "../../lib/interaction/linkPreview";
import { claimTooltipEscape } from "../../lib/interaction/tooltip";
import { hasAnyHover } from "../../lib/platform/media";
import { describeThreadLink, THREAD_LINK_CLASS } from "../../lib/threads/threadLinks";
import { StateGlyph } from "./StateGlyph";
import styles from "./LinkPreview.module.css";

const LINK_SELECTOR = "a[href], button[data-file-path], button[data-thread-id]";
const PREVIEW_SCOPE = `[data-selectable='true'], .${THREAD_LINK_CLASS}`;
const SCROLL_COOLDOWN_MS = 250;

interface LinkPreviewProps {
  root: () => HTMLElement | undefined;
}

function findLink(target: EventTarget | null, root: HTMLElement): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const link = target.closest<HTMLElement>(LINK_SELECTOR);
  if (!link || !root.contains(link) || !link.closest(PREVIEW_SCOPE)) return null;
  return link;
}

type PreviewSource = LinkPreviewText | { threadRef: string; sourceHostId: string | null };

function describeThread(threadRef: string, sourceHostId: string | null): LinkPreviewText | null {
  const info = describeThreadLink(threadRef, sourceHostId);
  return info ? describeThreadPreview(info) : null;
}

function previewSource(link: HTMLElement): PreviewSource | null {
  const threadRef = link.dataset.threadId;
  if (threadRef) {
    const sourceHostId = link.closest<HTMLElement>("[data-host-id]")?.dataset.hostId || null;
    return describeThread(threadRef, sourceHostId) ? { threadRef, sourceHostId } : null;
  }
  const filePath = link.dataset.filePath;
  if (filePath) {
    return describeFileLink({
      path: filePath,
      line: Number(link.dataset.fileLine) || null,
      endLine: Number(link.dataset.fileLineEnd) || null,
    });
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

function clipsAround(link: HTMLElement): ClipBox[] {
  const clips: ClipBox[] = [
    { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight },
  ];
  for (
    let node = link.parentElement;
    node && node !== document.documentElement;
    node = node.parentElement
  ) {
    const { overflowX, overflowY } = getComputedStyle(node);
    if (overflowX !== "visible" || overflowY !== "visible")
      clips.push(node.getBoundingClientRect());
  }
  return clips;
}

export function LinkPreview(props: LinkPreviewProps) {
  const [source, setSource] = createSignal<PreviewSource | null>(null);
  const text = createMemo(() => {
    const current = source();
    return current && "threadRef" in current
      ? describeThread(current.threadRef, current.sourceHostId)
      : current;
  });
  const [state, setState] = createSignal<"open" | "closed">("closed");
  const [instant, setInstant] = createSignal(false);
  let el: HTMLDivElement | undefined;
  let anchor: { link: HTMLElement; fragment: number; top: number; left: number } | null = null;
  let lastPointer: PointerPoint | null = null;
  let scrolling = false;
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  let startTracking = () => {};
  let stopTracking = () => {};

  const clearScrollCooldown = () => {
    clearTimeout(scrollTimer);
    scrollTimer = undefined;
    scrolling = false;
  };

  const markScrolling = () => {
    scrolling = true;
    clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(() => {
      scrollTimer = undefined;
      scrolling = false;
    }, SCROLL_COOLDOWN_MS);
  };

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

  const isPointOverBubble = (point: PointerPoint): boolean => {
    const box = bubbleBox();
    return box !== null && isPointInBox(point, box, 1);
  };

  const isPointInActiveSurface = (link: HTMLElement, point: PointerPoint): boolean => {
    const box = bubbleBox();
    if (!box) return false;
    return isPointInHoverBridge(point, anchorBox(link), box);
  };

  const close = (immediate: boolean) => {
    stopTracking();
    anchor = null;
    lastPointer = null;
    setInstant(immediate);
    setState("closed");
  };

  const intent = createPreviewIntent<HTMLElement>({
    open: (link, immediate, pointerY) => {
      if (scrolling && pointerY !== null) return false;
      if (pointerY !== null && !hasAnyHover()) return false;
      const next = link.isConnected ? previewSource(link) : null;
      if (!next) return false;
      setSource(next);
      if (state() === "open") {
        place(link, fragmentAt(link, pointerY));
      } else {
        setInstant(true);
        place(link, fragmentAt(link, pointerY));
        if (el) getComputedStyle(el).getPropertyValue("transform");
      }
      setInstant(immediate);
      setState("open");
      startTracking();
      return true;
    },
    close,
    stillFocused: (link) => document.activeElement === link && link.matches(":focus-visible"),
    stillHovered: (link) => lastPointer !== null && isPointInActiveSurface(link, lastPointer),
    isPointInBubble: isPointInActiveSurface,
    setTimer: (run, ms) => window.setTimeout(run, ms),
    clearTimer: (id) => window.clearTimeout(id),
    now: () => performance.now(),
    channel: SHARED_HOVER_CHANNEL,
  });

  onMount(() => {
    const root = props.root();
    if (!root) return;
    const listeners = new AbortController();
    const passive = { passive: true, signal: listeners.signal };
    const capture = { ...passive, capture: true };
    let deferredLink: HTMLElement | null = null;
    let stopDeferredWatch = () => {};
    const clearDeferred = () => {
      deferredLink = null;
      stopDeferredWatch();
    };
    const watchDeferred = (link: HTMLElement) => {
      clearDeferred();
      deferredLink = link;
      const onDeferredMove = (e: PointerEvent) => {
        if (e.pointerType !== "mouse") return;
        const current = deferredLink;
        if (!current || !current.isConnected || !root.contains(current) || scrolling) {
          clearDeferred();
          return;
        }
        if (!(e.target instanceof Node) || !current.contains(e.target)) {
          clearDeferred();
          return;
        }
        const point = { x: e.clientX, y: e.clientY };
        lastPointer = point;
        if (SHARED_HOVER_CHANNEL.isPointInActiveBubble(point)) return;
        clearDeferred();
        intent.hover(current, e.clientY);
      };
      document.addEventListener("pointermove", onDeferredMove, { passive: true });
      stopDeferredWatch = () => {
        document.removeEventListener("pointermove", onDeferredMove);
        stopDeferredWatch = () => {};
      };
    };
    const dismiss = () => {
      clearDeferred();
      void intent.dismiss();
    };
    let trackRaf = 0;

    const track = () => {
      trackRaf = 0;
      if (!anchor) return;
      const { link, fragment } = anchor;
      if (!link.isConnected || !root.contains(link)) {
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

    startTracking = () => {
      stopTracking();
      const mutations = new MutationObserver(requestTrack);
      mutations.observe(root, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
      const resizes = new ResizeObserver(requestTrack);
      resizes.observe(root);
      root.addEventListener("load", requestTrack, capture);

      const onPointerMove = (e: PointerEvent) => {
        if (e.pointerType !== "mouse") return;
        const point = { x: e.clientX, y: e.clientY };
        lastPointer = point;
        const shown = intent.shown();
        if (!shown) return;
        if (
          (e.target instanceof Node && shown.contains(e.target)) ||
          isPointInActiveSurface(shown, point)
        ) {
          intent.hold(shown);
        } else {
          const under = findLink(e.target, root);
          if (under && under !== shown) intent.hover(under, e.clientY);
          else intent.leave(shown);
        }
      };

      const onDocumentLeave = () => {
        lastPointer = null;
        const shown = intent.shown();
        if (shown) intent.leave(shown);
      };

      document.addEventListener("pointermove", onPointerMove, { passive: true });
      document.documentElement.addEventListener("pointerleave", onDocumentLeave, {
        passive: true,
      });

      stopTracking = () => {
        mutations.disconnect();
        resizes.disconnect();
        root.removeEventListener("load", requestTrack, { capture: true });
        document.removeEventListener("pointermove", onPointerMove);
        document.documentElement.removeEventListener("pointerleave", onDocumentLeave);
        cancelAnimationFrame(trackRaf);
        trackRaf = 0;
        stopTracking = () => {};
      };
    };

    const leave = (link: HTMLElement | null, to: EventTarget | null) => {
      if (!link || (to instanceof Node && link.contains(to))) return;
      intent.leave(link);
    };

    root.addEventListener(
      "pointerover",
      (e) => {
        if (e.pointerType !== "mouse" || scrolling) return;
        const point = { x: e.clientX, y: e.clientY };
        lastPointer = point;
        const shown = intent.shown();
        const link = findLink(e.target, root);
        if (link) {
          if (shown && link !== shown && isPointOverBubble(point)) {
            intent.hold(shown);
            return;
          }
          if (!shown && SHARED_HOVER_CHANNEL.isPointInActiveBubble(point)) {
            watchDeferred(link);
            return;
          }
          clearDeferred();
          intent.hover(link, e.clientY);
          return;
        }
        clearDeferred();
        if (shown) {
          if (isPointInActiveSurface(shown, point)) intent.hold(shown);
          else intent.leave(shown);
        }
      },
      passive,
    );
    root.addEventListener(
      "pointerout",
      (e) => {
        if (e.pointerType !== "mouse") return;
        const link = findLink(e.target, root);
        if (!link) return;
        if (
          link === deferredLink &&
          (!(e.relatedTarget instanceof Node) || !link.contains(e.relatedTarget))
        ) {
          clearDeferred();
        }
        if (e.relatedTarget === null) {
          lastPointer = null;
          leave(link, null);
          return;
        }
        const point = { x: e.clientX, y: e.clientY };
        lastPointer = point;
        if (intent.shown() === link && isPointInActiveSurface(link, point)) {
          intent.hold(link);
          return;
        }
        leave(link, e.relatedTarget);
      },
      passive,
    );
    root.addEventListener(
      "focusin",
      (e) => {
        const link = findLink(e.target, root);
        if (link?.matches(":focus-visible")) intent.focus(link);
      },
      passive,
    );
    root.addEventListener(
      "focusout",
      (e) => {
        const link = findLink(e.target, root);
        if (!link || (e.relatedTarget instanceof Node && link.contains(e.relatedTarget))) return;
        intent.leave(link);
      },
      passive,
    );
    root.addEventListener("pointerdown", dismiss, capture);
    root.addEventListener("click", dismiss, capture);
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape" || e.defaultPrevented || isImeKeyEvent(e)) return;
        if (intent.dismiss()) claimTooltipEscape(e);
      },
      { capture: true, signal: listeners.signal },
    );
    window.addEventListener(
      "scroll",
      (e) => {
        markScrolling();
        const link = intent.target();
        const scrolled = e.target;
        if (
          link &&
          (scrolled === document || (scrolled instanceof Node && scrolled.contains(link)))
        ) {
          intent.scroll();
        }
      },
      capture,
    );
    window.addEventListener(
      "wheel",
      () => {
        markScrolling();
        intent.dismiss();
      },
      capture,
    );
    window.addEventListener("resize", dismiss, passive);
    window.addEventListener("blur", dismiss, passive);

    onCleanup(() => {
      listeners.abort();
      clearDeferred();
      clearScrollCooldown();
      intent.dismiss();
      stopTracking();
      startTracking = () => {};
    });
  });

  return (
    <Portal>
      <div
        ref={(node) => {
          el = node;
        }}
        class={styles.preview}
        data-state={state()}
        data-kind={text()?.kind}
        data-instant={instant() ? "" : undefined}
        aria-hidden="true"
      >
        <span class={styles.glass} aria-hidden="true" />
        <Switch fallback={<ExternalLink size={11} strokeWidth={2} class={styles.icon} />}>
          <Match when={text()?.kind === "thread"}>
            <Show when={text()?.glyph}>
              {(glyph) => (
                <StateGlyph kind={glyph().kind} model={glyph().model} harness={glyph().harness} />
              )}
            </Show>
          </Match>
          <Match when={text()?.kind === "file"}>
            <FileIcon size={11} strokeWidth={2} class={styles.icon} />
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
      </div>
    </Portal>
  );
}

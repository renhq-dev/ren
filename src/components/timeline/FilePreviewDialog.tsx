import { createEffect, createMemo, createSignal, lazy, on, onCleanup, Show } from "solid-js";
import CodeXml from "lucide-solid/icons/code-xml";
import FileText from "lucide-solid/icons/file-text";
import {
  defaultFilePreviewMode,
  fileReadHostId,
  previewCacheKey,
  previewHostAttr,
  toLocalFileRef,
  type FilePreviewMode,
  type FilePreviewTarget,
} from "../../lib/media/filePreview";
import type { LightboxGallery } from "../../lib/media/lightboxGallery";
import { createPreviewNavigation, type PreviewNavigation } from "../../lib/media/previewNavigation";
import { preloadSoon } from "../../lib/idle";
import { fileBaseName, formatLineRange, isMacDesktop } from "../../lib/links";
import { scheduleAnimationFrame } from "../../lib/platform/clock";
import { haptic } from "../../lib/platform/platform";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { Button } from "../ui/Button";
import { bindTrailSlide } from "../ui/DialogTrail";
import { CopyPathButton, FileActionsMenu } from "../ui/FileActions";
import { LazyBoundary } from "../ui/LazyBoundary";
import { ReadingDialog, ReadingError, ReadingHeader } from "../ui/ReadingDialog";
import { Tabs, type TabItem } from "../ui/Tabs";
import styles from "./FilePreviewDialog.module.css";
import type { DirectoryListing } from "./FilePreviewView";

const PREVIEW_MODE_TABS: readonly TabItem<FilePreviewMode>[] = [
  { id: "preview", label: "Preview" },
  { id: "source", label: "Source" },
];

const FilePreviewView = lazy(() => import("./FilePreviewView"));

interface FilePreviewDialogProps {
  target: FilePreviewTarget | null;
  isMobile: boolean;
  byKeyboard?: boolean;
  readFile: RenDaemonClient["readFile"] | null;
  listDirectory: RenDaemonClient["listDirectory"] | null;
  connected: boolean;
  getReturnFocusEl?: () => HTMLElement | null;
  onOpenLightbox: (gallery: LightboxGallery) => void;
  onClose: () => void;
}

interface FilePreviewHeaderProps {
  navigation: PreviewNavigation;
  listing: DirectoryListing | null;
  isMobile: boolean;
  showModeToggle: boolean;
  mode: FilePreviewMode;
  onModeChange: (mode: FilePreviewMode) => void;
  onClose: () => void;
}

function FilePreviewHeader(props: FilePreviewHeaderProps) {
  const target = createMemo(() => props.navigation.current());
  const path = createMemo(() => target().path);
  const depth = createMemo(() => props.navigation.depth());
  const localFile = createMemo(() => (isMacDesktop() ? toLocalFileRef(target()) : null));
  const isDirectory = createMemo(() => target().kind === "directory");
  const isPreview = createMemo(() => props.mode === "preview");
  const toggleLabel = createMemo(() => (isPreview() ? "Show source" : "Show preview"));
  const toggleTooltip = createMemo(() => (isPreview() ? "Source" : "Preview"));
  const [error, setError] = createSignal<string | null>(null);
  const detail = () => {
    const range = formatLineRange(target());
    if (range) return `${target().endLine ? "Lines" : "Line"} ${range}`;
    const count = props.listing?.path === path() ? props.listing.count : 0;
    return count > 0 && `${count} ${count === 1 ? "item" : "items"}`;
  };
  const trail = createMemo(() =>
    props.navigation
      .stack()
      .slice(0, -1)
      .map((ancestor, level) => ({
        label: fileBaseName(ancestor.path),
        onSelect: () => props.navigation.backTo(level),
      })),
  );
  let headerEl: HTMLDivElement | undefined;

  createEffect(on(path, () => setError(null), { defer: true }));
  createEffect(
    on(
      depth,
      (next, prev) => {
        if (next <= (prev ?? 0)) return;
        scheduleAnimationFrame(() =>
          headerEl?.querySelector<HTMLElement>("[data-crumb-back]")?.focus({ preventScroll: true }),
        );
      },
      { defer: true },
    ),
  );

  return (
    <>
      <ReadingHeader
        ref={(el) => {
          headerEl = el;
        }}
        title={fileBaseName(path())}
        trail={trail()}
        subtitle={
          <div class={styles.path}>
            <Show when={path()} keyed>
              {(shown) => <CopyPathButton path={shown} />}
            </Show>
            <Show when={detail()}>{(text) => <span class={styles.range}>{text()}</span>}</Show>
          </div>
        }
        action={
          <>
            <Show when={props.showModeToggle}>
              <Show
                when={props.isMobile}
                fallback={
                  <Tabs
                    variant="rail"
                    items={PREVIEW_MODE_TABS}
                    value={props.mode}
                    aria-label="Document view"
                    onChange={(next) => props.onModeChange(next)}
                  />
                }
              >
                <Button
                  icon
                  size="xs"
                  variant="secondary"
                  aria-label={toggleLabel()}
                  data-tooltip={toggleTooltip()}
                  onClick={() => {
                    haptic("select");
                    props.onModeChange(isPreview() ? "source" : "preview");
                  }}
                >
                  <Show
                    when={isPreview()}
                    fallback={<FileText size={14} strokeWidth={1.85} aria-hidden="true" />}
                  >
                    <CodeXml size={14} strokeWidth={1.85} aria-hidden="true" />
                  </Show>
                </Button>
              </Show>
            </Show>
            <Show when={localFile()}>
              {(file) => (
                <FileActionsMenu
                  file={file()}
                  directory={isDirectory()}
                  size="xs"
                  variant="ghost"
                  onError={setError}
                />
              )}
            </Show>
          </>
        }
        closeLabel="Close preview"
        onClose={() => props.onClose()}
      />
      <ReadingError message={error()} onDismiss={() => setError(null)} />
    </>
  );
}

interface ReturnOrigin {
  path: string;
  index: number;
}

function tryFocus(el: HTMLElement | null | undefined, preventScroll = true): boolean {
  if (!el || !el.isConnected || el.matches(":disabled") || el.closest("[inert]")) return false;
  el.focus({ preventScroll });
  return document.activeElement === el;
}

export function FilePreviewDialog(props: FilePreviewDialogProps) {
  preloadSoon(() => FilePreviewView.preload());
  const navigation = createMemo<PreviewNavigation | null>(
    (current) => (props.target ? createPreviewNavigation(props.target) : current),
    null,
  );
  const [listing, setListing] = createSignal<DirectoryListing | null>(null);
  const [markdownAvailable, setMarkdownAvailable] = createSignal(false);
  const [modeOverride, setModeOverride] = createSignal<FilePreviewMode | null>(null);
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  const activeTarget = createMemo(() => (props.target ? (navigation()?.current() ?? null) : null));
  const activeMode = createMemo<FilePreviewMode>(() => {
    const target = activeTarget();
    if (!target || !markdownAvailable()) return "source";
    return modeOverride() ?? defaultFilePreviewMode(target);
  });
  createEffect(on(activeTarget, () => setModeOverride(null)));
  const returnOrigins = new Map<number, ReturnOrigin>();
  createEffect(on(navigation, () => returnOrigins.clear()));
  let bodyEl: HTMLDivElement | undefined;

  const openNested = (nav: PreviewNavigation, target: FilePreviewTarget) => {
    const level = nav.depth();
    const selector = `[data-file-path="${CSS.escape(target.path)}"]`;
    const links = bodyEl ? [...bodyEl.querySelectorAll<HTMLElement>(selector)] : [];
    const active = document.activeElement;
    const matchedIndex =
      active instanceof HTMLElement
        ? links.findIndex((el) => el === active || el.contains(active))
        : -1;
    if (links.length > 0) {
      returnOrigins.set(level, { path: target.path, index: matchedIndex >= 0 ? matchedIndex : 0 });
    } else {
      returnOrigins.delete(level);
    }
    nav.open(target);
  };

  createEffect(
    on(
      () => navigation()?.depth() ?? 0,
      (next, prev) => {
        if (prev === undefined || next >= prev || !props.target) return;
        for (const key of returnOrigins.keys()) {
          if (key > next) returnOrigins.delete(key);
        }
        const origin = returnOrigins.get(next);
        returnOrigins.delete(next);
        let cancelled = false;
        onCleanup(() => {
          cancelled = true;
        });
        queueMicrotask(() => {
          if (cancelled) return;
          const panelEl = panel();
          if (!panelEl?.isConnected) return;
          const active = document.activeElement;
          if (
            active instanceof HTMLElement &&
            bodyEl?.contains(active) &&
            active.hasAttribute("data-entry")
          )
            return;
          if (origin && bodyEl) {
            const links = [
              ...bodyEl.querySelectorAll<HTMLElement>(
                `[data-file-path="${CSS.escape(origin.path)}"]`,
              ),
            ];
            if (tryFocus(links[origin.index] ?? links[0], false)) return;
          }
          if (active instanceof HTMLElement && active !== panelEl && panelEl.contains(active)) {
            return;
          }
          if (tryFocus(bodyEl?.querySelector<HTMLElement>('[role="region"][tabindex="0"]'))) return;
          if (next > 0 && tryFocus(panelEl.querySelector<HTMLElement>("[data-crumb-back]"))) return;
          tryFocus(
            panelEl.querySelector<HTMLElement>(
              'button:not(:disabled):not([aria-disabled="true"]), [tabindex="0"]',
            ),
          );
        });
      },
      { defer: true },
    ),
  );
  bindTrailSlide({
    host: panel,
    content: () => bodyEl,
    place: () => {
      const nav = navigation();
      return {
        tab: nav ? previewCacheKey(nav.root.path, fileReadHostId(nav.root.origin)) : "",
        depth: nav?.depth() ?? 0,
      };
    },
    open: () => props.target !== null,
  });

  return (
    <ReadingDialog
      kind="file"
      when={props.target && navigation()}
      sheet={props.isMobile}
      byKeyboard={props.byKeyboard}
      ref={(el) => {
        setPanel(el);
        onCleanup(() => setPanel(undefined));
      }}
      aria-label="File preview"
      data-host-id={previewHostAttr(navigation()?.root)}
      returnFocus={props.getReturnFocusEl}
      onClose={(reason) => {
        const nav = navigation();
        if (reason === "escape" && nav && nav.depth() > 0) {
          nav.backTo(nav.depth() - 1);
          return;
        }
        props.onClose();
      }}
    >
      {(nav) => (
        <>
          <FilePreviewHeader
            navigation={nav()}
            listing={listing()}
            isMobile={props.isMobile}
            showModeToggle={markdownAvailable()}
            mode={activeMode()}
            onModeChange={setModeOverride}
            onClose={() => props.onClose()}
          />
          <div
            ref={(el) => {
              bodyEl = el;
              onCleanup(() => {
                bodyEl = undefined;
              });
            }}
            class={styles.body}
          >
            <LazyBoundary title="Couldn't load the preview" label="Loading file">
              <FilePreviewView
                target={nav().current()}
                mode={activeMode()}
                readFile={props.readFile}
                listDirectory={props.listDirectory}
                connected={props.connected}
                onOpen={(target) => openNested(nav(), target)}
                onOpenLightbox={props.onOpenLightbox}
                onListing={(next) => {
                  setListing(next);
                  if (next) nav().markDirectory(next.path);
                }}
                onMarkdownAvailable={setMarkdownAvailable}
              />
            </LazyBoundary>
          </div>
        </>
      )}
    </ReadingDialog>
  );
}

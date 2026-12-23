import { createEffect, createMemo, createSignal, lazy, on, onCleanup, Show } from "solid-js";
import {
  previewCacheKey,
  previewHostAttr,
  type FilePreviewTarget,
} from "../../lib/media/filePreview";
import type { LightboxGallery } from "../../lib/media/lightboxGallery";
import { createPreviewNavigation, type PreviewNavigation } from "../../lib/media/previewNavigation";
import { preloadSoon } from "../../lib/idle";
import { fileBaseName, formatLineRange, isMacDesktop } from "../../lib/links";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { bindTrailSlide } from "../ui/DialogTrail";
import { CopyPathButton, FileActionsMenu } from "../ui/FileActions";
import { LazyBoundary } from "../ui/LazyBoundary";
import { ReadingDialog, ReadingError, ReadingHeader } from "../ui/ReadingDialog";
import styles from "./FilePreviewDialog.module.css";
import type { DirectoryListing } from "./FilePreviewView";

const FilePreviewView = lazy(() => import("./FilePreviewView"));

interface FilePreviewDialogProps {
  target: FilePreviewTarget | null;
  isMobile: boolean;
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
  onClose: () => void;
}

function FilePreviewHeader(props: FilePreviewHeaderProps) {
  const target = createMemo(() => props.navigation.current());
  const path = createMemo(() => target().path);
  const depth = createMemo(() => props.navigation.depth());
  const canOpenLocal = () => isMacDesktop() && target().local;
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
        requestAnimationFrame(() =>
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
          <Show when={canOpenLocal()}>
            <FileActionsMenu
              path={path()}
              directory={target().kind === "directory"}
              size="xs"
              variant="ghost"
              onError={setError}
            />
          </Show>
        }
        closeLabel="Close preview"
        onClose={() => props.onClose()}
      />
      <ReadingError message={error()} onDismiss={() => setError(null)} />
    </>
  );
}

export function FilePreviewDialog(props: FilePreviewDialogProps) {
  preloadSoon(() => FilePreviewView.preload());
  const navigation = createMemo<PreviewNavigation | null>(
    (current) => (props.target ? createPreviewNavigation(props.target) : current),
    null,
  );
  const [listing, setListing] = createSignal<DirectoryListing | null>(null);
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  let bodyEl: HTMLDivElement | undefined;
  bindTrailSlide({
    host: panel,
    content: () => bodyEl,
    place: () => {
      const nav = navigation();
      return {
        tab: nav ? previewCacheKey(nav.root.path, nav.root.hostId) : "",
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
                readFile={props.readFile}
                listDirectory={props.listDirectory}
                connected={props.connected}
                onOpen={(target) => nav().open(target)}
                onOpenLightbox={props.onOpenLightbox}
                onListing={(next) => {
                  setListing(next);
                  if (next) nav().markDirectory(next.path);
                }}
              />
            </LazyBoundary>
          </div>
        </>
      )}
    </ReadingDialog>
  );
}

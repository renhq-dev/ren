import { HostRuntimeContext } from "../../lib/hostRuntime";
import { ownedRef } from "../../lib/ownedRef";
import { createMemo, createSignal, lazy, Show, untrack, useContext } from "solid-js";
import CodeXml from "@lucide/solid/icons/code-xml";
import FileText from "@lucide/solid/icons/file-text";
import {
  defaultFilePreviewMode,
  fileReadHostId,
  previewCacheKey,
  previewHostAttr,
  toLocalFileRef,
  type FilePreviewMode,
  type FilePreviewTarget,
} from "../../lib/media/filePreview";
import {
  createPreviewFocusReturn,
  createPreviewNavigation,
  type PreviewNavigation,
} from "../../lib/media/previewNavigation";
import { bindDeferredFocus, createKeyedSignal } from "../../lib/interaction/reactive";
import { fileBaseName, formatLineRange, isMacDesktop } from "../../lib/links";
import { ensureI18nNamespaces, t } from "../../lib/i18n/runtime";
import { haptic } from "../../lib/platform/platform";
import { HostTag } from "../shared/EntityTags";
import { Button } from "../ui/Button";
import { bindTrailSlide } from "../ui/DialogTrail";
import { CopyPathButton, FileActionsMenu } from "./FileActions";
import { LazyBoundary } from "../shared/LazyBoundary";
import { ReadingDialog, ReadingError, ReadingHeader } from "../ui/ReadingDialog";
import { Tabs, type TabItem } from "../ui/Tabs";
import styles from "./FilePreviewDialog.module.css";
import type { DirectoryListing, FilePreviewViewProps } from "./FilePreviewView";

const FilePreviewView = lazy(async () => {
  const [mod] = await Promise.all([import("./FilePreviewView"), ensureI18nNamespaces(["git"])]);
  return mod;
});

interface FilePreviewDialogProps extends Pick<
  FilePreviewViewProps,
  "readFile" | "listDirectory" | "connected" | "onOpenMediaViewer"
> {
  target: FilePreviewTarget | null;
  isMobile: boolean;
  byKeyboard?: boolean;
  getReturnFocusEl?: () => HTMLElement | null;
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
  const hostLabelFor = useContext(HostRuntimeContext).hostLabel;
  const target = createMemo(() => props.navigation.current());
  const hostId = createMemo(() => fileReadHostId(target().origin));
  const path = createMemo(() => target().path);
  const depth = createMemo(() => props.navigation.depth());
  const localFile = createMemo(() => (isMacDesktop() ? toLocalFileRef(target()) : null));
  const isDirectory = createMemo(() => target().kind === "directory");
  const previewModeTabs = createMemo<readonly TabItem<FilePreviewMode>[]>(() => [
    { id: "preview", label: t("timeline.preview.mode.preview") },
    { id: "source", label: t("timeline.preview.mode.source") },
  ]);
  const isPreview = createMemo(() => props.mode === "preview");
  const toggleLabel = createMemo(() =>
    isPreview() ? t("timeline.preview.showSource") : t("timeline.preview.showPreview"),
  );
  const toggleTooltip = createMemo(() =>
    isPreview() ? t("timeline.preview.mode.source") : t("timeline.preview.mode.preview"),
  );
  const [error, setError] = createKeyedSignal<string | null, string>(path, () => null);
  const detail = () => {
    const range = formatLineRange(target());
    if (range) {
      return target().endLine
        ? t("timeline.preview.lineRangeMultiple", { range })
        : t("timeline.preview.lineRangeSingle", { range });
    }
    const count = props.listing?.path === path() ? props.listing.count : 0;
    return count > 0 && t("common.items.count", { count });
  };
  const trail = createMemo(() =>
    props.navigation
      .stack()
      .slice(0, -1)
      .map((ancestor, level) => ({
        label: fileBaseName(ancestor.path),
        noTranslate: true,
        onSelect: () => props.navigation.backTo(level),
      })),
  );
  let headerEl: HTMLDivElement | undefined;

  bindDeferredFocus(depth, (next, prev) =>
    next > (prev ?? 0) ? headerEl?.querySelector<HTMLElement>("[data-crumb-back]") : null,
  );

  return (
    <>
      <ReadingHeader
        ref={(el) => {
          headerEl = el;
        }}
        title={fileBaseName(path())}
        trail={trail()}
        meta={
          <Show when={hostId()}>
            {(id) => (
              <HostTag
                size={props.isMobile ? "compact" : "default"}
                hostId={id()}
                label={hostLabelFor(id())}
              />
            )}
          </Show>
        }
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
                    items={previewModeTabs()}
                    value={props.mode}
                    aria-label={t("timeline.preview.documentView")}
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
        closeLabel={t("timeline.preview.close")}
        onClose={() => props.onClose()}
      />
      <ReadingError message={error()} onDismiss={() => setError(null)} />
    </>
  );
}

export function FilePreviewDialog(props: FilePreviewDialogProps) {
  const navigation = createMemo<PreviewNavigation | null>((current = null) =>
    props.target ? createPreviewNavigation(props.target) : current,
  );
  const [listing, setListing] = createSignal<DirectoryListing | null>(null);
  const [markdownAvailable, setMarkdownAvailable] = createSignal(false);
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  const activeTarget = createMemo(() => (props.target ? (navigation()?.current() ?? null) : null));
  const [modeOverride, setModeOverride] = createKeyedSignal<
    FilePreviewMode | null,
    FilePreviewTarget | null
  >(activeTarget, () => null);
  const activeMode = createMemo<FilePreviewMode>(() => {
    const target = activeTarget();
    if (!target || !markdownAvailable()) return "source";
    return modeOverride() ?? defaultFilePreviewMode(target);
  });
  let bodyEl: HTMLDivElement | undefined;
  const { openNested } = createPreviewFocusReturn({
    navigation,
    isOpen: () => props.target !== null,
    panel,
    body: () => bodyEl,
  });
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
      ref={ownedRef((el) => {
        setPanel(el);
        return () => setPanel(undefined);
      })}
      aria-label={t("timeline.preview.dialogLabel")}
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
            ref={ownedRef((el) => {
              bodyEl = el;
              return () => {
                bodyEl = undefined;
              };
            })}
            class={styles.body}
          >
            <LazyBoundary
              title={t("timeline.preview.loadError")}
              label={t("timeline.preview.loadingFile")}
            >
              <FilePreviewView
                target={nav().current()}
                mode={activeMode()}
                readFile={props.readFile}
                listDirectory={props.listDirectory}
                connected={props.connected}
                onOpen={(target) => openNested(nav(), target)}
                onOpenMediaViewer={props.onOpenMediaViewer}
                onListing={(next) => {
                  setListing(next);
                  if (next) untrack(nav).markDirectory(next.path);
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

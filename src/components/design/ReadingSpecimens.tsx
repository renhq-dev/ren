import type { JSX } from "@solidjs/web";
import { For } from "solid-js";
import LayoutPanelTop from "@lucide/solid/icons/layout-panel-top";
import { asHostId } from "../../lib/daemon/hostRef";
import { previewHostAttr, type FilePreviewTarget } from "../../lib/media/filePreview";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { sanitizeVisual } from "../../lib/visuals/visualShadow";
import { SubagentStatusIcon } from "../shared/EntityTags";
import fileDialog from "../timeline/FilePreviewDialog.module.css";
import FilePreviewView from "../timeline/FilePreviewView";
import { TimelineRow } from "../timeline/TimelineRow";
import visualDialog from "../timeline/VisualDialog.module.css";
import { VisualShadow } from "../timeline/VisualShadow";
import { CopyPathButton } from "../timeline/FileActions";
import overlay from "../ui/Overlay.module.css";
import { ReadingHeader } from "../ui/ReadingDialog";
import { StateGlyph } from "../shared/StateGlyph";
import { useCopy, WidthFrame } from "./Specimen";
import styles from "./ReadingSpecimens.module.css";

const FILE_TARGET: FilePreviewTarget = {
  path: "/Users/h/dev/ren/src/lib/motion/scrollAnchor.ts",
  line: 3,
  endLine: 4,
  origin: { kind: "remote", hostId: asHostId("design") },
};

const FILE_BYTES = new TextEncoder().encode(
  [
    "export function restoreAnchor(view: HTMLElement) {",
    "  const anchor = findAnchor(view);",
    "  if (!anchor) return;",
    "  view.scrollTop += anchor.offset;",
    "}",
    "",
  ].join("\n"),
);

const readFile = async () => ({
  kind: "text" as const,
  path: FILE_TARGET.path,
  modifiedAt: "2026-12-18T10:00:00.000Z",
  bytes: FILE_BYTES,
  mime: "text/plain",
  size: FILE_BYTES.length,
});

const VISUAL_HTML = `<div style="padding:16px;font:13px system-ui;color:#c9d1dc">
  <p style="margin:0 0 12px">Frame commit, p99</p>
  <div style="height:10px;width:82%;border-radius:5px;background:#5b6675"></div>
  <p style="margin:6px 0 12px">Before, 11.4 ms</p>
  <div style="height:10px;width:46%;border-radius:5px;background:#6ea8fe"></div>
  <p style="margin:6px 0 0">After, 6.4 ms</p>
</div>`;

const ROWS: readonly TimelineItem[] = [
  {
    key: "reading-ask",
    type: "user_message",
    text: "Audit scroll anchoring",
    messageId: "reading-ask",
  },
  {
    key: "reading-reply",
    type: "assistant_message",
    text: "Checked `restoreAnchor()` in [scrollAnchor.ts](file:///Users/h/dev/ren/src/lib/motion/scrollAnchor.ts#L3-L4) under [src/lib/motion/](file:///Users/h/dev/ren/src/lib/motion/). The first row stays put.",
    messageId: "reading-reply",
  },
];

function Frame(props: { hostId?: string | undefined; children: JSX.Element }) {
  return (
    <div
      class={`${overlay.panel} ${overlay.toneCanvas} ${overlay.modal} ${styles.frame}`}
      data-state="open"
      data-host-id={props.hostId ?? ""}
    >
      <div class={overlay.panelBody}>{props.children}</div>
    </div>
  );
}

function Transcript() {
  return (
    <div class={styles.rows}>
      <For each={ROWS}>{(item) => <TimelineRow item={item} />}</For>
    </div>
  );
}

export function ReadingSpecimens() {
  const copy = useCopy();
  const visual = sanitizeVisual(
    new DOMParser().parseFromString(VISUAL_HTML, "text/html"),
    document,
  );
  return (
    <WidthFrame>
      <div class={styles.host}>
        <div class={styles.grid}>
          <Frame>
            <ReadingHeader
              title={copy(
                "Audit scroll anchoring",
                "Audit scroll anchoring edge cases across every timeline surface",
              )}
              leading={<SubagentStatusIcon status="completed" />}
              subtitle="Finished"
              closeLabel="Close subagent"
              onClose={() => {}}
            />
            <Transcript />
          </Frame>
          <Frame>
            <ReadingHeader
              title={copy(
                "Cache review",
                "Cache review for the whole stream coalescer and its eviction policy",
              )}
              leading={
                <StateGlyph kind="idle" model="claude-opus-5-5" harness="claude" catalog={[]} />
              }
              subtitle={copy("ren / main", "ren / dev/feat-1234-rebuild-the-entire-specimen-page")}
              closeLabel="Close peek"
              onClose={() => {}}
            />
            <Transcript />
          </Frame>
          <Frame>
            <ReadingHeader
              title={copy(
                "Frame commit latency",
                "Frame commit latency before and after the per-message chunk buckets",
              )}
              leading={
                <LayoutPanelTop
                  size={14}
                  strokeWidth={1.85}
                  class={visualDialog.headerIcon ?? ""}
                  aria-hidden="true"
                />
              }
              closeLabel="Close visual"
              onClose={() => {}}
            />
            <div class={visualDialog.body}>
              <VisualShadow class={visualDialog.shadowHost} visual={visual} />
            </div>
          </Frame>
          <Frame hostId={previewHostAttr(FILE_TARGET)}>
            <ReadingHeader
              title="scrollAnchor.ts"
              subtitle={
                <div class={fileDialog.path}>
                  <CopyPathButton path={FILE_TARGET.path} />
                </div>
              }
              closeLabel="Close preview"
              onClose={() => {}}
            />
            <FilePreviewView
              target={FILE_TARGET}
              readFile={readFile}
              listDirectory={null}
              connected
              onOpen={() => {}}
              onOpenMediaViewer={() => {}}
              onListing={() => {}}
            />
          </Frame>
        </div>
      </div>
    </WidthFrame>
  );
}

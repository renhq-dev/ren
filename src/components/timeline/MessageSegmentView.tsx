import { createMemo, lazy, Match, Show, Switch, untrack } from "solid-js";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { t } from "../../lib/i18n/runtime";
import { isLocalVideoUrl } from "../../lib/platform/edgeContract";
import { renderVideoFileBlock } from "../../lib/timeline/markdown";
import type { MessageSegment } from "../../lib/timeline/segments";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { preloadVisuals } from "../../lib/visuals/visualPreload";
import { LazyBoundary } from "../ui/LazyBoundary";
import { Markdown } from "../ui/Markdown";
import { CodeBlock } from "./CodeBlock";
import { StandaloneImage, StandaloneVideo } from "./TimelineMedia";

const VisualFrame = lazy(() =>
  import("./VisualFrame").then(({ VisualFrame }) => ({ default: VisualFrame })),
);

export function preloadTimelineVisuals(items: readonly TimelineItem[], threadKey: string | null) {
  return preloadVisuals(items, threadKey, { preloadFrame: VisualFrame.preload });
}

interface MessageSegmentViewProps {
  segment: MessageSegment;
  hostId: string | null | undefined;
  draftThreadId: string | null | undefined;
  readFile: RenDaemonClient["readFile"] | null;
  connected: boolean | undefined;
  cwd?: string | null | undefined;
  compact?: boolean;
  live?: boolean;
  streaming?: boolean;
  hydrating?: boolean | undefined;
}

export function MessageSegmentView(props: MessageSegmentViewProps) {
  const visual = () => props.segment.kind === "visual" && props.segment;
  const code = () => props.segment.kind === "code" && props.segment;
  const image = () => props.segment.kind === "image" && props.segment;
  const video = () => props.segment.kind === "video" && props.segment;
  const peerVideo = createMemo(() => {
    const segment = video();
    return segment && props.hostId && isLocalVideoUrl(segment.src) ? segment : null;
  });
  const videoLink = createMemo(() => {
    const segment = peerVideo();
    return segment && renderVideoFileBlock(segment);
  });
  const markdown = () => props.segment.kind === "markdown" && props.segment;
  return (
    <Switch>
      <Match when={visual()}>
        {(seg) => (
          <LazyBoundary
            title={t("timeline.visual.loadErrorTitle")}
            label={t("timeline.visual.loading")}
          >
            <VisualFrame
              title={seg().title}
              path={seg().path}
              hostId={props.hostId}
              draftThreadId={props.draftThreadId}
              readFile={props.readFile}
              connected={props.connected}
              arrive={Boolean(props.live)}
            />
          </LazyBoundary>
        )}
      </Match>
      <Match when={code()}>
        {(seg) => (
          <CodeBlock
            lang={seg().lang}
            code={seg().code}
            arrive={Boolean(props.live)}
            streaming={Boolean(props.streaming)}
            hydrating={props.hydrating}
          />
        )}
      </Match>
      <Match when={image()}>
        {(seg) => (
          <StandaloneImage
            src={seg().src}
            alt={seg().alt}
            hostId={props.hostId}
            readFile={props.readFile}
            connected={props.connected}
          />
        )}
      </Match>
      <Match when={video()}>
        {(seg) => (
          <Show
            when={!peerVideo()}
            fallback={
              <Show when={videoLink()}>
                {(block) => <Markdown segment compact blocks={[block()]} />}
              </Show>
            }
          >
            <StandaloneVideo src={seg().src} caption={seg().caption} arrive={Boolean(props.live)} />
          </Show>
        )}
      </Match>
      <Match when={markdown()}>
        {(seg) => (
          <Markdown
            segment
            compact={Boolean(props.compact)}
            listCode={(block) => (
              <CodeBlock
                lang={block.lang}
                code={block.code}
                arrive={untrack(() => Boolean(props.streaming) && !props.hydrating)}
                streaming={Boolean(props.streaming)}
                hydrating={props.hydrating}
              />
            )}
            text={seg().text}
            cwd={props.cwd}
            streaming={Boolean(props.streaming)}
            liveArrival={Boolean(props.live)}
            hydrating={props.hydrating}
            hostId={props.hostId}
            readFile={props.readFile}
            connected={props.connected}
          />
        )}
      </Match>
    </Switch>
  );
}

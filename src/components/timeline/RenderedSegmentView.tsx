import { Match, Switch } from "solid-js";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import type { RenderedSegment } from "../../lib/timeline/segments";
import { Markdown } from "../shared/Markdown";
import { CodeBlock } from "./CodeBlock";

export function RenderedSegmentView(props: {
  segment: RenderedSegment;
  compact?: boolean;
  hostId: string | null | undefined;
  readFile: RenDaemonClient["readFile"] | null;
}) {
  const code = () => props.segment.kind === "code" && props.segment;
  const blocks = () => props.segment.kind === "markdown" && props.segment.blocks;
  return (
    <Switch>
      <Match when={code()}>{(seg) => <CodeBlock lang={seg().lang} code={seg().code} />}</Match>
      <Match when={blocks()}>
        {(content) => (
          <Markdown
            segment
            compact={Boolean(props.compact)}
            blocks={content()}
            listCode={CodeBlock}
            hostId={props.hostId}
            readFile={props.readFile}
          />
        )}
      </Match>
    </Switch>
  );
}

import { Match, Switch } from "solid-js";
import FileText from "@lucide/solid/icons/file-text";
import Film from "@lucide/solid/icons/film";
import ImageIcon from "@lucide/solid/icons/image";
import Paperclip from "@lucide/solid/icons/paperclip";
import type { QueueAttachmentKind } from "../../lib/composer/queue";

interface AttachmentKindIconProps {
  kind: QueueAttachmentKind;
  size: number;
  class?: string;
}

export function AttachmentKindIcon(props: AttachmentKindIconProps) {
  const stroke = () => (props.size <= 12 || props.size >= 17 ? 2 : 1.85);
  return (
    <Switch>
      <Match when={props.kind === "image"}>
        <ImageIcon size={props.size} strokeWidth={stroke()} class={props.class ?? ""} />
      </Match>
      <Match when={props.kind === "video"}>
        <Film size={props.size} strokeWidth={stroke()} class={props.class ?? ""} />
      </Match>
      <Match when={props.kind === "file"}>
        <Paperclip size={props.size} strokeWidth={stroke()} class={props.class ?? ""} />
      </Match>
      <Match when={props.kind === "text"}>
        <FileText size={props.size} strokeWidth={stroke()} class={props.class ?? ""} />
      </Match>
    </Switch>
  );
}

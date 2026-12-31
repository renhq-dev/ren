import type { JSX } from "@solidjs/web";
import { omit } from "solid-js";
import { optionalContentHostAttr } from "../../lib/daemon/hostRef";
import { formatThreadLinkLabel } from "../../lib/daemon/threadLinks";
import { THREAD_LINK_CLASS } from "../../lib/links";
import link from "./InlineLink.module.css";
import styles from "./ThreadLink.module.css";

interface ThreadLinkProps extends Omit<
  JSX.ButtonHTMLAttributes<HTMLButtonElement>,
  "type" | "children"
> {
  threadId: string;
  hostId?: string | null | undefined;
  label: string;
  truncate?: boolean;
}

export function ThreadLink(props: ThreadLinkProps) {
  const rest = omit(props, "threadId", "hostId", "label", "truncate", "class");
  return (
    <button
      {...rest}
      type="button"
      class={[THREAD_LINK_CLASS, link.link, props.truncate && styles.truncate, props.class]}
      data-host-id={optionalContentHostAttr(props.hostId)}
      data-thread-key=""
      data-thread-id={props.threadId}
    >
      <span class={styles.label}>{formatThreadLinkLabel(props.label)}</span>
    </button>
  );
}

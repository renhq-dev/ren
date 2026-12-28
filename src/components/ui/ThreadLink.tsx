import { splitProps, type JSX } from "solid-js";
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
  const [local, rest] = splitProps(props, ["threadId", "hostId", "label", "truncate", "class"]);
  return (
    <button
      {...rest}
      type="button"
      class={`${THREAD_LINK_CLASS} ${link.link} ${local.truncate ? styles.truncate : ""} ${local.class ?? ""}`}
      data-host-id={optionalContentHostAttr(local.hostId)}
      data-thread-key=""
      data-thread-id={local.threadId}
    >
      <span class={styles.label}>{formatThreadLinkLabel(local.label)}</span>
    </button>
  );
}

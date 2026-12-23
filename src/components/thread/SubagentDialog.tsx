import { lazy, Show } from "solid-js";
import type { RenAgent } from "@ren/client";
import { harnessSubagentStatusSentence } from "../../lib/threads/activeWork";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { preloadSoon } from "../../lib/idle";
import type { HarnessSubagentInfo, RenDaemonClient } from "../../lib/daemon/daemon";
import type {
  HarnessSubagentStore,
  HarnessSubagentSubscription,
} from "../../lib/threads/harnessSubagents";
import { LazyBoundary } from "../ui/LazyBoundary";
import { ReadingDialog, ReadingHeader } from "../ui/ReadingDialog";
import { SubagentStatusIcon } from "../ui/SubagentStatusIcon";
import styles from "./SubagentDialog.module.css";

const loadPanel = () => import("./SubagentView");
const SubagentView = lazy(loadPanel);

export interface SubagentDialogProps {
  client: RenDaemonClient | null;
  subscription: HarnessSubagentSubscription;
  parentThreadId: string;
  subagent: HarnessSubagentInfo | null;
  cwd: string | null;
  threads: readonly RenAgent[];
  isMobile: boolean;
  getReturnFocusEl: () => HTMLElement | null;
  restoreFocus?: boolean;
  onTimeline: HarnessSubagentStore["onTimeline"];
  onRecover: () => void;
  onClick: (e: MouseEvent) => void;
  onClose: () => void;
}

export function SubagentDialog(props: SubagentDialogProps) {
  preloadSoon(loadPanel);

  return (
    <ReadingDialog
      kind="transcript"
      when={props.subagent}
      sheet={props.isMobile}
      data-host-id={hostIdFromKey(props.parentThreadId) ?? ""}
      aria-label={props.subagent ? `Subagent: ${props.subagent.title}` : "Subagent"}
      returnFocus={props.getReturnFocusEl}
      restoreFocus={props.restoreFocus}
      onClick={(e) => props.onClick(e)}
      onClose={() => props.onClose()}
    >
      {(subagent) => (
        <>
          <ReadingHeader
            title={subagent().title}
            leading={<SubagentStatusIcon status={subagent().status} />}
            subtitle={
              <div class={styles.meta}>
                <span class={styles.status}>
                  {harnessSubagentStatusSentence(subagent().status)}
                </span>
                <Show when={subagent().subtitle}>
                  {(subtitle) => (
                    <span
                      class={styles.subtitle}
                      data-tooltip={subtitle()}
                      data-tooltip-overflow="true"
                    >
                      {subtitle()}
                    </span>
                  )}
                </Show>
              </div>
            }
            closeLabel="Close subagent"
            onClose={() => props.onClose()}
          />
          <LazyBoundary title="Couldn't load subagent" label="Loading subagent">
            <SubagentView {...props} shown={subagent()} />
          </LazyBoundary>
        </>
      )}
    </ReadingDialog>
  );
}

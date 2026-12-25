import { createMemo, lazy, Show } from "solid-js";
import type { RenAgent } from "@ren/client";
import { harnessSubagentStatusSentence } from "../../lib/threads/activeWork";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { preloadSoon } from "../../lib/idle";
import {
  buildParentHarnessByAccountId,
  type RegisteredAlternateAccount,
} from "../../lib/harnesses/accountRegistry";
import { primaryHarnessCatalog } from "../../lib/harnesses/harnesses";
import { resolveModelBrand, type HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { HarnessSubagentInfo, RenDaemonClient } from "../../lib/daemon/daemon";
import {
  formatHarnessSubagentModelLabel,
  type HarnessSubagentStore,
  type HarnessSubagentSubscription,
} from "../../lib/threads/harnessSubagents";
import { LazyBoundary } from "../ui/LazyBoundary";
import { ModelIcon } from "../ui/ModelIcon";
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
  catalog?: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly RegisteredAlternateAccount[];
  isMobile: boolean;
  byKeyboard?: boolean;
  getReturnFocusEl: () => HTMLElement | null;
  restoreFocus?: boolean;
  onTimeline: HarnessSubagentStore["onTimeline"];
  onRecover: () => void;
  onClick: (e: MouseEvent) => void;
  onClose: () => void;
}

export function SubagentDialog(props: SubagentDialogProps) {
  preloadSoon(loadPanel);
  const parentHarnessByAccountId = createMemo(() =>
    props.alternateAccounts ? buildParentHarnessByAccountId(props.alternateAccounts) : undefined,
  );

  return (
    <ReadingDialog
      kind="transcript"
      when={props.subagent}
      sheet={props.isMobile}
      byKeyboard={props.byKeyboard}
      data-host-id={hostIdFromKey(props.parentThreadId) ?? ""}
      aria-label={props.subagent ? `Subagent: ${props.subagent.title}` : "Subagent"}
      returnFocus={props.getReturnFocusEl}
      restoreFocus={props.restoreFocus}
      onClick={(e) => props.onClick(e)}
      onClose={() => props.onClose()}
    >
      {(subagent) => {
        const modelInfo = createMemo(() => {
          const current = subagent();
          const catalog = props.catalog ?? primaryHarnessCatalog.getCached();
          const parents = parentHarnessByAccountId();
          const label = formatHarnessSubagentModelLabel(current, catalog, parents);
          if (!label) return null;
          return {
            brand: resolveModelBrand(current.model, current.provider, parents),
            label,
          };
        });
        return (
          <>
            <ReadingHeader
              title={subagent().title}
              leading={<SubagentStatusIcon status={subagent().status} />}
              subtitle={
                <div class={styles.meta}>
                  <span class={styles.status}>
                    {harnessSubagentStatusSentence(subagent().status)}
                  </span>
                  <Show when={modelInfo()}>
                    {(model) => (
                      <span class={styles.metaModel}>
                        <ModelIcon
                          brand={model().brand}
                          label={model().label}
                          size={14}
                          class={styles.metaIcon}
                        />
                        <span
                          class={styles.metaModelLabel}
                          data-tooltip={model().label}
                          data-tooltip-overflow="true"
                        >
                          {model().label}
                        </span>
                      </span>
                    )}
                  </Show>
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
        );
      }}
    </ReadingDialog>
  );
}

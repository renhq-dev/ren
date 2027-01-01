import { createMemo, createSignal, untrack, type Accessor } from "solid-js";
import { baseName } from "../git/gitHistory";
import { formatFileCount } from "../git/locationDiff";
import type { ChangesLine } from "../git/locationGitStore";
import type { Translator } from "../i18n/messages.ts";
import { formatAheadBehind, type ThreadLocationInfo } from "../locations/location";
import type { WorktreeSetupState } from "../locations/worktreeSetup";
import { isElementOverflowing } from "../interaction/tooltip";
import { ownedRef } from "../ownedRef";

export function describeRightSidebarChanges(
  line: ChangesLine,
  baseRef: string | null,
  translator: Translator,
) {
  const tooltip = baseRef
    ? translator.t("rightSidebar.git.changesVsBase", { base: baseName(baseRef) })
    : translator.t("rightSidebar.git.changesSinceLastCommit");
  if (line.kind !== "files" && line.kind !== "summary") {
    return { tooltip, counts: null, meta: undefined, detail: undefined };
  }
  const { additions, deletions } = line;
  const counts = additions > 0 || deletions > 0 ? { additions, deletions } : null;
  const text = line.kind === "files" ? formatFileCount(line.files, translator) : line.text;
  const detail =
    line.kind === "summary" && line.secondary
      ? translator.t("rightSidebar.git.changesDetailPair", {
          primary: text,
          secondary: line.secondary,
        })
      : counts
        ? text
        : undefined;
  return { tooltip, counts, meta: additions === 0 && deletions === 0 ? text : undefined, detail };
}

export function describeRightSidebarBranch(
  location: Pick<ThreadLocationInfo, "kind" | "isDirty" | "aheadCount" | "behindCount"> | null,
  baseRef: string | null,
  translator: Translator,
) {
  const count = location?.behindCount ?? 0;
  const ahead = formatAheadBehind({ ahead: location?.aheadCount }, translator) || undefined;
  if (count <= 0) return { ahead, behind: null };
  const tooltip = baseRef
    ? translator.t("rightSidebar.git.behindBase", { count, base: baseName(baseRef) })
    : translator.t("rightSidebar.git.behind", { count });
  const blocked = location?.kind === "main" && !baseRef && location.isDirty === true;
  const detail = blocked ? translator.t("rightSidebar.git.updateBlocked") : undefined;
  const label = detail
    ? translator.t("rightSidebar.git.behindSrWithDetail", { behind: tooltip, detail })
    : translator.t("rightSidebar.git.behindSr", { behind: tooltip });
  return {
    ahead,
    behind: {
      text: formatAheadBehind({ behind: count }, translator),
      tooltip,
      detail,
      label,
      blocked,
    },
  };
}

export function conciseTooltip(text: string | undefined) {
  return text && text.length <= 180 && !/[\r\n]/.test(text) ? text : undefined;
}

export function createRowTooltip(
  siblings: () => (HTMLElement | undefined)[],
  describe: (clipped: boolean) => { text: string | undefined; detail?: string | undefined },
) {
  const [clipped, setClipped] = createSignal(false);
  const content = createMemo(() => describe(clipped()));
  const ref = ownedRef<HTMLElement>((el) => {
    const check = () => {
      const next = siblings().some((node) => node && isElementOverflowing(node));
      const { text, detail } = untrack(() => describe(next));
      if (text) el.dataset.tooltip = text;
      else delete el.dataset.tooltip;
      if (detail) el.dataset.tooltipDetail = detail;
      else delete el.dataset.tooltipDetail;
      setClipped(next);
    };
    el.addEventListener("pointerover", check);
    el.addEventListener("focusin", check);
    return () => {
      el.removeEventListener("pointerover", check);
      el.removeEventListener("focusin", check);
    };
  });
  return { ref, content };
}

type SetupMode = "none" | "row" | "card";

export function createRightSidebarSetupMode(
  state: Accessor<Pick<WorktreeSetupState, "status"> | null>,
  folded: Accessor<boolean>,
  frozen: Accessor<boolean>,
  resetKey: Accessor<string>,
) {
  const display = createMemo<{ key: string | null; mode: SetupMode }>((previous) => {
    const key = frozen() ? resetKey() : null;
    const status = state()?.status;
    const cap = key !== null && previous?.key === key ? previous.mode : "card";
    if (!status || cap === "none") return { key, mode: "none" };
    const expandable = status === "failed" || status === "blocked";
    return { key, mode: expandable && !folded() ? cap : "row" };
  });
  return createMemo(() => display().mode);
}

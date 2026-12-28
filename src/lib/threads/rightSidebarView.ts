import { createMemo, type Accessor } from "solid-js";
import { baseName } from "../git/gitHistory";
import { formatFileCount } from "../git/locationDiff";
import type { ChangesLine } from "../git/locationGitStore";
import type { Translator } from "../i18n/messages.ts";
import { formatAheadBehind, type ThreadLocationInfo } from "../locations/location";
import type { WorktreeSetupState } from "../locations/worktreeSetup";
import { truncateText } from "../timeFormat";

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

export function instructionPreview(text: string | undefined): string | undefined {
  const line = text
    ?.split("\n")
    .find((entry) => entry.trim())
    ?.trim();
  return line ? truncateText(line, 120) : undefined;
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

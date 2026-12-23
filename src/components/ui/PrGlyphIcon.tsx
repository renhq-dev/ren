import { Dynamic } from "solid-js/web";
import GitMerge from "lucide-solid/icons/git-merge";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import GitPullRequestClosed from "lucide-solid/icons/git-pull-request-closed";
import GitPullRequestDraft from "lucide-solid/icons/git-pull-request-draft";
import type { PrGlyph } from "../../lib/prWatch/prWatch";

const ICONS = {
  open: GitPullRequest,
  draft: GitPullRequestDraft,
  merged: GitMerge,
  closed: GitPullRequestClosed,
} satisfies Record<PrGlyph, typeof GitPullRequest>;

export function PrGlyphIcon(props: { glyph: PrGlyph }) {
  return <Dynamic component={ICONS[props.glyph]} size={14} strokeWidth={1.85} aria-hidden="true" />;
}

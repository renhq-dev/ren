import { dynamic } from "@solidjs/web";
import Folder from "@lucide/solid/icons/folder";
import FolderGit2 from "@lucide/solid/icons/folder-git-2";
import FolderTree from "@lucide/solid/icons/folder-tree";
import type { LocationKind } from "../../lib/locations/location";

const LOCATION_KIND_ICONS = {
  worktree: FolderTree,
  main: FolderGit2,
  directory: Folder,
} as const satisfies Record<LocationKind, unknown>;

interface LocationKindIconProps {
  kind: LocationKind;
  size?: number | undefined;
  class?: string | undefined;
}

export function LocationKindIcon(props: LocationKindIconProps) {
  const size = () => props.size ?? 14;
  const Icon = dynamic(() => LOCATION_KIND_ICONS[props.kind]);
  return (
    <Icon
      size={size()}
      strokeWidth={size() <= 12 || size() >= 17 ? 2 : 1.85}
      class={props.class ?? ""}
      aria-hidden="true"
    />
  );
}

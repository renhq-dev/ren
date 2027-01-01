import type { Accessor } from "solid-js";
import type { HostId } from "../../lib/daemon/hostRef";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { DaemonStore } from "../../lib/daemon/daemon";

export interface SwarmEnvironment {
  daemon: Pick<
    DaemonStore,
    "threads" | "connState" | "getClientForHost" | "epochForHost" | "hostPool"
  >;
  mobile: Accessor<boolean>;
  catalog: (host: HostId | null) => readonly HarnessCatalogEntry[];
  peek: (threadId: string, byKeyboard: boolean, trigger: HTMLElement) => void;
  onContentClick: (event: MouseEvent) => void;
  onSwarmGitOfflinePaneChange?: ((open: boolean) => void) | undefined;
}

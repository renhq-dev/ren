import type { Accessor } from "solid-js";
import type { DaemonStore } from "../../lib/daemon/daemon";

export interface SwarmEnvironment {
  daemon: Pick<
    DaemonStore,
    "threads" | "connState" | "getClientForHost" | "epochForHost" | "hostPool"
  >;
  mobile: Accessor<boolean>;
  peek: (threadId: string, byKeyboard: boolean, trigger: HTMLElement) => void;
  onContentClick: (event: MouseEvent) => void;
}

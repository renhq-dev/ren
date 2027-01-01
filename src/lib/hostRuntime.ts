import { createContext, type Accessor } from "solid-js";
import type { Thread } from "./daemon/domain";
import type { RenDaemonClient } from "./daemon/daemon";
import type { HostId } from "./daemon/hostRef";
import type { ForkLocation } from "./threads/threadActions";

interface HostRuntime {
  primaryHostId: Accessor<HostId | null>;
  hostLabel: (id: HostId | null) => string | null;
  hostConnected: (id: HostId | null) => boolean;
  fileReader: (id: HostId | null) => RenDaemonClient["readFile"] | null;
  forkLocation: (thread: Thread) => ForkLocation;
}

export const defaultHostRuntime: HostRuntime = {
  primaryHostId: () => null,
  hostLabel: () => null,
  hostConnected: () => true,
  fileReader: () => null,
  forkLocation: () => ({ worktree: false, host: null }),
};

export const HostRuntimeContext = createContext(defaultHostRuntime);

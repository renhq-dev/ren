import { createContext, type Accessor } from "solid-js";
import type { Thread } from "./daemon/domain";
import type { RenDaemonClient } from "./daemon/daemon";
import type { HostId, RegistrationId } from "./daemon/hostRef";
import type { HostStatusPresentation } from "./daemon/hostsAdmin";
import type { ForkLocation } from "./threads/threadActions";

interface HostRuntime {
  primaryHostId: Accessor<HostId | null>;
  multiHostActive: Accessor<boolean>;
  hostLabel: (id: HostId | null) => string | null;
  hostStatus: (id: HostId | null) => HostStatusPresentation | undefined;
  registrationStatus: (id: RegistrationId) => HostStatusPresentation | undefined;
  hostRawTarget: (id: HostId | null) => string | null;
  hostConnected: (id: HostId | null) => boolean;
  fileReader: (id: HostId | null) => RenDaemonClient["readFile"] | null;
  forkLocation: (thread: Thread) => ForkLocation;
}

export const defaultHostRuntime: HostRuntime = {
  primaryHostId: () => null,
  multiHostActive: () => false,
  hostLabel: () => null,
  hostStatus: () => undefined,
  registrationStatus: () => undefined,
  hostRawTarget: () => null,
  hostConnected: () => true,
  fileReader: () => null,
  forkLocation: () => ({ worktree: false, host: null }),
};

export const HostRuntimeContext = createContext(defaultHostRuntime);

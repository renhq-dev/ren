import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import type { HostPool } from "./hostPool";
import {
  hostDisplayLabel,
  relativeHost,
  asHostId,
  asRegistrationId,
  type HostId,
  type HostIdInput,
  type RegistrationId,
} from "./hostRef";

export const PRIMARY_HOST_VALUE = "__self__";

export function primaryHostLabel(translator: Translator = i18n()): string {
  return translator.t("locations.host.primary");
}

export interface HostOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
  online: boolean;
}

type ListedHost = Parameters<typeof hostDisplayLabel>[0];

export const hostValue = (hostId: HostIdInput | null): string => hostId ?? PRIMARY_HOST_VALUE;

type HostSelection =
  | { kind: "primary"; hostId: null }
  | { kind: "host"; hostId: HostId }
  | { kind: "unregistered"; registrationId: RegistrationId };

const REGISTRATION_PREFIX = "reg:";

export function decodeHostValue(value: string): HostSelection {
  if (value === PRIMARY_HOST_VALUE) return { kind: "primary", hostId: null };
  if (value.startsWith(REGISTRATION_PREFIX)) {
    return {
      kind: "unregistered",
      registrationId: asRegistrationId(value.slice(REGISTRATION_PREFIX.length)),
    };
  }
  return { kind: "host", hostId: asHostId(value) };
}

export function buildHostOptions<T extends ListedHost>(input: {
  primaryLabel: string;
  primaryOnline?: boolean;
  remoteHosts: readonly T[];
  isOnline?: (host: T) => boolean;
  labelFor?: (host: T) => string;
}): (HostOption & { peer?: T })[] {
  const {
    primaryLabel,
    primaryOnline = true,
    remoteHosts,
    isOnline = () => true,
    labelFor = (host: T) => hostDisplayLabel(host),
  } = input;
  return [
    { value: PRIMARY_HOST_VALUE, label: primaryLabel, online: primaryOnline },
    ...remoteHosts.map((host) => ({
      value: host.serverId ?? `${REGISTRATION_PREFIX}${host.registrationId}`,
      peer: host,
      label: labelFor(host),
      online: !!host.serverId && isOnline(host),
    })),
  ];
}

export function poolHostOptions(
  pool: HostPool,
  activeHost: HostId | null,
  connected: boolean,
  hosts = pool.hosts(),
) {
  const self = pool.primaryHost()?.serverId;
  const remoteHosts = hosts.filter((host) => !host.serverId || relativeHost(host.serverId, self));
  if (!remoteHosts.length && !activeHost) return null;
  return buildHostOptions({
    primaryLabel: pool.hostLabelFor(null),
    primaryOnline: connected,
    remoteHosts,
    isOnline: (host) => pool.peerSnapshot(host, connected).route !== null,
    labelFor: (host) => {
      const hostname = pool.peerSnapshot(host, connected).hostname;
      return hostDisplayLabel(hostname ? { ...host, hostname } : host);
    },
  }).map((option) =>
    option.value === PRIMARY_HOST_VALUE ? option : { ...option, disabled: !option.online },
  );
}

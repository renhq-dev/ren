import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { hostDisplayLabel } from "./hostRef";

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

export const hostValue = (hostId: string | null): string => hostId ?? PRIMARY_HOST_VALUE;

export const hostIdFromValue = (value: string): string | null =>
  value === PRIMARY_HOST_VALUE ? null : value;

export function buildHostOptions<T extends ListedHost>(input: {
  primaryLabel: string;
  primaryOnline?: boolean;
  remoteHosts: readonly T[];
  isOnline?: (host: T) => boolean;
}): HostOption[] {
  const { primaryLabel, primaryOnline = true, remoteHosts, isOnline = () => true } = input;
  return [
    { value: PRIMARY_HOST_VALUE, label: primaryLabel, online: primaryOnline },
    ...remoteHosts.map((host) => ({
      value: host.serverId ?? `reg:${host.registrationId}`,
      label: hostDisplayLabel(host),
      online: isOnline(host),
    })),
  ];
}

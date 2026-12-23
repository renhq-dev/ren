import type { ProviderRenToolsPolicy } from "@ren/protocol/provider-config";

interface ProviderRenToolSettings {
  renTools?: ProviderRenToolsPolicy;
}

export function resolveRenToolPolicy(
  providerId: string,
  providerSettings: Readonly<Record<string, ProviderRenToolSettings>> | undefined,
): ProviderRenToolsPolicy | undefined {
  return providerSettings?.[providerId]?.renTools;
}

export function isRenToolEnabled(
  policy: ProviderRenToolsPolicy | undefined,
  toolName: string,
): boolean {
  if (!isRenToolPolicyEnabled(policy)) {
    return false;
  }
  return !policy?.disabledTools?.includes(toolName);
}

export function isRenToolPolicyEnabled(policy: ProviderRenToolsPolicy | undefined): boolean {
  return policy?.enabled !== false;
}

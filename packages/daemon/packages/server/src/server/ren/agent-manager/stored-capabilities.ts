export function upgradeStoredCapabilities(value: unknown): unknown {
  if (
    !value ||
    typeof value !== "object" ||
    !("capabilities" in value) ||
    "lastCapabilities" in value
  ) {
    return value;
  }
  return { ...value, lastCapabilities: value.capabilities };
}

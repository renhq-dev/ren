import type { PluginRequirements } from "./messages.js";
import parse from "semver/functions/parse.js";
import validRange from "semver/ranges/valid.js";
import satisfies from "semver/functions/satisfies.js";

export function validatePluginRequirements(requirements: PluginRequirements | undefined): void {
  for (const key of ["ren"] as const) {
    const range = requirements?.[key];
    if (range !== undefined && (!range.trim() || validRange(range) === null)) {
      throw new Error(
        `Invalid requirements.${key}: ${JSON.stringify(range)}. Use an npm semver range such as ">=0.8.0".`,
      );
    }
  }
}

interface PluginCompatibilityInput {
  id: string;
  requirements?: PluginRequirements;
  version: string | null;
}

export function assertPluginCompatibility(input: PluginCompatibilityInput): void {
  validatePluginRequirements(input.requirements);
  const range = input.requirements?.ren ?? "<0.8.0";
  const version = input.version ? parse(input.version) : null;
  if (!version) {
    throw new Error(
      `Cannot check plugin "${input.id}" requirements: ren daemon version is unknown. Update the daemon.`,
    );
  }
  const stableCore = `${version.major}.${version.minor}.${version.patch}`;
  if (satisfies(version, range) || satisfies(stableCore, range)) return;
  const action =
    input.requirements?.ren === undefined
      ? "This plugin has no requirements.ren and targets ren before 0.8. Ask its author to migrate it: https://paseo.sh/docs/plugins/migration"
      : "Use a compatible plugin version or update the daemon.";
  throw new Error(
    `Plugin "${input.id}" requires ren ${range}. Your daemon is ${input.version}. ${action}`,
  );
}

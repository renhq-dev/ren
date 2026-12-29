import type { AccessPolicy } from "./access.js";

/** The host settings that decide what a new device needs. */
export interface SignInRules {
  hostPassword: boolean;
  accessControl: boolean;
}

export type SignInStatus =
  | "not_required"
  | "invite_required"
  | "password_or_invite_required";

export function signInRulesOf(
  policy: Pick<AccessPolicy, "mode">,
  hostPassword: boolean,
): SignInRules {
  return {
    hostPassword,
    accessControl: policy.mode === "protected",
  };
}


/**
 * What a device that brings nothing needs to connect. The Devices page shows it for the host as it
 * is, and a sheet shows it for the host as it will be after its change.
 */
export function describeSignIn(rules: SignInRules): SignInStatus {
  if (!rules.hostPassword && !rules.accessControl) return "not_required";
  return rules.hostPassword ? "password_or_invite_required" : "invite_required";
}

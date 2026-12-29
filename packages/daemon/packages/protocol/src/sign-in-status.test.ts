import { expect, it } from "vitest";
import { describeSignIn, type SignInStatus } from "./sign-in-status.js";

const CASES: [boolean, boolean, SignInStatus][] = [
  [false, false, "not_required"],
  [false, true, "invite_required"],
  [true, false, "password_or_invite_required"],
  [true, true, "password_or_invite_required"],
];

it.each(CASES)(
  "host password %s, access control %s: %s",
  (hostPassword, accessControl, status) => {
    expect(describeSignIn({ hostPassword, accessControl })).toBe(status);
  },
);

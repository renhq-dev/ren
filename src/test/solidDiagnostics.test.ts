import { OBSERVE } from "solid-js";
import { expect, it } from "vitest";
import { allowSolidDiagnostics } from "./solidDiagnostics";

it("allows an intentional diagnostic only within the negative test callback", async () => {
  const result = await allowSolidDiagnostics(["NO_OWNER_EFFECT"], async () => {
    await Promise.resolve();
    return OBSERVE?.diagnostics.emit({
      code: "NO_OWNER_EFFECT",
      kind: "owner",
      severity: "warn",
      message: "intentional unowned effect",
    });
  });
  expect(result?.code).toBe("NO_OWNER_EFFECT");
});

import { describe, expect, it } from "vitest";
import type { Harness, HarnessDetail } from "./harnessesAdmin";
import { describeHarnessSetup } from "./harnessSetup";

const harness = (harnessId: string, patch: Partial<Harness> = {}): Harness => ({
  harnessId,
  label: harnessId,
  status: "unavailable",
  enabled: true,
  error: null,
  modelCount: 0,
  ...patch,
});
const detail = (status: "installed" | "not_installed", installUrl: string | null = null) =>
  ({
    installation: { inspection: { status }, installUrl, canUpdate: false },
    updateCheck: null,
  }) as unknown as HarnessDetail;

describe("describeHarnessSetup", () => {
  it("asks to turn on what is installed, not what is missing", () => {
    const off = harness("codex", { enabled: false });
    const state = describeHarnessSetup(
      [harness("claude"), off, harness("copilot", { enabled: false })],
      new Map([
        ["claude", detail("not_installed")],
        ["codex", detail("installed")],
        ["copilot", detail("not_installed")],
      ]),
    );
    expect(state).toEqual({ kind: "off", harnesses: [off] });
  });

  it("keeps a harness in place while it starts", () => {
    const starting = harness("codex", { status: "loading" });
    expect(describeHarnessSetup([starting], new Map([["codex", detail("installed")]])).kind).toBe(
      "off",
    );
  });

  it("links to a few installs, and never to an unsafe address", () => {
    const ids = ["claude", "codex", "copilot", "opencode", "pi"];
    const state = describeHarnessSetup(
      ids.map((id) => harness(id)),
      new Map(
        ids.map((id) => [
          id,
          detail("not_installed", id === "codex" ? "javascript:alert(1)" : `https://${id}.example`),
        ]),
      ),
    );
    expect(state.kind === "missing" && state.links.map((link) => link.url)).toEqual([
      "https://claude.example/",
      "https://copilot.example/",
      "https://opencode.example/",
    ]);
  });

  it("reports an installed harness that doesn't work", () => {
    const broken = harness("claude", { status: "error", error: "Not signed in" });
    expect(describeHarnessSetup([broken], new Map([["claude", detail("installed")]]))).toEqual({
      kind: "blocked",
      harnesses: [broken],
    });
  });
});

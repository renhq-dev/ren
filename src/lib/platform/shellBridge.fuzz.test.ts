import { expect, it, vi } from "vitest";
import { listen } from "@tauri-apps/api/event";
import { runSeeded } from "../../test/prng";
import {
  decodeSetupError,
  isTransientSetupError,
  onNavigationBlocked,
  parseStructuredSetupError,
} from "./shellBridge";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

it("passes native blocked targets intact and classifies noisy setup errors", () =>
  runSeeded("shell bridge", 0x71a2, async (rng) => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const stop = vi.fn();
    vi.mocked(listen).mockResolvedValue(stop);
    const receive = vi.fn();
    try {
      const dispose = await onNavigationBlocked(receive);
      const [event, dispatch] = vi.mocked(listen).mock.calls[0]!;
      expect(event).toBe("navigation-blocked");
      const atom = () =>
        rng.pick([
          null,
          true,
          {},
          [503],
          NaN,
          Infinity,
          "constructor",
          "__proto__",
          "503",
          "\0",
          "%ZZ",
          "🦊",
          rng.int(700),
        ]);
      for (let i = 0; i < 160; i++) {
        const target = `https://host/${JSON.stringify(atom())}?url=${JSON.stringify(atom())}`;
        dispatch({ event: "navigation-blocked", id: i, payload: target });
        expect(receive).toHaveBeenLastCalledWith(target);
        const status = atom();
        const raw = rng.bool() ? { code: "http_status", params: { host: target, status } } : atom();
        const decoded = decodeSetupError(raw);
        const parsed = parseStructuredSetupError(raw);
        const n = typeof status === "string" || typeof status === "number" ? Number(status) : NaN;
        expect(decoded).toBeInstanceOf(Error);
        expect(isTransientSetupError(decoded)).toBe(
          Boolean(parsed) && Number.isInteger(n) && n >= 500 && n < 600,
        );
        expect(Object.values(parsed?.params ?? {}).every((v) => typeof v === "string")).toBe(true);
      }
      dispose();
      expect(stop).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  }));

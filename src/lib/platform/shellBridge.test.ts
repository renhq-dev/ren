import { afterEach, describe, expect, it } from "vitest";
import { registerPlatformTranslator } from "./platformText";
import {
  decodeSetupError,
  isTransientSetupError,
  parseStructuredSetupError,
  SetupCommandError,
} from "./shellBridge";

let restoreTranslator: (() => void) | null = null;

afterEach(() => {
  restoreTranslator?.();
  restoreTranslator = null;
});

describe("shellBridge structured setup errors", () => {
  it("decodes structured Rust setup errors into localized messages and transient flags", () => {
    const unreachable = decodeSetupError({
      code: "unreachable",
      message: "Couldn't reach mac.local.",
      params: { host: "mac.local" },
    });
    expect(unreachable).toBeInstanceOf(SetupCommandError);
    expect(unreachable.message).toBe("Couldn't reach mac.local.");
    expect(isTransientSetupError(unreachable)).toBe(true);

    const serverErr = decodeSetupError({
      code: "http_status",
      message: "mac.local answered 503.",
      params: { host: "mac.local", status: "503" },
    });
    expect(serverErr.message).toBe("mac.local answered 503.");
    expect(isTransientSetupError(serverErr)).toBe(true);

    const clientErr = decodeSetupError({
      code: "http_status",
      message: "mac.local answered 404.",
      params: { host: "mac.local", status: "404" },
    });
    expect(clientErr.message).toBe("mac.local answered 404.");
    expect(isTransientSetupError(clientErr)).toBe(false);

    const redirect = decodeSetupError({
      code: "redirect_blocked",
      message: "mac.local redirects away from ren.",
      params: { host: "mac.local" },
    });
    expect(redirect.message).toBe("mac.local redirects away from ren.");
    expect(isTransientSetupError(redirect)).toBe(false);

    const https = decodeSetupError({
      code: "https_required",
      message: "Use https:// for Tailscale or remote addresses.",
    });
    expect(https.message).toBe("Use https:// for Tailscale or remote addresses.");
    expect(isTransientSetupError(https)).toBe(false);
  });

  it("keeps shell recovery commands and localhost address untranslated and preserves transient detection in non-English locales", () => {
    restoreTranslator = registerPlatformTranslator((key, params) => {
      if (key === "platform.localServer.notRunning") {
        return `${String(params?.address)} で起動していません: ${String(params?.installCommand)} / ${String(params?.serviceCommand)}`;
      }
      if (key === "platform.probe.unreachable") {
        return `${String(params?.host)} に接続できませんでした。`;
      }
      return key;
    });

    const localMissing = decodeSetupError({
      code: "local_server_not_installed",
      message: "fallback",
      params: {
        port: "5173",
        installCommand: "npm install --global renhq",
        serviceCommand: "ren service install",
      },
    });
    expect(localMissing.message).toContain("localhost:5173");
    expect(localMissing.message).toContain("npm install --global renhq");
    expect(localMissing.message).toContain("ren service install");

    const unreachable = decodeSetupError({
      code: "unreachable",
      message: "Couldn't reach mac.local.",
      params: { host: "mac.local" },
    });
    expect(unreachable.message).toBe("mac.local に接続できませんでした。");
    expect(isTransientSetupError(unreachable)).toBe(true);
  });

  it("preserves backwards-compatible decoding for legacy string rejections", () => {
    expect(parseStructuredSetupError("Couldn't reach mac.local.")).toBeNull();
    const legacy = decodeSetupError("Couldn't reach mac.local.");
    expect(legacy).toBeInstanceOf(Error);
    expect(legacy.message).toBe("Couldn't reach mac.local.");
    expect(isTransientSetupError(legacy)).toBe(true);
    expect(isTransientSetupError(new Error("mac.local answered 502."))).toBe(true);
    expect(isTransientSetupError(decodeSetupError("mac.local answered 404."))).toBe(false);
    expect(
      isTransientSetupError(
        decodeSetupError({ code: "unknown", message: "mac.local answered 502." }),
      ),
    ).toBe(false);
    expect(isTransientSetupError(new Error("mac.local isn't running ren."))).toBe(false);

    const notInstalled = decodeSetupError({
      code: "local_server_not_installed",
      message: "fallback",
      params: {
        port: "5173",
        installCommand: "npm install -g renhq",
        serviceCommand: "ren service install",
      },
    });
    expect(notInstalled.message).toContain("npm install -g renhq");

    const kickstartFailed = decodeSetupError({
      code: "local_server_kickstart_failed",
      message: "fallback",
      params: {
        port: "5173",
        installCommand: "npm install -g renhq",
        serviceCommand: "ren service install",
      },
    });
    expect(kickstartFailed.message).toContain("ren restart");
    expect(kickstartFailed.message).not.toContain("npm install");
  });
});

import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { errorText } from "../errorText";
import { isRecord } from "@ren/protocol/ren/records";
import { callEdgeRoute } from "./edgeClient";
import { parseDaemonInfo } from "./edgeContract";
import { pt } from "./platformText";

interface StructuredSetupError {
  readonly code: string;
  readonly message: string;
  readonly params?: Readonly<Record<string, string>> | undefined;
}

export class SetupCommandError extends Error {
  readonly code: string;
  readonly transient: boolean;
  readonly params?: Readonly<Record<string, string>>;

  constructor(
    message: string,
    options: {
      readonly code: string;
      readonly transient?: boolean | undefined;
      readonly params?: Readonly<Record<string, string>> | undefined;
    },
  ) {
    super(message);
    this.code = options.code;
    this.transient = options.transient === true;
    if (options.params) this.params = options.params;
  }
}

const LEGACY_TRANSIENT_PROBE_RE = /^(?:Couldn't reach )|(?:\banswered 5\d\d\.?$)/;

function hasIpc(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function readParams(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") out[key] = entry;
    else if (typeof entry === "number" && Number.isFinite(entry)) out[key] = String(entry);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function parseStructuredSetupError(err: unknown): StructuredSetupError | null {
  if (!isRecord(err)) return null;
  if (typeof err.code !== "string" || !err.code.trim()) return null;
  const message = typeof err.message === "string" ? err.message : "";
  const params = readParams(err.params);
  return params ? { code: err.code, message, params } : { code: err.code, message };
}

function isTransientCode(code: string, params?: Readonly<Record<string, string>>): boolean {
  if (code === "unreachable") return true;
  if (code === "http_status") {
    const status = Number(params?.status ?? "");
    return Number.isInteger(status) && status >= 500 && status <= 599;
  }
  return false;
}

export function decodeSetupError(err: unknown): SetupCommandError | Error {
  const structured = parseStructuredSetupError(err);
  if (!structured) {
    return err instanceof Error ? err : new Error(errorText(err, { fallback: "" }));
  }
  const { code, message, params } = structured;
  const transient = isTransientCode(code, params);

  switch (code) {
    case "native_update_required":
      return new SetupCommandError(pt("platform.updates.clientRequiredDetail"), {
        code,
        transient,
        params,
      });
    case "invalid_address": {
      const server = params?.server;
      return new SetupCommandError(
        server ? pt("platform.probe.invalidAddress", { server }) : message,
        { code, transient, params },
      );
    }
    case "invalid_scheme": {
      const server = params?.server;
      return new SetupCommandError(
        server ? pt("platform.probe.invalidScheme", { server }) : message,
        { code, transient, params },
      );
    }
    case "https_required":
      return new SetupCommandError(pt("platform.serverUrl.httpsRequired"), {
        code,
        transient,
        params,
      });
    case "unreachable": {
      const host = params?.host;
      return new SetupCommandError(host ? pt("platform.probe.unreachable", { host }) : message, {
        code,
        transient: true,
        params,
      });
    }
    case "http_status": {
      const host = params?.host;
      const status = params?.status;
      return new SetupCommandError(
        host && status ? pt("platform.probe.httpStatus", { host, status }) : message,
        { code, transient, params },
      );
    }
    case "not_ren_server": {
      const host = params?.host;
      return new SetupCommandError(host ? pt("platform.probe.notRenServer", { host }) : message, {
        code,
        transient,
        params,
      });
    }
    case "redirect_blocked": {
      const host = params?.host;
      return new SetupCommandError(
        host ? pt("platform.probe.redirectBlocked", { host }) : message,
        { code, transient, params },
      );
    }
    case "local_server_not_installed": {
      const port = params?.port;
      const installCommand = params?.installCommand;
      const serviceCommand = params?.serviceCommand;
      return new SetupCommandError(
        port && installCommand && serviceCommand
          ? pt("platform.localServer.notRunning", {
              address: `localhost:${port}`,
              installCommand,
              serviceCommand,
            })
          : message,
        { code, transient, params },
      );
    }
    case "local_server_kickstart_failed":
    case "local_server_timeout": {
      const port = params?.port;
      return new SetupCommandError(
        port
          ? pt("platform.localServer.startFailed", {
              address: `localhost:${port}`,
            })
          : message,
        { code, transient, params },
      );
    }
    case "local_server_unsupported":
      return new SetupCommandError(pt("platform.localServer.unsupportedPlatform"), {
        code,
        transient,
        params,
      });
    default:
      return new SetupCommandError(params?.detail || message, { code, transient, params });
  }
}

export function isTransientSetupError(err: Error): boolean {
  if (err instanceof SetupCommandError) return err.transient;
  const message = errorText(err, { fallback: "" });
  return LEGACY_TRANSIENT_PROBE_RE.test(message);
}

export async function probeServer(url: string): Promise<void> {
  if (hasIpc()) {
    try {
      await invoke("probe_server", { url });
      return;
    } catch (err) {
      throw decodeSetupError(err);
    }
  }
  const host = hostOf(url);
  const result = await callEdgeRoute("daemon", {
    baseUrl: url,
    cache: "no-store",
    credentials: "omit",
    parse: parseDaemonInfo,
  });
  if (result.ok) return;
  if (result.kind === "network") {
    throw new SetupCommandError(pt("platform.probe.unreachable", { host }), {
      code: "unreachable",
      transient: true,
      params: { host },
    });
  }
  if (result.kind === "http") {
    const status = String(result.status);
    throw new SetupCommandError(pt("platform.probe.httpStatus", { host, status }), {
      code: "http_status",
      transient: result.status >= 500 && result.status <= 599,
      params: { host, status },
    });
  }
  throw new SetupCommandError(pt("platform.probe.notRenServer", { host }), {
    code: "not_ren_server",
    transient: false,
    params: { host },
  });
}

export interface MacSetupCommands {
  install: string;
  start: string;
}

export function macSetupCommands(err: unknown): MacSetupCommands | null {
  if (!(err instanceof SetupCommandError) || err.code !== "local_server_not_installed") return null;
  const { installCommand, serviceCommand } = err.params ?? {};
  return installCommand && serviceCommand
    ? { install: installCommand, start: serviceCommand }
    : null;
}

export type HostAction = "install" | "migrate" | "tools";
export type HostPhase = "checking" | "downloading" | "verifying" | "starting";

export async function manageLocalHost(
  action: HostAction | "settings",
  onProgress: (phase: HostPhase) => void,
): Promise<void> {
  const progress = new Channel<HostPhase>();
  progress.onmessage = onProgress;
  try {
    await invoke("manage_local_host", { action, progress });
  } catch (err) {
    throw decodeSetupError(err);
  }
}

export async function attachLocalServer(useLocal = false): Promise<string> {
  if (!hasIpc()) {
    throw new SetupCommandError(pt("platform.localServer.macOnly"), {
      code: "local_server_unsupported",
      transient: false,
    });
  }
  try {
    return await invoke<string>("local_server", { useLocal });
  } catch (err) {
    throw decodeSetupError(err);
  }
}

export async function onNavigationBlocked(listener: (target: string) => void): Promise<() => void> {
  if (!hasIpc()) return () => {};
  return listen<string>("navigation-blocked", (event) => listener(event.payload));
}

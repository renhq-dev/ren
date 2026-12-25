import { errorText } from "../errorText";
import { isLoopbackHost } from "./devServer";

type NativePlatform = "macos" | "ios";

export const NATIVE_UPDATE_EVENT = "ren-native-update";

export type NativeUpdateStatus =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "installing"; version: string }
  | { status: "ready"; version: string }
  | { status: "error"; message: string };

export interface NativeShell {
  platform: NativePlatform;
  home: string;
  nativeApi?: number;
  appVersion?: string;
  commands?: NativeCommand[];
}

export type LaunchScreen = "app" | "local" | "setup";

export const SERVER_URL_KEY = "ren.serverUrl.v1";

interface PageLocation {
  protocol: string;
  host: string;
}

function isPlatform(value: unknown): value is NativePlatform {
  return value === "macos" || value === "ios";
}

export function readNativeShell(value: unknown): NativeShell | null {
  if (!value || typeof value !== "object") return null;
  const { platform, home, nativeApi, appVersion, commands } = value as Record<string, unknown>;
  if (!isPlatform(platform) || typeof home !== "string" || !home) return null;
  const shell: NativeShell = { platform, home };
  if (typeof nativeApi === "number" && Number.isInteger(nativeApi) && nativeApi >= 1)
    shell.nativeApi = nativeApi;
  if (typeof appVersion === "string" && appVersion) shell.appVersion = appVersion;
  if (Array.isArray(commands)) shell.commands = commands.filter(isNativeCommand);
  return shell;
}

export function shellNativeApi(shell: NativeShell): number {
  return shell.nativeApi ?? 1;
}

export function nativeShell(): NativeShell | null {
  if (typeof window === "undefined") return null;
  return readNativeShell((window as { __REN_SHELL__?: unknown }).__REN_SHELL__);
}

export function previewShell(search: string, origin: string): NativeShell | null {
  const platform = new URLSearchParams(search).get("ren-shell");
  return isPlatform(platform) ? { platform, home: origin } : null;
}

export function isBundledPage(shell: NativeShell, page: PageLocation): boolean {
  try {
    const home = new URL(shell.home);
    if (home.protocol === "http:" || home.protocol === "https:") return false;
    return home.protocol === page.protocol && home.host === page.host;
  } catch {
    return false;
  }
}

export function launchScreen(shell: NativeShell | null, bundled: boolean): LaunchScreen {
  if (!shell || !bundled) return "app";
  return shell.platform === "ios" ? "setup" : "local";
}

export function startScreen(
  shell: NativeShell | null,
  preview: boolean,
  page: PageLocation & { search: string },
): LaunchScreen {
  if (preview) return launchScreen(shell, isChangeRequest(page.search));
  return launchScreen(shell, shell !== null && isBundledPage(shell, page));
}

export function chromeDragRegion(platform: string | undefined): "deep" | undefined {
  return platform === "macos" ? "deep" : undefined;
}

type ServerUrlResult = { url: string; error?: undefined } | { url?: undefined; error: string };

const PLAIN_HTTP_ERROR = "Use https:// for Tailscale or remote addresses.";

function allowsPlainHttp(hostname: string): boolean {
  const octets = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(hostname)?.slice(1).map(Number);
  if (!octets) return hostname === "localhost" || hostname.endsWith(".local");
  const [a, b] = octets;
  return (
    hostname === "127.0.0.1" ||
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

export function parseServerUrl(raw: string): ServerUrlResult {
  const text = raw.trim();
  if (!text) return { error: "Enter your host's address." };
  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { error: "Enter an http or https address." };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return { error: "Enter an http or https address." };
  if (!url.hostname || url.username || url.password)
    return { error: "Enter an http or https address." };
  if (url.protocol === "http:" && !allowsPlainHttp(url.hostname))
    return { error: PLAIN_HTTP_ERROR };
  return { url: url.origin };
}

export function normalizeServerUrl(raw: string): string | null {
  return parseServerUrl(raw).url ?? null;
}

export function readServerUrl(storage: Pick<Storage, "getItem"> | null): string | null {
  try {
    const saved = storage?.getItem(SERVER_URL_KEY);
    return saved ? normalizeServerUrl(saved) : null;
  } catch {
    return null;
  }
}

export function saveServerUrl(storage: Pick<Storage, "setItem"> | null, url: string): void {
  try {
    storage?.setItem(SERVER_URL_KEY, url);
  } catch {
    return;
  }
}

export function forgetServerUrl(
  storage: Pick<Storage, "getItem" | "removeItem"> | null,
  url: string,
): void {
  try {
    if (storage?.getItem(SERVER_URL_KEY) === url) storage.removeItem(SERVER_URL_KEY);
  } catch {
    return;
  }
}

export function blockedNavigationText(server: string, target: string): string {
  const host = (raw: string) => {
    try {
      return new URL(raw).host;
    } catch {
      return raw;
    }
  };
  return `${host(server)} redirected to ${host(target)}. Enter the address ren runs on.`;
}

export function setupUrl(shell: NativeShell): string {
  return `${shell.home.replace(/\/+$/, "")}/?setup`;
}

export function isChangeRequest(search: string): boolean {
  return new URLSearchParams(search).has("setup");
}

export function isDaemonInfoBody(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const address = (body as { address?: unknown }).address;
  return typeof address === "string" && address.length > 0;
}

type NativeCommand =
  | "pick_directory"
  | "clipboard_read"
  | "clipboard_write"
  | "haptic_tap"
  | "save_media"
  | "native_update_status"
  | "check_native_update"
  | "relaunch_app";

const NATIVE_COMMANDS: ReadonlySet<NativeCommand> = new Set([
  "pick_directory",
  "clipboard_read",
  "clipboard_write",
  "haptic_tap",
  "save_media",
  "native_update_status",
  "check_native_update",
  "relaunch_app",
]);

function isNativeCommand(value: unknown): value is NativeCommand {
  return NATIVE_COMMANDS.has(value as NativeCommand);
}

const HAPTIC_STYLES = {
  select: "selection",
  commit: "light",
  record: "medium",
  confirm: "medium",
} as const;

export type Haptic = keyof typeof HAPTIC_STYLES;

interface TauriInternals {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

function shellHasCommand(shell: NativeShell | null, command: NativeCommand): boolean {
  return shell?.commands?.includes(command) ?? false;
}

function nativeCommand(command: NativeCommand): TauriInternals | null {
  if (typeof window === "undefined" || !shellHasCommand(nativeShell(), command)) return null;
  const internals = (window as { __TAURI_INTERNALS__?: Partial<TauriInternals> })
    .__TAURI_INTERNALS__;
  return typeof internals?.invoke === "function" ? (internals as TauriInternals) : null;
}

export function isMacShell(): boolean {
  return typeof document !== "undefined" && document.documentElement?.dataset.shell === "macos";
}

export function hostsLocalFiles(): boolean {
  return isMacShell() && typeof location !== "undefined" && isLoopbackHost(location.hostname);
}

export function canPickLocalDirectory(): boolean {
  if (!hostsLocalFiles()) return false;
  const shell = nativeShell();
  return shell === null || shellHasCommand(shell, "pick_directory");
}

export async function pickLocalDirectory(): Promise<string | null> {
  const native = hostsLocalFiles() ? nativeCommand("pick_directory") : null;
  if (!native) return null;
  try {
    const picked = await native.invoke("pick_directory", {});
    return typeof picked === "string" && picked ? picked : null;
  } catch {
    return null;
  }
}

export function hasNativeClipboard(): boolean {
  return nativeCommand("clipboard_write") !== null;
}

export async function readNativeClipboard(): Promise<string | null> {
  const native = nativeCommand("clipboard_read");
  if (!native) return null;
  try {
    const text = await native.invoke("clipboard_read", {});
    return typeof text === "string" ? text : null;
  } catch {
    return null;
  }
}

export async function writeNativeClipboard(text: string): Promise<boolean> {
  const native = nativeCommand("clipboard_write");
  if (!native) return false;
  try {
    await native.invoke("clipboard_write", { text });
    return true;
  } catch {
    return false;
  }
}

export function haptic(moment: Haptic): void {
  if (nativeShell()?.platform !== "ios") return;
  const native = nativeCommand("haptic_tap");
  if (!native) return;
  native.invoke("haptic_tap", { style: HAPTIC_STYLES[moment] }).catch(() => {});
}

interface NativeMediaSave {
  url?: string;
  dataBase64?: string;
  filename: string;
}

export function hasNativeMediaSave(): boolean {
  return nativeCommand("save_media") !== null;
}

export async function saveNativeMedia(request: NativeMediaSave): Promise<{ saved: boolean }> {
  const native = nativeCommand("save_media");
  if (!native) throw new Error("This app can't save media.");
  const result = await native.invoke("save_media", { ...request });
  return {
    saved: Boolean(
      result && typeof result === "object" && (result as { saved?: unknown }).saved === true,
    ),
  };
}

export function parseNativeUpdateStatus(value: unknown): NativeUpdateStatus | null {
  if (!value || typeof value !== "object") return null;
  const { status, version, message } = value as Record<string, unknown>;
  if (status === "idle") return { status: "idle" };
  if (status === "checking") return { status: "checking" };
  if (status === "installing" && typeof version === "string") {
    return { status: "installing", version };
  }
  if (status === "ready" && typeof version === "string") {
    return { status: "ready", version };
  }
  if (status === "error" && typeof message === "string") {
    return { status: "error", message };
  }
  return null;
}

export function hasNativeUpdater(shell?: NativeShell | null): boolean {
  if (shell !== undefined) {
    return (
      shell?.platform === "macos" &&
      shellHasCommand(shell, "native_update_status") &&
      shellHasCommand(shell, "check_native_update") &&
      shellHasCommand(shell, "relaunch_app")
    );
  }
  return (
    nativeShell()?.platform === "macos" &&
    nativeCommand("native_update_status") !== null &&
    nativeCommand("check_native_update") !== null &&
    nativeCommand("relaunch_app") !== null
  );
}

export async function getNativeUpdateStatus(): Promise<NativeUpdateStatus | null> {
  const native = nativeCommand("native_update_status");
  if (!native) return null;
  try {
    return parseNativeUpdateStatus(await native.invoke("native_update_status", {}));
  } catch {
    return null;
  }
}

export async function checkNativeUpdate(options?: {
  automatic?: boolean;
}): Promise<NativeUpdateStatus | null> {
  const native = nativeCommand("check_native_update");
  if (!native) return null;
  try {
    return parseNativeUpdateStatus(
      await native.invoke("check_native_update", options?.automatic ? { automatic: true } : {}),
    );
  } catch (err) {
    return {
      status: "error",
      message: errorText(err, { fallback: "Couldn't check for app updates." }),
    };
  }
}

export async function relaunchNativeApp(): Promise<void> {
  const native = nativeCommand("relaunch_app");
  if (!native) throw new Error("This app can't restart itself.");
  await native.invoke("relaunch_app", {});
}

import { errorText } from "../errorText";
import { isRecord } from "@ren/protocol/ren/records";
import { isLoopbackHost } from "./devServer";
import { pt } from "./platformText";

type NativePlatform = "macos" | "ios";

export const NATIVE_UPDATE_EVENT = "ren-native-update";

type NativeUpdateErrorCode = "updater_unavailable" | "check_failed" | "install_failed";

export type NativeUpdateStatus =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "available"; version: string }
  | { status: "installing"; version: string }
  | { status: "ready"; version: string }
  | { status: "error"; message: string; code?: NativeUpdateErrorCode };

export interface NativeShell {
  platform: NativePlatform;
  home: string;
  nativeApi?: number;
  appVersion?: string;
  commands?: NativeCommand[];
  locale?: string;
}

const NATIVE_LOCALE_RE = /^[a-zA-Z]{2,3}(?:[-_][a-zA-Z0-9]{1,8})*$/;
const NATIVE_LOCALE_MAX_LEN = 64;

function isNativeUpdateErrorCode(value: unknown): value is NativeUpdateErrorCode {
  return value === "updater_unavailable" || value === "check_failed" || value === "install_failed";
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
  if (!isRecord(value)) return null;
  const { platform, home, nativeApi, appVersion, commands, locale } = value;
  if (!isPlatform(platform) || typeof home !== "string" || !home) return null;
  const shell: NativeShell = { platform, home };
  if (typeof nativeApi === "number" && Number.isInteger(nativeApi) && nativeApi >= 1)
    shell.nativeApi = nativeApi;
  if (typeof appVersion === "string" && appVersion) shell.appVersion = appVersion;
  if (Array.isArray(commands)) shell.commands = commands.filter(isNativeCommand);
  if (typeof locale === "string") {
    const trimmed = locale.trim();
    if (
      trimmed &&
      trimmed.length <= NATIVE_LOCALE_MAX_LEN &&
      trimmed.toLowerCase() !== "base" &&
      NATIVE_LOCALE_RE.test(trimmed)
    ) {
      shell.locale = trimmed;
    }
  }
  return shell;
}

export function shellNativeApi(shell: NativeShell): number {
  return shell.nativeApi ?? 1;
}

export function nativeShell(): NativeShell | null {
  if (typeof window === "undefined" || !("__REN_SHELL__" in window)) return null;
  return readNativeShell(window.__REN_SHELL__);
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

function allowsPlainHttp(hostname: string): boolean {
  if (isLoopbackHost(hostname)) return true;
  const octets = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(hostname)?.slice(1).map(Number);
  if (!octets) return hostname.endsWith(".local") && hostname !== ".local";
  const [a, b] = octets;
  if (a === undefined || b === undefined) return false;
  return (
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

export function parseServerUrl(raw: string): ServerUrlResult {
  const text = raw.trim();
  if (!text) return { error: pt("platform.serverUrl.empty") };
  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { error: pt("platform.serverUrl.invalidScheme") };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return { error: pt("platform.serverUrl.invalidScheme") };
  if (!url.hostname || url.username || url.password)
    return { error: pt("platform.serverUrl.invalidScheme") };
  if (url.protocol === "http:" && !allowsPlainHttp(url.hostname))
    return { error: pt("platform.serverUrl.httpsRequired") };
  return { url: url.origin };
}

export function normalizeServerUrl(raw: string): string | null {
  return parseServerUrl(raw).url ?? null;
}

export function readServerUrl(storage: Pick<Storage, "getItem"> | null): string | null {
  try {
    const saved = storage?.getItem(SERVER_URL_KEY);
    if (!saved) return null;
    const origin = normalizeServerUrl(saved);
    return origin && (saved === origin || saved === `${origin}/`) ? origin : null;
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
  return pt("platform.serverUrl.redirected", { server: host(server), target: host(target) });
}

export function setupUrl(shell: NativeShell): string {
  return `${shell.home.replace(/\/+$/, "")}/?setup`;
}

export function isChangeRequest(search: string): boolean {
  return new URLSearchParams(search).has("setup");
}

const HAPTIC_STYLES = {
  select: "selection",
  commit: "light",
  record: "medium",
  confirm: "medium",
} as const;

type Haptic = keyof typeof HAPTIC_STYLES;
type HapticStyle = (typeof HAPTIC_STYLES)[Haptic];

export type NativeMediaSave = (
  | { url: string; dataBase64?: never }
  | { dataBase64: string; url?: never }
) & { filename: string };

interface NativeCommandSpec<Args extends Record<string, unknown>, Result> {
  readonly decode: (value: unknown) => Result;
  readonly _args?: (args: Args) => void;
}

function nativeCommandSpec<Args extends Record<string, unknown>, Result>(
  decode: (value: unknown) => Result,
): NativeCommandSpec<Args, Result> {
  return { decode };
}

export type HostSettings = "managed" | "installed" | "npm" | "approval";

const NATIVE_COMMAND_MAP = {
  host_settings: nativeCommandSpec<{ open: boolean }, HostSettings | null>((value) =>
    value === "managed" || value === "installed" || value === "npm" || value === "approval"
      ? value
      : null,
  ),
  switch_primary_host: nativeCommandSpec<{ url: string | null }, void>(() => undefined),
  pick_directory: nativeCommandSpec<Record<string, never>, string | null>((value) =>
    typeof value === "string" && value ? value : null,
  ),
  clipboard_read: nativeCommandSpec<Record<string, never>, string | null>((value) =>
    typeof value === "string" ? value : null,
  ),
  clipboard_write: nativeCommandSpec<{ text: string }, void>(() => undefined),
  focus_composer: nativeCommandSpec<Record<string, never>, void>(() => undefined),
  haptic_tap: nativeCommandSpec<{ style: HapticStyle }, void>(() => undefined),
  save_media: nativeCommandSpec<NativeMediaSave, { saved: boolean }>((value) => ({
    saved: isRecord(value) && value.saved === true,
  })),
  native_update_status: nativeCommandSpec<Record<string, never>, NativeUpdateStatus | null>(
    parseNativeUpdateStatus,
  ),
  check_native_update: nativeCommandSpec<Record<string, never>, NativeUpdateStatus | null>(
    parseNativeUpdateStatus,
  ),
  install_native_update: nativeCommandSpec<Record<string, never>, NativeUpdateStatus | null>(
    parseNativeUpdateStatus,
  ),
  relaunch_app: nativeCommandSpec<Record<string, never>, void>(() => undefined),
};

export type NativeCommandMap = {
  [K in keyof typeof NATIVE_COMMAND_MAP]: (typeof NATIVE_COMMAND_MAP)[K] extends NativeCommandSpec<
    infer Args,
    infer Result
  >
    ? { args: Args; result: Result }
    : never;
};

type NativeCommand = keyof NativeCommandMap;

const NATIVE_COMMANDS: ReadonlySet<string> = new Set(Object.keys(NATIVE_COMMAND_MAP));

function isNativeCommand(value: unknown): value is NativeCommand {
  return typeof value === "string" && NATIVE_COMMANDS.has(value);
}

interface TauriInternals {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

function shellHasCommand(shell: NativeShell | null, command: NativeCommand): boolean {
  return shell?.commands?.includes(command) ?? false;
}

function isTauriInternals(value: unknown): value is TauriInternals {
  return isRecord(value) && typeof value.invoke === "function";
}

function tauriInternals(command: NativeCommand): TauriInternals | null {
  if (typeof window === "undefined" || !shellHasCommand(nativeShell(), command)) return null;
  const internals = "__TAURI_INTERNALS__" in window && window.__TAURI_INTERNALS__;
  return isTauriInternals(internals) ? internals : null;
}

function hasNativeCommand(command: NativeCommand): boolean {
  return tauriInternals(command) !== null;
}

type NativeInvokeResult<K extends NativeCommand> =
  | { available: true; value: NativeCommandMap[K]["result"] }
  | { available: false };

async function invokeNative<K extends NativeCommand>(
  command: K,
  args: NativeCommandMap[K]["args"],
): Promise<NativeInvokeResult<K>> {
  const internals = tauriInternals(command);
  if (!internals) return { available: false };
  const raw = await internals.invoke(command, { ...args });
  return { available: true, value: NATIVE_COMMAND_MAP[command].decode(raw) };
}

export async function macHostSettings(open = false): Promise<HostSettings | null> {
  const result = await invokeNative("host_settings", { open });
  return result.available ? result.value : null;
}

export async function switchPrimaryHost(url: string | null): Promise<void> {
  const result = await invokeNative("switch_primary_host", { url });
  if (!result.available) throw new Error(pt("platform.updates.clientRequiredDetail"));
}

export function isMacShell(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.shell === "macos";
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
  if (!hostsLocalFiles()) return null;
  try {
    const result = await invokeNative("pick_directory", {});
    return result.available ? result.value : null;
  } catch {
    return null;
  }
}

export function hasNativeClipboard(): boolean {
  return hasNativeCommand("clipboard_write");
}

export async function readNativeClipboard(): Promise<string | null> {
  try {
    const result = await invokeNative("clipboard_read", {});
    return result.available ? result.value : null;
  } catch {
    return null;
  }
}

export async function writeNativeClipboard(text: string): Promise<boolean> {
  try {
    return (await invokeNative("clipboard_write", { text })).available;
  } catch {
    return false;
  }
}

export function canFocusNativeComposer(): boolean {
  return nativeShell()?.platform === "ios" && hasNativeCommand("focus_composer");
}

export function focusNativeComposer(fallback: () => void): void {
  if (!canFocusNativeComposer()) {
    fallback();
    return;
  }
  void invokeNative("focus_composer", {}).catch(fallback);
}

export function haptic(moment: Haptic): void {
  if (nativeShell()?.platform !== "ios") return;
  void invokeNative("haptic_tap", { style: HAPTIC_STYLES[moment] }).catch(() => {});
}

export function hasNativeMediaSave(): boolean {
  return hasNativeCommand("save_media");
}

export async function saveNativeMedia(request: NativeMediaSave): Promise<{ saved: boolean }> {
  const result = await invokeNative("save_media", request);
  if (!result.available) throw new Error(pt("platform.native.saveMediaUnavailable"));
  return result.value;
}

export function parseNativeUpdateStatus(value: unknown): NativeUpdateStatus | null {
  if (!isRecord(value)) return null;
  const { status, version, message, code } = value;
  if (status === "idle" || status === "checking") return { status };
  if (
    (status === "available" || status === "installing" || status === "ready") &&
    typeof version === "string"
  )
    return { status, version };
  if (status === "error" && typeof message === "string") {
    const parsed: Extract<NativeUpdateStatus, { status: "error" }> = { status: "error", message };
    if (isNativeUpdateErrorCode(code)) parsed.code = code;
    return parsed;
  }
  return null;
}

const UPDATE_COMMANDS = [
  "native_update_status",
  "check_native_update",
  "install_native_update",
  "relaunch_app",
] as const;

export function hasNativeUpdater(shell?: NativeShell | null): boolean {
  const target = shell === undefined ? nativeShell() : shell;
  return (
    target?.platform === "macos" &&
    UPDATE_COMMANDS.every((command) =>
      shell === undefined ? hasNativeCommand(command) : shellHasCommand(target, command),
    )
  );
}

export async function getNativeUpdateStatus(): Promise<NativeUpdateStatus | null> {
  try {
    const result = await invokeNative("native_update_status", {});
    return result.available ? result.value : null;
  } catch {
    return null;
  }
}

export async function installNativeUpdate(): Promise<NativeUpdateStatus | null> {
  const result = await invokeNative("install_native_update", {});
  return result.available ? result.value : null;
}

export async function checkNativeUpdate(): Promise<NativeUpdateStatus | null> {
  if (!hasNativeUpdater()) return null;
  try {
    const result = await invokeNative("check_native_update", {});
    return result.available ? result.value : null;
  } catch (err) {
    return {
      status: "error",
      message: errorText(err, { fallback: pt("platform.updates.checkNativeFailed") }),
    };
  }
}

export async function relaunchNativeApp(): Promise<void> {
  const result = await invokeNative("relaunch_app", {});
  if (!result.available) throw new Error(pt("platform.native.relaunchUnavailable"));
}

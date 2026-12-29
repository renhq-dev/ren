export interface PlatformMessageArgs {
  "startup.reload": never;
  "platform.serverUrl.empty": never;
  "platform.serverUrl.invalidScheme": never;
  "platform.serverUrl.httpsRequired": never;
  "platform.serverUrl.redirected": { readonly server: string; readonly target: string };
  "platform.probe.invalidAddress": { readonly server: string };
  "platform.probe.invalidScheme": { readonly server: string };
  "platform.probe.unreachable": { readonly host: string };
  "platform.probe.httpStatus": { readonly host: string; readonly status: string };
  "platform.probe.notRenServer": { readonly host: string };
  "platform.probe.redirectBlocked": { readonly host: string };
  "platform.localServer.notRunning": {
    readonly address: string;
    readonly installCommand: string;
    readonly serviceCommand: string;
  };
  "platform.localServer.startFailed": { readonly address: string };
  "platform.localServer.macOnly": never;
  "platform.localServer.unsupportedPlatform": never;
  "platform.native.saveMediaUnavailable": never;
  "platform.native.relaunchUnavailable": never;
  "platform.updates.checkFailedTitle": never;
  "platform.updates.checkNativeFailedTitle": never;
  "platform.updates.checkNativeFailed": never;
  "platform.updates.npmUnreachable": never;
  "platform.updates.restartFailed": never;
  "platform.updates.updaterUnavailable": never;
  "platform.updates.installFailed": never;
  "platform.updates.noNewerBuild": never;
  "platform.updates.invalidManifest": never;
  "platform.updates.invalidReleaseCheck": never;
  "platform.updates.aboutServerAndClient": {
    readonly serverVersion: string;
    readonly clientVersion: string;
  };
  "platform.updates.aboutServerOnly": { readonly serverVersion: string };
  "platform.updates.clientReadyTitle": never;
  "platform.updates.clientReadyDetailVersion": { readonly version: string };
  "platform.updates.clientReadyDetail": never;
  "platform.updates.actionRestartApp": never;
  "platform.updates.actionWhatsNew": never;
  "platform.updates.bundleReadyTitle": never;
  "platform.updates.bundleReadyDetailVersion": { readonly version: string };
  "platform.updates.bundleReadyDetail": never;
  "platform.updates.testFlightTitle": never;
  "platform.updates.iosRequiredDetailVersion": { readonly version: string };
  "platform.updates.iosRequiredDetail": never;
  "platform.updates.actionOpenTestFlight": never;
  "platform.updates.updateClientTitle": never;
  "platform.updates.clientRequiredDetail": never;
  "platform.updates.actionInstallAndRestart": never;
  "platform.updates.actionReleases": never;
  "platform.updates.clientVersionTitle": { readonly version: string };
  "platform.updates.iosAvailableDetail": never;
  "platform.updates.macAvailableDetailVersion": { readonly version: string };
  "platform.updates.macAvailableDetail": never;
  "platform.updates.serverVersionTitle": { readonly version: string };
  "platform.updates.serverUpdateTitle": never;
  "platform.updates.iosServerUpdateDetail": { readonly command: string; readonly host: string };
  "platform.updates.defaultHostName": never;
  "platform.updates.actionCheckAgain": never;
  "platform.updates.actionCopyCommand": never;
  "platform.remoteAccess.unreachable": never;
  "platform.remoteAccess.outdated": never;
  "platform.remoteAccess.httpStatus": { readonly status: string };
}

export type PlatformMessageKey = keyof PlatformMessageArgs;

type PlatformTranslateArgs<K extends PlatformMessageKey> = [PlatformMessageArgs[K]] extends [never]
  ? []
  : [params: PlatformMessageArgs[K]];

type PlatformTranslateFn = (
  key: PlatformMessageKey,
  params?: Readonly<Record<string, string | number>>,
) => string;

let translateFn: PlatformTranslateFn = (key) => key;

export function registerPlatformTranslator(fn: PlatformTranslateFn): () => void {
  const prev = translateFn;
  translateFn = fn;
  return () => {
    translateFn = prev;
  };
}

export function pt<K extends PlatformMessageKey>(
  key: K,
  ...args: PlatformTranslateArgs<K>
): string {
  return translateFn(key, args[0]);
}

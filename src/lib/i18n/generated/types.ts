export interface PlainMessageArgs {
  "common.actions.cancel": never;
  "common.actions.close": never;
  "common.actions.copied": never;
  "common.actions.copy": never;
  "common.actions.save": never;
  "common.changes.summary": { readonly count: number };
  "common.items.count": { readonly count: number };
  "common.location.opened": { readonly name: string };
  "platform.localServer.macOnly": never;
  "platform.localServer.notRunning": {
    readonly address: string;
    readonly installCommand: string;
    readonly serviceCommand: string;
  };
  "platform.localServer.unsupportedPlatform": never;
  "platform.native.relaunchUnavailable": never;
  "platform.native.saveMediaUnavailable": never;
  "platform.probe.httpStatus": { readonly host: string; readonly status: string };
  "platform.probe.invalidAddress": { readonly server: string };
  "platform.probe.invalidScheme": { readonly server: string };
  "platform.probe.notRenServer": { readonly host: string };
  "platform.probe.redirectBlocked": { readonly host: string };
  "platform.probe.unreachable": { readonly host: string };
  "platform.remoteAccess.httpStatus": { readonly status: string };
  "platform.remoteAccess.outdated": never;
  "platform.remoteAccess.unreachable": never;
  "platform.serverUrl.empty": never;
  "platform.serverUrl.httpsRequired": never;
  "platform.serverUrl.invalidScheme": never;
  "platform.serverUrl.redirected": { readonly server: string; readonly target: string };
  "platform.setup.addressLabel": never;
  "platform.setup.addressPlaceholder": never;
  "platform.setup.beforeConnectTitle": never;
  "platform.setup.checkRemoteAccess": never;
  "platform.setup.checkRunning": never;
  "platform.setup.checksTitle": never;
  "platform.setup.checkTailscale": never;
  "platform.setup.connect": never;
  "platform.setup.detail": never;
  "platform.setup.localHint": never;
  "platform.setup.stepDeviceDetail": never;
  "platform.setup.stepDeviceTitle": never;
  "platform.setup.stepHostDetail": never;
  "platform.setup.stepHostTitle": never;
  "platform.setup.title": never;
  "platform.setup.unreachableAddress": never;
  "platform.splash.errorAriaLabel": never;
  "platform.splash.retrying": never;
  "platform.splash.startCommandLabel": never;
  "platform.splash.stillConnecting": never;
  "platform.splash.unreachableDetail": never;
  "platform.splash.unreachableTitle": never;
  "platform.updates.aboutServerAndClient": {
    readonly clientVersion: string;
    readonly serverVersion: string;
  };
  "platform.updates.aboutServerOnly": { readonly serverVersion: string };
  "platform.updates.actionCheckAgain": never;
  "platform.updates.actionCopyCommand": never;
  "platform.updates.actionInstallAndRestart": never;
  "platform.updates.actionOpenTestFlight": never;
  "platform.updates.actionReleases": never;
  "platform.updates.actionRestartApp": never;
  "platform.updates.actionWhatsNew": never;
  "platform.updates.bundleReadyDetail": never;
  "platform.updates.bundleReadyDetailVersion": { readonly version: string };
  "platform.updates.bundleReadyTitle": never;
  "platform.updates.checkFailedTitle": never;
  "platform.updates.checkNativeFailed": never;
  "platform.updates.checkNativeFailedTitle": never;
  "platform.updates.clientReadyDetail": never;
  "platform.updates.clientReadyDetailVersion": { readonly version: string };
  "platform.updates.clientReadyTitle": never;
  "platform.updates.clientRequiredDetail": never;
  "platform.updates.clientVersionTitle": { readonly version: string };
  "platform.updates.defaultHostName": never;
  "platform.updates.installFailed": never;
  "platform.updates.invalidManifest": never;
  "platform.updates.invalidReleaseCheck": never;
  "platform.updates.iosAvailableDetail": never;
  "platform.updates.iosRequiredDetail": never;
  "platform.updates.iosRequiredDetailVersion": { readonly version: string };
  "platform.updates.iosServerUpdateDetail": { readonly command: string; readonly host: string };
  "platform.updates.macAvailableDetail": never;
  "platform.updates.macAvailableDetailVersion": { readonly version: string };
  "platform.updates.noNewerBuild": never;
  "platform.updates.npmUnreachable": never;
  "platform.updates.restartFailed": never;
  "platform.updates.serverUpdateTitle": never;
  "platform.updates.serverVersionTitle": { readonly version: string };
  "platform.updates.testFlightTitle": never;
  "platform.updates.updateClientTitle": never;
  "platform.updates.updaterUnavailable": never;
  "settings.language.followSystem": never;
  "settings.language.title": never;
  "startup.catalogLoadFailed": never;
  "startup.connectionFailed": never;
  "startup.reload": never;
  "startup.retry": never;
  "startup.somethingWentWrong": never;
  "startup.splash.ariaLabel": never;
  "whatsNew.loadFailed": never;
  "whatsNew.loading": never;
}

export interface RichMessageSpec {
  "common.help.docsOnly": { readonly params: never; readonly slots: "docs" };
  "common.help.learnMore": { readonly params: { readonly topic: string }; readonly slots: "docs" };
}

export type PlainMessageKey = keyof PlainMessageArgs;

export type RichMessageKey = keyof RichMessageSpec;

export type MessageKey = PlainMessageKey | RichMessageKey;

export type StartupMessageKey =
  | "startup.catalogLoadFailed"
  | "startup.connectionFailed"
  | "startup.reload"
  | "startup.retry"
  | "startup.somethingWentWrong"
  | "startup.splash.ariaLabel";

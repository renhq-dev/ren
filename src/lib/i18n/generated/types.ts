export interface PlainMessageArgs {
  "common.actions.cancel": never;
  "common.actions.close": never;
  "common.actions.copied": never;
  "common.actions.copy": never;
  "common.actions.save": never;
  "common.changes.summary": { readonly count: number };
  "common.items.count": { readonly count: number };
  "common.location.opened": { readonly name: string };
  "settings.language.followSystem": never;
  "settings.language.title": never;
  "startup.catalogLoadFailed": never;
  "startup.connectionFailed": never;
  "startup.reload": never;
  "startup.retry": never;
  "startup.somethingWentWrong": never;
  "startup.splash.ariaLabel": never;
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

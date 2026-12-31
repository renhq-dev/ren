import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import type { JSX } from "@solidjs/web";
import { createMemo, createUniqueId, Match, Show, Switch } from "solid-js";
import LogIn from "@lucide/solid/icons/log-in";
import Pencil from "@lucide/solid/icons/pencil";
import Trash from "@lucide/solid/icons/trash";
import { ANTIGRAVITY_HARNESS_ID } from "../../lib/usage/apiKeyFallback";
import { t } from "../../lib/i18n/runtime";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { evaluateAccountAuthStatus } from "../../lib/usage/accountAuth";
import {
  describeAccountSignInAction,
  getAccountHarnessSpec,
  resolveAccountSignInCommand,
  type AccountVerificationState,
  type AlternateAccount,
} from "../../lib/harnesses/harnessAccounts";
import type { HarnessesStore } from "../../lib/harnesses/harnessesStore";
import { Keyed } from "../../lib/keyed";
import { formatHomePath } from "../../lib/links";
import { createDelayedPending } from "../../lib/pending";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import { ArmedButton } from "../ui/ArmedButton";
import { Button } from "../ui/Button";
import { LiveDot } from "../ui/LiveDot";
import { Localized } from "../ui/Localized";
import { Pill } from "../ui/Pill";
import { SectionHeader } from "../ui/SectionHeader";
import list from "../ui/SettingsList.module.css";
import { ExplainerHeading } from "./ExplainerHeading";
import styles from "./HarnessesSettings.module.css";
import type { SignInAccountRequest } from "./SettingsDialog";
import { AddRow } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

interface HarnessAccountsSectionProps {
  harnessId: string;
  accounts: readonly AlternateAccount[];
  usageReports: readonly UsageReportEntry[];
  store: HarnessesStore;
  connected: boolean;
  hasGeminiApiKey?: boolean;
  onSignInAccount?: ((input: SignInAccountRequest) => void) | undefined;
  onAccountsChanged?: (() => void | Promise<void>) | undefined;
  onAddAccount: () => void;
  onEdit: (id: string, label: string) => void;
}

function AntigravityAccountsSection(props: { hasApiKey: boolean }) {
  const codeSlot = (text: JSX.Element) => <code translate="no">{text}</code>;
  return (
    <>
      <ExplainerHeading
        heading={t("settings.harnesses.accounts.heading")}
        title={t("settings.harnesses.accounts.whyOneAccount")}
      >
        <ul>
          <li>
            <Localized
              id="settings.harnesses.accounts.antigravityRule1"
              params={{ command: "agy" }}
              slots={{ cmd: codeSlot }}
            />
          </li>
          <li>
            <Localized
              id="settings.harnesses.accounts.antigravityRule2"
              params={{ logoutCommand: "agy logout", loginCommand: "agy login" }}
              slots={{
                logout: codeSlot,
                login: codeSlot,
              }}
            />
          </li>
          <li>
            <Show
              when={props.hasApiKey}
              fallback={
                <Localized
                  id="settings.harnesses.accounts.antigravityRule3"
                  params={{ command: "agy", settingsCommand: "/settings" }}
                  slots={{
                    cmd: codeSlot,
                    settings: codeSlot,
                  }}
                />
              }
            >
              <Localized
                id="settings.harnesses.accounts.antigravityRule3WithApiKey"
                params={{ command: "agy", settingsCommand: "/settings" }}
                slots={{
                  cmd: codeSlot,
                  settings: codeSlot,
                }}
              />
            </Show>
          </li>
        </ul>
      </ExplainerHeading>
      <div class={list.groupCard} data-accounts-card>
        <div class={list.row} data-account-row="default">
          <span class={list.body}>
            <span class={list.title}>{t("settings.harnesses.accounts.default")}</span>
            <span class={`${list.subtitle} ${parts.mono}`} translate="no">
              ~/.gemini/antigravity-cli
            </span>
          </span>
          <span class={list.state}>{t("settings.harnesses.accounts.singleAccount")}</span>
        </div>
      </div>
    </>
  );
}

export function HarnessAccountsSection(props: HarnessAccountsSectionProps) {
  const accountSpec = createMemo(() => getAccountHarnessSpec(props.harnessId));
  const alternateAccounts = createMemo(() =>
    props.accounts.filter((a) => a.parentHarnessId === props.harnessId.trim().toLowerCase()),
  );
  const parentHarnessByAccountId = createMemo(() => buildParentHarnessByAccountId(props.accounts));

  const accountRemoval = createArmConfirm({
    targetKey: () => (props.connected ? props.harnessId : null),
    onConfirm: async (accountId) => {
      const target = alternateAccounts().find((a) => a.id === accountId);
      if (!target) return;
      const removed = await props.store.removeAccount(props.harnessId, target.id, target.label);
      if (removed) void props.onAccountsChanged?.();
    },
  });

  const defaultConfiguredDir = createMemo(
    () => props.store.defaultConfigDirs().get(props.harnessId.trim().toLowerCase()) ?? null,
  );
  const defaultDisplayDir = () => {
    const configured = defaultConfiguredDir();
    if (configured) return formatHomePath(configured);
    return accountSpec()?.defaultDir ?? "";
  };

  const harnessId = createMemo(() => props.harnessId);
  const signIn = createMemo(() => props.onSignInAccount);
  const edit = createMemo(() => props.onEdit);
  const homeDir = createMemo(() => props.store.homeDir());
  const editButton = (
    id: () => string,
    label: () => string,
    disabled?: () => boolean,
    ariaLabel?: () => string,
  ) => (
    <Button
      variant="ghost"
      size="sm"
      icon
      disabled={!props.connected || !props.store.accountsSynced() || disabled?.()}
      aria-label={
        ariaLabel ? ariaLabel() : t("settings.harnesses.accounts.edit", { account: label() })
      }
      data-tooltip={
        accountSpec() ? t("settings.harnesses.accounts.advanced") : t("settings.actions.edit")
      }
      data-edit-environment={id()}
      onClick={() => edit()(id(), label())}
    >
      <Pencil size={14} strokeWidth={1.85} aria-hidden="true" />
    </Button>
  );

  return (
    <Show
      when={accountSpec()}
      fallback={
        <>
          <Show when={props.harnessId.trim().toLowerCase() === ANTIGRAVITY_HARNESS_ID}>
            <AntigravityAccountsSection hasApiKey={Boolean(props.hasGeminiApiKey)} />
          </Show>
          <div class={list.groupCard}>
            <div class={list.row}>
              <span class={list.body}>
                <span class={list.title}>{t("settings.harnesses.accounts.variables")}</span>
              </span>
              {editButton(
                harnessId,
                () => t("settings.harnesses.accounts.variables"),
                undefined,
                () => t("settings.harnesses.accounts.editVariables"),
              )}
            </div>
          </div>
        </>
      }
    >
      <>
        <SectionHeader as="h3">{t("settings.harnesses.accounts.heading")}</SectionHeader>
        <div class={list.groupCard} data-accounts-card>
          <div class={list.row} data-account-row="default">
            <span class={list.body}>
              <span class={list.title}>{t("settings.harnesses.accounts.default")}</span>
              <span class={`${list.subtitle} ${parts.mono}`} translate="no">
                {defaultDisplayDir()}
              </span>
            </span>
            {editButton(
              harnessId,
              () => t("settings.harnesses.accounts.default"),
              undefined,
              () => t("settings.harnesses.accounts.editDefault"),
            )}
          </div>
          <Keyed each={alternateAccounts()} by={(account) => account.id}>
            {(account) => {
              const command = createMemo(() =>
                resolveAccountSignInCommand(account(), props.store.harnesses(), homeDir()),
              );
              const handleSignIn = () => {
                const login = command();
                if (!login) return;
                signIn()?.({
                  parentHarnessId: harnessId(),
                  accountId: account().id,
                  label: account().label,
                  command: login,
                  homeDir: homeDir(),
                });
              };
              const displayDir = () => {
                const configDir = account().configDir;
                return configDir ? formatHomePath(configDir) : null;
              };
              const liveOutcome = createMemo(() => {
                const allHarnesses = props.store.harnesses();
                if (!allHarnesses) return null;
                const cleanId = account().id.trim().toLowerCase();
                const entry = allHarnesses.find((h) => h.provider.trim().toLowerCase() === cleanId);
                if (entry?.status === "loading") return null;
                return evaluateAccountAuthStatus({
                  account: account(),
                  harnesses: allHarnesses,
                  usageReports: props.usageReports,
                  parentHarnessByAccountId: parentHarnessByAccountId(),
                });
              });
              const state = createMemo<AccountVerificationState | null>(() => {
                const explicit = props.store.accountStates().get(account().id);
                const live = liveOutcome();
                if (explicit) {
                  if (explicit.kind === "setting_up" || explicit.kind === "checking_sign_in") {
                    return explicit;
                  }
                  if (live?.kind === "signed_in" && explicit.kind !== "signed_in") {
                    return { kind: "signed_in", highlight: false };
                  }
                  if (live?.kind === "error" && explicit.kind === "signed_in") {
                    return { kind: "error", message: live.message };
                  }
                  return explicit;
                }
                if (!live) return null;
                if (live.kind === "signed_in") return { kind: "signed_in", highlight: false };
                if (live.kind === "error") return { kind: "error", message: live.message };
                return { kind: "not_signed_in", afterSignIn: false };
              });
              const rowToneClass = () => {
                const current = state();
                if (!current) return "";
                if (current.kind === "setting_up") return styles.accountRowSetup;
                if (current.kind === "signed_in" && current.highlight)
                  return styles.accountRowSuccess;
                if (current.kind === "not_signed_in" && current.afterSignIn)
                  return styles.accountRowWarn;
                return "";
              };
              const badge = () => {
                const current = state();
                if (!current) return null;
                if (current.kind === "signed_in" && current.highlight) {
                  return {
                    label: t("settings.harnesses.accounts.signedIn"),
                    tone: "success" as const,
                  };
                }
                if (current.kind === "not_signed_in" && !current.afterSignIn) {
                  return {
                    label: t("settings.harnesses.accounts.notSignedIn"),
                    tone: "warn" as const,
                  };
                }
                return null;
              };
              const signInAction = createMemo(() => describeAccountSignInAction(state()));
              const signInButtonProps = createMemo(() =>
                signInAction().again
                  ? ({
                      variant: "ghost",
                      icon: true,
                      class: undefined,
                      "aria-label": t("settings.harnesses.accounts.signInAgainAria", {
                        account: account().label,
                      }),
                      "data-tooltip": t("settings.harnesses.accounts.signInAgain"),
                    } as const)
                  : ({
                      variant: "secondary",
                      icon: false,
                      class: parts.action,
                      "aria-label": undefined,
                      "data-tooltip": undefined,
                    } as const),
              );
              const removing = () => props.store.removingAccounts().has(account().id);
              const removingSlow = createDelayedPending(removing);
              const errorId = createUniqueId();
              const accountError = () => {
                const current = state();
                return current?.kind === "error" ? current.message : null;
              };
              const signedInHighlight = () => {
                const current = state();
                return current?.kind === "signed_in" && current.highlight;
              };
              const showsAccountError = createMemo(
                () =>
                  Boolean(accountError()) &&
                  !accountRemoval.isArmed(account().id) &&
                  state()?.kind !== "setting_up" &&
                  state()?.kind !== "checking_sign_in" &&
                  !(
                    state()?.kind === "not_signed_in" &&
                    (state() as Extract<AccountVerificationState, { kind: "not_signed_in" }>)
                      .afterSignIn
                  ),
              );
              return (
                <div
                  class={`${list.row} ${styles.accountRow} ${rowToneClass()}`}
                  data-account-row={account().id}
                  data-account-state={state()?.kind ?? "idle"}
                >
                  <span class={list.body}>
                    <span class={styles.accountHeading}>
                      <span class={list.title}>{account().label}</span>
                      <Show when={badge()}>
                        {(pill) => (
                          <Pill
                            size="sm"
                            tone={pill().tone}
                            role={signedInHighlight() ? "status" : undefined}
                            aria-live={signedInHighlight() ? "polite" : undefined}
                          >
                            {pill().label}
                          </Pill>
                        )}
                      </Show>
                    </span>
                    <Show when={account().managed}>
                      {(managed) => (
                        <span class={list.subtitle}>
                          {managed().shareStaticConfig
                            ? t("settings.harnesses.accounts.shared")
                            : t("settings.harnesses.accounts.managed")}
                        </span>
                      )}
                    </Show>
                    <Switch
                      fallback={
                        <Show when={displayDir()}>
                          {(dir) => (
                            <span
                              class={`${list.subtitle} ${parts.mono}`}
                              data-tooltip={dir()}
                              data-tooltip-overflow="true"
                              translate="no"
                            >
                              {dir()}
                            </span>
                          )}
                        </Show>
                      }
                    >
                      <Match when={accountRemoval.isArmed(account().id)}>
                        <span
                          class={`${list.subtitle} ${styles.accountStatusError}`}
                          role="status"
                          aria-live="polite"
                        >
                          {account().managed
                            ? t("settings.harnesses.accounts.removeWarningManaged")
                            : t("settings.harnesses.accounts.removeWarningCustom")}
                        </span>
                      </Match>
                      <Match when={state()?.kind === "setting_up"}>
                        <span
                          class={`${list.subtitle} ${styles.accountLive}`}
                          role="status"
                          aria-live="polite"
                        >
                          <span class={styles.accountLiveSlot} aria-hidden="true">
                            <LiveDot />
                          </span>
                          <span>{t("settings.harnesses.accounts.settingUp")}</span>
                        </span>
                      </Match>
                      <Match when={state()?.kind === "checking_sign_in"}>
                        <span
                          class={`${list.subtitle} ${styles.accountLive}`}
                          role="status"
                          aria-live="polite"
                        >
                          <span class={styles.accountLiveSlot} aria-hidden="true">
                            <LiveDot />
                          </span>
                          <span>{t("settings.harnesses.accounts.checkingSignIn")}</span>
                        </span>
                      </Match>
                      <Match
                        when={
                          state()?.kind === "not_signed_in" &&
                          (state() as Extract<AccountVerificationState, { kind: "not_signed_in" }>)
                            .afterSignIn
                        }
                      >
                        <span
                          class={`${list.subtitle} ${styles.accountStatusWarn}`}
                          role="status"
                          aria-live="polite"
                        >
                          {t("settings.harnesses.accounts.notSignedInYet")}
                        </span>
                      </Match>
                      <Match when={accountError()}>
                        {(message) => (
                          <span
                            id={errorId}
                            class={`${list.subtitle} ${styles.accountStatusError}`}
                            role="status"
                            aria-live="polite"
                          >
                            {message()}
                          </span>
                        )}
                      </Match>
                    </Switch>
                  </span>
                  <div class={styles.accountTrail}>
                    <Show when={command() && signIn()}>
                      <Button
                        {...signInButtonProps()}
                        size="sm"
                        disabled={!props.connected || removing() || signInAction().disabled}
                        aria-describedby={showsAccountError() ? errorId : undefined}
                        data-account-signin={account().id}
                        onClick={handleSignIn}
                      >
                        <Show when={signInAction().again} fallback={signInAction().label}>
                          <LogIn size={14} strokeWidth={1.85} aria-hidden="true" />
                        </Show>
                      </Button>
                    </Show>
                    {editButton(
                      () => account().id,
                      () => account().label,
                      removing,
                    )}
                    <ArmedButton
                      class={styles.accountRemove}
                      icon={<Trash size={14} strokeWidth={1.85} aria-hidden="true" />}
                      disabled={!props.connected || removing()}
                      pending={removingSlow()}
                      data-account-remove={account().id}
                      confirm={accountRemoval}
                      armKey={account().id}
                      label={t("settings.harnesses.accounts.removeAria", {
                        account: account().label,
                      })}
                      confirmLabel={t("settings.actions.confirmRemove")}
                      data-tooltip={t("settings.harnesses.accounts.removeTooltip")}
                      acting={removing()}
                    />
                  </div>
                </div>
              );
            }}
          </Keyed>
          <AddRow
            disabled={!props.connected}
            data-add-account
            label={t("settings.harnesses.accounts.addEllipsis")}
            onClick={() => props.onAddAccount()}
          />
        </div>
      </>
    </Show>
  );
}

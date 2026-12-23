import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { createMemo, Match, Show, Switch } from "solid-js";
import LogIn from "lucide-solid/icons/log-in";
import Plus from "lucide-solid/icons/plus";
import Trash from "lucide-solid/icons/trash";
import { ANTIGRAVITY_HARNESS_ID } from "../../lib/usage/apiKeyFallback";
import { createArmConfirm } from "../../lib/interaction/confirm";
import {
  buildAccountSignInCommand,
  describeAccountSignInAction,
  evaluateAccountAuthStatus,
  getAccountHarnessSpec,
  type AccountVerificationState,
  type AlternateAccount,
} from "../../lib/harnesses/harnessAccounts";
import type { HarnessesStore } from "../../lib/harnesses/harnessesStore";
import { Keyed } from "../../lib/keyed";
import { formatHomePath } from "../../lib/links";
import { createDelayedPending } from "../../lib/pending";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import { Button } from "../ui/Button";
import { LiveDot } from "../ui/LiveDot";
import { SectionHeader } from "../ui/SectionHeader";
import list from "../ui/SettingsList.module.css";
import { ExplainerHeading } from "./ExplainerHeading";
import styles from "./HarnessesSettings.module.css";
import type { SignInAccountRequest } from "./SettingsDialog";
import parts from "./SettingsParts.module.css";

interface HarnessAccountsSectionProps {
  harnessId: string;
  accounts: readonly AlternateAccount[];
  usageReports: readonly UsageReportEntry[];
  store: HarnessesStore;
  connected: boolean;
  hasGeminiApiKey?: boolean;
  onSignInAccount?: (input: SignInAccountRequest) => void;
  onAccountsChanged?: () => void | Promise<void>;
  onAddAccount: () => void;
}

function AntigravityAccountsSection(props: { hasApiKey: boolean }) {
  return (
    <>
      <ExplainerHeading heading="Accounts" title="Why only one account">
        <ul>
          <li>
            Antigravity terms prohibit pooling quota across accounts, and <code>agy</code> keeps a
            single sign-in slot per machine.
          </li>
          <li>
            To switch accounts manually, run <code>agy logout</code> and <code>agy login</code> in a
            terminal.
          </li>
          <li>
            For extra capacity on this account, turn on AI credit overages in <code>agy</code>{" "}
            <code>/settings</code>
            <Show when={props.hasApiKey} fallback=".">
              {" or use the Gemini API key below."}
            </Show>
          </li>
        </ul>
      </ExplainerHeading>
      <div class={list.groupCard} data-accounts-card>
        <div class={list.row} data-account-row="default">
          <span class={list.body}>
            <span class={list.title}>Default</span>
            <span class={`${list.subtitle} ${styles.accountDir}`}>~/.gemini/antigravity-cli</span>
          </span>
          <span class={list.state}>Single account</span>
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

  const handleSignIn = (account: AlternateAccount) => {
    if (!account.configDir) return;
    const command = buildAccountSignInCommand(props.harnessId, account.configDir);
    if (!command) return;
    props.onSignInAccount?.({
      parentHarnessId: props.harnessId,
      accountId: account.id,
      label: account.label,
      command,
      homeDir: props.store.homeDir(),
    });
  };

  return (
    <Show
      when={accountSpec()}
      fallback={
        <Show when={props.harnessId.trim().toLowerCase() === ANTIGRAVITY_HARNESS_ID}>
          <AntigravityAccountsSection hasApiKey={Boolean(props.hasGeminiApiKey)} />
        </Show>
      }
    >
      <>
        <SectionHeader as="h3" class={styles.section}>
          Accounts
        </SectionHeader>
        <div class={list.groupCard} data-accounts-card>
          <div class={list.row} data-account-row="default">
            <span class={list.body}>
              <span class={list.title}>Default</span>
              <span class={`${list.subtitle} ${styles.accountDir}`}>{defaultDisplayDir()}</span>
            </span>
          </div>
          <Keyed each={alternateAccounts()} by={(account) => account.id}>
            {(account) => {
              const displayDir = () =>
                account().configDir ? formatHomePath(account().configDir!) : null;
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
                  return { label: "Signed in", tone: "success" as const };
                }
                if (current.kind === "not_signed_in" && !current.afterSignIn) {
                  return { label: "Not signed in", tone: "warn" as const };
                }
                return null;
              };
              const signInAction = createMemo(() => describeAccountSignInAction(state()));
              const removing = () => props.store.removingAccounts().has(account().id);
              const removingSlow = createDelayedPending(removing);
              const armed = () => accountRemoval.isArmed(account().id);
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
                          <span
                            class={`${styles.accountBadge} ${
                              pill().tone === "success"
                                ? styles.accountBadgeSuccess
                                : styles.accountBadgeWarn
                            }`}
                          >
                            {pill().label}
                          </span>
                        )}
                      </Show>
                    </span>
                    <Switch
                      fallback={
                        <Show when={displayDir()}>
                          {(dir) => (
                            <span
                              class={`${list.subtitle} ${styles.accountDir}`}
                              data-tooltip={
                                account().configDir && account().configDir !== dir()
                                  ? account().configDir!
                                  : undefined
                              }
                            >
                              {dir()}
                            </span>
                          )}
                        </Show>
                      }
                    >
                      <Match when={state()?.kind === "setting_up"}>
                        <span class={`${list.subtitle} ${styles.accountLive}`}>
                          <span class={styles.accountLiveSlot} aria-hidden="true">
                            <LiveDot />
                          </span>
                          <span>Setting up…</span>
                        </span>
                      </Match>
                      <Match when={state()?.kind === "checking_sign_in"}>
                        <span class={`${list.subtitle} ${styles.accountLive}`}>
                          <span class={styles.accountLiveSlot} aria-hidden="true">
                            <LiveDot />
                          </span>
                          <span>Checking sign-in…</span>
                        </span>
                      </Match>
                      <Match
                        when={
                          state()?.kind === "not_signed_in" &&
                          (state() as Extract<AccountVerificationState, { kind: "not_signed_in" }>)
                            .afterSignIn
                        }
                      >
                        <span class={`${list.subtitle} ${styles.accountStatusWarn}`}>
                          Not signed in yet
                        </span>
                      </Match>
                      <Match
                        when={
                          state()?.kind === "error"
                            ? (state() as Extract<AccountVerificationState, { kind: "error" }>)
                                .message
                            : null
                        }
                      >
                        {(message) => (
                          <span class={`${list.subtitle} ${styles.accountStatusError}`}>
                            {message()}
                          </span>
                        )}
                      </Match>
                    </Switch>
                  </span>
                  <div class={styles.accountTrail}>
                    <Show when={account().configDir && props.onSignInAccount}>
                      <Button
                        variant={signInAction().again ? "ghost" : "secondary"}
                        size={signInAction().again ? "xs" : "sm"}
                        icon={signInAction().again}
                        class={signInAction().again ? styles.accountIconBtn : parts.action}
                        disabled={!props.connected || removing() || signInAction().disabled}
                        data-account-signin={account().id}
                        aria-label={
                          signInAction().again ? `Sign in again for ${account().label}` : undefined
                        }
                        data-tooltip={signInAction().again ? "Sign in again" : undefined}
                        onClick={() => handleSignIn(account())}
                      >
                        <Show when={signInAction().again} fallback={signInAction().label}>
                          <LogIn size={14} strokeWidth={1.85} />
                        </Show>
                      </Button>
                    </Show>
                    <Button
                      variant={armed() || removing() ? "danger" : "ghost"}
                      size={armed() || removing() ? "sm" : "xs"}
                      icon={!armed() && !removing()}
                      class={!armed() && !removing() ? styles.accountIconBtn : parts.action}
                      disabled={!props.connected || removing()}
                      pending={removingSlow()}
                      data-arm={account().id}
                      data-account-remove={account().id}
                      aria-label={
                        armed() || removing()
                          ? `Confirm remove ${account().label}`
                          : `Remove ${account().label}`
                      }
                      data-tooltip={armed() || removing() ? undefined : "Remove account"}
                      onClick={() => accountRemoval.press(account().id)}
                      onBlur={accountRemoval.blur}
                    >
                      <Show
                        when={armed() || removing()}
                        fallback={<Trash size={14} strokeWidth={1.85} />}
                      >
                        Confirm remove
                      </Show>
                    </Button>
                  </div>
                </div>
              );
            }}
          </Keyed>
          <button
            type="button"
            class={list.row}
            disabled={!props.connected}
            data-add-account
            onClick={() => props.onAddAccount()}
          >
            <Plus
              size={18}
              strokeWidth={2}
              class={`${list.icon} ${styles.addIcon}`}
              aria-hidden="true"
            />
            <span class={list.body}>
              <span class={list.title}>Add account…</span>
            </span>
          </button>
        </div>
      </>
    </Show>
  );
}

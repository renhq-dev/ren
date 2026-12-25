import { createMemo, lazy, Match, Show, Switch, untrack } from "solid-js";
import ArrowUpRight from "lucide-solid/icons/arrow-up-right";
import Copy from "lucide-solid/icons/copy";
import ExternalLink from "lucide-solid/icons/external-link";
import Plus from "lucide-solid/icons/plus";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import SquareCode from "lucide-solid/icons/square-code";
import TriangleExclamationPoint from "lucide-solid/icons/triangle-exclamation-point";
import type { ApiKeyHarness } from "@ren/protocol/ren/credentials";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { describeAcpRemoval, installLinkHost } from "../../lib/harnesses/acpHarnesses";
import type { AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import {
  canToggleHarness,
  describeHarness,
  describeHarnessModels,
  isActiveHarness,
  needsHarnessTurnedOn,
  type Harness,
} from "../../lib/harnesses/harnessesAdmin";
import { getHarnessesStore, type HarnessesStore } from "../../lib/harnesses/harnessesStore";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import { Keyed } from "../../lib/keyed";
import {
  createHarnessDetailController,
  createHarnessesViewController,
} from "../../lib/settings/harnessesSettingsController";
import type { RegisterCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { evaluateAccountAuthStatus } from "../../lib/usage/accountAuth";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import { ArmedButton } from "../ui/ArmedButton";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import dialogHeader from "../ui/DialogHeader.module.css";
import { useTrailRoot, useTrailStep } from "../ui/DialogTrail";
import { EditorialCompactCard } from "../ui/EditorialCard";
import { InlineAction } from "../ui/InlineLink";
import { LazyBoundary } from "../ui/LazyBoundary";
import { LiveDot } from "../ui/LiveDot";
import list from "../ui/SettingsList.module.css";
import { Spinner } from "../ui/Spinner";
import { SplitRow } from "../ui/SplitRow";
import split from "../ui/SplitRow.module.css";
import { ErrorBanner, LoadingPane, MessagePane, PaneAction } from "../ui/States";
import { StatusDot } from "../ui/StatusDot";
import { Switch as Toggle } from "../ui/Switch";
import { AcpIcon } from "./AcpIcon";
import { AddAccountForm } from "./AddAccountForm";
import { ApiKeySection, type ApiKeyControls } from "./ApiKeySection";
import { HarnessAccountsSection } from "./HarnessAccountsSection";
import type {
  AdminSettingsProps,
  HarnessesEntryPage,
  SignInAccountRequest,
} from "./SettingsDialog";
import { AddRow, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import { glideSettingsRows, glideSplitRows } from "./settingsGlide";
import styles from "./HarnessesSettings.module.css";

const AddHarnessList = lazy(() => import("./AddHarnessList"));

function harnessIcon(harness: Harness) {
  return (
    <AcpIcon
      harnessId={harness.provider}
      label={harness.label}
      svg={harness.iconSvg}
      size={18}
      monochrome={!isActiveHarness(harness)}
      class={list.icon}
    />
  );
}

interface HarnessRowProps {
  store: HarnessesStore;
  harness: Harness;
  accountCount: number;
  connected: boolean;
  onOpen: () => void;
  onToggle: (enabled: boolean) => void;
}

function HarnessRow(props: HarnessRowProps) {
  const harnessId = () => props.harness.provider;
  const switching = () => props.store.switching().get(harnessId());
  const updating = () => props.store.phases().get(harnessId()) === "updating";
  const meta = createMemo(() =>
    describeHarness(
      props.harness,
      props.store.details().get(harnessId()),
      updating(),
      props.accountCount,
    ),
  );

  return (
    <SplitRow
      off={!canToggleHarness(props.harness)}
      data-harness={harnessId()}
      onClick={() => props.onOpen()}
      control={
        <Show when={canToggleHarness(props.harness)}>
          <Toggle
            class={split.control}
            checked={switching() ?? props.harness.enabled}
            aria-label={`${props.harness.label} enabled`}
            data-harness-switch={harnessId()}
            disabled={switching() !== undefined || updating() || !props.connected}
            onChange={(on) => props.onToggle(on)}
          />
        </Show>
      }
    >
      {harnessIcon(props.harness)}
      <span class={list.body}>
        <span class={list.title}>{props.harness.label}</span>
        <Show when={meta().text}>
          {(text) => (
            <span
              class={`${list.subtitle} ${styles.meta} ${meta().tone === "muted" ? "" : styles[meta().tone]}`}
            >
              <Show when={meta().tone === "notable"}>
                <Show when={updating()} fallback={<StatusDot tone="accent" class={styles.dot} />}>
                  <LiveDot class={styles.live} />
                </Show>
              </Show>
              {text()}
            </span>
          )}
        </Show>
      </span>
    </SplitRow>
  );
}

interface HarnessDetailProps {
  store: HarnessesStore;
  harness: Harness;
  accounts: readonly AlternateAccount[];
  usageReports: readonly UsageReportEntry[];
  connected: boolean;
  apiKeys?: Record<ApiKeyHarness, ApiKeyControls> | undefined;
  instructionsCatalog?: readonly HarnessCatalogEntry[] | undefined;
  onBack: () => void;
  onRemoved: (harnessId: string) => void;
  onToggle: (enabled: boolean) => void;
  onSignInAccount?: ((input: SignInAccountRequest) => void) | undefined;
  onAccountsChanged?: (() => void | Promise<void>) | undefined;
  onDiscardClose: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}

function HarnessDetail(props: HarnessDetailProps) {
  const ctrl = createHarnessDetailController({
    store: untrack(() => props.store),
    harness: () => props.harness,
    accounts: () => props.accounts,
    connected: () => props.connected,
    instructionsCatalog: () => props.instructionsCatalog,
    getUsageReports: () => props.usageReports,
    evaluateAuth: evaluateAccountAuthStatus,
    onRemoved: (id) => props.onRemoved(id),
    onAccountsChanged: () => props.onAccountsChanged?.(),
  });

  useTrailStep({
    label: () => props.harness.label,
    icon: () => harnessIcon(props.harness),
    back: () => props.onBack(),
  });

  return (
    <div ref={ctrl.setViewEl} class={parts.view}>
      <Show
        when={!ctrl.addingAccount()}
        fallback={
          <AddAccountForm
            harnessId={ctrl.harnessId()}
            takenDirs={ctrl.takenDirs()}
            connected={props.connected}
            onAdd={ctrl.addAccount}
            onDone={ctrl.closeAddAccount}
            onDiscardClose={props.onDiscardClose}
            onRegisterCloseGuard={props.onRegisterCloseGuard}
          />
        }
      >
        <>
          <ErrorBanner
            class={parts.banner}
            message={props.store.actionErrorFor(ctrl.harnessId())}
            onDismiss={() => props.store.dismissError()}
          />
          <SettingsScroll>
            <div class={list.list}>
              <ErrorBanner
                class={parts.listInset}
                message={ctrl.problems()}
                action="Retry"
                dismissible
                disabled={!props.connected}
                onAction={() => void props.store.refresh()}
              />
              <ErrorBanner
                class={parts.listInset}
                message={ctrl.copyError()}
                onDismiss={ctrl.clearCopyError}
              />
              <div ref={glideSettingsRows} class={list.groupCard} data-harness-card>
                <div class={list.row}>
                  <span class={list.body}>
                    <span class={list.title}>Enabled</span>
                  </span>
                  <Show
                    when={canToggleHarness(props.harness)}
                    fallback={<span class={list.state}>Install CLI to use</span>}
                  >
                    <Toggle
                      checked={ctrl.switching() ?? props.harness.enabled}
                      aria-label={`${props.harness.label} enabled`}
                      disabled={
                        ctrl.switching() !== undefined ||
                        ctrl.phase() === "updating" ||
                        !props.connected ||
                        ctrl.removing()
                      }
                      onChange={(on) => props.onToggle(on)}
                    />
                  </Show>
                </div>
                <div class={list.row} data-version-row>
                  <span class={`${list.body} ${styles.versionLabel}`}>
                    <span class={list.title}>Version</span>
                  </span>
                  <span class={`${list.state} ${styles.value}`}>
                    <span class={styles.current}>
                      {ctrl.version().next
                        ? `${ctrl.version().current} → ${ctrl.version().next}`
                        : ctrl.version().current}
                    </span>
                    <Show when={ctrl.version().note}>{(note) => <span>{note()}</span>}</Show>
                  </span>
                  <Show when={ctrl.updatable() || ctrl.phase()}>
                    <Button
                      variant="secondary"
                      size="sm"
                      class={parts.action}
                      disabled={
                        ctrl.phase() !== undefined ||
                        ctrl.switching() !== undefined ||
                        !props.connected ||
                        ctrl.removing()
                      }
                      pending={ctrl.phase() !== "updated" && ctrl.slow()}
                      done={ctrl.phase() === "updated"}
                      aria-label={`Update ${props.harness.label}`}
                      onClick={() => void props.store.update(ctrl.harnessId())}
                    >
                      Update
                    </Button>
                  </Show>
                </div>
                <Show when={ctrl.installLink()}>
                  {(href) => (
                    <a
                      class={`${list.row} ${styles.linkRow}`}
                      href={href()}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-install-link
                    >
                      <span class={list.body}>
                        <span class={list.title}>Install</span>
                        <span class={list.subtitle}>{installLinkHost(href())}</span>
                      </span>
                      <ExternalLink
                        size={14}
                        strokeWidth={1.85}
                        class={list.chevron ?? ""}
                        aria-hidden="true"
                      />
                    </a>
                  )}
                </Show>
                <Show when={describeHarnessModels(props.harness)}>
                  {(models) => (
                    <div class={list.row}>
                      <span class={list.body}>
                        <span class={list.title}>Models</span>
                      </span>
                      <span class={`${list.state} ${styles.current}`}>{models()}</span>
                    </div>
                  )}
                </Show>
                <Show when={ctrl.instructionsSummary()}>
                  {(summary) => (
                    <BaseButton
                      class={list.row}
                      data-instructions-pointer
                      onClick={() =>
                        ctrl.instructions?.open({
                          scope: "harness",
                          key: summary().parent,
                          edit: false,
                        })
                      }
                    >
                      <span class={list.body}>
                        <span class={list.title}>Instructions</span>
                        <span class={list.subtitle}>
                          {`${summary().count > 0 ? summary().count : "None"} set for ${summary().names.join(", ")}`}
                        </span>
                      </span>
                      <ArrowUpRight
                        size={14}
                        strokeWidth={1.85}
                        class={list.chevron ?? ""}
                        aria-hidden="true"
                      />
                    </BaseButton>
                  )}
                </Show>
                <div class={styles.diagnostic}>
                  <Button
                    variant="ghost"
                    size="sm"
                    class={`${parts.toolButton} ${styles.diagnosticButton}`}
                    disabled={ctrl.copy.busy() || !props.connected}
                    pending={ctrl.copy.slow()}
                    done={ctrl.copy.done()}
                    onClick={() => void ctrl.copy.start()}
                  >
                    <Copy size={14} strokeWidth={1.85} aria-hidden="true" />
                    Copy diagnostic
                  </Button>
                </div>
              </div>
              <HarnessAccountsSection
                harnessId={ctrl.harnessId()}
                accounts={props.accounts}
                usageReports={props.usageReports}
                store={props.store}
                connected={props.connected}
                hasGeminiApiKey={Boolean(props.apiKeys)}
                onSignInAccount={props.onSignInAccount}
                onAccountsChanged={props.onAccountsChanged}
                onAddAccount={() => ctrl.setAddingAccount(true)}
              />
              <Show when={props.apiKeys?.[ctrl.harnessId() as ApiKeyHarness]}>
                {(store) => (
                  <ApiKeySection
                    harness={ctrl.harnessId() as ApiKeyHarness}
                    store={store()}
                    connected={props.connected}
                  />
                )}
              </Show>
            </div>
          </SettingsScroll>
          <Show when={ctrl.removable()}>
            <DialogFooter
              notice={ctrl.removalArmed() ? describeAcpRemoval(props.harness.label) : null}
              start={
                <ArmedButton
                  disabled={
                    !props.connected ||
                    ctrl.removing() ||
                    ctrl.phase() === "updating" ||
                    ctrl.switching() !== undefined
                  }
                  pending={ctrl.removingSlow()}
                  data-remove-harness={ctrl.harnessId()}
                  confirm={ctrl.removal}
                  armKey={ctrl.harnessId()}
                  label="Remove"
                  confirmLabel="Confirm remove"
                  acting={ctrl.removing()}
                />
              }
            />
          </Show>
        </>
      </Show>
    </div>
  );
}

export function HarnessesOffWarningCard(props: {
  count: number;
  hostLabel?: string | null | undefined;
  connected: boolean;
  refreshing?: boolean | undefined;
  as?: "h2" | "h3" | undefined;
  class?: string | undefined;
  onRefresh: () => void;
}) {
  const onRefresh = createMemo(() => props.onRefresh);
  const badge = createMemo(() => `${props.count} off`);
  const detail = createMemo(() => {
    const subject = props.count === 1 ? "1 harness is" : `${props.count} harnesses are`;
    const host = props.hostLabel?.trim() || "the primary host";
    return `${subject} installed on ${host}, but turned off. Turn one on below to start threads.`;
  });
  const actions = createMemo(() => (
    <Button
      variant="secondary"
      size="sm"
      disabled={props.refreshing || !props.connected}
      pending={props.refreshing}
      onClick={() => onRefresh()()}
    >
      Refresh
    </Button>
  ));

  return (
    <EditorialCompactCard
      as={props.as ?? "h3"}
      tone="warn"
      class={props.class}
      icon={<TriangleExclamationPoint size={15} strokeWidth={1.85} aria-hidden="true" />}
      title="Turn on a harness to start threads"
      badge={badge()}
      detail={detail()}
      actions={actions()}
    />
  );
}

interface HarnessesSettingsProps extends AdminSettingsProps {
  hostLabel?: string | null;
  accounts?: readonly AlternateAccount[];
  usageReports?: readonly UsageReportEntry[];
  apiKeys?: Record<ApiKeyHarness, ApiKeyControls> | undefined;
  instructionsCatalog?: readonly HarnessCatalogEntry[] | undefined;
  entryPage?: HarnessesEntryPage | null;
  onEntryPageShown?: () => void;
  onSignInAccount?: ((input: SignInAccountRequest) => void) | undefined;
  onAccountsChanged?: () => void | Promise<void>;
  syncGlobalRegistry?: boolean;
  onOpenProfiles?: () => void;
  onRequestDialogClose: () => void;
}

interface HarnessesViewProps extends HarnessesSettingsProps {
  store: HarnessesStore;
}

function HarnessesView(props: HarnessesViewProps) {
  const store = untrack(() => props.store);
  const ctrl = createHarnessesViewController({
    store,
    accounts: () => props.accounts,
    entryPage: () => props.entryPage,
    onEntryPageShown: () => props.onEntryPageShown?.(),
    onAccountsChanged: () => props.onAccountsChanged?.(),
    getUsageReports: () => props.usageReports ?? [],
    evaluateAuth: evaluateAccountAuthStatus,
    registerCloseGuard: (guard) => props.onRegisterCloseGuard(guard),
  });

  useTrailStep({
    label: () => "Add harness",
    back: ctrl.goBack,
    when: ctrl.isAddStepActive,
    focus: false,
  });

  useTrailRoot({
    action: () => (
      <Show when={store.harnesses()}>
        <Button
          icon
          size="xs"
          variant="ghost"
          class={`${dialogHeader.iconAction} ${ctrl.refresh.busy() ? styles.refreshing : ""}`}
          disabled={ctrl.refresh.busy() || !props.connected}
          aria-label="Refresh harnesses"
          data-tooltip="Refresh harnesses"
          onClick={() => void ctrl.refresh.start()}
        >
          <Show when={ctrl.refresh.slow()} fallback={<RefreshCw size={14} strokeWidth={1.85} />}>
            <Spinner fade size={14} label="Refreshing harnesses" />
          </Show>
        </Button>
      </Show>
    ),
  });

  const renderRow = (harness: () => Harness) => (
    <HarnessRow
      store={store}
      harness={harness()}
      accountCount={
        1 + (ctrl.accountsByParent().get(harness().provider.toLowerCase())?.length ?? 0)
      }
      connected={props.connected}
      onOpen={() => ctrl.setPage({ kind: "harness", harnessId: harness().provider })}
      onToggle={(enabled) => ctrl.toggleHarness(harness().provider, enabled)}
    />
  );

  const hostPlace = () => props.hostLabel?.trim() || "the primary host";

  const harnessList = () => (
    <Show
      when={store.harnesses()}
      fallback={
        <Switch fallback={<LoadingPane label="Loading harnesses" />}>
          <Match when={store.loadError()}>
            <MessagePane error title="Couldn't load harnesses" detail={store.loadError()}>
              <PaneAction disabled={!props.connected} onClick={() => void store.retry()}>
                Retry
              </PaneAction>
            </MessagePane>
          </Match>
          <Match when={!props.connected}>
            <MessagePane title="Not connected" detail="Harnesses load once reconnected." />
          </Match>
        </Switch>
      }
    >
      <ErrorBanner
        class={parts.banner}
        message={store.actionError() ?? ctrl.loadProblem()}
        action={store.actionError() ? undefined : "Retry"}
        disabled={!props.connected}
        dismissible
        onAction={() => void store.retry()}
        onDismiss={() => store.actionError() && store.dismissError()}
      />
      <Show
        when={ctrl.listed().length > 0}
        fallback={
          <MessagePane
            icon={<SquareCode size={18} strokeWidth={1.85} aria-hidden="true" />}
            title="No harnesses"
            detail={`Install a supported CLI harness on ${hostPlace()}, then refresh.`}
          >
            <div class={styles.emptyActions}>
              <PaneAction
                primary
                class={styles.emptyAction}
                data-add-harness
                onClick={() => ctrl.setPage({ kind: "add" })}
              >
                <Plus size={15} strokeWidth={1.85} aria-hidden="true" />
                Add harness…
              </PaneAction>
              <Button
                variant="secondary"
                disabled={ctrl.refresh.busy() || !props.connected}
                pending={ctrl.refresh.slow()}
                onClick={() => void ctrl.refresh.start()}
              >
                Refresh
              </Button>
            </div>
          </MessagePane>
        }
      >
        <SettingsScroll>
          <div class={list.list}>
            <p class={parts.lead}>
              The coding CLIs ren runs on {hostPlace()}. Turn them on, keep them updated, or add
              alternate accounts.
            </p>
            <Show when={needsHarnessTurnedOn(ctrl.listed())}>
              <HarnessesOffWarningCard
                count={ctrl.disabledCount()}
                hostLabel={props.hostLabel}
                connected={props.connected}
                refreshing={ctrl.refresh.busy()}
                class={styles.offWarning}
                onRefresh={() => void ctrl.refresh.start()}
              />
            </Show>
            <div ref={glideSplitRows} class={list.groupCard} data-harness-group="installed">
              <Keyed each={ctrl.listed()} by={(h) => h.provider}>
                {renderRow}
              </Keyed>
              <AddRow
                split
                data-add-harness
                label="Add harness…"
                onClick={() => ctrl.setPage({ kind: "add" })}
              />
            </div>
            <Show when={props.onOpenProfiles}>
              <p class={parts.crossLink}>
                Reuse a model and permissions?{" "}
                <InlineAction onClick={() => props.onOpenProfiles?.()}>
                  Create a profile
                </InlineAction>
              </p>
            </Show>
          </div>
        </SettingsScroll>
      </Show>
    </Show>
  );

  return (
    <div ref={ctrl.setViewEl} class={parts.view}>
      <Switch fallback={harnessList()}>
        <Match when={ctrl.page().kind === "add"}>
          <LazyBoundary title="Couldn't load harnesses" label="Loading harnesses">
            <AddHarnessList
              store={store}
              connected={props.connected}
              hosted={ctrl.hosted()}
              query={ctrl.addQuery()}
              onQuery={ctrl.setAddQuery}
              onAdded={ctrl.showHarness}
              onOpen={(harnessId) => ctrl.setPage({ kind: "harness", harnessId, fromAdd: true })}
            />
          </LazyBoundary>
        </Match>
        <Match when={ctrl.openHarnessId()} keyed>
          {(harnessId) => {
            const initial = ctrl.find(harnessId);
            if (!initial) return null;
            return (
              <HarnessDetail
                store={store}
                harness={ctrl.find(harnessId) ?? initial}
                accounts={ctrl.accounts()}
                usageReports={props.usageReports ?? []}
                connected={props.connected}
                apiKeys={props.apiKeys}
                instructionsCatalog={props.instructionsCatalog}
                onBack={ctrl.goBack}
                onRemoved={ctrl.leaveRemoved}
                onToggle={(enabled) => void store.setEnabled(harnessId, enabled)}
                onSignInAccount={props.onSignInAccount}
                onAccountsChanged={props.onAccountsChanged}
                onDiscardClose={props.onRequestDialogClose}
                onRegisterCloseGuard={ctrl.registerDetail}
              />
            );
          }}
        </Match>
      </Switch>
    </div>
  );
}

export const warm = (client: RenDaemonClient, options?: { syncGlobalRegistry?: boolean }) =>
  getHarnessesStore(client, options).open();

export default function HarnessesSettings(props: HarnessesSettingsProps) {
  return (
    <Show when={props.client} keyed fallback={<MessagePane title="Not connected" />}>
      {(client) => (
        <HarnessesView
          {...props}
          store={getHarnessesStore(client, { syncGlobalRegistry: props.syncGlobalRegistry })}
        />
      )}
    </Show>
  );
}

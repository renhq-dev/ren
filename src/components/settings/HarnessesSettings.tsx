import { createMemo, lazy, Match, merge, Show, Switch, untrack } from "solid-js";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import Check from "@lucide/solid/icons/check";
import Copy from "@lucide/solid/icons/copy";
import ExternalLink from "@lucide/solid/icons/external-link";
import Plus from "@lucide/solid/icons/plus";
import RefreshCw from "@lucide/solid/icons/refresh-cw";
import SquareCode from "@lucide/solid/icons/square-code";
import TriangleExclamationPoint from "@lucide/solid/icons/triangle-exclamation-point";
import { API_KEY_HARNESSES, type ApiKeyHarness } from "@ren/protocol/ren/credentials";
import { describeAcpRemoval, installLinkHost } from "../../lib/harnesses/acpHarnesses";
import { i18n, t } from "../../lib/i18n/runtime";
import type { AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import {
  canToggleHarness,
  describeHarness,
  describeHarnessModels,
  isActiveHarness,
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
import { StatusDot } from "../ui/StatusDot";
import { ArmedButton } from "../ui/ArmedButton";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import dialogHeader from "../ui/DialogHeader.module.css";
import { useTrailRoot, useTrailStep } from "../ui/DialogTrail";
import { EditorialCompactCard } from "../ui/EditorialCard";
import { InlineAction } from "../ui/InlineLink";
import { Localized } from "../ui/Localized";
import { LazyBoundary } from "../shared/LazyBoundary";
import list from "../ui/SettingsList.module.css";
import { SplitRow } from "../ui/SplitRow";
import split from "../ui/SplitRow.module.css";
import { Spinner } from "../ui/Spinner";
import { ErrorBanner } from "../ui/Notice";
import { MessagePane, PaneAction } from "../ui/EmptyPane";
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
import { AddRow, OfflinePane, SettingsAsyncView, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import { glideSettingsRowsRef, glideSplitRowsRef } from "./settingsGlide";
import styles from "./HarnessesSettings.module.css";

const AddHarnessList = lazy(() => import("./AddHarnessList"));

function harnessIcon(harness: Harness) {
  return (
    <AcpIcon
      harnessId={harness.harnessId}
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
  const harnessId = () => props.harness.harnessId;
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

  const descId = () => `harness-row-desc-${harnessId()}`;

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
            aria-label={t("settings.harnesses.enabledAria", { harness: props.harness.label })}
            aria-describedby={meta().text ? descId() : undefined}
            data-harness-switch={harnessId()}
            disabled={switching() !== undefined || updating() || !props.connected}
            onChange={(on) => props.onToggle(on)}
          />
        </Show>
      }
    >
      {harnessIcon(props.harness)}
      <span class={list.body}>
        <span class={list.title} translate="no">
          {props.harness.label}
        </span>
        <Show when={meta().text}>
          {(text) => (
            <span
              id={descId()}
              class={`${list.subtitle} ${styles.meta} ${meta().tone === "muted" ? "" : styles[meta().tone]}`}
            >
              <Show when={meta().tone === "notable"}>
                <Show when={updating()} fallback={<StatusDot tone="accent" class={styles.dot} />}>
                  <StatusDot pulse="live" class={styles.live} />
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

  const apiKey = createMemo(() => {
    const id = ctrl.harnessId();
    const harness = API_KEY_HARNESSES.find((entry) => entry === id);
    return harness && props.apiKeys ? { harness, store: props.apiKeys[harness] } : null;
  });
  const hasInstalledVersion = () => {
    const inspection = props.store.details().get(ctrl.harnessId())?.installation?.inspection;
    return Boolean(inspection?.status === "installed" && inspection.version?.trim());
  };

  useTrailStep({
    label: () => props.harness.label,
    icon: () => harnessIcon(props.harness),
    back: () => props.onBack(),
  });

  return (
    <div ref={ctrl.setViewEl} class={parts.view}>
      <Show
        when={!ctrl.editor()}
        fallback={
          <Show when={ctrl.editor()}>
            {(editor) => (
              <AddAccountForm
                editor={editor()}
                onSave={props.store.saveEnvironment}
                harnessId={ctrl.harnessId()}
                takenDirs={ctrl.takenDirs()}
                connected={props.connected}
                onAdd={ctrl.addAccount}
                onDone={ctrl.closeEditor}
                onDiscardClose={props.onDiscardClose}
                onRegisterCloseGuard={props.onRegisterCloseGuard}
              />
            )}
          </Show>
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
                action={t("settings.actions.retry")}
                dismissible
                disabled={!props.connected}
                onAction={() => void props.store.refresh()}
              />
              <ErrorBanner
                class={parts.listInset}
                message={ctrl.copyError()}
                onDismiss={ctrl.clearCopyError}
              />
              <div ref={glideSettingsRowsRef()} class={list.groupCard} data-harness-card>
                <div class={list.row}>
                  <span class={list.body}>
                    <span class={list.title}>{t("settings.harnesses.enabled")}</span>
                  </span>
                  <Show
                    when={canToggleHarness(props.harness)}
                    fallback={
                      <span class={list.state}>{t("settings.harnesses.installCliToUse")}</span>
                    }
                  >
                    <Toggle
                      checked={ctrl.switching() ?? props.harness.enabled}
                      aria-label={t("settings.harnesses.enabledAria", {
                        harness: props.harness.label,
                      })}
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
                    <span class={list.title}>{t("settings.hosts.fact.version")}</span>
                  </span>
                  <span class={`${list.state} ${styles.value}`}>
                    <span
                      class={styles.current}
                      translate={hasInstalledVersion() ? "no" : undefined}
                    >
                      {ctrl.version().current}
                      <Show when={ctrl.version().next}>
                        {(next) => <span translate="no">{` → ${next()}`}</span>}
                      </Show>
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
                      aria-label={t("settings.harnesses.updateAria", {
                        harness: props.harness.label,
                      })}
                      onClick={() => void props.store.update(ctrl.harnessId())}
                    >
                      {t("settings.harnesses.update")}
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
                        <span class={list.title}>{t("settings.harnesses.install")}</span>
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
                        <span class={list.title}>{t("settings.harnesses.models")}</span>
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
                        <span class={list.title}>{t("settings.nav.instructions")}</span>
                        <span class={list.subtitle}>
                          {summary().count > 0
                            ? t("settings.harnesses.instructionsSetCount", {
                                count: summary().count,
                                names: i18n().format.list(summary().names, {
                                  type: "unit",
                                  style: "short",
                                }),
                              })
                            : t("settings.harnesses.instructionsSetNone", {
                                names: i18n().format.list(summary().names, {
                                  type: "unit",
                                  style: "short",
                                }),
                              })}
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
                <BaseButton
                  class={list.row}
                  disabled={ctrl.copy.busy() || !props.connected}
                  aria-busy={ctrl.copy.busy() ? "true" : undefined}
                  onClick={() => void ctrl.copy.start()}
                >
                  <span class={list.body}>
                    <span class={list.title}>{t("settings.harnesses.copyDiagnostic")}</span>
                  </span>
                  <span class={styles.diagnosticIcon} aria-hidden="true">
                    <Switch fallback={<Copy size={14} strokeWidth={1.85} />}>
                      <Match when={ctrl.copy.slow()}>
                        <Spinner size={14} />
                      </Match>
                      <Match when={ctrl.copy.done()}>
                        <Check size={14} strokeWidth={2} />
                      </Match>
                    </Switch>
                  </span>
                </BaseButton>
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
                onAddAccount={ctrl.openAddAccount}
                onEdit={ctrl.editEnvironment}
              />
              <Show when={apiKey()}>
                {(key) => (
                  <ApiKeySection
                    harness={key().harness}
                    store={key().store}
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
                  label={t("settings.actions.remove")}
                  confirmLabel={t("settings.actions.confirmRemove")}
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
  const badge = createMemo(() => t("settings.harnesses.offCount", { count: props.count }));
  const detail = createMemo(() => {
    const host = props.hostLabel?.trim();
    return host
      ? t("settings.harnesses.offWarning.detailNamedHost", { count: props.count, host })
      : t("settings.harnesses.offWarning.detailPrimaryHost", { count: props.count });
  });

  return (
    <EditorialCompactCard
      as={props.as ?? "h3"}
      tone="warn"
      class={props.class}
      icon={<TriangleExclamationPoint size={15} strokeWidth={1.85} aria-hidden="true" />}
      title={t("settings.harnesses.offWarning.title")}
      badge={badge()}
      detail={detail()}
      actions={
        <Button
          variant="secondary"
          size="sm"
          disabled={props.refreshing || !props.connected}
          pending={props.refreshing}
          onClick={() => onRefresh()()}
        >
          {t("settings.actions.refresh")}
        </Button>
      }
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
  const store = merge(() => props.store);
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
    label: () => t("settings.harnesses.addTitle"),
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
          class={dialogHeader.iconAction}
          disabled={ctrl.refresh.busy() || !props.connected}
          pending={ctrl.refresh.slow()}
          aria-busy={ctrl.refresh.busy() ? "true" : undefined}
          aria-label={t("settings.harnesses.refreshAria")}
          data-tooltip={t("settings.actions.refresh")}
          onClick={() => void ctrl.refresh.start()}
        >
          <RefreshCw size={14} strokeWidth={1.85} aria-hidden="true" />
        </Button>
      </Show>
    ),
  });

  const renderRow = (harness: () => Harness) => (
    <HarnessRow
      store={store}
      harness={harness()}
      accountCount={
        1 + (ctrl.accountsByParent().get(harness().harnessId.toLowerCase())?.length ?? 0)
      }
      connected={props.connected}
      onOpen={() => ctrl.setPage({ kind: "harness", harnessId: harness().harnessId })}
      onToggle={(enabled) => ctrl.toggleHarness(harness().harnessId, enabled)}
    />
  );

  const namedHost = () => props.hostLabel?.trim() || null;
  const emptyDetail = () => {
    const host = namedHost();
    return host
      ? t("settings.harnesses.emptyDetailNamedHost", { host })
      : t("settings.harnesses.emptyDetailPrimaryHost");
  };
  const leadText = () => {
    const host = namedHost();
    return host
      ? t("settings.harnesses.leadNamedHost", { host })
      : t("settings.harnesses.leadPrimaryHost");
  };

  const harnessList = () => (
    <SettingsAsyncView
      when={store.harnesses()}
      loadingLabel={t("settings.harnesses.loading")}
      connected={props.connected}
      offlineDetail={t("settings.harnesses.offlineDetail")}
      error={store.loadError()}
      errorTitle={t("settings.harnesses.loadErrorTitle")}
      retryDisabled={!props.connected}
      onRetry={() => void store.retry()}
    >
      <ErrorBanner
        class={parts.banner}
        message={store.actionError() ?? ctrl.loadProblem()}
        action={store.actionError() ? undefined : t("settings.actions.retry")}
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
            title={t("settings.harnesses.emptyTitle")}
            detail={emptyDetail()}
          >
            <div class={styles.emptyActions}>
              <PaneAction
                primary
                class={styles.emptyAction}
                data-add-harness
                onClick={() => ctrl.setPage({ kind: "add" })}
              >
                <Plus size={15} strokeWidth={1.85} aria-hidden="true" />
                {t("settings.harnesses.addEllipsis")}
              </PaneAction>
              <Button
                variant="secondary"
                disabled={ctrl.refresh.busy() || !props.connected}
                pending={ctrl.refresh.slow()}
                onClick={() => void ctrl.refresh.start()}
              >
                {t("settings.actions.refresh")}
              </Button>
            </div>
          </MessagePane>
        }
      >
        <SettingsScroll>
          <div class={list.list}>
            <p class={parts.lead}>{leadText()}</p>
            <div ref={glideSplitRowsRef()} class={list.groupCard} data-harness-group="installed">
              <Keyed each={ctrl.listed()} by={(h) => h.harnessId}>
                {renderRow}
              </Keyed>
              <AddRow
                split
                data-add-harness
                label={t("settings.harnesses.addEllipsis")}
                onClick={() => ctrl.setPage({ kind: "add" })}
              />
            </div>
            <Show when={ctrl.showOffWarning()}>
              <HarnessesOffWarningCard
                count={ctrl.disabledCount()}
                hostLabel={props.hostLabel}
                connected={props.connected}
                refreshing={ctrl.refresh.busy()}
                class={styles.offWarning}
                onRefresh={() => void ctrl.refresh.start()}
              />
            </Show>
            <Show when={props.onOpenProfiles}>
              <p class={parts.crossLink}>
                <Localized
                  id="settings.harnesses.createProfilePrompt"
                  slots={{
                    action: (label) => (
                      <InlineAction onClick={() => props.onOpenProfiles?.()}>{label}</InlineAction>
                    ),
                  }}
                />
              </p>
            </Show>
          </div>
        </SettingsScroll>
      </Show>
    </SettingsAsyncView>
  );

  return (
    <div ref={ctrl.setViewEl} class={parts.view}>
      <Switch fallback={harnessList()}>
        <Match when={ctrl.page().kind === "add"}>
          <LazyBoundary
            title={t("settings.harnesses.loadErrorTitle")}
            label={t("settings.harnesses.loading")}
          >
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
            const initial = untrack(() => ctrl.find(harnessId));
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

export default function HarnessesSettings(props: HarnessesSettingsProps) {
  return (
    <Show when={props.client} fallback={<OfflinePane />}>
      {(client) => (
        <HarnessesView
          {...props}
          store={getHarnessesStore(client(), { syncGlobalRegistry: props.syncGlobalRegistry })}
        />
      )}
    </Show>
  );
}

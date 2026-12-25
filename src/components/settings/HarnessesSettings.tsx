import {
  createEffect,
  createMemo,
  createSignal,
  lazy,
  Match,
  onCleanup,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { createAnimationFrames } from "../../lib/platform/clock";
import ArrowUpRight from "lucide-solid/icons/arrow-up-right";
import Copy from "lucide-solid/icons/copy";
import ExternalLink from "lucide-solid/icons/external-link";
import Plus from "lucide-solid/icons/plus";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import SquareCode from "lucide-solid/icons/square-code";
import TriangleExclamationPoint from "lucide-solid/icons/triangle-exclamation-point";
import {
  describeAcpRemoval,
  installLinkHost,
  type HostAddHarness,
} from "../../lib/harnesses/acpHarnesses";
import { createAction } from "../../lib/actionStatus";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { copyPendingText } from "../../lib/platform/clipboard";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { errorText } from "../../lib/errorText";
import { groupHarnessesByParent, type AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import {
  canToggleHarness,
  canUpdateHarness,
  describeHarness,
  describeHarnessModels,
  describeHarnessProblems,
  describeHarnessVersion,
  harnessInstallUrl,
  isActiveHarness,
  needsHarnessTurnedOn,
  placeHarness,
  type Harness,
} from "../../lib/harnesses/harnessesAdmin";
import { evaluateAccountAuthStatus } from "../../lib/usage/accountAuth";
import { getHarnessesStore, type HarnessesStore } from "../../lib/harnesses/harnessesStore";
import { createSettledToggles } from "../../lib/harnesses/harnessToggles";
import { harnessInstructionsSummary, parentHarnessOf } from "../../lib/settings/instructions";
import { useInstructions } from "../../lib/settings/instructionsStore";
import { usePageCloseGuard, type RegisterCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { Keyed } from "../../lib/keyed";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { createDelayedPending } from "../../lib/pending";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import dialogHeader from "../ui/DialogHeader.module.css";
import { useTrailRoot, useTrailStep } from "../ui/DialogTrail";
import { EditorialCompactCard } from "../ui/EditorialCard";
import type { ApiKeyHarness } from "@ren/protocol/ren/credentials";
import { ApiKeySection, type ApiKeyControls } from "./ApiKeySection";
import { InlineAction } from "../ui/InlineLink";
import { LazyBoundary } from "../ui/LazyBoundary";
import { LiveDot } from "../ui/LiveDot";
import list from "../ui/SettingsList.module.css";
import { Spinner } from "../ui/Spinner";
import { ErrorBanner, LoadingPane, MessagePane, PaneAction } from "../ui/States";
import { StatusDot } from "../ui/StatusDot";
import { Switch as Toggle } from "../ui/Switch";
import { AddAccountForm } from "./AddAccountForm";
import { ArmedButton } from "../ui/ArmedButton";
import { AcpIcon } from "./AcpIcon";
import { HarnessAccountsSection } from "./HarnessAccountsSection";
import { glideSettingsRows, glideSplitRows } from "./settingsGlide";
import { SplitRow } from "../ui/SplitRow";
import split from "../ui/SplitRow.module.css";
import styles from "./HarnessesSettings.module.css";
import type {
  AdminSettingsProps,
  HarnessesEntryPage,
  SignInAccountRequest,
} from "./SettingsDialog";
import { AddRow, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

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
  apiKeys?: Record<ApiKeyHarness, ApiKeyControls>;
  instructionsCatalog?: readonly HarnessCatalogEntry[];
  onBack: () => void;
  onRemoved: (harnessId: string) => void;
  onToggle: (enabled: boolean) => void;
  onSignInAccount?: (input: SignInAccountRequest) => void;
  onAccountsChanged?: () => void | Promise<void>;
  onDiscardClose: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}

function HarnessDetail(props: HarnessDetailProps) {
  const frames = createAnimationFrames();
  const harnessId = () => props.harness.provider;
  const detail = () => props.store.details().get(harnessId());
  const phase = () => props.store.phases().get(harnessId());
  const slow = createDelayedPending(() => phase() === "updating");
  const switching = () => props.store.switching().get(harnessId());
  const updatable = () => isActiveHarness(props.harness) && canUpdateHarness(detail());
  const version = createMemo(() => describeHarnessVersion(detail()));
  const problems = createMemo(
    () => describeHarnessProblems(props.harness, detail()).join("\n") || null,
  );
  const [copyError, setCopyError] = createSignal<string | null>(null);
  const [addingAccount, setAddingAccount] = createSignal(false);
  let viewEl: HTMLDivElement | undefined;
  let detailMounted = true;
  const instructions = useInstructions();
  const instructionsSummary = createMemo(() => {
    const catalog = props.instructionsCatalog;
    if (!catalog || !instructions) return null;
    return {
      parent: parentHarnessOf(harnessId()),
      ...harnessInstructionsSummary(instructions.file(), catalog, harnessId()),
    };
  });
  const removable = createMemo(() => props.store.isAcpHarness(harnessId()));
  const removing = () => props.store.removingHarness() === harnessId();
  const removingSlow = createDelayedPending(removing);
  const removal = createArmConfirm({
    targetKey: () => (props.connected && removable() ? harnessId() : null),
    onConfirm: async () => {
      const id = harnessId();
      if (await props.store.removeHarness(id, props.harness.label)) props.onRemoved(id);
    },
  });
  const removalArmed = () => removal.isArmed() || removing();
  const installLink = createMemo(() => {
    const inspection = detail()?.installation?.inspection?.status;
    const notInstalled =
      inspection !== "installed" &&
      (props.harness.status === "unavailable" || version().current === "Not installed");
    if (!notInstalled) return null;
    return harnessInstallUrl(props.harness, detail());
  });

  const copyFeedback = createCopyFeedback(() =>
    copyPendingText(props.store.diagnostic(harnessId())),
  );
  const copy = createAction(async (isCurrent) => {
    setCopyError(null);
    try {
      const copied = await copyFeedback.copy(harnessId(), "diagnostic", "Copied diagnostic");
      if (!copied && isCurrent()) setCopyError("Couldn't copy the diagnostic. Try again.");
      return copied;
    } catch (err) {
      if (isCurrent()) setCopyError(`Couldn't run the diagnostic. ${errorText(err)}`);
      return false;
    }
  });

  useTrailStep({
    label: () => props.harness.label,
    icon: () => harnessIcon(props.harness),
    back: () => props.onBack(),
  });

  const closeAddAccount = () => {
    setAddingAccount(false);
    frames.replace(() => {
      const row = viewEl?.querySelector<HTMLElement>("[data-add-account]");
      row?.focus({ preventScroll: true });
      if (row && typeof row.scrollIntoView === "function") {
        row.scrollIntoView({ block: "nearest" });
      }
    });
  };

  onCleanup(() => {
    detailMounted = false;
    props.store.clearTransientAccountStates(harnessId());
  });

  return (
    <div ref={(el) => (viewEl = el)} class={parts.view}>
      <Show
        when={!addingAccount()}
        fallback={
          <AddAccountForm
            harnessId={harnessId()}
            takenDirs={[
              props.store.defaultConfigDirs().get(harnessId().trim().toLowerCase()),
              ...props.accounts
                .filter((a) => a.parentHarnessId === harnessId())
                .map((a) => a.configDir),
            ]}
            connected={props.connected}
            onAdd={(input) =>
              props.store.addAccount(harnessId(), input, {
                sync: props.onAccountsChanged,
                getUsageReports: () => props.usageReports,
                evaluateAuth: evaluateAccountAuthStatus,
                isActive: () => detailMounted,
              })
            }
            onDone={closeAddAccount}
            onDiscardClose={props.onDiscardClose}
            onRegisterCloseGuard={props.onRegisterCloseGuard}
          />
        }
      >
        <>
          <ErrorBanner
            class={parts.banner}
            message={props.store.actionErrorFor(harnessId())}
            onDismiss={() => props.store.dismissError()}
          />
          <SettingsScroll>
            <div class={list.list}>
              <ErrorBanner
                class={parts.listInset}
                message={problems()}
                action="Retry"
                dismissible
                disabled={!props.connected}
                onAction={() => void props.store.refresh()}
              />
              <ErrorBanner
                class={parts.listInset}
                message={copyError()}
                onDismiss={() => setCopyError(null)}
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
                      checked={switching() ?? props.harness.enabled}
                      aria-label={`${props.harness.label} enabled`}
                      disabled={
                        switching() !== undefined ||
                        phase() === "updating" ||
                        !props.connected ||
                        removing()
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
                      {version().next
                        ? `${version().current} → ${version().next}`
                        : version().current}
                    </span>
                    <Show when={version().note}>{(note) => <span>{note()}</span>}</Show>
                  </span>
                  <Show when={updatable() || phase()}>
                    <Button
                      variant="secondary"
                      size="sm"
                      class={parts.action}
                      disabled={
                        phase() !== undefined ||
                        switching() !== undefined ||
                        !props.connected ||
                        removing()
                      }
                      pending={phase() !== "updated" && slow()}
                      done={phase() === "updated"}
                      aria-label={`Update ${props.harness.label}`}
                      onClick={() => void props.store.update(harnessId())}
                    >
                      Update
                    </Button>
                  </Show>
                </div>
                <Show when={installLink()}>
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
                        class={list.chevron}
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
                <Show when={instructionsSummary()}>
                  {(summary) => (
                    <BaseButton
                      class={list.row}
                      data-instructions-pointer
                      onClick={() =>
                        instructions?.open({ scope: "harness", key: summary().parent, edit: false })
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
                        class={list.chevron}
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
                    disabled={copy.busy() || !props.connected}
                    pending={copy.slow()}
                    done={copy.done()}
                    onClick={() => void copy.start()}
                  >
                    <Copy size={14} strokeWidth={1.85} aria-hidden="true" />
                    Copy diagnostic
                  </Button>
                </div>
              </div>
              <HarnessAccountsSection
                harnessId={harnessId()}
                accounts={props.accounts}
                usageReports={props.usageReports}
                store={props.store}
                connected={props.connected}
                hasGeminiApiKey={Boolean(props.apiKeys)}
                onSignInAccount={props.onSignInAccount}
                onAccountsChanged={props.onAccountsChanged}
                onAddAccount={() => setAddingAccount(true)}
              />
              <Show when={props.apiKeys?.[harnessId() as ApiKeyHarness]}>
                {(store) => (
                  <ApiKeySection
                    harness={harnessId() as ApiKeyHarness}
                    store={store()}
                    connected={props.connected}
                  />
                )}
              </Show>
            </div>
          </SettingsScroll>
          <Show when={removable()}>
            <DialogFooter
              notice={removalArmed() ? describeAcpRemoval(props.harness.label) : null}
              start={
                <ArmedButton
                  disabled={
                    !props.connected ||
                    removing() ||
                    phase() === "updating" ||
                    switching() !== undefined
                  }
                  pending={removingSlow()}
                  data-remove-harness={harnessId()}
                  confirm={removal}
                  armKey={harnessId()}
                  label="Remove"
                  confirmLabel="Confirm remove"
                  acting={removing()}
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
  hostLabel?: string | null;
  connected: boolean;
  refreshing?: boolean;
  as?: "h2" | "h3";
  class?: string;
  onRefresh: () => void;
}) {
  const onRefresh = createMemo(() => props.onRefresh);
  const badge = createMemo(() => `${props.count} off`);
  const detail = createMemo(() => {
    const subject = props.count === 1 ? "1 harness is" : `${props.count} harnesses are`;
    const host = props.hostLabel?.trim() || "this host";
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
  apiKeys?: Record<ApiKeyHarness, ApiKeyControls>;
  instructionsCatalog?: readonly HarnessCatalogEntry[];
  entryPage?: HarnessesEntryPage | null;
  onEntryPageShown?: () => void;
  onSignInAccount?: (input: SignInAccountRequest) => void;
  onAccountsChanged?: () => void | Promise<void>;
  syncGlobalRegistry?: boolean;
  onOpenProfiles?: () => void;
  onRequestDialogClose: () => void;
}

interface HarnessesViewProps extends HarnessesSettingsProps {
  store: HarnessesStore;
}

type HarnessesPage =
  | { kind: "list" }
  | { kind: "add" }
  | { kind: "harness"; harnessId: string; fromAdd?: boolean };

function HarnessesView(props: HarnessesViewProps) {
  const frames = createAnimationFrames();
  const store = untrack(() => props.store);
  const initialEntry = untrack(() => props.entryPage);
  const [page, setPage] = createSignal<HarnessesPage>(
    initialEntry ? { kind: "harness", harnessId: initialEntry.harnessId } : { kind: "list" },
  );
  const [addQuery, setAddQuery] = createSignal("");
  const refresh = createAction(async () => {
    await store.refresh();
    await props.onAccountsChanged?.();
  });
  let viewEl: HTMLDivElement | undefined;
  let viewMounted = true;

  const accounts = createMemo(() =>
    store.accountsSynced() ? store.accounts() : (props.accounts ?? store.accounts()),
  );
  const grouped = createMemo(() => groupHarnessesByParent(store.harnesses() ?? [], accounts()));
  const harnesses = () => grouped().topLevel;
  const accountsByParent = () => grouped().accountsByParent;
  const placement = (harness: Harness) =>
    placeHarness(harness, store.details().get(harness.provider));
  const listed = createMemo(() => harnesses().filter((h) => placement(h) === "list"));
  const disabledCount = createMemo(() => listed().filter((h) => !h.enabled).length);
  const hosted = createMemo<readonly HostAddHarness[]>(() =>
    harnesses().flatMap((h) => {
      const where = placement(h);
      if (where === "list") return [];
      return [
        {
          harnessId: h.provider,
          label: h.label,
          description: h.description,
          placement: where,
          installUrl: harnessInstallUrl(h, store.details().get(h.provider)),
          iconSvg: h.iconSvg,
        },
      ];
    }),
  );
  const find = (harnessId: string) => harnesses().find((h) => h.provider === harnessId);
  const isListed = (harnessId: string) => {
    const harness = find(harnessId);
    return harness !== undefined && placement(harness) === "list";
  };
  const openHarness = createMemo(() => {
    const current = page();
    return current.kind === "harness" ? (find(current.harnessId) ?? null) : null;
  });
  const openHarnessId = createMemo(() => openHarness()?.provider ?? null);
  const loadProblem = () =>
    store.loadError() ? `Couldn't load harnesses. ${store.loadError()}` : store.checkError();

  const focusInView = (selector: string, reveal = false) =>
    frames.replace(() => {
      const target = viewEl?.querySelector<HTMLElement>(selector);
      target?.focus({ preventScroll: true });
      if (reveal && target && typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ block: "nearest" });
      }
    });

  const openList = () => {
    setPage({ kind: "list" });
    setAddQuery("");
  };

  const goBack = () => {
    const from = page();
    if (from.kind === "list") return;
    if (from.kind === "add") {
      openList();
      focusInView("[data-add-harness]");
      return;
    }
    if (from.fromAdd && !isListed(from.harnessId)) {
      setPage({ kind: "add" });
      focusInView(`[data-add-row="${CSS.escape(from.harnessId)}"] [data-add-focus]`, true);
      return;
    }
    openList();
    focusInView(
      isListed(from.harnessId)
        ? `[data-harness="${CSS.escape(from.harnessId)}"]`
        : "[data-add-harness]",
      true,
    );
  };

  const showHarness = (harnessId: string) => {
    if (!isListed(harnessId)) {
      setAddQuery("");
      focusInView(`[data-add-row="${CSS.escape(harnessId)}"] [data-add-focus]`, true);
      return;
    }
    openList();
    focusInView(`[data-harness="${CSS.escape(harnessId)}"]`, true);
  };

  const leaveHarness = (from: { harnessId: string; fromAdd?: boolean }) => {
    if (from.fromAdd) {
      setPage({ kind: "add" });
      focusInView(`[data-add-row="${CSS.escape(from.harnessId)}"] [data-add-focus]`, true);
      return;
    }
    openList();
    focusInView("[data-add-harness]");
  };

  const leaveRemoved = (harnessId: string) => {
    const current = page();
    if (current.kind === "harness" && current.harnessId === harnessId) leaveHarness(current);
  };

  useTrailStep({
    label: () => "Add harness",
    back: goBack,
    when: () => {
      const current = page();
      return current.kind === "add" || (current.kind === "harness" && current.fromAdd === true);
    },
    focus: false,
  });

  const watchToggle = createSettledToggles(store.switching, (harnessIds) => {
    if (!viewEl?.contains(document.activeElement)) {
      const harnessId = harnessIds.at(-1);
      if (!harnessId) return;
      focusInView(
        isListed(harnessId)
          ? `[data-harness-switch="${CSS.escape(harnessId)}"]`
          : "[data-add-harness]",
      );
    }
  });
  const toggleHarness = (harnessId: string, enabled: boolean) => {
    void store.setEnabled(harnessId, enabled);
    watchToggle(harnessId);
  };

  createEffect(() => {
    const entry = props.entryPage;
    if (!entry) return;
    setPage({ kind: "harness", harnessId: entry.harnessId });
    props.onEntryPageShown?.();
    if (entry.verifyAccountId) {
      void store.verifyAccountSignIn(entry.harnessId, entry.verifyAccountId, {
        sync: props.onAccountsChanged,
        getUsageReports: () => props.usageReports ?? [],
        evaluateAuth: evaluateAccountAuthStatus,
        isActive: () => {
          const current = page();
          return viewMounted && current.kind === "harness" && current.harnessId === entry.harnessId;
        },
      });
    }
  });

  createEffect(() => {
    const current = page();
    if (current.kind === "harness" && store.harnesses() && !openHarness())
      untrack(() => leaveHarness(current));
  });

  const registerDetail = usePageCloseGuard((guard) => props.onRegisterCloseGuard(guard), {
    isNested: () => page().kind !== "list",
    back: () => {
      if (page().kind === "add" && addQuery()) {
        const searchEl = viewEl?.querySelector<HTMLInputElement>('input[type="search"]') ?? null;
        const clearEl = viewEl?.querySelector<HTMLElement>('button[aria-label="Clear search"]');
        const restoreSearch = Boolean(clearEl && document.activeElement === clearEl);
        setAddQuery("");
        if (restoreSearch) searchEl?.focus({ preventScroll: true });
        return;
      }
      goBack();
    },
  });
  onCleanup(() => {
    viewMounted = false;
    store.clearTransientAccountStates();
  });

  useTrailRoot({
    action: () => (
      <Show when={store.harnesses()}>
        <Button
          icon
          size="xs"
          variant="ghost"
          class={`${dialogHeader.iconAction} ${refresh.busy() ? styles.refreshing : ""}`}
          disabled={refresh.busy() || !props.connected}
          aria-label="Refresh harnesses"
          data-tooltip="Refresh harnesses"
          onClick={() => void refresh.start()}
        >
          <Show when={refresh.slow()} fallback={<RefreshCw size={14} strokeWidth={1.85} />}>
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
      accountCount={1 + (accountsByParent().get(harness().provider.toLowerCase())?.length ?? 0)}
      connected={props.connected}
      onOpen={() => setPage({ kind: "harness", harnessId: harness().provider })}
      onToggle={(enabled) => toggleHarness(harness().provider, enabled)}
    />
  );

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
        message={store.actionError() ?? loadProblem()}
        action={store.actionError() ? undefined : "Retry"}
        disabled={!props.connected}
        dismissible
        onAction={() => void store.retry()}
        onDismiss={() => store.actionError() && store.dismissError()}
      />
      <Show
        when={listed().length > 0}
        fallback={
          <MessagePane
            icon={<SquareCode size={18} strokeWidth={1.85} aria-hidden="true" />}
            title="No harnesses"
            detail="Install a supported CLI harness on this host, then refresh."
          >
            <div class={styles.emptyActions}>
              <PaneAction
                primary
                class={styles.emptyAction}
                data-add-harness
                onClick={() => setPage({ kind: "add" })}
              >
                <Plus size={15} strokeWidth={1.85} aria-hidden="true" />
                Add harness…
              </PaneAction>
              <Button
                variant="secondary"
                disabled={refresh.busy() || !props.connected}
                pending={refresh.slow()}
                onClick={() => void refresh.start()}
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
              The coding CLIs ren runs on this host. Turn them on, keep them updated, or connect
              extra accounts.
            </p>
            <Show when={needsHarnessTurnedOn(listed())}>
              <HarnessesOffWarningCard
                count={disabledCount()}
                hostLabel={props.hostLabel}
                connected={props.connected}
                refreshing={refresh.busy()}
                class={styles.offWarning}
                onRefresh={() => void refresh.start()}
              />
            </Show>
            <div ref={glideSplitRows} class={list.groupCard} data-harness-group="installed">
              <Keyed each={listed()} by={(h) => h.provider}>
                {renderRow}
              </Keyed>
              <AddRow
                split
                data-add-harness
                label="Add harness…"
                onClick={() => setPage({ kind: "add" })}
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
    <div
      ref={(el) => {
        viewEl = el;
      }}
      class={parts.view}
    >
      <Switch fallback={harnessList()}>
        <Match when={page().kind === "add"}>
          <LazyBoundary title="Couldn't load harnesses" label="Loading harnesses">
            <AddHarnessList
              store={store}
              connected={props.connected}
              hosted={hosted()}
              query={addQuery()}
              onQuery={setAddQuery}
              onAdded={showHarness}
              onOpen={(harnessId) => setPage({ kind: "harness", harnessId, fromAdd: true })}
            />
          </LazyBoundary>
        </Match>
        <Match when={openHarnessId()} keyed>
          {(harnessId) => {
            const initial = find(harnessId);
            if (!initial) return null;
            return (
              <HarnessDetail
                store={store}
                harness={find(harnessId) ?? initial}
                accounts={accounts()}
                usageReports={props.usageReports ?? []}
                connected={props.connected}
                apiKeys={props.apiKeys}
                instructionsCatalog={props.instructionsCatalog}
                onBack={goBack}
                onRemoved={leaveRemoved}
                onToggle={(enabled) => void store.setEnabled(harnessId, enabled)}
                onSignInAccount={props.onSignInAccount}
                onAccountsChanged={props.onAccountsChanged}
                onDiscardClose={props.onRequestDialogClose}
                onRegisterCloseGuard={registerDetail}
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

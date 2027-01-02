import { createMemo, Match, onCleanup, onSettled, Show, Switch } from "solid-js";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import CircleUser from "@lucide/solid/icons/circle-user";
import ExternalLink from "@lucide/solid/icons/external-link";
import Server from "@lucide/solid/icons/server";
import SquareCode from "@lucide/solid/icons/square-code";
import TriangleAlert from "@lucide/solid/icons/triangle-exclamation-point";
import { createAction } from "../../lib/actionStatus";
import { useBootGate } from "../../lib/bootBarrier";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { groupHarnessesByParent } from "../../lib/harnesses/harnessAccounts";
import type { Harness } from "../../lib/harnesses/harnessesAdmin";
import { describeHarnessSetup } from "../../lib/harnesses/harnessSetup";
import { getHarnessesStore, type HarnessesStore } from "../../lib/harnesses/harnessesStore";
import { t } from "../../lib/i18n/runtime";
import { Keyed } from "../../lib/keyed";
import { AcpIcon } from "../settings/AcpIcon";
import { glideSettingsRows, glideSplitRows } from "../settings/settingsGlide";
import { Button } from "../ui/Button";
import { DiagnosticBlock } from "../ui/Callout";
import { EditorialList, EditorialPoints, EditorialSplitCard } from "../ui/EditorialCard";
import list from "../ui/SettingsList.module.css";
import { SplitRow } from "../ui/SplitRow";
import { ErrorBanner } from "../ui/Notice";
import { LoadingPane, MessagePane } from "../ui/EmptyPane";
import { Switch as Toggle } from "../ui/Switch";
import styles from "./HarnessSetup.module.css";

function installSubtitle(command: string) {
  switch (command) {
    case "claude":
      return t("chrome.firstRun.cliClaude", { command });
    case "codex":
      return t("chrome.firstRun.cliCodex", { command });
    case "copilot":
      return t("chrome.firstRun.cliCopilot", { command });
    case "opencode":
      return t("chrome.firstRun.cliOpencode", { command });
    default:
      return null;
  }
}

export type HarnessSetupStore = Pick<
  HarnessesStore,
  | "harnesses"
  | "accounts"
  | "details"
  | "loadError"
  | "actionError"
  | "switching"
  | "dismissError"
  | "refresh"
  | "setEnabled"
>;

interface HarnessSetupProps {
  hostLabel: string | null;
  onOpenHarnesses: (opener: HTMLElement) => void;
  onOpenHarness: (harnessId: string, opener: HTMLElement) => void;
  onReady: () => void;
  as?: "h2" | "h3";
}

function HarnessToggleRow(props: {
  store: Pick<HarnessSetupStore, "switching" | "details">;
  harness: Harness;
  onToggle: (on: boolean) => void;
}) {
  const harnessId = () => props.harness.harnessId;
  const switching = () => props.store.switching().get(harnessId());
  const on = () => switching() ?? props.harness.enabled;
  const version = () => {
    const inspection = props.store.details().get(harnessId())?.installation?.inspection;
    return inspection?.status === "installed" ? inspection.version : null;
  };
  const status = () => {
    if (!on()) return version();
    if (switching() !== undefined || props.harness.status === "loading") {
      return t("chrome.firstRun.checking");
    }
    if (props.harness.status === "ready") return t("locations.harnesses.status.ready");
    if (props.harness.status === "error") {
      return props.harness.error ?? t("locations.harnesses.status.notWorking");
    }
    return t("locations.harnesses.status.unavailable");
  };
  const descId = () => `setup-harness-desc-${harnessId()}`;
  return (
    <div class={list.row}>
      <AcpIcon
        harnessId={harnessId()}
        label={props.harness.label}
        svg={props.harness.iconSvg}
        size={18}
        class={list.icon}
      />
      <span class={list.body}>
        <span class={list.title} translate="no">
          {props.harness.label}
        </span>
        <Show when={status()}>
          {(text) => (
            <span id={descId()} class={`${list.subtitle} ${styles.statusMeta}`}>
              {text()}
            </span>
          )}
        </Show>
      </span>
      <Toggle
        checked={on()}
        aria-label={t("chrome.firstRun.harnessEnabledAria", { harness: props.harness.label })}
        aria-describedby={status() ? descId() : undefined}
        disabled={switching() !== undefined}
        onChange={(next) => props.onToggle(next)}
      />
    </div>
  );
}

export function HarnessSetupView(props: HarnessSetupProps & { store: HarnessSetupStore }) {
  const state = createMemo(() =>
    describeHarnessSetup(props.store.harnesses() ?? [], props.store.details()),
  );
  const pinnedOffIds = createMemo<readonly string[] | null>((prev = null) => {
    const all = props.store.harnesses();
    if (!all) return null;
    const current = state();
    if (prev && prev.length > 0) {
      const present = new Set(all.map((harness) => harness.harnessId));
      const kept = prev.filter((id) => present.has(id));
      if (kept.length > 0) {
        if (current.kind === "off") {
          const keptSet = new Set(kept);
          const added = current.harnesses
            .map((harness) => harness.harnessId)
            .filter((id) => !keptSet.has(id));
          return added.length > 0 ? [...kept, ...added] : kept;
        }
        return kept;
      }
    }
    return current.kind === "off" ? current.harnesses.map((harness) => harness.harnessId) : null;
  });
  const off = createMemo(() => {
    const ids = pinnedOffIds();
    if (!ids) return null;
    const byId = new Map((props.store.harnesses() ?? []).map((h) => [h.harnessId, h]));
    const rows = ids
      .map((id) => byId.get(id))
      .filter((harness): harness is Harness => harness !== undefined);
    return rows.length > 0 ? rows : null;
  });
  const links = createMemo(() => {
    const current = state();
    return current.kind === "missing" ? current.links : null;
  });
  const blocked = createMemo(() => {
    const current = state();
    return current.kind === "blocked" ? current.harnesses : null;
  });
  const grouped = createMemo(() =>
    groupHarnessesByParent(props.store.harnesses() ?? [], props.store.accounts()),
  );
  const settingsHarnessId = (harnessId: string) => {
    const clean = harnessId.trim().toLowerCase();
    for (const [parentId, accounts] of grouped().accountsByParent) {
      if (!accounts.some((account) => account.id.trim().toLowerCase() === clean)) continue;
      const parent = grouped().topLevel.find(
        (harness) => harness.harnessId.trim().toLowerCase() === parentId,
      );
      if (parent) return parent.harnessId;
    }
    return harnessId;
  };
  const place = () => props.hostLabel ?? t("chrome.firstRun.primaryHostFallback");
  const check = createAction(() => props.store.refresh());
  let rootEl: HTMLDivElement | undefined;
  let turnedOn = false;

  const recheck = async (button: HTMLElement) => {
    await check.start();
    if (
      !rootEl?.isConnected ||
      (document.activeElement && document.activeElement !== document.body)
    )
      return;
    const target = button.isConnected
      ? button
      : rootEl.querySelector<HTMLElement>('button:not(:disabled):not([aria-disabled="true"])');
    target?.focus({ preventScroll: true });
  };

  onCleanup(() => {
    const active = document.activeElement;
    if (turnedOn && (!active || active === document.body || rootEl?.contains(active)))
      props.onReady();
  });

  const CheckAgain = () => (
    <Button
      variant="primary"
      disabled={check.busy()}
      pending={check.slow()}
      onClick={(e) => void recheck(e.currentTarget)}
    >
      {t("chrome.firstRun.checkAgain")}
    </Button>
  );
  const OpenHarnesses = () => (
    <Button variant="secondary" onClick={(e) => props.onOpenHarnesses(e.currentTarget)}>
      {t("chrome.firstRun.openHarnesses")}
    </Button>
  );
  const blockedTitle = (harnesses: readonly Harness[]) => {
    const only = harnesses.length === 1 ? harnesses[0] : undefined;
    return only
      ? t("chrome.firstRun.harnessNotReadyTitle", { harness: only.label })
      : t("chrome.firstRun.noHarnessReadyTitle");
  };
  const blockedDetail = (harnesses: readonly Harness[]) =>
    harnesses.length === 1
      ? t("chrome.firstRun.oneHarnessNotReadyDetail", { host: place() })
      : t("chrome.firstRun.manyHarnessesNotReadyDetail", { host: place() });

  return (
    <div ref={(el) => (rootEl = el)} class={styles.setup}>
      <Switch fallback={<LoadingPane label={t("chrome.firstRun.lookingForHarnesses")} />}>
        <Match when={props.store.harnesses() === null && props.store.loadError()}>
          {(message) => (
            <MessagePane
              class={styles.failed}
              error
              title={t("chrome.firstRun.lookForHarnessesError")}
              detail={message()}
            >
              <Button
                variant="secondary"
                class={styles.retry}
                disabled={check.busy()}
                pending={check.slow()}
                onClick={(e) => void recheck(e.currentTarget)}
              >
                {t("chrome.firstRun.retry")}
              </Button>
            </MessagePane>
          )}
        </Match>
        <Match when={props.store.harnesses() !== null && off()}>
          {(harnesses) => (
            <EditorialSplitCard
              as={props.as}
              icon={<SquareCode size={18} strokeWidth={1.85} aria-hidden="true" />}
              title={t("chrome.firstRun.turnOnTitle")}
              detail={t("chrome.firstRun.turnOnDetail", { host: place() })}
              actions={<OpenHarnesses />}
              aside={
                <EditorialList>
                  <Keyed each={harnesses()} by={(harness) => harness.harnessId}>
                    {(harness) => (
                      <HarnessToggleRow
                        store={props.store}
                        harness={harness()}
                        onToggle={(on) => {
                          turnedOn = on;
                          void props.store.setEnabled(harness().harnessId, on);
                        }}
                      />
                    )}
                  </Keyed>
                </EditorialList>
              }
            />
          )}
        </Match>
        <Match when={props.store.harnesses() !== null && links()}>
          {(entries) => (
            <EditorialSplitCard
              as={props.as}
              icon={<SquareCode size={18} strokeWidth={1.85} aria-hidden="true" />}
              class={styles.install}
              title={t("chrome.firstRun.installTitle")}
              detail={t("chrome.firstRun.installDetail", { host: place() })}
              actions={
                <>
                  <CheckAgain />
                  <OpenHarnesses />
                </>
              }
              aside={
                <EditorialList ref={glideSettingsRows}>
                  <Keyed each={entries()} by={(entry) => entry.harness.harnessId}>
                    {(entry) => (
                      <a
                        class={`${list.row} ${styles.link}`}
                        href={entry().url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <AcpIcon
                          harnessId={entry().harness.harnessId}
                          label={entry().harness.label}
                          svg={entry().harness.iconSvg}
                          size={18}
                          class={list.icon}
                        />
                        <span class={list.body}>
                          <span class={list.title}>
                            {t("chrome.firstRun.installHarness", {
                              harness: entry().harness.label,
                            })}
                          </span>
                          <Show when={installSubtitle(entry().harness.harnessId)}>
                            {(label) => (
                              <span class={list.subtitle} translate="no">
                                {label()}
                              </span>
                            )}
                          </Show>
                        </span>
                        <ExternalLink
                          size={14}
                          strokeWidth={1.85}
                          class={list.chevron ?? ""}
                          aria-hidden="true"
                        />
                      </a>
                    )}
                  </Keyed>
                </EditorialList>
              }
              asideFooter={<p class={styles.installNote}>{t("chrome.firstRun.installNote")}</p>}
            >
              <EditorialPoints
                points={[
                  {
                    icon: CircleUser,
                    title: t("chrome.firstRun.pointExistingPlansTitle"),
                    detail: t("chrome.firstRun.pointExistingPlansDetail"),
                  },
                  {
                    icon: Server,
                    title: t("chrome.firstRun.pointStaysOnHostTitle", { host: place() }),
                    detail: t("chrome.firstRun.pointStaysOnHostDetail"),
                  },
                ]}
              />
            </EditorialSplitCard>
          )}
        </Match>
        <Match when={props.store.harnesses() !== null && blocked()}>
          {(harnesses) => (
            <EditorialSplitCard
              as={props.as}
              tone="warn"
              icon={<TriangleAlert size={18} strokeWidth={1.85} aria-hidden="true" />}
              title={blockedTitle(harnesses())}
              detail={blockedDetail(harnesses())}
              actions={
                <>
                  <CheckAgain />
                  <OpenHarnesses />
                </>
              }
              aside={
                <EditorialList ref={glideSplitRows} class={styles.blockedList}>
                  <Keyed each={harnesses()} by={(harness) => harness.harnessId}>
                    {(harness) => (
                      <SplitRow
                        rowData={{ "data-blocked": "" }}
                        onClick={(e) =>
                          props.onOpenHarness(
                            settingsHarnessId(harness().harnessId),
                            e.currentTarget,
                          )
                        }
                        trailing={
                          <div class={styles.problem}>
                            <Show
                              when={harness().error}
                              fallback={
                                <p class={list.subtitle}>
                                  {t("chrome.firstRun.openHarnessesNeeds")}
                                </p>
                              }
                            >
                              {(error) => (
                                <DiagnosticBlock danger class={styles.diagnostic}>
                                  {error()}
                                </DiagnosticBlock>
                              )}
                            </Show>
                          </div>
                        }
                      >
                        <AcpIcon
                          harnessId={harness().harnessId}
                          label={harness().label}
                          svg={harness().iconSvg}
                          size={18}
                          class={list.icon}
                        />
                        <span class={list.title}>{harness().label}</span>{" "}
                        <span class={styles.blockedAction}>
                          <span>{t("chrome.firstRun.open")}</span>
                          <ChevronRight
                            size={15}
                            strokeWidth={1.85}
                            class={list.chevron ?? ""}
                            aria-hidden="true"
                          />
                        </span>
                      </SplitRow>
                    )}
                  </Keyed>
                </EditorialList>
              }
            />
          )}
        </Match>
      </Switch>
      <ErrorBanner
        class={styles.error}
        message={props.store.actionError()}
        onDismiss={() => props.store.dismissError()}
      />
    </div>
  );
}

function OpenHarnessSetup(
  props: HarnessSetupProps & {
    store: HarnessesStore;
    onMounted?: ((mounted: boolean) => void) | undefined;
  },
) {
  const onMounted = createMemo(() => props.onMounted);
  useBootGate(
    "harness-setup",
    () => props.store.harnesses() !== null || props.store.loadError() !== null,
  );
  onSettled(() => {
    onMounted()?.(true);
    const stop = props.store.open();
    return () => {
      stop();
      onMounted()?.(false);
    };
  });
  return <HarnessSetupView {...props} />;
}

export default function HarnessSetup(
  props: HarnessSetupProps & {
    client: RenDaemonClient | null;
    remote: boolean;
    onMounted?: ((mounted: boolean) => void) | undefined;
  },
) {
  return (
    <Show when={props.client} keyed>
      {(client) => (
        <OpenHarnessSetup
          {...props}
          store={getHarnessesStore(client, { syncGlobalRegistry: !props.remote })}
        />
      )}
    </Show>
  );
}

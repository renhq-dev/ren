import { createMemo, For, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import CircleUser from "lucide-solid/icons/circle-user";
import ExternalLink from "lucide-solid/icons/external-link";
import Server from "lucide-solid/icons/server";
import SquareCode from "lucide-solid/icons/square-code";
import TriangleAlert from "lucide-solid/icons/triangle-exclamation-point";
import { createAction } from "../../lib/actionStatus";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { groupHarnessesByParent } from "../../lib/harnesses/harnessAccounts";
import type { Harness } from "../../lib/harnesses/harnessesAdmin";
import { describeHarnessSetup } from "../../lib/harnesses/harnessSetup";
import { getHarnessesStore, type HarnessesStore } from "../../lib/harnesses/harnessesStore";
import { Keyed } from "../../lib/keyed";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { AcpIcon } from "../settings/AcpIcon";
import { glideSettingsRows } from "../settings/settingsGlide";
import { Button } from "../ui/Button";
import { DiagnosticBlock } from "../ui/Callout";
import { EditorialList, EditorialPoints, EditorialSplitCard } from "../ui/EditorialCard";
import list from "../ui/SettingsList.module.css";
import { ErrorBanner, LoadingPane, MessagePane } from "../ui/States";
import { Switch as Toggle } from "../ui/Switch";
import styles from "./HarnessSetup.module.css";

interface HarnessSetupProps {
  hostLabel: string | null;
  onOpenHarnesses: (opener: HTMLElement) => void;
  onOpenHarness: (harnessId: string, opener: HTMLElement) => void;
  onReady: () => void;
  as?: "h2" | "h3";
}

function HarnessToggleRow(props: {
  store: HarnessesStore;
  harness: Harness;
  onToggle: (on: boolean) => void;
}) {
  const harnessId = () => props.harness.provider;
  const switching = () => props.store.switching().get(harnessId());
  const on = () => switching() ?? props.harness.enabled;
  const version = () => {
    const inspection = props.store.details().get(harnessId())?.installation?.inspection;
    return inspection?.status === "installed" ? inspection.version : null;
  };
  const status = () => (on() ? "Checking…" : version());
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
        <span class={list.title}>{props.harness.label}</span>
        <Show when={status()}>{(text) => <span class={list.subtitle}>{text()}</span>}</Show>
      </span>
      <Toggle
        size="sm"
        checked={on()}
        aria-label={`${props.harness.label} enabled`}
        disabled={switching() !== undefined}
        onChange={(next) => props.onToggle(next)}
      />
    </div>
  );
}

export function HarnessSetupView(props: HarnessSetupProps & { store: HarnessesStore }) {
  const state = createMemo(() =>
    describeHarnessSetup(props.store.harnesses() ?? [], props.store.details()),
  );
  const off = createMemo(() => {
    const current = state();
    return current.kind === "off" ? current.harnesses : null;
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
    groupHarnessesByParent(props.store.harnesses() ?? [], props.store.accounts?.() ?? []),
  );
  const settingsHarnessId = (provider: string) => {
    const clean = provider.trim().toLowerCase();
    for (const [parentId, accounts] of grouped().accountsByParent) {
      if (!accounts.some((account) => account.id.trim().toLowerCase() === clean)) continue;
      const parent = grouped().topLevel.find(
        (harness) => harness.provider.trim().toLowerCase() === parentId,
      );
      if (parent) return parent.provider;
    }
    return provider;
  };
  const place = () => props.hostLabel ?? "this host";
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
      : rootEl.querySelector<HTMLElement>("button:not(:disabled)");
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
      Check again
    </Button>
  );
  const OpenHarnesses = () => (
    <Button variant="secondary" onClick={(e) => props.onOpenHarnesses(e.currentTarget)}>
      Open harnesses
    </Button>
  );
  const blockedTitle = (harnesses: readonly Harness[]) =>
    harnesses.length === 1 ? `${harnesses[0].label} isn't ready` : "No harness is ready";
  const blockedDetail = (harnesses: readonly Harness[]) =>
    harnesses.length === 1
      ? `ren can't use it on ${place()} yet. Fix the problem, then check again.`
      : `ren can't use any of them on ${place()} yet. Fix one, then check again.`;

  return (
    <div ref={(el) => (rootEl = el)} class={styles.setup}>
      <Switch fallback={<LoadingPane label="Looking for harnesses" />}>
        <Match when={props.store.harnesses() === null && props.store.loadError()}>
          {(message) => (
            <MessagePane
              class={styles.failed}
              error
              title="Couldn't look for harnesses"
              detail={message()}
            >
              <Button
                variant="secondary"
                class={styles.retry}
                disabled={check.busy()}
                pending={check.slow()}
                onClick={(e) => void recheck(e.currentTarget)}
              >
                Retry
              </Button>
            </MessagePane>
          )}
        </Match>
        <Match when={props.store.harnesses() !== null && off()}>
          {(harnesses) => (
            <EditorialSplitCard
              as={props.as}
              icon={<SquareCode size={18} strokeWidth={1.85} aria-hidden="true" />}
              title="Turn on a harness to start"
              detail={`Already installed on ${place()}.`}
              actions={<OpenHarnesses />}
              aside={
                <EditorialList>
                  <Keyed each={harnesses()} by={(harness) => harness.provider}>
                    {(harness) => (
                      <HarnessToggleRow
                        store={props.store}
                        harness={harness()}
                        onToggle={(on) => {
                          turnedOn = on;
                          void props.store.setEnabled(harness().provider, on);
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
              title="Install a harness to start"
              detail={`Install a coding CLI on ${place()}, sign in to it, then check again.`}
              actions={
                <>
                  <CheckAgain />
                  <OpenHarnesses />
                </>
              }
              aside={
                <Show
                  when={entries().length > 0}
                  fallback={<p>Open harnesses to see every CLI that ren works with.</p>}
                >
                  <EditorialList ref={glideSettingsRows}>
                    <For each={entries()}>
                      {(entry) => (
                        <a
                          class={`${list.row} ${styles.link}`}
                          href={entry.url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <AcpIcon
                            harnessId={entry.harness.provider}
                            label={entry.harness.label}
                            svg={entry.harness.iconSvg}
                            size={18}
                            class={list.icon}
                          />
                          <span class={list.body}>
                            <span class={list.title}>Install {entry.harness.label}</span>
                          </span>
                          <ExternalLink
                            size={14}
                            strokeWidth={1.85}
                            class={list.chevron}
                            aria-hidden="true"
                          />
                        </a>
                      )}
                    </For>
                  </EditorialList>
                </Show>
              }
            >
              <EditorialPoints
                points={[
                  {
                    icon: CircleUser,
                    title: "Uses your existing plans",
                    detail: "Sign in with the subscription or API key you already have.",
                  },
                  {
                    icon: Server,
                    title: `Stays on ${place()}`,
                    detail: "The CLI runs there, next to your files.",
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
                <EditorialList
                  ref={(el) =>
                    attachHoverGlide(el, {
                      rows: `.${styles.blocked}:has(> .${styles.blockedOpen}:hover:not(:disabled))`,
                    })
                  }
                >
                  <Keyed each={harnesses()} by={(harness) => harness.provider}>
                    {(harness) => (
                      <div class={`${list.row} ${styles.blocked}`}>
                        <button
                          type="button"
                          class={styles.blockedOpen}
                          onClick={(e) =>
                            props.onOpenHarness(
                              settingsHarnessId(harness().provider),
                              e.currentTarget,
                            )
                          }
                        >
                          <AcpIcon
                            harnessId={harness().provider}
                            label={harness().label}
                            svg={harness().iconSvg}
                            size={18}
                            class={list.icon}
                          />
                          <span class={list.title}>{harness().label}</span>{" "}
                          <span class={styles.blockedAction}>
                            <span>Open</span>
                            <ChevronRight
                              size={14}
                              strokeWidth={1.85}
                              class={list.chevron}
                              aria-hidden="true"
                            />
                          </span>
                        </button>
                        <div class={styles.problem}>
                          <Show
                            when={harness().error}
                            fallback={
                              <p class={list.subtitle}>Open harnesses to see what it needs.</p>
                            }
                          >
                            {(error) => (
                              <div class={styles.diagnostic}>
                                <DiagnosticBlock tone="danger">{error()}</DiagnosticBlock>
                              </div>
                            )}
                          </Show>
                        </div>
                      </div>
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

function OpenHarnessSetup(props: HarnessSetupProps & { store: HarnessesStore }) {
  onMount(() => onCleanup(props.store.open()));
  return <HarnessSetupView {...props} />;
}

export default function HarnessSetup(
  props: HarnessSetupProps & { client: RenDaemonClient | null; remote: boolean },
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

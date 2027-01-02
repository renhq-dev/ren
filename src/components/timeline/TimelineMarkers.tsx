import { HostRuntimeContext } from "../../lib/hostRuntime";
import type { JSX } from "@solidjs/web";
import { createMemo, Match, Show, Switch, untrack, useContext } from "solid-js";
import type { Thread } from "../../lib/daemon/domain";
import ArrowsToAxis from "@lucide/solid/icons/arrows-to-axis-horizontal";
import CircleAlert from "@lucide/solid/icons/circle-exclamation-point";
import Info from "@lucide/solid/icons/info";
import KeyRound from "@lucide/solid/icons/key-round";
import Split from "@lucide/solid/icons/split";
import TriangleAlert from "@lucide/solid/icons/triangle-exclamation-point";
import Undo2 from "@lucide/solid/icons/undo-2";
import { hostIdFromKey, isRemoteHostKey, toHostKey } from "../../lib/daemon/hostRef";
import { threadDisplayName } from "../../lib/daemon/threads";
import type { RegisteredAlternateAccount } from "../../lib/harnesses/accountRegistry";
import { t } from "../../lib/i18n/runtime";
import { formatTokenCount } from "../../lib/threads/activeWork";
import { API_KEY_ON_LABEL, formatApiKeySwitchLabel } from "../../lib/usage/apiKeyFallback";
import {
  resolveTimelineErrorCard,
  type TimelineErrorCardContent,
} from "../../lib/usage/turnFailure";
import type { ArrivalMotion } from "../../lib/timeline/arrivals";
import { resolveHarnessIdentity } from "../../lib/harnesses/harnessAccounts";
import {
  formatHarnessLabel,
  resolveHarnessBrand,
  resolveModelBrand,
  resolveModelIconLabel,
  shouldShowHarnessPrefix,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import type { ForkOrigin, HarnessSwitch, NoticeLevel } from "../../lib/timeline/timeline";
import {
  formatHarnessSwitchAriaLabel,
  resolveModelLabel,
  resolveSwitchHarnessLabel,
} from "../../lib/timeline/turnCards";
import { AccountTag, ThreadLink } from "../shared/EntityTags";
import { HarnessIcon, ModelIcon } from "../shared/BrandIcons";
import { Button } from "../ui/Button";
import { Callout, DiagnosticBlock, type CalloutTone } from "../ui/Callout";
import { EditorialCompactCard } from "../ui/EditorialCard";
import { Localized } from "../ui/Localized";
import { createArrival } from "./MessageCard";
import styles from "./TimelineRow.module.css";

interface MarkerProps {
  itemKey: string;
  arrival?: ArrivalMotion | null | undefined;
  searchActive?: boolean | undefined;
}

function Chapter(
  props: MarkerProps & {
    children: JSX.Element;
  },
) {
  const arrival = createArrival(untrack(() => props.arrival));
  return (
    <div
      class={styles.chapter}
      data-chapter=""
      data-timeline-key={props.itemKey}
      data-arrive={arrival.motion()}
      onAnimationEnd={arrival.settle}
      onAnimationCancel={arrival.settle}
    >
      {props.children}
    </div>
  );
}

function HarnessSwitchSide(props: {
  side: "from" | "to";
  harness: string;
  model: string | null;
  catalog: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly RegisteredAlternateAccount[] | undefined;
  disabledBases?: ReadonlySet<string> | undefined;
  parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
  accountTag: string | null;
}) {
  const fromIconClass = () => (props.side === "from" ? ` ${styles.ruleFromIcon}` : "");
  return (
    <span
      class={`${styles.ruleSide} ${props.side === "to" ? styles.ruleTo : ""}`}
      data-rule-side={props.side}
    >
      <HarnessIcon
        brand={resolveHarnessBrand(props.harness, props.parentHarnessByAccountId)}
        label={formatHarnessLabel(props.harness, undefined, props.parentHarnessByAccountId)}
        size={14}
        monochrome={props.side === "from"}
        class={`${styles.ruleIcon}${fromIconClass()}`}
      />
      <span class={styles.ruleText}>
        {resolveSwitchHarnessLabel(props.catalog, props.harness, {
          accounts: props.alternateAccounts,
          disabledBaseHarnesses: props.disabledBases,
          parentHarnessByAccountId: props.parentHarnessByAccountId,
        })}
      </span>
      <AccountTag label={props.accountTag} />
      <Show when={props.model}>
        {(model) => (
          <>
            <ModelIcon
              brand={resolveModelBrand(model(), props.harness, props.parentHarnessByAccountId)}
              label={resolveModelIconLabel(
                props.catalog,
                props.harness,
                model(),
                props.parentHarnessByAccountId,
              )}
              size={14}
              monochrome={props.side === "from"}
              class={`${styles.ruleIcon} ${styles.ruleModelIcon}${fromIconClass()}`}
            />
            <span class={styles.ruleText}>
              {resolveModelLabel(props.catalog, props.harness, model(), {
                parentHarnessByAccountId: props.parentHarnessByAccountId,
              })}
            </span>
          </>
        )}
      </Show>
      <Show when={props.side === "from"}>
        <span class={styles.ruleArrow} aria-hidden="true">
          →
        </span>
      </Show>
    </span>
  );
}

export function HarnessSwitchRule(
  props: MarkerProps & {
    change: HarnessSwitch;
    catalog: readonly HarnessCatalogEntry[];
    alternateAccounts?: readonly RegisteredAlternateAccount[] | undefined;
  },
) {
  const fromIdentity = createMemo(() =>
    resolveHarnessIdentity(props.change.fromHarness, props.catalog, props.alternateAccounts),
  );
  const toIdentity = createMemo(() =>
    resolveHarnessIdentity(props.change.toHarness, props.catalog, props.alternateAccounts),
  );
  const parentHarnessByAccountId = () => toIdentity().parentHarnessByAccountId;
  const disabledBases = () => toIdentity().disabledBaseHarnesses;
  const fromTag = () => fromIdentity().accountTag;
  const toTag = () => toIdentity().accountTag;
  const fromLabel = () =>
    resolveModelLabel(props.catalog, props.change.fromHarness, props.change.fromModel, {
      omitAccount: Boolean(fromTag()),
      parentHarnessByAccountId: parentHarnessByAccountId(),
    });
  const toLabel = () =>
    resolveModelLabel(props.catalog, props.change.toHarness, props.change.toModel, {
      omitAccount: Boolean(toTag()),
      parentHarnessByAccountId: parentHarnessByAccountId(),
    });
  const harnessChanged = () => props.change.fromHarness !== props.change.toHarness;
  const switchHarnessOptions = () => ({
    accounts: props.alternateAccounts,
    disabledBaseHarnesses: disabledBases(),
    parentHarnessByAccountId: parentHarnessByAccountId(),
  });
  const modelOnlyHarness = createMemo(() => {
    const { toHarness, fromModel, toModel } = props.change;
    const ambiguous =
      shouldShowHarnessPrefix(fromModel, toHarness, parentHarnessByAccountId(), props.catalog) ||
      shouldShowHarnessPrefix(toModel, toHarness, parentHarnessByAccountId(), props.catalog);
    return ambiguous
      ? resolveSwitchHarnessLabel(props.catalog, toHarness, switchHarnessOptions())
      : null;
  });
  const switchAriaLabel = () => {
    const { fromHarness, toHarness, fromModel, toModel } = props.change;
    if (!harnessChanged()) {
      const harness = modelOnlyHarness();
      const from = harness ? `${harness} / ${fromLabel()}` : fromLabel();
      return formatHarnessSwitchAriaLabel(from, null, toLabel(), toTag());
    }
    return formatHarnessSwitchAriaLabel(
      fromModel
        ? resolveModelLabel(props.catalog, fromHarness, fromModel, {
            parentHarnessByAccountId: parentHarnessByAccountId(),
          })
        : null,
      fromTag(),
      toModel
        ? resolveModelLabel(props.catalog, toHarness, toModel, {
            parentHarnessByAccountId: parentHarnessByAccountId(),
          })
        : null,
      toTag(),
      {
        from: resolveSwitchHarnessLabel(props.catalog, fromHarness, switchHarnessOptions()),
        to: resolveSwitchHarnessLabel(props.catalog, toHarness, switchHarnessOptions()),
      },
    );
  };
  const modelOnlyLabel = () => {
    const fromIcon = () => (
      <ModelIcon
        brand={resolveModelBrand(
          props.change.fromModel,
          props.change.fromHarness,
          parentHarnessByAccountId(),
        )}
        label={resolveModelIconLabel(
          props.catalog,
          props.change.fromHarness,
          props.change.fromModel,
          parentHarnessByAccountId(),
        )}
        size={14}
        monochrome
        class={`${styles.ruleIcon}${modelOnlyHarness() ? ` ${styles.ruleModelIcon}` : ""} ${styles.ruleFromIcon}`}
      />
    );
    const toIcon = () => (
      <ModelIcon
        brand={resolveModelBrand(
          props.change.toModel,
          props.change.toHarness,
          parentHarnessByAccountId(),
        )}
        label={resolveModelIconLabel(
          props.catalog,
          props.change.toHarness,
          props.change.toModel,
          parentHarnessByAccountId(),
        )}
        size={14}
        class={styles.ruleIcon}
      />
    );
    const arrow = () => (
      <span class={styles.ruleArrow} aria-hidden="true">
        →
      </span>
    );
    return (
      <Show
        when={modelOnlyHarness()}
        fallback={
          <span class={styles.ruleLabel}>
            {fromIcon()}
            <span class={styles.ruleText}>{fromLabel()}</span>
            {arrow()}
            {toIcon()}
            <span class={`${styles.ruleText} ${styles.ruleTo}`}>{toLabel()}</span>
            <AccountTag label={toTag()} />
          </span>
        }
      >
        {(harness) => (
          <span class={`${styles.ruleLabel} ${styles.ruleSwitch}`}>
            <span class={styles.ruleSide} data-rule-side="from">
              <span class={styles.ruleText}>{harness()}</span>
              {fromIcon()}
              <span class={styles.ruleText}>{fromLabel()}</span>
              {arrow()}
            </span>
            <span class={`${styles.ruleSide} ${styles.ruleTo}`} data-rule-side="to">
              {toIcon()}
              <span class={styles.ruleText}>{toLabel()}</span>
              <AccountTag label={toTag()} />
            </span>
          </span>
        )}
      </Show>
    );
  };
  const harnessLabel = () => (
    <span class={`${styles.ruleLabel} ${styles.ruleSwitch}`}>
      <HarnessSwitchSide
        side="from"
        harness={props.change.fromHarness}
        model={props.change.fromModel}
        catalog={props.catalog}
        alternateAccounts={props.alternateAccounts}
        disabledBases={disabledBases()}
        parentHarnessByAccountId={parentHarnessByAccountId()}
        accountTag={fromTag()}
      />
      <HarnessSwitchSide
        side="to"
        harness={props.change.toHarness}
        model={props.change.toModel}
        catalog={props.catalog}
        alternateAccounts={props.alternateAccounts}
        disabledBases={disabledBases()}
        parentHarnessByAccountId={parentHarnessByAccountId()}
        accountTag={toTag()}
      />
    </span>
  );
  return (
    <Chapter itemKey={props.itemKey} arrival={props.arrival}>
      <div class={styles.rule} role="separator" aria-label={switchAriaLabel()}>
        <Show when={harnessChanged()} fallback={modelOnlyLabel()}>
          {harnessLabel()}
        </Show>
      </div>
    </Chapter>
  );
}

export function CompactionRule(
  props: MarkerProps & {
    preTokens?: number | undefined;
  },
) {
  return (
    <Chapter itemKey={props.itemKey} arrival={props.arrival}>
      <div class={styles.rule}>
        <span class={styles.ruleLabel}>
          <ArrowsToAxis
            size={13}
            strokeWidth={1.85}
            class={styles.ruleIcon ?? ""}
            aria-hidden="true"
          />
          <span class={`${styles.ruleText} ${styles.ruleTo}`}>
            {t("timeline.markers.contextCompacted")}
          </span>
          <Show when={props.preTokens}>
            {(tokens) => (
              <span class={styles.ruleCount}>
                {t("timeline.markers.compactedTokens", { tokens: formatTokenCount(tokens()) })}
              </span>
            )}
          </Show>
        </span>
      </div>
    </Chapter>
  );
}

export function ApiKeyRule(
  props: MarkerProps & {
    text: string;
  },
) {
  const on = () => props.text === API_KEY_ON_LABEL || props.itemKey.endsWith(":on");
  return (
    <Chapter itemKey={props.itemKey} arrival={props.arrival}>
      <div class={styles.rule}>
        <span class={styles.ruleLabel}>
          <Show
            when={on()}
            fallback={
              <Undo2
                size={13}
                strokeWidth={1.85}
                class={styles.ruleIcon ?? ""}
                aria-hidden="true"
              />
            }
          >
            <KeyRound
              size={13}
              strokeWidth={1.85}
              class={styles.ruleIcon ?? ""}
              aria-hidden="true"
            />
          </Show>
          <span class={`${styles.ruleText} ${styles.ruleTo}`}>
            {formatApiKeySwitchLabel(props.text)}
          </span>
        </span>
      </div>
    </Chapter>
  );
}

export function ForkChapterRule(
  props: MarkerProps & {
    origin: ForkOrigin;
    threadId?: string | null | undefined;
    hostId?: string | null | undefined;
    threads?: readonly Thread[] | undefined;
  },
) {
  const primaryHostId = useContext(HostRuntimeContext).primaryHostId;
  const sameHostSource = createMemo(() => {
    const raw = props.origin.sourceAgentId?.trim();
    if (!raw) return null;
    const currentHost = props.hostId ?? null;
    if (isRemoteHostKey(raw)) {
      if (hostIdFromKey(raw) !== currentHost) return null;
      return (
        props.threads?.find(
          (thread) => !thread.archivedAt && thread.id === raw && thread.id !== props.threadId,
        ) ?? null
      );
    }
    const targetKey = toHostKey(currentHost, raw, primaryHostId());
    return (
      props.threads?.find(
        (thread) => !thread.archivedAt && thread.id === targetKey && thread.id !== props.threadId,
      ) ?? null
    );
  });
  const sourceTitle = createMemo(() => {
    const explicit = props.origin.sourceTitle?.trim();
    if (explicit) return explicit;
    const live = sameHostSource();
    return live ? threadDisplayName(live) : null;
  });
  const turnNumber = () => props.origin.turnNumber;

  const renderSource = (children: JSX.Element) => (
    <Show
      when={sameHostSource()}
      fallback={
        <span
          class={styles.ruleForkSource}
          data-tooltip={sourceTitle() ?? undefined}
          data-tooltip-overflow="true"
        >
          {children}
        </span>
      }
    >
      {(live) => (
        <ThreadLink
          class={styles.ruleForkLink}
          threadId={live().id}
          label={sourceTitle() ?? threadDisplayName(live())}
          hostId={props.hostId ?? null}
          truncate
        />
      )}
    </Show>
  );

  return (
    <Chapter itemKey={props.itemKey} arrival={props.arrival}>
      <div class={styles.rule} data-fork-chapter="">
        <span class={styles.ruleFork}>
          <Split size={13} strokeWidth={1.85} class={styles.ruleIcon ?? ""} aria-hidden="true" />
          <span class={styles.ruleForkContent}>
            <Show
              when={sourceTitle()}
              fallback={
                <span class={styles.ruleText}>
                  {(() => {
                    const turn = turnNumber();
                    return turn !== null
                      ? t("timeline.markers.forkedFromEarlierTurn", { turn })
                      : t("timeline.markers.forkedFromEarlier");
                  })()}
                </span>
              }
            >
              {(title) => (
                <Show
                  when={turnNumber()}
                  fallback={
                    <Localized
                      id="timeline.markers.forkedFrom"
                      params={{ title: title() }}
                      slots={{ source: renderSource }}
                    />
                  }
                >
                  {(turn) => (
                    <Localized
                      id="timeline.markers.forkedFromTurn"
                      params={{ title: title(), turn: turn() }}
                      slots={{ source: renderSource }}
                    />
                  )}
                </Show>
              )}
            </Show>
          </span>
        </span>
      </div>
    </Chapter>
  );
}

const NOTICE_LABEL_KEYS = {
  info: "timeline.markers.notice",
  warning: "timeline.markers.warning",
  error: "timeline.markers.error",
} as const satisfies Record<NoticeLevel, string>;

function ErrorCardContent(props: { card: TimelineErrorCardContent }) {
  const hasCode = createMemo(() => Boolean(props.card.code));
  const detail = createMemo(() => props.card.detail ?? undefined);
  return (
    <div data-search-text="">
      <EditorialCompactCard
        as="h3"
        tone="danger"
        icon={
          <span class={styles.noticeGlyph} role="img" aria-label={t(NOTICE_LABEL_KEYS.error)}>
            <CircleAlert size={15} strokeWidth={1.85} aria-hidden="true" />
          </span>
        }
        title={props.card.title}
        badge={
          hasCode() ? (
            <code class={styles.errorCode} data-search-text="" translate="no">
              {props.card.code}
            </code>
          ) : undefined
        }
        detail={detail()}
      >
        <Show when={props.card.diagnostic}>
          {(diagnostic) => <DiagnosticBlock data-search-text="">{diagnostic()}</DiagnosticBlock>}
        </Show>
      </EditorialCompactCard>
    </div>
  );
}

export function TimelineErrorCard(
  props: MarkerProps & {
    card: TimelineErrorCardContent;
  },
) {
  const arrival = createArrival(untrack(() => props.arrival));
  return (
    <div
      class={styles.notice}
      data-timeline-key={props.itemKey}
      data-selectable="true"
      data-search-match={props.searchActive ? "active" : undefined}
      data-arrive={arrival.motion()}
      onAnimationEnd={arrival.settle}
      onAnimationCancel={arrival.settle}
    >
      <ErrorCardContent card={props.card} />
    </div>
  );
}

export function TimelineNotice(
  props: MarkerProps & {
    level?: NoticeLevel | undefined;
    text: string;
    detail?: string | null | undefined;
    diagnostic?: string | null | undefined;
    code?: string | null | undefined;
  },
) {
  const arrival = createArrival(untrack(() => props.arrival));
  const level = createMemo<NoticeLevel>(() => props.level ?? "info");
  const hasStructuredError = createMemo(
    () =>
      level() === "error" &&
      Boolean(
        props.detail?.trim() ||
        props.diagnostic?.trim() ||
        props.code?.trim() ||
        props.text.includes("\n"),
      ),
  );
  const errorCard = createMemo(() =>
    hasStructuredError()
      ? resolveTimelineErrorCard({
          text: props.text,
          detail: props.detail,
          diagnostic: props.diagnostic,
          code: props.code,
        })
      : null,
  );
  const calloutTone = createMemo<CalloutTone>(() =>
    level() === "warning" ? "warn" : level() === "error" ? "danger" : "neutral",
  );
  const bannerClass = createMemo(() => (level() === "warning" ? styles.noticeWarn : undefined));

  const bodyClass = createMemo(
    () => `${styles.noticeBody} ${props.code ? styles.noticeCoded : ""}`,
  );

  return (
    <div
      class={styles.notice}
      data-timeline-key={props.itemKey}
      data-selectable="true"
      data-search-match={props.searchActive ? "active" : undefined}
      data-arrive={arrival.motion()}
      onAnimationEnd={arrival.settle}
      onAnimationCancel={arrival.settle}
    >
      <Show
        when={errorCard()}
        fallback={
          <Callout
            variant="banner"
            tone={calloutTone()}
            role={level() === "error" ? "alert" : undefined}
            class={bannerClass()}
            icon={
              <span
                class={styles.noticeGlyph}
                role="img"
                aria-label={t(NOTICE_LABEL_KEYS[level()])}
              >
                <Switch fallback={<Info size={14} strokeWidth={1.85} aria-hidden="true" />}>
                  <Match when={level() === "warning"}>
                    <TriangleAlert size={14} strokeWidth={1.85} aria-hidden="true" />
                  </Match>
                  <Match when={level() === "error"}>
                    <CircleAlert size={14} strokeWidth={1.85} aria-hidden="true" />
                  </Match>
                </Switch>
              </span>
            }
          >
            <div class={bodyClass()}>
              <span class={styles.noticeText} data-search-text="">
                {props.text}
              </span>
              <Show when={props.code}>
                {(code) => (
                  <span class={styles.noticeCode} translate="no" data-search-text="">
                    {code()}
                  </span>
                )}
              </Show>
              <Show when={props.detail}>
                {(detail) => (
                  <span class={styles.noticeDetail} data-search-text="">
                    {detail()}
                  </span>
                )}
              </Show>
            </div>
          </Callout>
        }
      >
        {(card) => <ErrorCardContent card={card()} />}
      </Show>
    </div>
  );
}

export function TimelineSignInCard(
  props: MarkerProps & {
    kind?: "sign_in" | "api_key" | undefined;
    harnessLabel: string;
    accountTag?: string | null | undefined;
    diagnostic: string;
    as?: "h2" | "h3" | undefined;
    onOpenHarnesses?: ((opener: HTMLElement) => void) | undefined;
    onSignIn?: ((opener: HTMLElement) => void) | undefined;
  },
) {
  const arrival = createArrival(untrack(() => props.arrival));
  const isApiKey = createMemo(() => props.kind === "api_key");
  const onOpenHarnesses = createMemo(() => props.onOpenHarnesses);
  const onSignIn = createMemo(() => (isApiKey() ? undefined : props.onSignIn));

  const title = createMemo(() =>
    isApiKey()
      ? t("timeline.signIn.apiKeyRejected", { harness: props.harnessLabel })
      : t("timeline.signIn.needsSignIn", { harness: props.harnessLabel }),
  );
  const detail = createMemo(() => {
    if (isApiKey()) {
      return t("timeline.signIn.apiKeyDetail");
    }
    return onSignIn() ? t("timeline.signIn.directDetail") : t("timeline.signIn.settingsDetail");
  });
  const hasActions = createMemo(() => Boolean(onOpenHarnesses() || onSignIn()));

  return (
    <div
      class={styles.notice}
      data-timeline-key={props.itemKey}
      data-sign-in-recovery={isApiKey() ? "api_key" : "sign_in"}
      data-search-match={props.searchActive ? "active" : undefined}
      data-arrive={arrival.motion()}
      onAnimationEnd={arrival.settle}
      onAnimationCancel={arrival.settle}
    >
      <EditorialCompactCard
        as={props.as ?? "h3"}
        tone="warn"
        icon={<KeyRound size={15} strokeWidth={1.85} aria-hidden="true" />}
        title={title()}
        tag={props.accountTag?.trim() ? <AccountTag label={props.accountTag} /> : undefined}
        detail={detail()}
        actions={
          hasActions() ? (
            <>
              <Show when={onOpenHarnesses()}>
                {(run) => (
                  <Button
                    variant={onSignIn() ? "secondary" : "primary"}
                    size="sm"
                    onClick={(e) => run()(e.currentTarget)}
                  >
                    {t("timeline.signIn.openHarnesses")}
                  </Button>
                )}
              </Show>
              <Show when={onSignIn()}>
                {(run) => (
                  <Button variant="primary" size="sm" onClick={(e) => run()(e.currentTarget)}>
                    {t("timeline.signIn.signIn")}
                  </Button>
                )}
              </Show>
            </>
          ) : undefined
        }
      >
        <DiagnosticBlock>{props.diagnostic}</DiagnosticBlock>
      </EditorialCompactCard>
    </div>
  );
}

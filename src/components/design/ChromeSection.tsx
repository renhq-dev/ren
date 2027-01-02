import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { observeSize } from "../../lib/motion/observeSize";
import type { Thread, Location } from "../../lib/daemon/domain";
import type { InstructionsFile } from "@ren/protocol/ren/instructions";
import type { SidebarSortMode, SidebarState } from "@ren/protocol/ren/sidebar";
import ArrowUp from "@lucide/solid/icons/arrow-up";
import ListPlus from "@lucide/solid/icons/list-plus";
import Mic from "@lucide/solid/icons/mic";
import Plus from "@lucide/solid/icons/plus";
import Settings from "@lucide/solid/icons/settings";
import Square from "@lucide/solid/icons/square";
import { createRightSidebarView } from "../../lib/git/locationGitStore";
import { WAVEFORM_BARS } from "../../lib/dictation/dictation";
import { glassSheenRef } from "../../lib/motion/glassSheen";
import { splitDraftMentions, type DraftMentionBinding } from "../../lib/composer/mentionWire";
import { findSkillTokens } from "../../lib/composer/skills";
import { resolveThreadLocation } from "../../lib/locations/location";
import { formatHarnessLabel, type HarnessCatalogEntry } from "../../lib/harnesses/models";
import { optionsToolbarMode, type OptionValues } from "../../lib/harnesses/options";
import { composerPlaceholder } from "../../lib/composer/prompts";
import { describeTransferBar, formatTransferTarget } from "../../lib/composer/pendingHarnessSwitch";
import { type HostInfo, asHostId, asHostKey } from "../../lib/daemon/hostRef";
import type { ThreadStatusKind } from "../../lib/daemon/threads";
import { t } from "../../lib/i18n/runtime";
import { isMac, shortcutKeysFor } from "../../lib/interaction/keyboardShortcuts";
import type { PrWatchRow } from "../../lib/prWatch/prWatchDetails";
import type { PrWatchStore } from "../../lib/prWatch/prWatchStore";
import type { InstructionsStore } from "../../lib/settings/instructionsStore";
import type { QuickSwitcherItem } from "../../lib/shell/quickSwitcher";
import {
  buildSidebarSections,
  deleteSidebarFolder,
  indexSidebarNodes,
  moveAndUnpinThread,
  renameSidebarFolder,
  type SidebarNode,
  type SidebarSectionKey,
} from "../../lib/sidebar/sidebar";
import type { HistoryClient } from "../../lib/threads/archiveHistory";
import { resolveStageBackTarget, type ReturnTarget } from "../../lib/threads/returnTarget";
import type { SubagentTreeModel } from "../../lib/threads/subagentTree";
import { usageApiKeyKey, usageWindowPinKey } from "../../lib/usage/usagePrefs";
import { setUsagePin, setUsageUnpinned } from "../../lib/usage/usageSidebar";
import { DictationStatus } from "../composer/DictationStatus";
import { ComposerTransferBar } from "../composer/ComposerTransferBar";
import { ContextMeter } from "../topBar/ContextMeter";
import { DictationBar, type DictationView } from "../composer/DictationBar";
import { ModelPicker } from "../composer/ModelPicker";
import { OptionButtons, OptionsPicker } from "../composer/OptionsPicker";
import { PermissionsPicker } from "../composer/PermissionsPicker";
import { ReasoningPicker } from "../composer/ReasoningPicker";
import { WAKE_PILL_RESERVE, WakePill } from "../composer/WakePill";
import { describeWakePill, type WakeTarget } from "../../lib/threads/subscriptions";
import composer from "../composer/Composer.module.css";
import slash from "../composer/SlashToken.module.css";
import { NameDialogHost } from "../shell/NameDialog";
import { RightSidebar, type RightSidebarProps } from "../rightSidebar/RightSidebar";
import panelStyles from "../rightSidebar/RightSidebarPanel.module.css";
import { QuickSwitcher } from "../sidebar/QuickSwitcher";
import { SortPicker } from "../sidebar/SortPicker";
import { ThreadList } from "../sidebar/ThreadList";
import type { ThreadActionHandlers } from "../thread/ThreadActions";
import { UsageMenu } from "../sidebar/UsageMenu";
import { RightSidebarButton, type RightSidebarButtonProps } from "../topBar/RightSidebarButton";
import chrome from "../topBar/TopChrome.module.css";
import { ThreadTitleMenu } from "../topBar/ThreadTitleMenu";
import {
  HistoryNavButtons,
  LeftSidebarToggleButton,
  NewThreadButton,
  QuickSwitcherButton,
  TerminalsButton,
} from "../topBar/topBarControls";
import { Button } from "../ui/Button";
import { InlineEmpty } from "../ui/EmptyPane";
import { Tabs } from "../ui/Tabs";
import { emptyDraftSidebarMessage } from "../../lib/locations/newThreadSidebar";
import { fakeClaudeKeyView, fakeKeyView } from "./AntigravitySpecimens";
import { HostsSpecimen } from "./HostsSpecimen";
import {
  changedFiles,
  EMPTY_SIDEBAR_ACTIVITY,
  HARNESS_CATALOG,
  SIDEBAR_STATE,
  SPECIMEN_SKILLS,
  specimenLocation,
  SPECIMEN_HARNESS_SUBAGENTS,
  specimenThread,
  STRESS_BRANCH,
  STRESS_MODEL_LABEL,
  STRESS_THREAD_TITLE,
  TOOLBAR_OPTIONS,
  USAGE_CLAUDE_REPORT_ID,
  USAGE_ALTERNATE_ACCOUNTS,
  USAGE_REPORTS,
} from "./fixtures";
import { Caption, Section, Specimen, specimenSettings, useCopy, WidthFrame } from "./Specimen";
import s from "./Specimen.module.css";
import appStyles from "../../App.module.css";
import styles from "./ChromeSection.module.css";

const CLOSED_POPOVER: RightSidebarButtonProps["layout"] = {
  barPopover: () => null,
  barPopoverMotion: () => undefined,
  barPopoverByKeyboard: () => false,
  barPopoverReturnFocus: () => null,
  setBarPopoverOpen: () => {},
};

const EMPTY_SIDEBAR: RightSidebarButtonProps["rightSidebar"] = {
  activity: EMPTY_SIDEBAR_ACTIVITY,
  draft: () => null,
  draftTarget: () => null,
  host: () => null,
  remote: () => false,
  view: {
    location: () => null,
    isGit: () => false,
    baseRef: () => null,
    changes: () => ({ kind: "clean" }),
    error: () => null,
    retry: () => {},
  },
};

const SPECIMEN_SIDEBAR_ACTIONS = {
  onOpenSubagent: () => {},
  onOpenGit: () => {},
  onOpenFiles: () => {},
};

const RIGHT_SIDEBAR_MODES = [
  { id: "thread", label: "Thread" },
  { id: "remote", label: "Remote" },
  { id: "draft", label: "Empty draft" },
];

const OPTION_COUNTS = [
  { id: "0", label: "None" },
  { id: "1", label: "1" },
  { id: "2", label: "2" },
  { id: "3", label: "3" },
  { id: "4", label: "4" },
];

const PANE_STATES = [
  { id: "closed", label: "Panes closed" },
  { id: "open", label: "Panes open" },
];

const STAGE_BAR_CONTEXTS = [
  { id: "subagent", label: "Subagent" },
  { id: "link", label: "From link" },
  { id: "thread", label: "Thread" },
];

const TERMINAL_BADGES = [
  { id: "none", label: "None" },
  { id: "open", label: "Open" },
];

const USAGE_PIN_COUNTS = [
  { id: "2", label: "2" },
  { id: "3", label: "3" },
  { id: "4", label: "4" },
];

const USAGE_PINS: Record<string, string[] | undefined> = {
  "2": [
    usageWindowPinKey(USAGE_CLAUDE_REPORT_ID, "weekly"),
    usageApiKeyKey(USAGE_CLAUDE_REPORT_ID),
    usageWindowPinKey("codex:1", "weekly"),
    usageApiKeyKey("antigravity:1"),
  ],
  "3": [
    usageWindowPinKey(USAGE_CLAUDE_REPORT_ID, "weekly"),
    usageApiKeyKey(USAGE_CLAUDE_REPORT_ID),
    usageWindowPinKey("codex:1", "weekly"),
    usageWindowPinKey("antigravity:1", "gemini-weekly"),
    usageApiKeyKey("antigravity:1"),
  ],
};

const API_KEY_STATES = [
  { id: "none", label: "No key" },
  { id: "subscription", label: "Subscription" },
  { id: "key", label: "API key" },
];

const RUN_STATES = [
  { id: "idle", label: "Idle" },
  { id: "running", label: "Running" },
];

const WAKE_STATES = [
  { id: "none", label: "None" },
  { id: "one", label: "One" },
  { id: "many", label: "Many" },
];

const WAKE_TARGETS: Record<string, WakeTarget[]> = {
  none: [],
  one: [{ threadId: asHostKey("specimen-parent"), name: "Release captain" }],
  many: [
    { threadId: asHostKey("specimen-parent"), name: "Release captain" },
    { threadId: asHostKey("specimen-watcher"), name: "Nightly watcher" },
  ],
};

const CONTEXT_STATES = [
  { id: "none", label: "None" },
  { id: "45", label: "45%" },
  { id: "78", label: "78%" },
  { id: "93", label: "93%" },
];

const COMPOSER_STATES = [
  { id: "default", label: "Default" },
  { id: "applying", label: "Applying" },
  { id: "pending", label: "Pending switch" },
  { id: "unresolved", label: "Choose permissions" },
  { id: "executing", label: "Switching" },
];

const DICTATION_PHASES = [
  { id: "recording" as const, label: "Recording" },
  { id: "transcribing" as const, label: "Transcribing" },
];

const DICTATION_DRAFTS = [
  { id: "empty", label: "Empty" },
  { id: "text", label: "Draft" },
  { id: "live", label: "Live words" },
];

const DICTATION_DRAFT_TEXT = "Tighten the radius ladder so the composer corners stay concentric,";
const DICTATION_LIVE_WORDS = "and keep the toolbar circles in their slots";
const STATIC_WAVEFORM = Array.from({ length: WAVEFORM_BARS }, (_, i) => {
  const swell = 0.5 + 0.5 * Math.sin(i / 7);
  const grain = 0.5 + 0.5 * Math.sin(i * 2.3) * Math.cos(i * 0.9);
  return Math.max(0, Math.min(1, swell * 0.55 + grain * 0.45 - 0.08));
});

function ComposerDictationSpecimen() {
  const [phase, setPhase] = createSignal<"recording" | "transcribing">("recording");
  const [draft, setDraft] = createSignal("empty");

  const listening = createMemo(() => draft() === "empty");
  const view = createMemo((): DictationView => ({
    phase: phase(),
    live: false,
    listening: listening(),
    seconds: 12,
    waveform: STATIC_WAVEFORM,
  }));
  const text = () => (draft() === "empty" ? "" : DICTATION_DRAFT_TEXT);
  const spoken = () => (draft() === "live" ? DICTATION_LIVE_WORDS : "");

  return (
    <div class={s.stack}>
      <div class={styles.composerControls}>
        <div class={s.labeled}>
          <Caption>dictation</Caption>
          <Tabs
            variant="rail"
            aria-label="Dictation"
            items={DICTATION_PHASES}
            value={phase()}
            onChange={setPhase}
          />
        </div>
        <div class={s.labeled}>
          <Caption>draft</Caption>
          <Tabs
            variant="rail"
            aria-label="Draft"
            items={DICTATION_DRAFTS}
            value={draft()}
            onChange={setDraft}
          />
        </div>
      </div>
      <WidthFrame>
        <div class={styles.composerStage}>
          <div class={composer.column}>
            <form
              class={`${composer.card} ${composer.cardDisabled}`}
              data-dictation={phase()}
              onSubmit={(e) => e.preventDefault()}
            >
              <span class={composer.cardGlass} aria-hidden="true" />
              <div class={composer.body}>
                <div class={composer.inputWrap}>
                  <div class={`${composer.input} ${composer.dictationLayer}`}>
                    {text() ? `${text()} ` : ""}
                    <span class={composer.dictationSpoken}>{spoken()}</span>
                    <span
                      class={`${composer.dictationCaret} ${
                        phase() === "transcribing" ? composer.dictationCaretHidden : ""
                      }`}
                      aria-hidden="true"
                    />
                    <Show when={listening()}>
                      <DictationStatus transcribing={phase() === "transcribing"} />
                      <span
                        class={`${composer.dictationHint} ${
                          phase() === "transcribing" ? composer.dictationHintHidden : ""
                        }`}
                        aria-hidden="true"
                      >
                        Listening…
                      </span>
                    </Show>
                    {"\u200b"}
                  </div>
                </div>
              </div>
              <div class={composer.controls}>
                <DictationBar
                  view={view()}
                  sessionKey="specimen"
                  shouldFocusFinish={() => false}
                  onDiscard={() => setPhase("recording")}
                  onFinish={() => setPhase("transcribing")}
                />
              </div>
            </form>
          </div>
        </div>
      </WidthFrame>
    </div>
  );
}

const TOKEN_MENTION = "@Fix login";

const TOKEN_DRAFTS = [
  "/review then ask @Fix login to run /my-yeet.",
  "Once the scene fix lands, ask @Fix login to check every nested corner, then run /my-panel on the diff and /my-yeet it to main if the phone pass on /Users/sam/ren is clean.",
];

function mentionBindings(text: string): DraftMentionBinding[] {
  const start = text.indexOf(TOKEN_MENTION);
  if (start < 0) return [];
  return [
    {
      start,
      end: start + TOKEN_MENTION.length,
      label: "Fix login",
      threadId: "0f9e8d7c-1111-4000-8000-000000000001",
    },
  ];
}

function ComposerTokenField(props: { initial: string }) {
  const [text, setText] = createSignal(untrack(() => props.initial));
  let layerEl: HTMLDivElement | undefined;
  const segments = createMemo(() => {
    const value = text();
    const bindings = mentionBindings(value);
    const slashes = findSkillTokens(value, SPECIMEN_SKILLS, bindings);
    return splitDraftMentions(value, bindings, slashes);
  });
  const segmentClass = (seg: { mention?: unknown; slash?: unknown }) =>
    seg.mention ? composer.mention : seg.slash ? slash.slash : undefined;

  return (
    <form class={composer.card} onSubmit={(e) => e.preventDefault()}>
      <span class={composer.cardGlass} aria-hidden="true" />
      <div class={composer.body}>
        <div class={composer.inputWrap}>
          <div class={`${composer.input} ${composer.inputSizer}`} aria-hidden="true">
            {`${text()}\u200b`}
          </div>
          <div
            ref={(el) => {
              layerEl = el;
            }}
            class={`${composer.input} ${composer.mentionLayer}`}
            aria-hidden="true"
          >
            <For keyed={false} each={segments()}>
              {(seg) => <span class={segmentClass(seg())}>{seg().text}</span>}
            </For>
            {"\u200b"}
          </div>
          <textarea
            class={`${composer.input} ${composer.inputField} ${composer.inputLayered}`}
            rows={1}
            value={text()}
            aria-label="Message"
            onInput={(e) => setText(e.currentTarget.value)}
            onScroll={(e) => {
              if (layerEl) layerEl.scrollTop = e.currentTarget.scrollTop;
            }}
          />
        </div>
      </div>
    </form>
  );
}

function ComposerTokensSpecimen() {
  return (
    <WidthFrame>
      <div class={styles.composerStage}>
        <div class={composer.column}>
          <div class={styles.tokenStack}>
            <For each={TOKEN_DRAFTS}>{(draft) => <ComposerTokenField initial={draft} />}</For>
          </div>
        </div>
      </div>
    </WidthFrame>
  );
}

function withStressLabel(catalog: readonly HarnessCatalogEntry[]): HarnessCatalogEntry[] {
  return catalog.map((entry, index) =>
    index === 0
      ? {
          ...entry,
          models: entry.models.map((m, i) => (i === 0 ? { ...m, label: STRESS_MODEL_LABEL } : m)),
        }
      : entry,
  );
}

function ThreadHeaderSpecimen() {
  const copy = useCopy();
  const { phone } = specimenSettings;
  const [open, setOpen] = createSignal(false);
  const [sidebar, setSidebar] = createSignal<SidebarState>(SIDEBAR_STATE);
  const thread = createMemo(() =>
    specimenThread(copy("Tighten the radius ladder", STRESS_THREAD_TITLE)),
  );
  const toggleIn = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  const actions: ThreadActionHandlers = {
    rename: async () => {},
    togglePin: (id) => setSidebar((prev) => ({ ...prev, pinnedIds: toggleIn(prev.pinnedIds, id) })),
    setUnread: (id, unread) =>
      setSidebar((prev) => ({
        ...prev,
        unreadIds: unread ? [...prev.unreadIds, id] : prev.unreadIds.filter((x) => x !== id),
      })),
    moveToFolder: (id, folderId) => setSidebar((prev) => moveAndUnpinThread(prev, id, folderId)),
    createFolder: () => {},
    dismissFailed: () => {},
    isConnected: () => true,
    powerState: () => null,
    runPower: async () => true,
    clearPowerError: () => {},
    registerPowerMenu: () => () => {},
  };

  const [panes, setPanes] = createSignal("closed");
  const [context, setContext] = createSignal("subagent");
  const [badge, setBadge] = createSignal("open");
  const [contextState, setContextState] = createSignal("45");
  const [contextOpen, setContextOpen] = createSignal(false);
  const contextUsage = createMemo(() =>
    contextState() === "none"
      ? null
      : {
          contextWindowMaxTokens: 200_000,
          contextWindowUsedTokens: Number(contextState()) * 2_000,
        },
  );
  const closed = () => panes() === "closed" || phone();
  const isSubagent = () => context() === "subagent";
  const parentTitle = createMemo(() => (isSubagent() ? "Release captain" : null));
  const rawReturnTarget = createMemo<ReturnTarget | null>(() => {
    const current = context();
    if (current === "subagent") {
      return { id: "specimen-parent", title: "Release captain", source: "parent" };
    }
    if (current === "link") {
      return { id: "specimen-origin", title: "Release captain", source: "origin" };
    }
    return null;
  });
  const backTarget = createMemo(() =>
    resolveStageBackTarget({
      returnTarget: rawReturnTarget(),
      isSubagent: isSubagent(),
      rightSidebarSlot: !closed(),
      isMobile: phone(),
    }),
  );
  const hasTerminals = () => badge() === "open";
  const togglePanes = () => setPanes((current) => (current === "closed" ? "open" : "closed"));
  const specimenLayout = { ...CLOSED_POPOVER, toggleLeftSidebar: togglePanes };
  const specimenNavigation = { openNewThread: () => {} };

  return (
    <div class={s.stack}>
      <div class={s.row}>
        <Tabs
          variant="rail"
          aria-label="Panes"
          items={PANE_STATES}
          value={panes()}
          onChange={setPanes}
        />
        <Tabs
          variant="rail"
          aria-label="Stage thread"
          items={STAGE_BAR_CONTEXTS}
          value={context()}
          onChange={setContext}
        />
        <Tabs
          variant="rail"
          aria-label="Terminals badge"
          items={TERMINAL_BADGES}
          value={badge()}
          onChange={setBadge}
        />
        <Tabs
          variant="rail"
          aria-label="Context usage"
          items={CONTEXT_STATES}
          value={contextState()}
          onChange={setContextState}
        />
      </div>
      <WidthFrame>
        <div class={styles.shell}>
          <Show when={!closed()}>
            <div class={styles.paneSlice}>
              <LeftSidebarToggleButton layout={specimenLayout} open />
            </div>
            <div class={`${appStyles.resizer} ${styles.resizer}`} aria-hidden="true">
              <span
                ref={glassSheenRef({ rail: true })}
                class={appStyles.railGlint}
                data-side="left"
                aria-hidden="true"
              >
                <span class={appStyles.railGlintBeam} />
              </span>
            </div>
          </Show>
          <div class={styles.mainWrap}>
            <div class={styles.main}>
              <header class={styles.topBar} data-start={closed() ? "" : undefined}>
                <Show when={closed()}>
                  <div class={styles.barStart}>
                    <Show
                      when={!phone()}
                      fallback={
                        <div class={`${chrome.glass} ${chrome.joined} ${chrome.frosted}`}>
                          <span class={chrome.pillSurface} aria-hidden="true">
                            <span ref={glassSheenRef()} class={chrome.pillRim} />
                          </span>
                          <LeftSidebarToggleButton layout={specimenLayout} open={false} />
                          <Show when={!backTarget()}>
                            <NewThreadButton navigation={specimenNavigation} />
                          </Show>
                        </div>
                      }
                    >
                      <div class={`${chrome.glass} ${chrome.frosted}`} data-collapsed="">
                        <span class={chrome.pillSurface} aria-hidden="true">
                          <span ref={glassSheenRef()} class={chrome.pillRim} />
                        </span>
                        <LeftSidebarToggleButton layout={specimenLayout} open={false} />
                      </div>
                      <div class={`${chrome.glass} ${chrome.frosted}`} data-collapsed="">
                        <span class={chrome.pillSurface} aria-hidden="true">
                          <span ref={glassSheenRef()} class={chrome.pillRim} />
                        </span>
                        <QuickSwitcherButton onOpen={() => {}} />
                        <NewThreadButton navigation={specimenNavigation} />
                      </div>
                    </Show>
                  </div>
                </Show>
                <div class={styles.barTitle}>
                  <Show when={!phone()}>
                    <HistoryNavButtons
                      backTarget={{ kind: "thread", id: "specimen-prev", title: "Auth refactor" }}
                      forwardTarget={null}
                      currentThreadId={thread().id}
                      onBack={() => {}}
                      onForward={() => {}}
                      class={appStyles.barHistory}
                      buttonClass={appStyles.barHistoryButton}
                    />
                  </Show>
                  <ThreadTitleMenu
                    thread={thread()}
                    projectLabel="ren"
                    isSubagent={isSubagent()}
                    parentId={isSubagent() ? "specimen-parent" : null}
                    parentTitle={parentTitle()}
                    isMobile={phone()}
                    returnTarget={backTarget()}
                    onReturn={() => setOpen(false)}
                    onOpenParent={!phone() ? () => setOpen(false) : undefined}
                    sidebarState={sidebar()}
                    actions={actions}
                    onFindInThread={() => setOpen(false)}
                    open={open()}
                    onOpenChange={(next) => {
                      setOpen(next);
                      if (next) setContextOpen(false);
                    }}
                  />
                </div>
                <div class={styles.barEnd}>
                  <div class={styles.barContext}>
                    <ContextMeter
                      lastUsage={contextUsage()}
                      open={contextOpen()}
                      onOpenChange={(next) => {
                        setContextOpen(next);
                        if (next) setOpen(false);
                      }}
                    />
                  </div>
                  <Show when={closed()}>
                    <Show
                      when={!phone()}
                      fallback={
                        <div class={`${chrome.glass} ${chrome.joined} ${chrome.frosted}`}>
                          <span class={chrome.pillSurface} aria-hidden="true">
                            <span ref={glassSheenRef()} class={chrome.pillRim} />
                          </span>
                          <TerminalsButton hasTerminals={hasTerminals()} onOpen={() => {}} />
                          <RightSidebarButton
                            layout={specimenLayout}
                            thread={thread()}
                            rightSidebar={EMPTY_SIDEBAR}
                            held={false}
                            sameWorktreeThreads={[]}
                            docked={false}
                            onToggle={togglePanes}
                            actions={SPECIMEN_SIDEBAR_ACTIONS}
                          />
                        </div>
                      }
                    >
                      <div class={`${chrome.glass} ${chrome.frosted}`} data-collapsed="">
                        <span class={chrome.pillSurface} aria-hidden="true">
                          <span ref={glassSheenRef()} class={chrome.pillRim} />
                        </span>
                        <TerminalsButton hasTerminals={hasTerminals()} onOpen={() => {}} />
                      </div>
                      <div class={`${chrome.glass} ${chrome.frosted}`} data-collapsed="">
                        <span class={chrome.pillSurface} aria-hidden="true">
                          <span ref={glassSheenRef()} class={chrome.pillRim} />
                        </span>
                        <RightSidebarButton
                          layout={specimenLayout}
                          thread={thread()}
                          rightSidebar={EMPTY_SIDEBAR}
                          held={false}
                          sameWorktreeThreads={[]}
                          docked={false}
                          onToggle={togglePanes}
                          actions={SPECIMEN_SIDEBAR_ACTIONS}
                        />
                      </div>
                    </Show>
                  </Show>
                </div>
              </header>
              <div class={styles.stageLines} aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
            </div>
          </div>
          <Show when={!closed()}>
            <div class={`${appStyles.resizer} ${styles.resizer}`} aria-hidden="true">
              <span
                ref={glassSheenRef({ rail: true })}
                class={appStyles.railGlint}
                data-side="right"
                aria-hidden="true"
              >
                <span class={appStyles.railGlintBeam} />
              </span>
            </div>
            <div class={`${styles.paneSlice} ${styles.paneSliceEnd}`}>
              <TerminalsButton hasTerminals={hasTerminals()} onOpen={() => {}} />
              <RightSidebarButton
                layout={specimenLayout}
                thread={thread()}
                rightSidebar={EMPTY_SIDEBAR}
                held={false}
                sameWorktreeThreads={[]}
                docked
                onToggle={togglePanes}
                actions={SPECIMEN_SIDEBAR_ACTIONS}
              />
            </div>
          </Show>
        </div>
      </WidthFrame>
      <NameDialogHost sheet={phone()} />
    </div>
  );
}

const LEFT_SIDEBAR_INITIAL_STATE: SidebarState = {
  ...SIDEBAR_STATE,
  pinnedIds: ["specimen-ls-pinned-1", "specimen-ls-pinned-2"],
  unreadIds: ["specimen-ls-inbox-1"],
  agentFolders: {
    "specimen-ls-design-1": "f-design",
    "specimen-ls-design-2": "f-design",
    "specimen-ls-release-1": "f-release",
  },
  sortMode: "attention",
};

function makeLeftSidebarThread(
  id: string,
  title: string,
  options: {
    status?: "idle" | "running" | "error";
    provider?: string;
    model?: string;
    requiresAttention?: boolean;
    updatedAt: string;
  },
): Thread {
  return {
    ...specimenThread(title),
    id,
    status: options.status ?? "idle",
    provider: options.provider ?? "claude",
    model: options.model ?? "claude-opus-4-1",
    requiresAttention: options.requiresAttention ?? false,
    pendingPermissions: [],
    updatedAt: options.updatedAt,
    createdAt: options.updatedAt,
  };
}

function LeftSidebarSpecimen() {
  const copy = useCopy();
  const { phone } = specimenSettings;
  const [sidebarState, setSidebarState] = createSignal<SidebarState>(LEFT_SIDEBAR_INITIAL_STATE);
  const [selectedId, setSelectedId] = createSignal<string | null>("specimen-ls-design-1");
  const [collapsedFolders, setCollapsedFolders] = createSignal<Record<string, boolean>>({});
  const [collapsedSections, setCollapsedSections] = createSignal<
    Partial<Record<SidebarSectionKey, boolean>>
  >({});

  const threads = createMemo<Thread[]>(() => [
    makeLeftSidebarThread(
      "specimen-ls-pinned-1",
      copy("Sync workbench specimens", STRESS_THREAD_TITLE),
      {
        status: "running",
        provider: "claude",
        model: "claude-opus-4-1",
        updatedAt: "2026-12-26T12:15:00.000Z",
      },
    ),
    makeLeftSidebarThread("specimen-ls-pinned-2", "Approve release checklist", {
      status: "idle",
      provider: "codex",
      model: "gpt-5-codex",
      requiresAttention: true,
      updatedAt: "2026-12-26T12:10:00.000Z",
    }),
    makeLeftSidebarThread("specimen-ls-design-1", "Tighten the radius ladder", {
      status: "idle",
      provider: "claude",
      model: "claude-sonnet-4-5",
      updatedAt: "2026-12-26T11:50:00.000Z",
    }),
    makeLeftSidebarThread("specimen-ls-design-2", "Audit Slate neutral tokens", {
      status: "idle",
      provider: "gemini",
      model: "gemini-2.5-pro",
      updatedAt: "2026-12-26T11:20:00.000Z",
    }),
    makeLeftSidebarThread("specimen-ls-release-1", "Cut 0.3.0 desktop build", {
      status: "running",
      provider: "codex",
      model: "gpt-5-codex",
      updatedAt: "2026-12-26T12:05:00.000Z",
    }),
    makeLeftSidebarThread("specimen-ls-inbox-1", "Review right-sidebar contract", {
      status: "idle",
      provider: "claude",
      model: "claude-opus-4-1",
      updatedAt: "2026-12-26T11:40:00.000Z",
    }),
    makeLeftSidebarThread("specimen-ls-inbox-2", "Investigate WebKit backdrop fallback", {
      status: "error",
      provider: "claude",
      model: "claude-opus-4-1",
      updatedAt: "2026-12-26T10:30:00.000Z",
    }),
  ]);

  const built = createMemo(() => buildSidebarSections(threads(), [], sidebarState()));
  const nodeById = createMemo(() => indexSidebarNodes(built()));
  const toggleIn = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  const actions: ThreadActionHandlers = {
    rename: async () => {},
    togglePin: (id) =>
      setSidebarState((prev) => ({ ...prev, pinnedIds: toggleIn(prev.pinnedIds, id) })),
    setUnread: (id, unread) =>
      setSidebarState((prev) => ({
        ...prev,
        unreadIds: unread
          ? [...new Set([...prev.unreadIds, id])]
          : prev.unreadIds.filter((x) => x !== id),
      })),
    moveToFolder: (id, folderId) =>
      setSidebarState((prev) => moveAndUnpinThread(prev, id, folderId)),
    createFolder: () => {},
    dismissFailed: () => {},
    isConnected: () => true,
    powerState: () => null,
    runPower: async () => true,
    clearPowerError: () => {},
    registerPowerMenu: () => () => {},
  };
  const setSortMode = (mode: SidebarSortMode) =>
    setSidebarState((prev) => ({ ...prev, sortMode: mode }));
  const specimenLayout = {
    toggleLeftSidebar: () => {},
  };
  const specimenNavigation = {
    openNewThread: () => {},
  };

  return (
    <WidthFrame>
      <div class={styles.leftSidebarShowcase} data-host-id="">
        <div
          class={`${styles.leftSidebarPanel} ${phone() ? styles.leftSidebarPanelPhone : ""}`}
          data-specimen-left-sidebar=""
        >
          <div class={appStyles.paneHeader}>
            <LeftSidebarToggleButton layout={specimenLayout} open />
            <div class={appStyles.paneHeaderMain}>
              <span class={appStyles.brand} translate="no">
                <span class={appStyles.brandMark} aria-hidden="true" />
                <span class={appStyles.brandWord}>
                  ren
                  <span class={appStyles.brandBloom} aria-hidden="true">
                    ren
                  </span>
                </span>
              </span>
              <div class={appStyles.paneHeaderEnd}>
                <QuickSwitcherButton onOpen={() => {}} />
                <NewThreadButton navigation={specimenNavigation} hasDraft />
              </div>
            </div>
          </div>
          <div class={appStyles.paneScroll}>
            <ThreadList
              sections={built()}
              nodeById={nodeById()}
              selectedId={selectedId()}
              connState="connected"
              initialLoaded
              error={null}
              onRetry={() => {}}
              sidebarState={sidebarState()}
              collapsedFolders={collapsedFolders()}
              collapsedSections={collapsedSections()}
              visible
              onSortChange={setSortMode}
              onSelect={(id) => setSelectedId(id)}
              onPinThread={(id) =>
                setSidebarState((prev) => ({
                  ...prev,
                  pinnedIds: prev.pinnedIds.includes(id) ? prev.pinnedIds : [...prev.pinnedIds, id],
                }))
              }
              onRenameFolder={(folderId, name) =>
                setSidebarState((prev) => renameSidebarFolder(prev, folderId, name))
              }
              onDeleteFolder={(folderId) =>
                setSidebarState((prev) => deleteSidebarFolder(prev, folderId))
              }
              onToggleFolderCollapsed={(folderId) =>
                setCollapsedFolders((prev) => ({ ...prev, [folderId]: !prev[folderId] }))
              }
              onToggleSectionCollapsed={(section) =>
                setCollapsedSections((prev) => ({ ...prev, [section]: !prev[section] }))
              }
              onExpandFolder={(folderId) =>
                setCollapsedFolders((prev) => ({ ...prev, [folderId]: false }))
              }
              onExpandSection={(section) =>
                setCollapsedSections((prev) => ({ ...prev, [section]: false }))
              }
              onNewThreadIn={() => {}}
              threadActions={actions}
            />
          </div>
        </div>
        <div class={styles.sortPickerCard} data-specimen-sort-picker="">
          <SortPicker value={sidebarState().sortMode} onSelect={setSortMode} />
        </div>
      </div>
    </WidthFrame>
  );
}

function LeftSidebarFooterSpecimen() {
  const { phone } = specimenSettings;
  const [pinCount, setPinCount] = createSignal("4");
  const [pins, setPins] = createSignal(USAGE_PINS["4"]);
  const [unpinned, setUnpinned] = createSignal<string[] | undefined>(undefined);
  const [apiKey, setApiKey] = createSignal("key");
  const [claudeKey, setClaudeKey] = createSignal("key");
  const [hidden, setHidden] = createSignal<string[]>([]);
  return (
    <div class={s.stack}>
      <div class={s.row}>
        <Tabs
          variant="rail"
          aria-label="Pinned usage"
          items={USAGE_PIN_COUNTS}
          value={pinCount()}
          onChange={(id) => {
            setPinCount(id);
            setPins(USAGE_PINS[id]);
            setUnpinned(undefined);
          }}
        />
        <Tabs
          variant="rail"
          aria-label="Antigravity API key"
          items={API_KEY_STATES}
          value={apiKey()}
          onChange={setApiKey}
        />
        <Tabs
          variant="rail"
          aria-label="Claude Code API key"
          items={API_KEY_STATES}
          value={claudeKey()}
          onChange={setClaudeKey}
        />
      </div>
      <div class={`${styles.leftSidebarFooter} ${phone() ? styles.leftSidebarFooterPhone : ""}`}>
        <div class={appStyles.paneFooter}>
          <div class={appStyles.paneFooterUsage}>
            <UsageMenu
              reports={USAGE_REPORTS}
              alternateAccounts={USAGE_ALTERNATE_ACCOUNTS}
              antigravityKeyView={fakeKeyView(
                apiKey() !== "none",
                apiKey() === "key" ? "key" : "subscription",
              )}
              claudeKeyView={fakeClaudeKeyView(
                claudeKey() !== "none",
                claudeKey() === "key" ? "key" : "subscription",
              )}
              loaded
              refreshingAll={false}
              refreshingIds={new Set<string>()}
              error={null}
              nowMs={Date.parse("2026-12-14T04:00:00Z")}
              isMobile={phone()}
              leftSidebarVisible
              onEnsureFresh={() => {}}
              onRefreshAll={() => {}}
              onRefreshReport={() => {}}
              onOpenHarness={() => {}}
              pins={pins()}
              unpinned={unpinned()}
              order={undefined}
              hidden={hidden()}
              onTogglePin={(key, defaults, nextPinned, hideKey) => {
                const pinned = nextPinned ?? !(pins() ?? defaults).includes(key);
                if (pinned && hideKey) setHidden((cur) => cur.filter((k) => k !== hideKey));
                setPins((cur) => setUsagePin(cur, defaults, key, pinned));
                setUnpinned((cur) => setUsageUnpinned(cur, key, pinned));
              }}
              onMoveReport={() => {}}
              onToggleHidden={(key) =>
                setHidden((cur) =>
                  cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key],
                )
              }
            />
          </div>
          <Button
            icon
            size="md"
            class={appStyles.footerSettings}
            aria-label="Settings"
            data-tooltip="Settings"
          >
            <Settings size={18} strokeWidth={2} />
          </Button>
        </div>
      </div>
    </div>
  );
}

const specimenNode = (id: string, title: string, status: ThreadStatusKind): SidebarNode => ({
  thread: { ...specimenThread(title), id },
  location: null,
  parentId: null,
  contextLabel: null,
  ownStatus: status,
  effectiveStatus: status,
  latestActivityAt: new Date().toISOString(),
  children: [],
});

const SPECIMEN_SUBAGENTS = [
  specimenNode("specimen-sub-lint", "Lint sweep", "working"),
  specimenNode("specimen-sub-qa", "QA gate", "needs_input"),
];

const SPECIMEN_SAME_WORKTREE_THREADS: readonly SidebarNode[] = [
  specimenNode("specimen-wt-a11y", "Verify a11y contrast", "idle"),
  specimenNode("specimen-wt-ipad", "Check iPad popover", "working"),
];

const SPECIMEN_INSTRUCTIONS_FILE: InstructionsFile = {
  harnesses: {
    claude: {
      text: "Prefer focused diffs and run pnpm run verify before wrapping up.",
      updatedAt: "2026-12-14T03:00:00.000Z",
    },
  },
  families: {
    opus: {
      text: "Keep explanations concise and check visual evidence after CSS changes.",
      updatedAt: "2026-12-14T04:15:00.000Z",
    },
  },
  models: {},
};

const SPECIMEN_INSTRUCTIONS_STORE: InstructionsStore = {
  file: () => SPECIMEN_INSTRUCTIONS_FILE,
  status: () => "ready",
  error: () => null,
  isLive: () => true,
  threadPrompt: () => null,
  threadPromptError: () => null,
  ensureLoaded: async () => {},
  forceRefresh: async () => {},
  save: async () => SPECIMEN_INSTRUCTIONS_FILE,
  applied: () => ({ provider: "claude", at: "2026-12-14T04:00:00.000Z" }),
  loadApplied: async () => {},
  open: () => {},
};

const SPECIMEN_PR_ROWS: PrWatchRow[] = [
  {
    key: "sam/ren#418",
    watchId: "pw_specimen",
    pr: "https://github.com/sam/ren/pull/418",
    url: "https://github.com/sam/ren/pull/418",
    repo: "sam/ren",
    number: 418,
    title: "Harden sidebar rail invariants",
    glyph: "open",
    word: "Checks running",
    danger: false,
    rank: 4,
    summary: ["Checks running on sam/ren#418"],
  },
  {
    key: "sam/ren#412",
    watchId: "pw_specimen",
    pr: "https://github.com/sam/ren/pull/412",
    url: "https://github.com/sam/ren/pull/412",
    repo: "sam/ren",
    number: 412,
    title: "Fix iPad scroll fade",
    glyph: "open",
    word: "test failed",
    danger: true,
    rank: 1,
    summary: ["test failed on sam/ren#412"],
  },
];

const SPECIMEN_PR_WATCH_STORE: PrWatchStore = {
  hostState: () => ({ snapshot: { watches: [] }, available: true }),
  pending: () => false,
  watchById: () => null,
  stepState: () => null,
  wakeFor: () => null,
  watchesFor: () => [],
  available: () => true,
  watchedPrs: () => SPECIMEN_PR_ROWS,
  statusFor: () => null,
  stop: async () => {},
};

const SPECIMEN_PRIMARY_HOST: HostInfo = {
  hostId: asHostId("srv_mac"),
  label: "Mac Studio",
  isPrimary: true,
  status: "online",
  enabled: true,
  nextRetryAt: null,
};

const SPECIMEN_REMOTE_HOST: HostInfo = {
  hostId: asHostId("srv_gpu"),
  label: "GPU Box",
  isPrimary: false,
  status: "online",
  enabled: true,
  nextRetryAt: null,
};

const SPECIMEN_SUBSCRIPTIONS = {
  peers: [specimenNode("specimen-peer-captain", "Release captain", "working")],
  quietSubagentIds: new Set([asHostKey("specimen-sub-lint")]),
};

const SPECIMEN_BG_ITEMS = [
  {
    id: "specimen-bg-1",
    kind: "shell",
    description: "Dev server",
    command: "pnpm run dev --port 5174",
    startedAt: new Date(Date.now() - 185_000).toISOString(),
    canStop: true,
  },
  {
    id: "specimen-bg-2",
    kind: "monitor",
    description: "Wait for deploy",
    startedAt: new Date(Date.now() - 412_000).toISOString(),
    canStop: true,
  },
];

function specimenComparison(
  files: () => ReturnType<typeof changedFiles>,
  cwd: () => string,
  baseRef: string | null,
  hostId: () => string | null,
) {
  return {
    files,
    error: () => null,
    loading: () => false,
    offline: () => false,
    settled: () => true,
    source: () => ({ hostId: hostId(), cwd: cwd(), baseRef }),
    retry: () => {},
  };
}

function RightSidebarSpecimen() {
  const copy = useCopy();
  const [mode, setMode] = createSignal("thread");
  const base = "refs/remotes/origin/main";
  const worktreeSlug = () => copy("brawny-tiger", STRESS_BRANCH.replace(/\//g, "-"));
  const worktreeDirectory = () => `/Users/sam/.ren-daemon/worktrees/ren/${worktreeSlug()}`;
  const isRemote = () => mode() === "remote";
  const host = createMemo<HostInfo>(() =>
    isRemote() ? SPECIMEN_REMOTE_HOST : SPECIMEN_PRIMARY_HOST,
  );
  const thread = createMemo(() => {
    const baseThread = specimenThread("Tighten the radius ladder");
    return {
      ...baseThread,
      id: isRemote() ? `${SPECIMEN_REMOTE_HOST.hostId}:${baseThread.id}` : baseThread.id,
      cwd: worktreeDirectory(),
    };
  });
  const [selectedTreeId, setSelectedTreeId] = createSignal<string | null>(null);
  const currentTreeId = createMemo(() => selectedTreeId() ?? thread().id);
  const subagentTree = createMemo<SubagentTreeModel>(() => {
    const rootThread = thread();
    const rootNode: SidebarNode = {
      thread: rootThread,
      location: null,
      parentId: null,
      contextLabel: null,
      ownStatus: "working",
      effectiveStatus: "working",
      latestActivityAt: "2026-12-14T04:00:00.000Z",
      children: [],
    };
    const runningHarness = SPECIMEN_HARNESS_SUBAGENTS.filter(
      (sub) => sub.status === "running" || sub.status === "failed",
    );
    const completedHarness = SPECIMEN_HARNESS_SUBAGENTS.filter(
      (sub) => sub.status === "completed" || sub.status === "canceled",
    );
    return {
      rootId: rootThread.id,
      rootTitle: rootThread.title ?? "Tighten the radius ladder",
      activeEntries: [
        {
          kind: "thread",
          key: `thread:${rootThread.id}`,
          node: rootNode,
          depth: 0,
          isCurrent: currentTreeId() === rootThread.id,
          isRoot: true,
          quiet: false,
          hostLabel: null,
        },
        ...SPECIMEN_SUBAGENTS.map((node, index) => ({
          kind: "thread" as const,
          key: `thread:${node.thread.id}`,
          node,
          depth: 1,
          isCurrent: currentTreeId() === node.thread.id,
          isRoot: false,
          quiet: SPECIMEN_SUBSCRIPTIONS.quietSubagentIds.has(asHostKey(node.thread.id)),
          hostLabel: index === 1 ? "GPU Box" : null,
        })),
        ...runningHarness.map((subagent) => ({
          kind: "harness" as const,
          key: `harness:${rootThread.id}:${subagent.id}`,
          parentThreadId: rootThread.id,
          subagent,
          depth: 1,
        })),
      ],
      completedEntries: completedHarness.map((subagent) => ({
        kind: "harness" as const,
        key: `harness:${rootThread.id}:${subagent.id}`,
        parentThreadId: rootThread.id,
        subagent,
        depth: 1,
      })),
      hasTree: true,
      activeCount: 3,
      needsInput: true,
    };
  });
  const activity: RightSidebarProps["activity"] = {
    ...EMPTY_SIDEBAR_ACTIVITY,
    subscriptions: () => SPECIMEN_SUBSCRIPTIONS,
    subagentTree,
    bgItems: () => SPECIMEN_BG_ITEMS,
  };
  const location = (): Location => {
    const baseLocation = specimenLocation(copy("main", STRESS_BRANCH));
    return {
      ...baseLocation,
      workspaceKind: "worktree",
      worktreeSlug: worktreeSlug(),
      workspaceDirectory: worktreeDirectory(),
      projectRootPath: baseLocation.workspaceDirectory,
      gitRuntime: {
        ...baseLocation.gitRuntime,
        aheadBehind: copy({ ahead: 3, behind: 5 }, { ahead: 128, behind: 46 }),
      },
    };
  };
  const diffHostId = () => (isRemote() ? SPECIMEN_REMOTE_HOST.hostId : null);
  const view = createRightSidebarView({
    location: () => resolveThreadLocation(thread(), location()),
    diff: {
      hostId: diffHostId,
      baseRef: () => base,
      uncommitted: specimenComparison(
        () => changedFiles(copy(0, 128)),
        worktreeDirectory,
        null,
        diffHostId,
      ),
      branch: specimenComparison(
        () => changedFiles(copy(4, 1_024)),
        worktreeDirectory,
        base,
        diffHostId,
      ),
    },
  });
  const headerRightSidebar = { ...EMPTY_SIDEBAR, activity, view, host, remote: isRemote };
  return (
    <div class={s.stack}>
      <div class={s.row}>
        <Tabs
          items={RIGHT_SIDEBAR_MODES}
          value={mode()}
          onChange={(next) => {
            setMode(next);
            setSelectedTreeId(null);
          }}
          variant="rail"
          aria-label="Right sidebar state"
        />
      </div>
      <div class={styles.shell}>
        <div class={styles.stageSlice} />
        <aside
          class={`${styles.rightSidebar} ${mode() === "draft" ? styles.rightSidebarEmpty : ""}`}
        >
          <div class={styles.rightSidebarHeader}>
            <TerminalsButton hasTerminals={false} onOpen={() => {}} />
            <RightSidebarButton
              layout={CLOSED_POPOVER}
              thread={thread()}
              rightSidebar={headerRightSidebar}
              held={false}
              sameWorktreeThreads={SPECIMEN_SAME_WORKTREE_THREADS}
              docked
              onToggle={() => {}}
              actions={SPECIMEN_SIDEBAR_ACTIONS}
            />
          </div>
          <Show
            when={mode() !== "draft"}
            fallback={
              <InlineEmpty class={panelStyles.empty}>{emptyDraftSidebarMessage()}</InlineEmpty>
            }
          >
            <PluginFeaturesContext
              value={{
                ...defaultPluginFeatures,
                instructions: SPECIMEN_INSTRUCTIONS_STORE,
                prWatch: () => SPECIMEN_PR_WATCH_STORE,
                invokedSubagents: {
                  forThread: () => SPECIMEN_HARNESS_SUBAGENTS,
                  open: () => {},
                  catalog: () => HARNESS_CATALOG,
                },
              }}
            >
              <RightSidebar
                class={styles.rightSidebarBody}
                thread={thread()}
                host={host()}
                remote={isRemote()}
                view={view}
                activity={activity}
                sameWorktreeThreads={SPECIMEN_SAME_WORKTREE_THREADS}
                docked
                actions={{
                  ...SPECIMEN_SIDEBAR_ACTIONS,
                  onSelectThread: (id) => setSelectedTreeId(id),
                  onPeekThread: () => {},
                }}
              />
            </PluginFeaturesContext>
          </Show>
        </aside>
      </div>
    </div>
  );
}

function historyProject(branch: string) {
  const cwd = "/Users/sam/Developer/ren";
  return {
    projectKey: "ren",
    projectName: "ren",
    workspaceName: branch,
    checkout: {
      cwd,
      isGit: true,
      currentBranch: branch,
      remoteUrl: "https://github.com/sam/ren.git",
      worktreeRoot: cwd,
      isRenOwnedWorktree: false,
      mainRepoRoot: null,
    },
  } as const;
}

const SPECIMEN_HISTORY_CLIENT: HistoryClient = {
  fetchThreadHistory: async ({ search } = {}) => {
    const query = search?.trim().toLowerCase() ?? "";
    const all = [
      {
        agent: {
          ...specimenThread("Migrate surface opacity tokens"),
          id: "specimen-arch-1",
          provider: "claude",
          model: "claude-opus-4-1",
          archivedAt: "2026-12-25T16:00:00.000Z",
          updatedAt: "2026-12-25T16:00:00.000Z",
          persistence: { provider: "claude", sessionId: "sess-1" },
        },
        project: historyProject("w476-tokens"),
      },
      {
        agent: {
          ...specimenThread("Verify legacy harness cleanup"),
          id: "specimen-arch-2",
          provider: "codex",
          model: "gpt-5-codex",
          archivedAt: "2026-12-23T11:30:00.000Z",
          updatedAt: "2026-12-23T11:30:00.000Z",
          persistence: null,
        },
        project: historyProject("main"),
      },
    ];
    const entries = query
      ? all.filter((entry) =>
          `${entry.agent.title} ${entry.project.projectName} ${entry.project.workspaceName}`
            .toLowerCase()
            .includes(query),
        )
      : all;
    return {
      requestId: "design-archive",
      entries,
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    };
  },
  listArchivedLocations: async ({ query }) => {
    const q = query?.trim().toLowerCase() ?? "";
    const all = [
      {
        workspaceId: "wks-arch-1",
        projectId: "ren",
        name: "brawny-tiger",
        branch: "w480-composer-polish",
        projectName: "ren",
        archivedAt: "2026-12-24T19:00:00.000Z",
        agents: [
          { id: "specimen-arch-1", provider: "claude", title: "Polish PromptCard keyboard flow" },
        ],
      },
      {
        workspaceId: "wks-arch-2",
        projectId: "notes",
        name: "scratch-notes",
        branch: null,
        projectName: "notes",
        archivedAt: "2026-12-22T09:15:00.000Z",
        agents: [],
      },
    ];
    const workspaces = q
      ? all.filter((entry) =>
          `${entry.name} ${entry.branch ?? ""} ${entry.projectName}`.toLowerCase().includes(q),
        )
      : all;
    return { workspaces, hasMore: false };
  },
  fetchRecentHarnessSessions: async ({ query } = {}) => {
    const q = query?.trim().toLowerCase() ?? "";
    const all = [
      {
        providerId: "claude",
        providerLabel: "Claude Code",
        providerHandleId: "sess-claude-1",
        title: "Refactor right sidebar hover glide",
        cwd: "/Users/sam/Developer/ren",
        lastActivityAt: "2026-12-26T11:45:00.000Z",
      },
      {
        providerId: "codex",
        providerLabel: "Codex",
        providerHandleId: "sess-codex-1",
        title: "Check forced-colors parity across rails",
        cwd: "/Users/sam/Developer/ren",
        lastActivityAt: "2026-12-26T10:15:00.000Z",
      },
      {
        providerId: "antigravity",
        providerLabel: "Antigravity",
        providerHandleId: "sess-ag-1",
        title: "Capture WebKit verification screenshots",
        cwd: "/Users/sam/Developer/ren",
        lastActivityAt: "2026-12-26T09:05:00.000Z",
      },
    ];
    const entries = q
      ? all.filter((entry) =>
          `${entry.title} ${formatHarnessLabel(entry.providerId, entry.providerLabel)} ${entry.providerLabel} ${entry.cwd}`
            .toLowerCase()
            .includes(q),
        )
      : all;
    return {
      requestId: "design-sessions",
      entries: entries.map((entry) => ({
        ...entry,
        firstPromptPreview: null,
        lastPromptPreview: null,
      })),
      providerErrors: [],
    };
  },
};

function QuickSwitcherSpecimen() {
  const copy = useCopy();
  const { phone } = specimenSettings;
  const [modalOpen, setModalOpen] = createSignal(false);
  const mac = isMac();
  const settingsShortcut = createMemo(() => shortcutKeysFor("toggleSettings", mac));

  const items = createMemo<readonly QuickSwitcherItem[]>(() => [
    {
      kind: "thread",
      key: "thread:specimen-qs-root",
      threadId: "specimen-qs-root",
      title: copy("Tighten the radius ladder", STRESS_THREAD_TITLE),
      detail: "ren / w491-workbench",
      shortId: "a3f9c2",
      parentTitle: null,
      rootThreadId: "specimen-qs-root",
      status: "working",
      model: "claude-opus-4-1",
      harness: "claude",
      latestActivityAt: "2026-12-26T12:10:00.000Z",
      keywords: ["radius", "ladder", "workbench", "a3f9c2"],
    },
    {
      kind: "thread",
      key: "thread:specimen-qs-sub",
      threadId: "specimen-qs-sub",
      title: "Lint sweep",
      detail: "ren / w491-workbench",
      shortId: "d4c81e",
      parentTitle: "Tighten the radius ladder",
      rootThreadId: "specimen-qs-root",
      status: "needs_input",
      model: "gpt-5-codex",
      harness: "codex",
      latestActivityAt: "2026-12-26T12:12:00.000Z",
      hostLabel: "GPU Box",
      keywords: ["lint", "sweep", "d4c81e", "GPU Box"],
    },
    {
      kind: "harnessSubagent",
      key: "harness:specimen-qs-root:audit",
      parentThreadId: "specimen-qs-root",
      rootThreadId: "specimen-qs-root",
      subagentId: "design-harness-subagent-running",
      title: "Audit the radius tokens",
      detail: "Explore, High, 16.5k tokens",
      shortId: "e91a04",
      status: "running",
      createdAt: "2026-12-26T12:11:00.000Z",
      keywords: ["audit", "tokens", "e91a04"],
    },
    {
      kind: "thread",
      key: "thread:specimen-qs-neighbor",
      threadId: "specimen-qs-neighbor",
      title: "Polish Settings surface polarity",
      detail: "ren / main",
      shortId: "b71e0a",
      parentTitle: null,
      status: "idle",
      model: "gemini-2.5-pro",
      harness: "gemini",
      latestActivityAt: "2026-12-26T11:30:00.000Z",
      keywords: ["settings", "polarity", "b71e0a"],
    },
    {
      kind: "terminal",
      key: "terminal:specimen-qs-term",
      terminalId: "specimen-qs-term",
      locationKind: "worktree",
      createdAt: "2026-12-26T12:00:00.000Z",
      title: "pnpm run dev --port 5174",
      detail: "ren / w491-workbench",
      keywords: ["terminal", "dev"],
    },
    {
      kind: "action",
      key: "action:openGitChanges",
      action: "openGitChanges",
      title: t("switcher.action.openGitChanges.title"),
      detail: null,
      shortcut: null,
      keywords: ["git", "changes", "diff"],
    },
    {
      kind: "action",
      key: "action:openSettings",
      action: "openSettings",
      title: t("switcher.action.openSettings.title"),
      detail: null,
      shortcut: settingsShortcut().length > 0 ? settingsShortcut() : null,
      keywords: ["settings", "profile"],
    },
  ]);

  const historyActions = {
    client: SPECIMEN_HISTORY_CLIENT,
    onResume: async () => "specimen-qs-root",
    onRestore: async () => null,
    onImport: async () => "specimen-qs-root",
    onOpenThread: () => {},
    onOpenWorktree: () => {},
  };

  return (
    <div class={s.stack} data-host-id="">
      <div class={styles.switcherToolbar}>
        <Caption>Live QuickSwitcher modal (Active, Archived, Sessions)</Caption>
        <Button variant="secondary" size="sm" onClick={() => setModalOpen(true)}>
          Open switcher modal
        </Button>
      </div>
      <QuickSwitcher
        open={modalOpen()}
        isMobile={phone()}
        items={items()}
        currentThreadId="specimen-qs-root"
        history={historyActions}
        onClose={() => setModalOpen(false)}
        onSelect={() => setModalOpen(false)}
      />
    </div>
  );
}

function ComposerToolbarSpecimen() {
  const copy = useCopy();
  const catalog = createMemo(() => copy(HARNESS_CATALOG, withStressLabel(HARNESS_CATALOG)));
  const [harness, setHarness] = createSignal("claude");
  const [modelId, setModelId] = createSignal<string | null>("claude-opus-4-1");
  const [reasoning, setReasoning] = createSignal<string | null>("high");
  const [permission, setPermission] = createSignal<string | null>("bypassPermissions");
  const [optionCount, setOptionCount] = createSignal("3");
  const [values, setValues] = createSignal<OptionValues>({ fast: true });
  const [runState, setRunState] = createSignal("idle");
  const [composerState, setComposerState] = createSignal("default");
  const [wakeState, setWakeState] = createSignal("one");
  const wakePill = createMemo(() => describeWakePill(WAKE_TARGETS[wakeState()] ?? []));
  const [text, setText] = createSignal("Tighten the radius ladder");
  const [openMenu, setOpenMenu] = createSignal<string | null>(null);
  const [columnWidth, setColumnWidth] = createSignal<number | null>(null);
  let columnEl!: HTMLDivElement;

  onSettled(() => {
    return observeSize(
      [columnEl],
      (entries) => {
        setColumnWidth(entries?.[0]?.contentBoxSize[0]?.inlineSize ?? columnEl.clientWidth);
      },
      { immediate: false },
    );
  });

  const entry = createMemo(() => catalog().find((e) => e.harnessId === harness()) ?? null);
  const activeModel = createMemo(
    () => entry()?.models.find((m) => m.id === modelId()) ?? entry()?.models[0] ?? null,
  );
  const options = createMemo(() => TOOLBAR_OPTIONS.slice(0, Number(optionCount())));
  const defaults = createMemo((): OptionValues =>
    Object.fromEntries(options().map((option) => [option.key, option.defaultValue])),
  );
  const mergedValues = createMemo((): OptionValues => ({ ...defaults(), ...values() }));
  const mode = createMemo(() =>
    optionsToolbarMode(options().length, columnWidth(), wakePill() ? WAKE_PILL_RESERVE : 0),
  );
  const running = () => runState() === "running";
  const hasContent = () => text().trim().length > 0;
  const setPickerOpen = (key: string, open: boolean) => {
    setOpenMenu((current) => (open ? key : current === key ? null : current));
  };
  const pickOptions = (patch: OptionValues) => setValues((prev) => ({ ...prev, ...patch }));
  const switchPending = createMemo(() => !["default", "applying"].includes(composerState()));
  const applying = createMemo(() => composerState() === "applying");
  const transferView = createMemo(() => {
    if (!switchPending()) return null;
    const unresolved = composerState() === "unresolved";
    const sameHarness = harness() === "claude";
    return describeTransferBar({
      plan: {
        target: {
          harnessId: harness(),
          modelId: modelId(),
          reasoningId: reasoning(),
          permissionId: unresolved ? null : permission(),
        },
        issue: unresolved ? "permissions" : null,
        sameHarness,
        switchQueued: false,
        delivery: running() || sameHarness ? "queue" : "send",
      },
      target: formatTransferTarget(harness(), "claude", []),
      executing: composerState() === "executing",
      running: running(),
    });
  });

  return (
    <div class={s.stack}>
      <div class={styles.composerControls}>
        <div class={s.labeled}>
          <Caption>options</Caption>
          <Tabs
            variant="rail"
            aria-label="Number of options"
            items={OPTION_COUNTS}
            value={optionCount()}
            onChange={setOptionCount}
          />
        </div>
        <div class={s.labeled}>
          <Caption>turn</Caption>
          <Tabs
            variant="rail"
            aria-label="Turn"
            items={RUN_STATES}
            value={runState()}
            onChange={setRunState}
          />
        </div>
        <div class={s.labeled}>
          <Caption>state</Caption>
          <Tabs
            variant="rail"
            aria-label="Toolbar state"
            items={COMPOSER_STATES}
            value={composerState()}
            onChange={setComposerState}
          />
        </div>
        <div class={s.labeled}>
          <Caption>wakes</Caption>
          <Tabs
            variant="rail"
            aria-label="Wakes"
            items={WAKE_STATES}
            value={wakeState()}
            onChange={setWakeState}
          />
        </div>
        <Caption>{`toolbar ${columnWidth() === null ? "" : `${Math.round(columnWidth()!)}px`}`}</Caption>
      </div>
      <WidthFrame>
        <div class={styles.composerStage}>
          <div ref={(el) => (columnEl = el)} class={composer.column}>
            <form class={composer.card} onSubmit={(e) => e.preventDefault()}>
              <span class={composer.cardGlass} aria-hidden="true" />
              <Show when={transferView()}>
                {(view) => (
                  <ComposerTransferBar
                    view={view()}
                    onCancel={() => setComposerState("default")}
                    onChoose={() => {
                      columnEl
                        .querySelector<HTMLElement>('[data-picker-trigger="permissions"]')
                        ?.focus({ preventScroll: true });
                      setPickerOpen("permissions", true);
                    }}
                  />
                )}
              </Show>
              <div class={composer.body}>
                <div class={composer.inputWrap}>
                  <textarea
                    class={composer.input}
                    rows={1}
                    value={text()}
                    placeholder={composerPlaceholder(undefined)}
                    aria-label="Message"
                    onInput={(e) => setText(e.currentTarget.value)}
                  />
                </div>
              </div>
              <div class={composer.toolbar}>
                <div class={composer.leftActions}>
                  <Button
                    variant="ghost"
                    size="lg"
                    icon
                    class={composer.attachBtn}
                    aria-label="Attach files"
                    data-tooltip="Attach files"
                  >
                    <Plus size={18} strokeWidth={2} />
                  </Button>
                  <ModelPicker
                    harness={harness()}
                    currentHarness="claude"
                    harnesses={catalog()}
                    profiles={[]}
                    matchedProfileId={null}
                    pending={switchPending()}
                    applying={applying()}
                    entry={entry()}
                    activeModel={activeModel()}
                    value={modelId()}
                    onSelectModel={(harnessId, id) => {
                      if (harnessId) setHarness(harnessId);
                      setModelId(id);
                    }}
                    onSelectProfile={() => {}}
                    disabled={false}
                    open={openMenu() === "model"}
                    onOpenChange={(v) => setPickerOpen("model", v)}
                  />
                  <ReasoningPicker
                    activeModel={activeModel()}
                    value={reasoning()}
                    applying={applying()}
                    onChange={setReasoning}
                    disabled={false}
                    open={openMenu() === "reasoning"}
                    onOpenChange={(v) => setPickerOpen("reasoning", v)}
                  />
                  <PermissionsPicker
                    permissions={entry()?.permissions ?? []}
                    value={composerState() === "unresolved" ? null : permission()}
                    unresolved={composerState() === "unresolved"}
                    applying={applying()}
                    currentPermissionId={permission()}
                    note={null}
                    onChange={(next) => {
                      setPermission(next);
                      if (composerState() === "unresolved") setComposerState("default");
                    }}
                    disabled={false}
                    open={openMenu() === "permissions"}
                    onOpenChange={(v) => setPickerOpen("permissions", v)}
                  />
                  <Show when={mode() === "toolbar"}>
                    <OptionButtons
                      options={options()}
                      values={mergedValues()}
                      defaults={defaults()}
                      onChange={pickOptions}
                      pending={false}
                      applying={[]}
                      disabled={false}
                      openKey={openMenu()?.startsWith("option:") ? openMenu()!.slice(7) : null}
                      onOpenChange={(key, v) => setPickerOpen(`option:${key}`, v)}
                    />
                  </Show>
                  <Show when={mode() === "overflow"}>
                    <OptionsPicker
                      options={options()}
                      values={mergedValues()}
                      defaults={defaults()}
                      onChange={pickOptions}
                      pending={false}
                      applying={[]}
                      disabled={false}
                      open={openMenu() === "options"}
                      onOpenChange={(v) => setPickerOpen("options", v)}
                    />
                  </Show>
                </div>
                <div class={composer.actions}>
                  <Show when={wakePill()}>
                    {(pill) => <WakePill class={composer.wakePill} pill={pill()} />}
                  </Show>
                  <Button
                    variant="ghost"
                    size="lg"
                    icon
                    class={composer.micBtn}
                    aria-label="Dictate"
                    data-tooltip="Dictate"
                  >
                    <Mic size={17} strokeWidth={2} />
                  </Button>
                  <Show when={running() && hasContent() && composerState() === "default"}>
                    <Button
                      variant="secondary"
                      size="lg"
                      icon
                      class={composer.queueBtn}
                      aria-label="Queue message"
                      data-tooltip="Queue message"
                      data-tooltip-detail="After current turn"
                    >
                      <ListPlus size={17} strokeWidth={2} />
                    </Button>
                  </Show>
                  <Show
                    when={running() && !hasContent()}
                    fallback={
                      <Button
                        type="submit"
                        variant="primary"
                        size="lg"
                        icon
                        disabled={!hasContent()}
                        aria-label="Send message"
                        data-tooltip="Send"
                      >
                        <ArrowUp size={18} strokeWidth={2} />
                      </Button>
                    }
                  >
                    <Button
                      variant="danger"
                      size="lg"
                      icon
                      aria-label="Stop thread"
                      data-tooltip="Stop"
                    >
                      <Square size={14} fill="currentColor" strokeWidth={0} />
                    </Button>
                  </Show>
                </div>
              </div>
            </form>
          </div>
        </div>
      </WidthFrame>
    </div>
  );
}

export function ChromeSection() {
  return (
    <Section id="chrome" title="Chrome" source="src/App.tsx">
      <Specimen
        title="Stage bar"
        source="App.tsx TopChrome.tsx ThreadTitleMenu ContextMeter topBarControls"
        note="The flat full-height stage (border-radius: 0) on the app frame, separated from open sidebars by 1px vertical hairlines. Every thread sits under a masked progressive-blur stage header with an opaque safe-area fade and no bottom hairline, a left-aligned bare ThreadTitleMenu on desktop (quiet repo / title prefix on top-level threads, ghost Back button on undocked subagents or link returns, and hover-revealed fill and chevron), a two-line centered title and subtitle with flat ghost controls on phone, plus a ring-only ContextMeter at the trailing edge (soft danger circle near the limit). Corner controls stay in TopChrome glass capsules when their pane is closed on desktop and on bar-less phone drafts, un-frosting into pane headers or the phone bar on threads. Pin, Mark as unread, and Move to update this page only."
        wide
      >
        <ThreadHeaderSpecimen />
      </Specimen>
      <Specimen
        title="Left sidebar"
        source="LeftSidebar.tsx ThreadList.tsx SortPicker.tsx"
        note="The docked sidebar pairs the real paneHeader (toggle, ren brand mark, Quick switcher, and New thread with background-draft indicator) with ThreadList across Pinned, Folders, and Inbox sections plus SortPicker beside it. Selecting rows exercises the --bg-active rail fill, collapsing folders/sections persists locally, and changing the sort order re-sorts the list live."
        wide
      >
        <LeftSidebarSpecimen />
      </Specimen>
      <Specimen
        title="Sidebar footer"
        source="App.tsx .paneFooter UsageMenu.tsx UsageUnresolvedSection.tsx"
        note="The 260px sidebar's one-row footer pairs the 32px left-clustered usage trigger with the Settings gear on both desktop and phone (44px drawer footer on a phone), aligned to the row ink rail and flush with the stage's bottom edge. While Antigravity or Claude Code runs on its API key, a neutral key pill follows its value, or stands alone after its mark when only the key is pinned. Opening the card shows both available quota cards and unresolved sources (UsageUnresolvedFooter for attention items, and UsageNotReportingSection under Edit alongside Pin and Hide buttons)."
      >
        <LeftSidebarFooterSpecimen />
      </Specimen>
      <Specimen
        title="Right sidebar"
        source="RightSidebarPanel.tsx RightSidebar.tsx PrWatchBackgroundRows.tsx"
        note="The docked panel beside the stage edge, with no tabs: Terminals at the header's inner edge and the right sidebar toggle at its outer edge, then one scroll of Location (including primary or remote Host), Git, Instructions (live and after-reload layers on local hosts), Started by (when viewing a subagent thread), Subagents (live status count with .navRowActive selection plus collapsible Completed disclosure with count for finished harness subagents), Subscribed to, Background (command and monitor items plus watched PR cards), and Same worktree. A remote project renders as a full clickable row ending in a softly visible ExternalLink, quiet navigation rows keep metadata flush on the right ink rail, and info rows with utility buttons stay drag-selectable without hoverGlide. Switch to Remote to inspect a non-primary host (hiding local-only Instructions) or Empty draft for the draft placeholder."
        wide
      >
        <WidthFrame>
          <RightSidebarSpecimen />
        </WidthFrame>
      </Specimen>
      <Specimen
        title="Quick switcher"
        source="QuickSwitcher.tsx SwitcherHistory.tsx"
        note="Command switcher pairing SearchField, underline Active / Archived / Sessions tabs, grouped Active results (active thread tree, threads with .srOnly-separated detail/shortId/host tags, terminals, and actions with ShortcutHints), and live SwitcherHistory on the Archived and Sessions tabs including unavailable entries. Open the live modal to test Dialog focus and Escape handling."
        wide
      >
        <QuickSwitcherSpecimen />
      </Specimen>
      <Specimen
        title="Composer toolbar"
        source="Composer.module.css @container composer-toolbar"
        note="Quiet composer toolbar: Attach, middle pickers, and Dictate rest borderless and surface-less, blooming on hover, focus, or open with no divider, while semantic pills mark pending switches, unresolved permissions, and active options, the context ring sits before Dictate and turns amber from 75% and red with its percentage from 90%, icon-only Queue wears a soft --glass-tint-rest circle beside Send, and 390px folds options and Reasoning to icons and shortens a long model label."
        wide
      >
        <ComposerToolbarSpecimen />
      </Specimen>
      <Specimen
        title="Composer tokens"
        source="ComposerInput.tsx .mentionLayer"
        note="A mention is a thread link in accent ink that edits as one unit. A known slash token is a soft accent pill that edits letter by letter: a harness action only where it starts the message, a skill after any space, never its trailing punctuation, a path, or an unknown name. Every fill is a box-shadow on the layer behind the transparent textarea, so the caret never drifts. Type here to watch the layer follow."
        wide
      >
        <ComposerTokensSpecimen />
      </Specimen>
      <Specimen
        title="Composer dictation"
        source="Composer.tsx DictationBar.tsx"
        note="Dictation happens inside the card at its resting height, where Discard takes the Attach slot and Finish dictation takes Send's, and the toolbar and the row crossfade in lockstep. An empty draft shows a blinking caret and Listening… until words arrive, and a draft or live words stay open in place. Recording tints the edge toward the accent and lifts the card to the floating shadow. Transcribing… replaces Listening… on an empty draft and appears beside the waveform when text is present. The waveform dims, the final time stays muted, and Finish shows a spinner."
        wide
      >
        <ComposerDictationSpecimen />
      </Specimen>
      <HostsSpecimen />
    </Section>
  );
}

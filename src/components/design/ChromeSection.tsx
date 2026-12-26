import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Index,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import ArrowUp from "lucide-solid/icons/arrow-up";
import ListPlus from "lucide-solid/icons/list-plus";
import Mic from "lucide-solid/icons/mic";
import PanelLeft from "lucide-solid/icons/panel-left";
import PanelRight from "lucide-solid/icons/panel-right";
import Plus from "lucide-solid/icons/plus";
import Search from "lucide-solid/icons/search";
import Settings from "lucide-solid/icons/settings";
import Square from "lucide-solid/icons/square";
import SquarePen from "lucide-solid/icons/square-pen";
import { createRightSidebarView } from "../../lib/git/locationGitStore";
import { WAVEFORM_BARS } from "../../lib/voice/dictation";
import { glassSheen } from "../../lib/motion/glassSheen";
import { splitDraftMentions, type DraftMentionBinding } from "../../lib/composer/mentions";
import { findSkillTokens } from "../../lib/composer/skills";
import { resolveThreadLocation } from "../../lib/locations/location";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import { optionsToolbarMode, type OptionValues } from "../../lib/harnesses/options";
import { composerPlaceholder } from "../../lib/composer/prompts";
import { describeTransferBar, formatTransferTarget } from "../../lib/composer/pendingHarnessSwitch";
import type { SidebarState } from "@ren/protocol/ren/sidebar";
import { terminalsButtonLabel } from "../../lib/terminals/terminalsStore";
import { resolveStageBackTarget, type ReturnTarget } from "../../lib/threads/returnTarget";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import { usageApiKeyKey, usageWindowPinKey } from "../../lib/usage/usagePrefs";
import { setUsagePin, setUsageUnpinned } from "../../lib/usage/usageSidebar";
import { DictationStatus } from "../composer/ComposerInput";
import { ComposerTransferBar } from "../composer/ComposerTransferBar";
import { ContextMeter } from "../composer/ContextMeter";
import { DictationBar, type DictationView } from "../composer/DictationBar";
import { ModelPicker } from "../composer/ModelPicker";
import { OptionButtons, OptionsPicker } from "../composer/OptionsPicker";
import { PermissionsPicker } from "../composer/PermissionsPicker";
import { ReasoningPicker } from "../composer/ReasoningPicker";
import { WAKE_PILL_RESERVE, WakePill } from "../composer/WakePill";
import { describeWakePill, type WakeTarget } from "../../lib/threads/subscriptions";
import { moveAndUnpinThread, type SidebarNode } from "../../lib/sidebar/sidebar";
import type { ThreadStatusKind } from "../../lib/daemon/threads";
import composer from "../composer/Composer.module.css";
import slash from "../composer/SlashToken.module.css";
import { NameDialogHost } from "../ui/NameDialog";
import { RightSidebar } from "../rightSidebar/RightSidebar";
import panelStyles from "../rightSidebar/RightSidebarPanel.module.css";
import type { ThreadActionHandlers } from "../thread/ThreadActions";
import { UsageMenu } from "../sidebar/UsageMenu";
import chrome from "../topBar/TopChrome.module.css";
import { ThreadTitleMenu } from "../topBar/ThreadTitleMenu";
import { TerminalsButton } from "../topBar/topBarControls";
import { Button } from "../ui/Button";
import { InlineEmpty } from "../ui/States";
import { Tabs } from "../ui/Tabs";
import { TerminalGlyph } from "../ui/TerminalGlyph";
import { draftDetailsEmpty } from "../../lib/locations/newThreadSidebar";
import { fakeClaudeKeyView, fakeKeyView } from "./AntigravitySpecimens";
import { HostsSpecimen } from "./HostsSpecimen";
import {
  changedFiles,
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

const RIGHT_SIDEBAR_MODES = [
  { id: "thread", label: "Thread" },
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
  one: [{ threadId: "specimen-parent", name: "Release captain" }],
  many: [
    { threadId: "specimen-parent", name: "Release captain" },
    { threadId: "specimen-watcher", name: "Nightly watcher" },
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
  { id: "off", label: "Off" },
  { id: "recording", label: "Recording" },
  { id: "transcribing", label: "Transcribing" },
];

const DICTATION_DRAFTS = [
  { id: "empty", label: "Empty" },
  { id: "text", label: "Draft" },
  { id: "live", label: "Live words" },
];

const DICTATION_DRAFT_TEXT = "Tighten the radius ladder so the composer corners stay concentric,";
const DICTATION_LIVE_WORDS = "and keep the toolbar circles in their slots";
const DICTATION_PROSE = [
  "Finished the token audit. Three surfaces still wrote a literal hex, and each now reads a semantic token, so the glass, the seated cards, and the floating pills share one ladder from E1 to E4.",
  "The composer card keeps its G3 Bar glass over the timeline, and the stage bar pills keep G2 Pill glass, so a long reply scrolling under either stays legible without a hard edge.",
  "Next, dictation stays inside the card at its resting height: an empty draft shows a blinking caret and Listening…, any draft keeps its text open, and the toolbar crossfades into the waveform row in its place.",
];

function wavePoint(tick: number): number {
  const swell = 0.5 + 0.5 * Math.sin(tick / 7);
  const grain = 0.5 + 0.5 * Math.sin(tick * 2.3) * Math.cos(tick * 0.9);
  return Math.max(0, Math.min(1, swell * 0.55 + grain * 0.45 - 0.08));
}

function ComposerDictationSpecimen() {
  const [phase, setPhase] = createSignal("recording");
  const [draft, setDraft] = createSignal("empty");
  const [tick, setTick] = createSignal(WAVEFORM_BARS);
  const [onScreen, setOnScreen] = createSignal(false);
  let finishTimer = 0;
  let inputWrapEl: HTMLDivElement | undefined;
  let stageEl: HTMLDivElement | undefined;

  onMount(() => {
    if (!stageEl || typeof IntersectionObserver === "undefined") {
      setOnScreen(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setOnScreen(entry.isIntersecting);
    });
    observer.observe(stageEl);
    onCleanup(() => observer.disconnect());
  });

  createEffect(() => {
    if (phase() !== "recording" || !onScreen()) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 75);
    onCleanup(() => window.clearInterval(id));
  });
  onCleanup(() => window.clearTimeout(finishTimer));

  const view = createMemo((): DictationView | null => {
    const current = phase();
    if (current !== "recording" && current !== "transcribing") return null;
    const end = tick();
    return {
      phase: current,
      live: false,
      seconds: Math.floor((end - WAVEFORM_BARS) * 0.075),
      waveform: Array.from({ length: WAVEFORM_BARS }, (_, i) => wavePoint(end - WAVEFORM_BARS + i)),
    };
  });
  const active = () => view() !== null;
  const listening = () => active() && draft() === "empty";
  const text = () => (draft() === "empty" ? "" : DICTATION_DRAFT_TEXT);
  const spoken = () => (active() && draft() === "live" ? DICTATION_LIVE_WORDS : "");
  const dictationMinHeight = createMemo<string | undefined>((prev) => {
    if (!active()) return undefined;
    if (prev !== undefined) return prev;
    const height = inputWrapEl?.offsetHeight ?? 0;
    return height > 0 ? `${height}px` : undefined;
  });

  const finish = () => {
    setPhase("transcribing");
    window.clearTimeout(finishTimer);
    finishTimer = window.setTimeout(() => {
      setPhase("off");
      setDraft("text");
    }, 1600);
  };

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
            onChange={(id) => {
              window.clearTimeout(finishTimer);
              setPhase(id);
            }}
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
        <div
          ref={(el) => {
            stageEl = el;
          }}
          class={`${styles.composerStage} ${styles.dictationStage}`}
        >
          <div class={styles.dictationProse} aria-hidden="true">
            <For each={DICTATION_PROSE}>{(line) => <p>{line}</p>}</For>
          </div>
          <div class={`${composer.column} ${styles.dictationColumn}`}>
            <form
              class={`${composer.card} ${active() ? composer.cardDisabled : ""}`}
              data-dictation={view()?.phase}
              onSubmit={(e) => e.preventDefault()}
            >
              <span class={composer.cardGlass} aria-hidden="true" />
              <div class={composer.body}>
                <div
                  ref={(el) => {
                    inputWrapEl = el;
                  }}
                  class={composer.inputWrap}
                >
                  <Show when={!active()}>
                    <div class={`${composer.input} ${composer.inputSizer}`} aria-hidden="true">
                      {`${text()}\u200b`}
                    </div>
                  </Show>
                  <Show when={active()}>
                    <div
                      class={`${composer.input} ${composer.dictationLayer}`}
                      style={{ "min-height": dictationMinHeight() }}
                    >
                      {text() ? `${text()} ` : ""}
                      <span class={composer.dictationSpoken}>{spoken()}</span>
                      <span
                        class={`${composer.dictationCaret} ${
                          phase() === "transcribing" ? composer.dictationCaretHidden : ""
                        }`}
                        aria-hidden="true"
                      />
                      <DictationStatus
                        transcribing={phase() === "transcribing"}
                        overlay={listening()}
                      />
                      <Show when={listening()}>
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
                  </Show>
                  <textarea
                    class={`${composer.input} ${composer.inputField} ${active() ? composer.inputHidden : ""}`}
                    rows={1}
                    value={text()}
                    placeholder={composerPlaceholder(undefined)}
                    aria-label="Message"
                    readOnly={active()}
                    inert={active()}
                    onInput={(e) => setDraft(e.currentTarget.value ? "text" : "empty")}
                  />
                </div>
              </div>
              <div class={composer.controls}>
                <div class={composer.toolbar} inert={active()}>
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
                    <Button variant="ghost" size="md">
                      Opus 4.1
                    </Button>
                  </div>
                  <div class={composer.actions}>
                    <Button
                      variant="ghost"
                      size="lg"
                      icon
                      class={composer.micBtn}
                      onClick={() => setPhase("recording")}
                      aria-label="Dictate"
                      data-tooltip="Dictate"
                    >
                      <Mic size={17} strokeWidth={2} />
                    </Button>
                    <Button
                      type="submit"
                      variant="primary"
                      size="lg"
                      icon
                      disabled={!text()}
                      aria-label="Send message"
                      data-tooltip="Send"
                    >
                      <ArrowUp size={18} strokeWidth={2} />
                    </Button>
                  </div>
                </div>
                <DictationBar
                  view={view()}
                  sessionKey="specimen"
                  shouldFocusFinish={() => false}
                  onDiscard={() => {
                    window.clearTimeout(finishTimer);
                    setPhase("off");
                  }}
                  onFinish={finish}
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
            <Index each={segments()}>
              {(seg) => <span class={segmentClass(seg())}>{seg().text}</span>}
            </Index>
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
    }),
  );
  const showTopBar = () => closed() || isSubagent() || rawReturnTarget() !== null;
  const hasTerminals = () => badge() === "open";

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
      </div>
      <WidthFrame>
        <div class={styles.shell}>
          <Show when={!closed()}>
            <div class={styles.paneSlice}>
              <Button
                icon
                size="lg"
                aria-label="Close left sidebar"
                data-tooltip="Toggle left sidebar"
              >
                <PanelLeft size={20} strokeWidth={1.75} />
              </Button>
            </div>
            <div class={`${appStyles.resizer} ${styles.resizer}`} aria-hidden="true">
              <span
                ref={(el) => glassSheen(el, { rail: true })}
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
              <Show when={showTopBar()}>
                <header class={styles.topBar} data-docked={!closed() ? "" : undefined}>
                  <div class={styles.barStart}>
                    <Show when={closed()}>
                      <Show
                        when={!phone()}
                        fallback={
                          <div class={`${chrome.glass} ${chrome.joined}`} data-collapsed="">
                            <span ref={glassSheen} class={chrome.pillSurface} aria-hidden="true" />
                            <Button
                              icon
                              size="lg"
                              aria-label="Open left sidebar"
                              data-tooltip="Toggle left sidebar"
                            >
                              <PanelLeft size={20} strokeWidth={1.75} />
                            </Button>
                            <Button
                              icon
                              size="lg"
                              aria-label="New thread"
                              data-tooltip="New thread"
                            >
                              <SquarePen size={20} strokeWidth={1.75} />
                            </Button>
                          </div>
                        }
                      >
                        <Button
                          ref={glassSheen}
                          class={styles.barPill}
                          icon
                          size="lg"
                          aria-label="Open left sidebar"
                          data-tooltip="Toggle left sidebar"
                        >
                          <PanelLeft size={20} strokeWidth={1.75} />
                        </Button>
                        <div class={chrome.glass} data-collapsed="">
                          <span ref={glassSheen} class={chrome.pillSurface} aria-hidden="true" />
                          <Button
                            icon
                            size="lg"
                            aria-label="Open quick switcher"
                            data-tooltip="Quick switcher"
                          >
                            <Search size={20} strokeWidth={1.75} />
                          </Button>
                          <Button icon size="lg" aria-label="New thread" data-tooltip="New thread">
                            <SquarePen size={20} strokeWidth={1.75} />
                          </Button>
                        </div>
                      </Show>
                    </Show>
                  </div>
                  <div class={styles.barTitle}>
                    <ThreadTitleMenu
                      thread={thread()}
                      isSubagent={isSubagent()}
                      parentTitle={parentTitle()}
                      returnTarget={backTarget()}
                      onReturn={() => setOpen(false)}
                      sidebarState={sidebar()}
                      actions={actions}
                      onFindInThread={() => setOpen(false)}
                      open={open()}
                      onOpenChange={setOpen}
                    />
                  </div>
                  <div class={styles.barEnd}>
                    <Show when={closed()}>
                      <Show
                        when={!phone()}
                        fallback={
                          <div class={`${chrome.glass} ${chrome.joined}`} data-collapsed="">
                            <span ref={glassSheen} class={chrome.pillSurface} aria-hidden="true" />
                            <Button
                              icon
                              size="lg"
                              aria-label={terminalsButtonLabel(hasTerminals())}
                              data-tooltip="Terminals"
                            >
                              <TerminalGlyph badge={hasTerminals()} size={20} />
                            </Button>
                            <Button
                              icon
                              size="lg"
                              aria-label="Open right sidebar"
                              data-tooltip="Toggle right sidebar"
                            >
                              <PanelRight size={20} strokeWidth={1.75} />
                            </Button>
                          </div>
                        }
                      >
                        <div class={chrome.glass} data-collapsed="">
                          <span ref={glassSheen} class={chrome.pillSurface} aria-hidden="true" />
                          <TerminalsButton hasTerminals={hasTerminals()} onOpen={() => {}} />
                        </div>
                        <Button
                          ref={glassSheen}
                          class={styles.barPill}
                          icon
                          size="lg"
                          aria-label="Open right sidebar"
                          data-tooltip="Toggle right sidebar"
                        >
                          <PanelRight size={20} strokeWidth={1.75} />
                        </Button>
                      </Show>
                    </Show>
                  </div>
                </header>
              </Show>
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
                ref={(el) => glassSheen(el, { rail: true })}
                class={appStyles.railGlint}
                data-side="right"
                aria-hidden="true"
              >
                <span class={appStyles.railGlintBeam} />
              </span>
            </div>
            <div class={`${styles.paneSlice} ${styles.paneSliceEnd}`}>
              <TerminalsButton hasTerminals={hasTerminals()} onOpen={() => {}} />
              <Button
                icon
                size="lg"
                aria-label="Close right sidebar"
                data-tooltip="Toggle right sidebar"
              >
                <PanelRight size={20} strokeWidth={1.75} />
              </Button>
            </div>
          </Show>
        </div>
      </WidthFrame>
      <NameDialogHost sheet={phone()} />
    </div>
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
          aria-label="Claude API key"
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
  specimenNode("specimen-sub-qa", "Run QA sweep", "idle"),
];

const SPECIMEN_SUBSCRIPTIONS = {
  peers: [specimenNode("specimen-peer-captain", "Release captain", "working")],
  quietSubagentIds: new Set(["specimen-sub-lint"]),
};

const SPECIMEN_ACTIVITY = {
  subagents: () => SPECIMEN_SUBAGENTS,
  subagentHostLabel: () => null,
  subscriptions: () => SPECIMEN_SUBSCRIPTIONS,
  harnessSubagents: () => SPECIMEN_HARNESS_SUBAGENTS,
  runningHarnessSubagents: () => [],
  bgKnown: () => true,
  bgItems: () => [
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
  ],
  stoppingIds: () => ({}),
  stopWork: async () => {},
  stopError: () => null,
  clearStopError: () => {},
} as unknown as ThreadActivityStore;

function specimenComparison(
  files: () => ReturnType<typeof changedFiles>,
  cwd: () => string,
  baseRef: string | null,
) {
  return {
    files,
    error: () => null,
    loading: () => false,
    settled: () => true,
    source: () => ({ hostId: null, cwd: cwd(), baseRef }),
    retry: () => {},
  };
}

function RightSidebarSpecimen() {
  const copy = useCopy();
  const [mode, setMode] = createSignal("thread");
  const base = "refs/remotes/origin/main";
  const worktreeSlug = () => copy("brawny-tiger", STRESS_BRANCH.replace(/\//g, "-"));
  const worktreeDirectory = () => `/Users/sam/.ren-daemon/worktrees/ren/${worktreeSlug()}`;
  const thread = () => ({
    ...specimenThread("Tighten the radius ladder"),
    cwd: worktreeDirectory(),
  });
  const location = () => {
    const base = specimenLocation(copy("main", STRESS_BRANCH));
    return {
      ...base,
      workspaceKind: "worktree",
      worktreeSlug: worktreeSlug(),
      workspaceDirectory: worktreeDirectory(),
      projectRootPath: base.workspaceDirectory,
      gitRuntime: {
        ...base.gitRuntime,
        aheadBehind: copy({ ahead: 3, behind: 5 }, { ahead: 128, behind: 46 }),
      },
    } as typeof base;
  };
  const view = createRightSidebarView({
    location: () => resolveThreadLocation(thread(), location()),
    diff: {
      hostId: () => null,
      baseRef: () => base,
      uncommitted: specimenComparison(() => changedFiles(copy(0, 128)), worktreeDirectory, null),
      branch: specimenComparison(() => changedFiles(copy(4, 1_024)), worktreeDirectory, base),
    },
  });
  return (
    <div class={s.stack}>
      <div class={s.row}>
        <Tabs
          items={RIGHT_SIDEBAR_MODES}
          value={mode()}
          onChange={setMode}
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
            <Button
              icon
              size="lg"
              aria-label="Close right sidebar"
              data-tooltip="Toggle right sidebar"
            >
              <PanelRight size={20} strokeWidth={1.75} />
            </Button>
          </div>
          <Show
            when={mode() === "thread"}
            fallback={<InlineEmpty class={panelStyles.empty}>{draftDetailsEmpty()}</InlineEmpty>}
          >
            <RightSidebar
              class={styles.rightSidebarBody}
              thread={thread()}
              view={view}
              activity={SPECIMEN_ACTIVITY}
              sameWorktreeThreads={[]}
              docked
              onOpenSubagent={() => {}}
              onOpenGit={() => {}}
              onOpenFiles={() => {}}
            />
          </Show>
        </aside>
      </div>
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
  const [contextState, setContextState] = createSignal("45");
  const contextUsage = createMemo(() =>
    contextState() === "none"
      ? null
      : {
          contextWindowMaxTokens: 200_000,
          contextWindowUsedTokens: Number(contextState()) * 2_000,
        },
  );
  const wakePill = createMemo(() => describeWakePill(WAKE_TARGETS[wakeState()] ?? []));
  const [text, setText] = createSignal("Tighten the radius ladder");
  const [openMenu, setOpenMenu] = createSignal<string | null>(null);
  const [columnWidth, setColumnWidth] = createSignal<number | null>(null);
  let columnEl!: HTMLDivElement;

  onMount(() => {
    const ro = new ResizeObserver((entries) => {
      setColumnWidth(entries[0]?.contentBoxSize[0]?.inlineSize ?? columnEl.clientWidth);
    });
    ro.observe(columnEl);
    onCleanup(() => ro.disconnect());
  });

  const entry = createMemo(() => catalog().find((e) => e.provider === harness()) ?? null);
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
          provider: harness(),
          modelId: modelId(),
          thinkingOptionId: reasoning(),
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
        <div class={s.labeled}>
          <Caption>context</Caption>
          <Tabs
            variant="rail"
            aria-label="Context usage"
            items={CONTEXT_STATES}
            value={contextState()}
            onChange={setContextState}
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
                    permissions={entry()?.modes ?? []}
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
                  <ContextMeter
                    class={composer.contextMeter}
                    lastUsage={contextUsage()}
                    open={openMenu() === "context"}
                    onOpenChange={(v) => setPickerOpen("context", v)}
                  />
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
                      data-tooltip="Queue for after current turn"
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
        source="App.tsx resolveTopBar ThreadTitleMenu TerminalsButton"
        note="The full-height four-corner stage on the deeper frame, its 28px corners concentric with the 38px bar buttons 8px inside its edge. With the panes closed, the quiet floating bar holds the sidebar toggle in its own glass circle, Search and New thread in one shared glass capsule separated by spacing alone, the real frosted title menu with its ThreadActions centered between equal side tracks, and Terminals in its own glass circle before the right sidebar circle on the right, while a phone groups its 44px buttons into two capsules around the title (Sidebar and New thread left, Terminals and Right sidebar right). Stage-level Back integrates as a leading ‹ segment inside the unified ThreadTitleMenu capsule with a 3px concentric inset and a 6px left hover/active/focus bleed on the title segment so the text keeps 12px visual clearance without widening the resting gap or overlapping hit targets: subagents hide ‹ while Subagent tree is docked in the right sidebar and show the split pill when undocked or on phone, while link/Peek returns keep ‹ visible even with panes open. With both panes open on a top-level thread the stage carries no bar at all, and the right sidebar header mirrors the left sidebar's around the stage. Pin, Mark as unread, and Move to update this page only."
        wide
      >
        <ThreadHeaderSpecimen />
      </Specimen>
      <Specimen
        title="Sidebar footer"
        source="App.tsx .paneFooter"
        note="The 260px sidebar's one-row footer pairs the 32px left-clustered usage trigger with the Settings gear on both desktop and phone (44px drawer footer on a phone), aligned to the row ink rail and flush with the stage's bottom edge. While Antigravity runs on its API key, a neutral key pill follows its value, or stands alone after the Antigravity mark when only the key is pinned. The opened card marks the key Off or On beside Spend, and Edit swaps Spend for Pin and Hide: unpinning the key clears the pill from the footer, while hiding the key or the whole card clears it from both."
      >
        <LeftSidebarFooterSpecimen />
      </Specimen>
      <Specimen
        title="Right sidebar"
        source="RightSidebarPanel.tsx RightSidebar.tsx"
        note="The docked panel beside the stage edge, with no tabs: Terminals at the header's inner edge and the right sidebar toggle at its outer edge, then one scroll of Location, Git, Subagents, Background, and Same worktree. A completed harness subagent shows no status text, and Background shows no count. A remote project renders as a full clickable row ending in a softly visible ExternalLink (0.55 lifting to 1 on hover), while quiet navigation rows (Changes, Commits, Instructions, Subagents, Same worktree, Recent) carry no trailing arrow so metadata sits flush on the right ink rail at rest and on hover. Info rows with utility buttons (worktree/path, local Project, Branch) never trigger hoverGlide or a whole-row hover pill: values stay drag-selectable and unmasked while quiet in-flow utility buttons sit permanently on the right ink rail across desktop and touch, stepping up on row hover, focus-within, and high contrast. Git holds three rows: the branch with a persistent focusable behind count (owning its own tooltip and warn tone when auto-update is blocked) beside Copy branch, then Changes and Commits rows that open the Git dialog's two tabs. When a draft has no chosen location yet, the docked pane shows one line that says to choose one."
        wide
      >
        <WidthFrame>
          <RightSidebarSpecimen />
        </WidthFrame>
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
        note="Dictation happens inside the card at its resting height, where Discard takes the Attach slot and Finish dictation takes Send's, and the toolbar and the row crossfade in lockstep. An empty draft shows a blinking caret and Listening… until words arrive, and a draft or live words stay open in place. Recording tints the edge toward the accent and lifts the card to the floating shadow. Transcribing crossfades the caret and Listening… into a breathing dot and a shimmering Transcribing… at the insertion point, inline after a draft, while the row keeps the captured waveform dimmed and the final time muted, and Finish holds a spinner. Finish here fakes a transcript after a moment."
        wide
      >
        <ComposerDictationSpecimen />
      </Specimen>
      <HostsSpecimen />
    </Section>
  );
}

import { createMemo, createSignal, Match, Show, Switch } from "solid-js";
import type { RenAgent } from "@ren/client";
import TriangleExclamationPoint from "lucide-solid/icons/triangle-exclamation-point";
import type { PromptRequest } from "../../lib/composer/prompts";
import type { QuickSwitcherItem } from "../../lib/shell/quickSwitcher";
import type { SidebarNode, SidebarSections } from "../../lib/sidebar/sidebar";
import { buildWorkbenchSearch, type WorkbenchScenarioId } from "./workbenchUrl";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { t } from "../../lib/i18n/runtime";
import { formatThreadStatusLabel, type ThreadStatusKind } from "../../lib/daemon/threads";
import { PromptCard } from "../composer/PromptCard";
import { ThreadRow } from "../rightSidebar/ActivityRows";
import { ThreadList } from "../sidebar/ThreadList";
import { QuickSwitcher } from "../sidebar/QuickSwitcher";
import switcherStyles from "../sidebar/QuickSwitcher.module.css";
import { StatusRow } from "../timeline/StatusRow";
import type { ThreadActionHandlers } from "../thread/ThreadActions";
import { AccountTag } from "../ui/AccountTag";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { DiagnosticBlock } from "../ui/Callout";
import { CopyButton } from "../ui/CopyButton";
import { EditorialCompactCard } from "../ui/EditorialCard";
import { Pill } from "../ui/Pill";
import { StateGlyph } from "../ui/StateGlyph";
import { InlineEmpty } from "../ui/States";
import { Tabs } from "../ui/Tabs";
import { SIDEBAR_STATE, STRESS_THREAD_TITLE } from "./fixtures";
import { Caption, Section, Specimen, specimenSettings, useCopy, WidthFrame } from "./Specimen";
import styles from "./ScenariosSection.module.css";

const SCENARIO_TABS: ReadonlyArray<{ id: WorkbenchScenarioId; label: string }> = [
  { id: "needs_input", label: "Needs input" },
  { id: "running", label: "Running" },
  { id: "error", label: "Error" },
];

const SCENARIO_STATUS: Record<WorkbenchScenarioId, ThreadStatusKind> = {
  needs_input: "needs_input",
  running: "working",
  error: "failed",
};

const SCENARIO_TONE = {
  needs_input: "warn",
  running: "accent",
  error: "danger",
} as const;

const SCENARIO_SUMMARY: Record<WorkbenchScenarioId, string> = {
  needs_input: "Permission request waiting on the user",
  running: "Active turn executing verification checks",
  error: "Turn failed with a recoverable command error",
};

const SCENARIO_REQUEST: PromptRequest = {
  id: "scenario-perm-1",
  kind: "permission",
  name: "Bash",
  title: "Run production build",
  description: "pnpm run verify",
  input: { command: "pnpm run verify" },
  suggestions: [{ behavior: "allow", scope: "session" }],
} as unknown as PromptRequest;

const NOOP = () => {};
const NOOP_ASYNC = async () => {};
const NOOP_POWER = async () => false;

const SCENARIO_THREAD_ACTIONS: ThreadActionHandlers = {
  rename: NOOP_ASYNC,
  togglePin: NOOP,
  setUnread: NOOP,
  moveToFolder: NOOP,
  createFolder: NOOP,
  dismissFailed: NOOP,
  isConnected: () => true,
  powerState: () => null,
  runPower: NOOP_POWER,
  clearPowerError: NOOP,
  registerPowerMenu: () => NOOP,
};

function makeScenarioThread(id: string, title: string, scenario: WorkbenchScenarioId): RenAgent {
  return {
    id,
    title,
    status: scenario === "running" ? "running" : scenario === "error" ? "error" : "idle",
    provider: "claude",
    model: "claude-opus-4-1",
    cwd: "/Users/sam/Developer/ren",
    requiresAttention: scenario === "needs_input",
    pendingPermissions: scenario === "needs_input" ? [SCENARIO_REQUEST] : [],
    labels: {},
  } as unknown as RenAgent;
}

function makeQuietThread(): RenAgent {
  return {
    id: "scenario-neighbor",
    title: "Tighten sidebar contrast tokens",
    status: "idle",
    provider: "codex",
    model: "gpt-5-codex",
    cwd: "/Users/sam/Developer/ren",
    requiresAttention: false,
    pendingPermissions: [],
    labels: {},
  } as unknown as RenAgent;
}

export function ScenariosSection() {
  const copy = useCopy();
  const { scenario, setScenario, phone, width, stress, speed, chroma } = specimenSettings;
  const [selectedId, setSelectedId] = createSignal<string | null>("scenario-neighbor");
  const [previewActiveKey, setPreviewActiveKey] = createSignal<"primary" | "neighbor">("primary");
  const [switcherOpen, setSwitcherOpen] = createSignal(false);
  const [answered, setAnswered] = createSignal(false);
  let lastPointerPos: { x: number; y: number } | null = null;

  const threadTitle = createMemo(() =>
    copy("Audit design-system token drift", STRESS_THREAD_TITLE),
  );
  const statusKind = createMemo(() => SCENARIO_STATUS[scenario()]);
  const primaryThread = createMemo(() =>
    makeScenarioThread("scenario-primary", threadTitle(), scenario()),
  );
  const quietThread = makeQuietThread();

  const primaryNode = createMemo<SidebarNode>(() => ({
    thread: primaryThread(),
    location: null,
    parentId: null,
    contextLabel: "ren / w345-ds-workbench",
    ownStatus: statusKind(),
    effectiveStatus: statusKind(),
    latestActivityAt: "2026-12-25T05:00:00.000Z",
    children: [],
  }));

  const quietNode = createMemo<SidebarNode>(() => ({
    thread: quietThread,
    location: null,
    parentId: null,
    contextLabel: "ren / main",
    ownStatus: "idle",
    effectiveStatus: "idle",
    latestActivityAt: "2026-12-25T04:00:00.000Z",
    children: [],
  }));

  const sections = createMemo<SidebarSections>(() => ({
    pinned: [],
    folders: [],
    inbox: [primaryNode(), quietNode()],
  }));

  const switcherItems = createMemo<readonly QuickSwitcherItem[]>(() => [
    {
      kind: "thread",
      key: "thread:scenario-primary",
      threadId: primaryThread().id,
      title: threadTitle(),
      detail: "ren / w345-ds-workbench",
      shortId: "a3f9c2",
      parentTitle: null,
      status: statusKind(),
      model: "claude-opus-4-1",
      harness: "claude",
      latestActivityAt: "2026-12-25T05:00:00.000Z",
      hostLabel: "Primary",
      keywords: [threadTitle(), "w345-ds-workbench"],
    },
    {
      kind: "thread",
      key: "thread:scenario-neighbor",
      threadId: quietThread.id,
      title: quietThread.title ?? "Tighten sidebar contrast tokens",
      detail: "ren / main",
      shortId: "b71e0a",
      parentTitle: null,
      status: "idle",
      model: "gpt-5-codex",
      harness: "codex",
      latestActivityAt: "2026-12-25T04:00:00.000Z",
      keywords: ["sidebar", "contrast"],
    },
  ]);

  const nodeById = createMemo(
    () =>
      new Map<string, SidebarNode>([
        [primaryNode().thread.id, primaryNode()],
        [quietNode().thread.id, quietNode()],
      ]),
  );

  const shareUrl = createMemo(() => {
    const search = buildWorkbenchSearch("?design", {
      section: "scenarios",
      specimen: null,
      scenario: scenario(),
      width: width(),
      stress: stress(),
      speed: speed(),
      chroma: chroma(),
    });
    return `${location.origin}${location.pathname}${search}`;
  });

  const changeScenario = (next: WorkbenchScenarioId) => {
    setScenario(next);
    setAnswered(false);
  };

  return (
    <Section
      id="scenarios"
      title="Cross-surface scenarios"
      source="ThreadList.tsx QuickSwitcher.tsx ActivityRows.tsx PromptCard.tsx"
    >
      <Specimen
        id="cross-surface-thread-state"
        title="One thread across four surfaces"
        source="THREAD_STATUS_INK StateGlyph PromptCard"
        note="Switch the scenario state to verify that left sidebar rows, QuickSwitcher results, right-sidebar activity rows, and stage prompts/errors tell one consistent story."
        wide
      >
        <div class={styles.toolbar}>
          <Tabs
            variant="rail"
            aria-label="Scenario thread state"
            items={SCENARIO_TABS}
            value={scenario()}
            onChange={changeScenario}
          />
          <Pill tone={SCENARIO_TONE[scenario()]}>{formatThreadStatusLabel(statusKind())}</Pill>
          <span class={styles.summary}>{SCENARIO_SUMMARY[scenario()]}</span>
          <div class={styles.toolbarEnd}>
            <CopyButton label="Copy scenario link" copiedLabel="Link copied" text={shareUrl()} />
          </div>
        </div>

        <WidthFrame>
          <div class={styles.gridWrap}>
            <div class={styles.grid} data-host-id="" data-scenario-state={scenario()}>
              <div class={styles.surface}>
                <div class={styles.surfaceHead}>
                  <span class={styles.surfaceTitle}>Left sidebar</span>
                  <Caption>ThreadList</Caption>
                </div>
                <div class={styles.sidebarShell}>
                  <ThreadList
                    sections={sections()}
                    nodeById={nodeById()}
                    selectedId={selectedId()}
                    connState="connected"
                    initialLoaded
                    error={null}
                    onRetry={NOOP}
                    sidebarState={SIDEBAR_STATE}
                    collapsedFolders={{}}
                    collapsedSections={{}}
                    visible
                    onSortChange={NOOP}
                    onSelect={(id) => setSelectedId(id)}
                    onRenameFolder={NOOP}
                    onDeleteFolder={NOOP}
                    onToggleFolderCollapsed={NOOP}
                    onToggleSectionCollapsed={NOOP}
                    threadActions={SCENARIO_THREAD_ACTIONS}
                  />
                </div>
              </div>

              <div class={styles.surface}>
                <div class={styles.surfaceHead}>
                  <span class={styles.surfaceTitle}>Quick switcher</span>
                  <Button variant="ghost" size="sm" onClick={() => setSwitcherOpen(true)}>
                    Open live modal
                  </Button>
                </div>
                <div
                  class={styles.switcherPreview}
                  ref={(el) => {
                    attachHoverGlide(el, {
                      rows: `.${switcherStyles.row}`,
                      cursor: '[data-thread-row-active="true"]',
                      isSelected: () => false,
                    });
                  }}
                >
                  <div>
                    <BaseButton
                      data-thread-row="true"
                      data-thread-row-active={previewActiveKey() === "primary" ? "true" : undefined}
                      class={`${switcherStyles.row} ${previewActiveKey() === "primary" ? switcherStyles.rowActive : ""}`}
                      onPointerMove={(e) => {
                        if (e.pointerType !== "mouse") return;
                        const moved =
                          lastPointerPos &&
                          (lastPointerPos.x !== e.clientX || lastPointerPos.y !== e.clientY);
                        lastPointerPos = { x: e.clientX, y: e.clientY };
                        if (moved) setPreviewActiveKey("primary");
                      }}
                      onClick={() => setSwitcherOpen(true)}
                    >
                      <StateGlyph kind={statusKind()} model="claude-opus-4-1" harness="claude" />
                      <span class={switcherStyles.title}>{threadTitle()}</span>
                      <span class={switcherStyles.srOnly}>
                        {t("switcher.sr.status", { status: formatThreadStatusLabel(statusKind()) })}
                      </span>
                      <span class={switcherStyles.srOnly}>{t("switcher.sr.separator")}</span>
                      <span class={switcherStyles.detail}>ren / w345-ds-workbench</span>
                      <span class={switcherStyles.srOnly}>{t("switcher.sr.separator")}</span>
                      <span class={switcherStyles.shortId}>a3f9c2</span>
                      <span class={switcherStyles.srOnly}>{t("switcher.sr.separator")}</span>
                      <AccountTag class={switcherStyles.hostTag} label="Primary" />
                    </BaseButton>
                    <BaseButton
                      data-thread-row="true"
                      data-thread-row-active={
                        previewActiveKey() === "neighbor" ? "true" : undefined
                      }
                      class={`${switcherStyles.row} ${previewActiveKey() === "neighbor" ? switcherStyles.rowActive : ""} ${switcherStyles.rowIdle}`}
                      onPointerMove={(e) => {
                        if (e.pointerType !== "mouse") return;
                        const moved =
                          lastPointerPos &&
                          (lastPointerPos.x !== e.clientX || lastPointerPos.y !== e.clientY);
                        lastPointerPos = { x: e.clientX, y: e.clientY };
                        if (moved) setPreviewActiveKey("neighbor");
                      }}
                      onClick={() => setSwitcherOpen(true)}
                    >
                      <StateGlyph kind="idle" model="gpt-5-codex" harness="codex" />
                      <span class={switcherStyles.title}>{quietThread.title}</span>
                      <span class={switcherStyles.srOnly}>
                        {t("switcher.sr.status", { status: formatThreadStatusLabel("idle") })}
                      </span>
                      <span class={switcherStyles.srOnly}>{t("switcher.sr.separator")}</span>
                      <span class={switcherStyles.detail}>ren / main</span>
                      <span class={switcherStyles.srOnly}>{t("switcher.sr.separator")}</span>
                      <span class={switcherStyles.shortId}>b71e0a</span>
                    </BaseButton>
                  </div>
                </div>
              </div>

              <div class={styles.surface}>
                <div class={styles.surfaceHead}>
                  <span class={styles.surfaceTitle}>Right sidebar</span>
                  <Caption>ActivityRows ThreadRow</Caption>
                </div>
                <div class={styles.rightShell}>
                  <ThreadRow
                    node={primaryNode()}
                    age={scenario() === "running" ? "18s" : undefined}
                  />
                  <ThreadRow node={quietNode()} />
                </div>
              </div>

              <div class={styles.surface}>
                <div class={styles.surfaceHead}>
                  <span class={styles.surfaceTitle}>Stage prompt & status</span>
                  <Caption>
                    {scenario() === "needs_input"
                      ? "PromptCard"
                      : scenario() === "running"
                        ? "StatusRow"
                        : "EditorialCompactCard"}
                  </Caption>
                </div>
                <div class={styles.stageShell}>
                  <Switch>
                    <Match when={scenario() === "needs_input"}>
                      <Show
                        when={!answered()}
                        fallback={
                          <div class={styles.answeredRow}>
                            <Caption>Prompt responded</Caption>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setAnswered(false)}
                            >
                              Reset prompt
                            </Button>
                          </div>
                        }
                      >
                        <PromptCard
                          threadId={primaryThread().id}
                          hostId={null}
                          readFile={null}
                          cwd="/Users/sam/Developer/ren"
                          threads={[primaryThread(), quietThread]}
                          requests={[SCENARIO_REQUEST]}
                          disabled={false}
                          onRespond={() => {
                            setAnswered(true);
                            return Promise.resolve();
                          }}
                        />
                      </Show>
                    </Match>
                    <Match when={scenario() === "running"}>
                      <StatusRow
                        label="Running verification checks"
                        running
                        startedAtMs={Date.now() - 18_000}
                        resetKey="scenario-running"
                      />
                      <InlineEmpty detail="PromptCard mounts only when a turn pauses for input.">
                        No pending prompt while running
                      </InlineEmpty>
                    </Match>
                    <Match when={scenario() === "error"}>
                      <EditorialCompactCard
                        as="h3"
                        tone="danger"
                        title="Verification command failed"
                        icon={
                          <TriangleExclamationPoint
                            size={16}
                            strokeWidth={1.85}
                            aria-hidden="true"
                          />
                        }
                        detail="pnpm run verify exited with status 1 in src/styles/cssInvariants.test.ts."
                      >
                        <DiagnosticBlock>
                          {
                            "FAIL src/styles/cssInvariants.test.ts\nAssertionError: expected [] to deeply equal ['src/components/ui/ReadingDialog.module.css:13 .transcriptWidth width']"
                          }
                        </DiagnosticBlock>
                      </EditorialCompactCard>
                    </Match>
                  </Switch>
                </div>
              </div>
            </div>
          </div>
        </WidthFrame>

        <QuickSwitcher
          open={switcherOpen()}
          isMobile={phone()}
          items={switcherItems()}
          currentThreadId={selectedId()}
          history={{
            client: null,
            onResume: async () => "scenario-primary",
            onRestore: async () => null,
            onImport: async () => "scenario-primary",
            onOpenThread: NOOP,
            onOpenWorktree: NOOP,
          }}
          onClose={() => setSwitcherOpen(false)}
          onSelect={(item) => {
            if (item.kind === "thread") setSelectedId(item.threadId);
            setSwitcherOpen(false);
          }}
        />
      </Specimen>
    </Section>
  );
}

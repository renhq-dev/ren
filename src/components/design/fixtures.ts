import type { Thread, ThreadQueueItem, Location } from "../../lib/daemon/domain";
import type { LocationDiffFile } from "../../lib/git/locationDiff";
import { resolveTargetDisplay, type HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { HarnessOption } from "../../lib/harnesses/options";
import type { HarnessSubagentInfo } from "../../lib/daemon/client";
import type { PromptRequest } from "../../lib/composer/prompts";
import type { SelectGroup, SelectOption } from "../../lib/interaction/select";
import type { SidebarState } from "@ren/protocol/ren/sidebar";
import type { SkillEntry } from "../../lib/composer/skills";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import {
  buildTerminalLocations,
  type LocationRecord,
  type TerminalLocationSections,
} from "../../lib/terminals/terminalLocations";
import {
  FORK_ORIGIN_TYPE,
  type ForkOrigin,
  type HarnessSwitch,
  type TimelineItem,
  type StepItem,
} from "../../lib/timeline/timeline";
import type { DirectoryEntry } from "../../lib/media/directoryPreview";
import type { TurnDiff } from "../../lib/timeline/stepsSummary";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import type { RightSidebarProps } from "../rightSidebar/RightSidebar";
import designClip from "./design-clip.mp4";

export const STRESS_PATH =
  "~/Developer/ren/src/components/design/fixtures/an-extremely-long-directory-name-without-any-natural-break-points/DesignSystemSpecimenWithAnUnreasonablyLongFileName.tsx";

export const STRESS_THREAD_TITLE =
  "Investigate why the sidebar loses its scroll position after switching between pinned threads on an iPad with a hardware keyboard attached";

export const STRESS_BRANCH =
  "dev/feat-1234-rebuild-the-entire-specimen-page-with-stress-fixtures-and-container-queries";

const REASONING = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "max", label: "Max" },
];

const PERMISSIONS = [
  {
    id: "default",
    label: "Default",
    icon: "ShieldCheck",
    description: "Ask before edits and commands",
  },
  {
    id: "acceptEdits",
    label: "Accept edits",
    icon: "ShieldPlus",
    description: "Edit files without asking",
  },
  {
    id: "auto",
    label: "Auto",
    icon: "ShieldEllipsis",
    description: "Auto-approve edits and safe commands",
  },
  { id: "plan", label: "Plan", icon: "Shield", description: "Read and plan, never edit" },
  {
    id: "bypassPermissions",
    label: "Full access",
    icon: "ShieldOff",
    description: "Run anything without asking",
  },
];

export const HARNESS_CATALOG: HarnessCatalogEntry[] = [
  {
    harnessId: "claude",
    label: "Claude Code",
    defaultPermissionId: "default",
    models: [
      {
        id: "claude-opus-4-1",
        label: "Opus 4.1",
        description: "Deepest reasoning for long tasks",
        isDefault: true,
        reasoningOptions: REASONING,
        defaultReasoningId: "high",
      },
      {
        id: "claude-sonnet-4-5",
        label: "Sonnet 4.5",
        description: "Fast and capable",
        reasoningOptions: REASONING,
        defaultReasoningId: "medium",
      },
      {
        id: "claude-3-7-sonnet",
        label: "Sonnet 3.7",
        legacy: true,
        reasoningOptions: [],
      },
    ],
    permissions: PERMISSIONS,
  },
  {
    harnessId: "codex",
    label: "Codex",
    defaultPermissionId: "default",
    models: [
      {
        id: "gpt-5-codex",
        label: "GPT-5 Codex",
        isDefault: true,
        reasoningOptions: REASONING,
        defaultReasoningId: "medium",
      },
    ],
    permissions: PERMISSIONS,
  },
  {
    harnessId: "gemini",
    label: "Antigravity",
    defaultPermissionId: "default",
    models: [
      {
        id: "gemini-2.5-pro",
        label: "Gemini 2.5 Pro",
        isDefault: true,
        reasoningOptions: REASONING,
        defaultReasoningId: "medium",
      },
    ],
    permissions: PERMISSIONS,
  },
];

export const STRESS_MODEL_LABEL = "Opus 4.1 with an unusually long display name for wrapping";

export const TOOLBAR_OPTIONS: HarnessOption[] = [
  { key: "fast", type: "toggle", label: "Fast", icon: "zap", defaultValue: false },
  {
    key: "verbosity",
    type: "select",
    label: "Verbosity",
    defaultValue: "medium",
    choices: [
      { value: "low", label: "Low" },
      { value: "medium", label: "Medium" },
      { value: "high", label: "High" },
    ],
  },
  { key: "todos", type: "toggle", label: "Todo list", icon: "list-todo", defaultValue: true },
  { key: "review", type: "toggle", label: "Self review", defaultValue: false },
];

export const MODEL_GROUPS: SelectGroup[] = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "gemini", label: "Antigravity" },
];

export const MODEL_OPTIONS: SelectOption[] = [
  { value: "claude-opus-4-1", label: "Opus 4.1", group: "claude" },
  { value: "claude-sonnet-4-5", label: "Sonnet 4.5", group: "claude" },
  { value: "claude-3-7-sonnet", label: "Sonnet 3.7", group: "claude", disabled: true },
  { value: "gpt-5-codex", label: "GPT-5 Codex", group: "codex" },
  { value: "gpt-5", label: "GPT-5", group: "codex" },
  { value: "gemini-2.5-pro", label: "Gemini 2.5 Pro", group: "gemini" },
  { value: "gemini-2.5-flash", label: "Gemini 2.5 Flash", group: "gemini" },
];

export const ZONE_OPTIONS: SelectOption[] = [
  "Europe/Madrid",
  "Europe/London",
  "America/New_York",
  "America/Los_Angeles",
  "Asia/Tokyo",
  "Australia/Sydney",
  "UTC",
].map((zone) => ({ value: zone, label: zone.replace(/_/g, " ") }));

export const EMPTY_SIDEBAR_ACTIVITY: RightSidebarProps["activity"] = {
  subscriptions: () => ({ peers: [], quietSubagentIds: new Set() }),
  bgItems: () => [],
  bgKnown: () => true,
  stoppingIds: () => ({}),
  stopWork: async () => {},
  stopError: () => null,
  clearStopError: () => {},
};

const THREAD_ID = "a3f9c2d1-design-specimen";

export function specimenThread(title: string): Thread {
  return {
    id: THREAD_ID,
    title,
    status: "idle",
    provider: "claude",
    model: "claude-opus-4-1",
    cwd: "/Users/sam/Developer/ren",
    createdAt: "2026-12-14T04:00:00.000Z",
    updatedAt: "2026-12-14T04:00:00.000Z",
    lastUserMessageAt: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    persistence: null,
    requiresAttention: false,
    pendingPermissions: [],
    labels: {},
  };
}

export const SPECIMEN_HARNESS_SUBAGENTS: readonly HarnessSubagentInfo[] = (
  [
    [
      "running",
      "Audit the radius tokens",
      "claude",
      "claude-haiku-4-5",
      "Explore, High, 16.5k tokens",
    ],
    ["completed", "Map every card radius", "codex", "gpt-5.4", null],
    ["failed", "Measure the iPad corners", "antigravity", "gemini-4-neon-high", null],
    ["canceled", "Compare the old ladder", "claude", null, null],
  ] as const
).map(([status, title, harnessId, model, subtitle]) => ({
  id: `design-harness-subagent-${status}`,
  harnessId,
  model,
  title,
  subtitle,
  status,
  cwd: null,
  createdAt: "2026-12-14T04:00:00.000Z",
}));

const SENDER_ID = "b71e0a44-design-sender";

export function senderThread(title: string): Thread {
  return {
    ...specimenThread(title),
    id: SENDER_ID,
    provider: "gemini",
    model: "gemini-2.5-pro",
  };
}

export const SIDEBAR_STATE: SidebarState = {
  version: 1,
  rev: 0,
  folders: [
    { id: "f-design", name: "Design" },
    { id: "f-release", name: "Release" },
  ],
  agentFolders: {},
  pinnedIds: [],
  unreadIds: [],
  sortMode: "attention",
  recentDestinations: [],
  lastProvider: null,
  providerPrefs: {},
};

export function specimenLocation(branch: string): Location {
  return {
    id: "w-design",
    name: "ren",
    projectId: "ren",
    projectDisplayName: "ren",
    projectRootPath: "/Users/sam/Developer/ren",
    projectKind: "git",
    workspaceKind: "checkout",
    status: "done",
    statusEnteredAt: null,
    activityAt: null,
    archivingAt: null,
    branch,
    workspaceDirectory: "/Users/sam/Developer/ren",
    gitRuntime: { currentBranch: branch, remoteUrl: "https://github.com/sam/ren.git" },
  };
}

const SPECIMEN_HOME = "/Users/sam";

function specimenWorktree(
  id: string,
  projectId: string,
  slug: string,
  activityAt: string,
): LocationRecord {
  return {
    id,
    projectId,
    projectDisplayName: projectId,
    workspaceKind: "worktree",
    workspaceDirectory: `${SPECIMEN_HOME}/.ren-daemon/worktrees/${projectId}/${slug}`,
    worktreeSlug: slug,
    branch: slug,
    gitRuntime: null,
    archivingAt: null,
    activityAt,
  };
}

export function terminalLocationSections(stress: boolean): TerminalLocationSections {
  const slug = stress ? STRESS_BRANCH.replace(/\//g, "-") : "brawny-tiger";
  const other = stress ? "a-project-with-a-very-long-display-name" : "toolkit";
  const current = specimenWorktree("w-tree", "ren", slug, "2026-12-16T09:00:00.000Z");
  const project = (projectId: string, projectKind: "git" | "directory", root: string) => ({
    projectId,
    projectKind,
    projectRootPath: `${SPECIMEN_HOME}/${root}`,
    projectDisplayName: projectId,
  });
  return buildTerminalLocations({
    scope: { locationId: current.id, cwd: current.workspaceDirectory },
    locationSources: {
      locations: [
        current,
        specimenWorktree("w-owl", "ren", "calm-owl", "2026-12-16T08:00:00.000Z"),
        specimenWorktree("w-fox", other, "quick-fox", "2026-12-15T08:00:00.000Z"),
      ],
      projects: [
        project("ren", "git", "Developer/ren"),
        project("toolkit", "git", "Developer/toolkit"),
        project("notes", "directory", "Documents/notes"),
      ],
    },
    homeDir: SPECIMEN_HOME,
  });
}

export function changedFiles(count: number): LocationDiffFile[] {
  return Array.from({ length: count }, (_, i) => ({
    path: `src/file-${i}.ts`,
    additions: i + 1,
    deletions: i,
    isNew: false,
    isDeleted: false,
    hunks: [],
    status: "ok",
  }));
}

export const INLINE_TOKENS_SAMPLE = `Start in [src/components/composer/](file:///Users/sam/Developer/ren/src/components/composer/) and check \`createDraftStore()\` in [Composer.tsx](file:///Users/sam/Developer/ren/src/components/composer/Composer.tsx#L120). Compare \`--bg-control\` with \`--bg-surface-3\` in [tokens.css](file:///Users/sam/Developer/ren/src/styles/tokens.css#L12-L40).
Follow [\`resolveStageBar\`](https://github.com/sam/ren/blob/main/src/lib/layout.ts) in [layout.ts](file:///Users/sam/Developer/ren/src/lib/layout.ts) and send [@Token audit](thread://b71e0a44-design-sender) the [design doc](https://github.com/sam/ren/blob/main/docs/DESIGN_SYSTEM.md).`;

export const MARKDOWN_SAMPLE = `# Ship the \`w38\` pass

## Inline \`code\` in a heading

${INLINE_TOKENS_SAMPLE}

### Token audit

**Write-through:** The **canvas** stays calm and the *accent* is reserved for links like [the design doc](https://github.com/sam/ren/blob/main/docs/DESIGN_SYSTEM.md), checkmarks, \`--accent\` fills, and threads like [@Token audit](thread://b71e0a44-design-sender).

#### Edge fallback

Secondary headings step down cleanly below \`###\` and bold lead-ins, while links like [typography notes](https://cuvii.dev/notes/typography_gpy) exercise descenders and underscores in \`LinkPreview\`.

- Surfaces step by elevation across canvas, raised panels, buttons, and active rows so nested containers stay legible without heavy borders
- Ink steps by contrast from primary copy down to contextual muted metadata
  - Nested items keep the same gap

1. Rebuild the tokens:
   \`\`\`sh
   pnpm run build
   \`\`\`
2. Check the specimen

- [x] Desktop
- [ ] Phone

> Never write a hex color in a component.

| Token | Role | Contrast |
| :--- | :---: | ---: |
| \`--bg-canvas\` | Ground | 1.00:1 |
| \`--text-muted\` | Canvas ink | 4.83:1 |
| \`--accent-text\` | Soft accent | 7.01:1 |`;

export const STRESS_MARKDOWN = `${MARKDOWN_SAMPLE}

A path with no break points: \`${STRESS_PATH}\`

https://example.com/an/extremely/long/link/that/keeps/going/without/spaces/to/check/wrapping/inside/prose`;

export const CODE_SAMPLE = `\`\`\`ts
export function concentric(outer: number, inset: number): number {
  return Math.max(0, outer - inset);
}
\`\`\``;

export function assistantReply(text: string): TimelineItem {
  const portrait = MEDIA_VIEWER_PHOTOS[1];
  return {
    key: "design-assistant",
    type: "assistant_message",
    text: `${text}\n\n${CODE_SAMPLE}\n\n![${portrait.alt}](${portrait.src})\n\n![Dialog shadow capture](${designClipSrc()})`,
    messageId: "m-assistant",
    epoch: "design",
    seqEnd: 2,
  };
}

export function userMessage(text: string): TimelineItem {
  return { key: "design-user", type: "user_message", text, messageId: "m-user" };
}

export function forkChapters(sourceAgentId: string | null, stress: boolean): TimelineItem[] {
  const entries: Array<[string, ForkOrigin]> = [
    [
      "design-fork-linked",
      {
        sourceAgentId,
        sourceTitle: stress ? STRESS_THREAD_TITLE : "Stream cache latency",
        turnNumber: 3,
        totalTurns: 5,
      },
    ],
    [
      "design-fork-plain",
      {
        sourceAgentId: null,
        sourceTitle: stress ? STRESS_THREAD_TITLE : "Auth refresh",
        turnNumber: null,
        totalTurns: null,
      },
    ],
    [
      "design-fork-legacy",
      {
        sourceAgentId: null,
        sourceTitle: null,
        turnNumber: null,
        totalTurns: null,
      },
    ],
  ];
  return entries.map(([key, forkOrigin]) => ({ key, type: FORK_ORIGIN_TYPE, forkOrigin }));
}

const DESIGN_UPLOADS = "/Users/sam/.ren-daemon/uploads";

export function designClipSrc(): string {
  return new URL(designClip, typeof location === "undefined" ? "http://localhost" : location.origin)
    .href;
}

export function userSingleVideoMessage(key: string, text: string, stress: boolean): TimelineItem {
  const name = stress
    ? "ScreenRecording_12-16-2026 14-22-46_1-with-a-very-long-name.mp4"
    : "ScreenRecording.mp4";
  return {
    key,
    type: "user_message",
    text,
    messageId: key,
    files: [
      {
        id: `${key}-clip`,
        path: designClipSrc(),
        fileName: name,
        mimeType: "video/mp4",
        size: 1_400_000,
        kind: "video",
      },
    ],
  };
}

export function userAttachmentMessage(key: string, text: string, stress: boolean): TimelineItem {
  const name = stress
    ? "ScreenRecording_12-16-2026 14-22-46_1-with-a-very-long-name.mp4"
    : "ScreenRecording.mp4";
  const doc = stress
    ? "release-checklist-for-the-attachment-sync-and-inline-video-rollout.md"
    : "release-notes.md";
  return {
    key,
    type: "user_message",
    text,
    messageId: key,
    images: [
      {
        id: `${key}-img-1`,
        path: MEDIA_VIEWER_PHOTOS[0].src,
        fileName: "dialog.png",
        mimeType: "image/svg+xml",
      },
      {
        id: `${key}-img-2`,
        path: MEDIA_VIEWER_PHOTOS[2].src,
        fileName: "shadow-closeup.png",
        mimeType: "image/svg+xml",
      },
    ],
    files: [
      {
        id: `${key}-clip`,
        path: designClipSrc(),
        fileName: text ? name : "ScreenRecording.mp4",
        mimeType: "video/mp4",
        size: 1_400_000,
        kind: "video",
      },
      {
        id: `${key}-doc`,
        path: `${DESIGN_UPLOADS}/${key}-doc/${doc}`,
        fileName: doc,
        mimeType: "text/markdown",
        size: 4_200,
        kind: "file",
      },
      ...(text ? [{ fileName: "Pasted notes", kind: "text" as const }] : []),
    ],
  };
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const messageCall = {
  type: "tool_call",
  name: "message",
  status: "completed",
  detail: { type: "unknown", input: null, output: null },
} as const;

export function threadMessage(text: string, senderTitle: string): TimelineItem {
  return {
    ...messageCall,
    key: "design-thread-message",
    callId: "design-thread-message",
    timestamp: minutesAgo(3),
    threadMessage: { event: "message", senderId: SENDER_ID, senderTitle, text },
  };
}

export function threadMessageFinished(senderTitle: string): TimelineItem {
  return {
    ...messageCall,
    key: "design-thread-message-peek",
    callId: "design-thread-message-peek",
    timestamp: minutesAgo(2),
    threadMessage: { event: "finished", senderId: SENDER_ID, senderTitle, text: "" },
  };
}

export const THREAD_MESSAGE_FINISHED: TimelineItem = {
  ...messageCall,
  key: "design-thread-message-finished",
  callId: "design-thread-message-finished",
  timestamp: minutesAgo(1),
  threadMessage: { event: "errored", senderId: null, senderTitle: "Release checklist", text: "" },
};

export function queueItems(senderTitle: string, stress: boolean): ThreadQueueItem[] {
  const other = "0d5c9e1f-6a7b-4c3d-8e2f-1a2b3c4d5e6f";
  const otherTitle = stress
    ? "Rebuild the entire specimen page with stress fixtures for every section"
    : "Release checklist";
  const base = {
    seq: 1,
    enqueuedAt: "2026-12-16T00:00:00.000Z",
    held: false,
    state: "queued",
  } as const;
  return [
    {
      ...base,
      id: "design-queue-finished",
      text: "",
      sender: {
        kind: "agent_notification",
        agentId: SENDER_ID,
        title: senderTitle,
        event: "finished",
        body: "Folded the context meter into the right sidebar and kept the composer input symmetric on every thread.",
      },
    },
    {
      ...base,
      id: "design-queue-user",
      text: stress
        ? `Then check ${STRESS_PATH} once the scene fix lands`
        : "Also run the phone pass once this lands",
      sender: { kind: "user" },
    },
    {
      ...base,
      id: "design-queue-attachment",
      text: stress
        ? "Compare every surface against these notes before the release candidate ships"
        : "Match these notes",
      sender: { kind: "user" },
      ...(stress ? { providerSwitch: { provider: "claude", model: "claude-opus-4-1" } } : {}),
      attachments: [
        {
          type: "uploaded_file",
          id: "design-queue-image",
          path: MEDIA_VIEWER_PHOTOS[0].src,
          fileName: "dialog.png",
          mimeType: "image/svg+xml",
          size: 12_400,
          role: "image",
        },
        {
          type: "uploaded_file",
          id: "design-queue-video",
          path: designClipSrc(),
          fileName: stress
            ? "ScreenRecording_12-16-2026_14-22-46_dialog-shadow.mp4"
            : "ScreenRecording.mp4",
          mimeType: "video/mp4",
          size: 1_400_000,
        },
        {
          type: "uploaded_file",
          id: "design-queue-notes",
          path: "/Users/sam/Developer/ren/docs/release-notes.md",
          fileName: stress
            ? "release-notes-for-the-docked-tray-and-rail-motion.md"
            : "release-notes.md",
          mimeType: "text/markdown",
          size: 4096,
        },
      ],
    },
    {
      ...base,
      id: "design-queue-permission",
      text: "",
      sender: {
        kind: "agent_notification",
        agentId: other,
        title: otherTitle,
        event: "permission-required",
        body: 'Respond below.\n\n```json\n{"requestId": "p1"}\n```',
      },
    },
  ];
}

export function stepItems(path: string): StepItem[] {
  return [
    {
      key: "design-step-thought",
      type: "reasoning",
      text: "Keep every nested radius concentric across the composer and stage.",
    },
    {
      key: "design-step-read",
      type: "tool_call",
      callId: "s1",
      name: "Read",
      status: "completed",
      detail: { type: "read", filePath: `/Users/sam/Developer/ren/${path}`, offset: 1, limit: 40 },
    },
    {
      key: "design-step-edit",
      type: "tool_call",
      callId: "s2",
      name: "Edit",
      status: "completed",
      detail: {
        type: "edit",
        filePath: "/Users/sam/Developer/ren/src/styles/tokens.css",
        oldString: "--radius-lg: 12px;",
        newString: "--radius-lg: 14px;\n--radius-xl: 20px;",
      },
    },
    {
      key: "design-step-shell",
      type: "tool_call",
      callId: "s7",
      name: "Bash",
      status: "completed",
      detail: { type: "shell", command: "pnpm run build", exitCode: 0, output: "Built in 1.2s" },
    },
    {
      key: "design-step-run",
      type: "tool_call",
      callId: "s3",
      name: "Bash",
      status: "failed",
      detail: { type: "shell", command: "pnpm run check", exitCode: 1, output: "1 failing test" },
    },
    {
      key: "design-step-fetch",
      type: "tool_call",
      callId: "s8",
      name: "WebFetch",
      status: "canceled",
      detail: { type: "fetch", url: "https://lucide.dev/icons" },
    },
    {
      key: "design-step-guide",
      type: "tool_call",
      callId: "s5",
      name: "mcp__ren__visual_guide",
      status: "completed",
      detail: { type: "unknown", input: {}, output: null },
    },
    {
      key: "design-step-visual",
      type: "tool_call",
      callId: "s6",
      name: "mcp__ren__render_visual",
      status: "completed",
      detail: { type: "unknown", input: { title: "Radius scale" }, output: null },
    },
    {
      key: "design-step-ren-msg",
      type: "tool_call",
      callId: "s9",
      name: "mcp__ren__send_agent_prompt",
      status: "completed",
      detail: {
        type: "unknown",
        input: { agentId: SENDER_ID, prompt: "Share the updated token audit." },
        output: { ok: true },
      },
    },
    {
      key: "design-step-ren-subagent",
      type: "tool_call",
      callId: "s9a",
      name: "mcp__ren__create_agent",
      status: "completed",
      detail: { type: "unknown", input: { title: "Lint sweep", subscribe: false }, output: null },
    },
    {
      key: "design-step-ren-thread",
      type: "tool_call",
      callId: "s9b",
      name: "mcp__ren__create_agent",
      status: "completed",
      detail: {
        type: "unknown",
        input: { title: "Release captain", detached: true, subscribe: true },
        output: null,
      },
    },
    {
      key: "design-step-ren-worktree",
      type: "tool_call",
      callId: "s10",
      name: "mcp__ren__create_workspace",
      status: "completed",
      detail: { type: "unknown", input: { branchName: "w56-ren-tool-labels" }, output: null },
    },
    {
      key: "design-step-ren-schedule",
      type: "tool_call",
      callId: "s11",
      name: "mcp__ren__create_schedule",
      status: "completed",
      detail: {
        type: "unknown",
        input: { name: "Nightly check", cron: "0 2 * * *" },
        output: null,
      },
    },
    {
      key: "design-step-ren-catalog",
      type: "tool_call",
      callId: "s12",
      name: "mcp__ren__list_providers",
      status: "completed",
      detail: { type: "unknown", input: {}, output: null },
    },
    {
      key: "design-step-browser-mcp",
      type: "tool_call",
      callId: "s13",
      name: "mcp__browser__take_screenshot",
      status: "completed",
      detail: {
        type: "unknown",
        input: { pageId: 1, filePath: "/Users/sam/Developer/ren/captures/stage.png" },
        output: null,
      },
    },
    {
      key: "design-step-browser-page",
      type: "tool_call",
      callId: "s14",
      name: "mcp__browser__new_page",
      status: "completed",
      detail: { type: "unknown", input: { url: "http://127.0.0.1:5182/?design" }, output: null },
    },
    {
      key: "design-step-tools",
      type: "tool_call",
      callId: "s15",
      name: "ToolSearch",
      status: "completed",
      detail: {
        type: "unknown",
        input: { query: "select:mcp__browser__click,mcp__browser__fill,WebFetch" },
        output: null,
      },
    },
    {
      key: "design-step-skill",
      type: "tool_call",
      callId: "s16",
      name: "Skill",
      status: "completed",
      detail: { type: "plain_text", label: "verify-ren" },
    },
    {
      key: "design-step-checklist",
      type: "tool_call",
      callId: "s17",
      name: "update_steps",
      status: "completed",
      detail: {
        type: "unknown",
        input: {
          steps: [
            { status: "done", title: "Audit radius tokens" },
            { status: "in_progress", title: "Update the composer" },
            { status: "pending", title: "Check the phone layout" },
          ],
        },
        output: null,
      },
    },
    {
      key: "design-step-search",
      type: "tool_call",
      callId: "s4",
      name: "Bash",
      status: "running",
      timestamp: new Date(Date.now() - 134_000).toISOString(),
      detail: {
        type: "shell",
        command: "cd /Users/sam/Developer/ren && timeout -k 5s 1500 pnpm run check --all",
      },
    },
  ];
}

export function singleStepItems(now = Date.now()): {
  running: StepItem[];
  failed: StepItem[];
} {
  return {
    running: [
      {
        key: "design-single-running",
        type: "tool_call",
        callId: "single-run",
        name: "Bash",
        status: "running",
        timestamp: new Date(now - 8_000).toISOString(),
        detail: {
          type: "shell",
          command: 'cd /Users/sam/Developer/ren && git commit -m "Sync timeline" && git push',
          output:
            "[main 45648b9] Sync timeline v0.22.4\n 10 files changed, 117 insertions(+), 124 deletions(-)\nEnumerating objects: 28, done.",
        },
      },
    ],
    failed: [
      {
        key: "design-single-failed",
        type: "tool_call",
        callId: "single-fail",
        name: "Bash",
        status: "failed",
        startTimestamp: new Date(now - 24_000).toISOString(),
        timestamp: new Date(now - 10_000).toISOString(),
        detail: {
          type: "shell",
          command: "cd /Users/sam/Developer/ren && pnpm vitest run",
          exitCode: 1,
          output: "FAIL src/lib/timeline/turns.test.ts",
        },
      },
    ],
  };
}

export const LIVE_STEP_ITEMS: StepItem[] = [
  {
    key: "design-live-thought",
    type: "reasoning",
    text: "**Checking scroll clamp**\nKeeping the bottom anchor steady across live step updates.",
  },
  {
    key: "design-live-read",
    type: "tool_call",
    callId: "l1",
    name: "Read",
    status: "completed",
    detail: {
      type: "read",
      filePath: "/Users/sam/Developer/ren/src/lib/scrollAnchor.ts",
      offset: 1,
      limit: 40,
    },
  },
  {
    key: "design-live-edit",
    type: "tool_call",
    callId: "l2",
    name: "Edit",
    status: "completed",
    detail: {
      type: "edit",
      filePath: "/Users/sam/Developer/ren/src/components/timeline/StepsGroup.tsx",
      oldString: "open={props.open}",
      newString: "open={open()}\ncompact={compact()}",
    },
  },
  {
    key: "design-live-check",
    type: "tool_call",
    callId: "l3",
    name: "Bash",
    status: "running",
    timestamp: new Date(Date.now() - 134_000).toISOString(),
    detail: { type: "shell", command: "timeout -k 5s 1500 pnpm run check --all" },
  },
];

export type StepSwapPhase = "started" | "running" | "done";

export function stepSwapItems(phase: StepSwapPhase): StepItem[] {
  const status = phase === "done" ? "completed" : "running";
  return [
    {
      key: "design-swap-advisor",
      type: "tool_call",
      callId: "w1",
      name: "advisor",
      status,
      detail: { type: "unknown", input: {}, output: null },
    },
    {
      key: "design-swap-edit",
      type: "tool_call",
      callId: "w2",
      name: "Edit",
      status,
      detail: {
        type: "edit",
        filePath:
          phase === "started"
            ? ""
            : "/Users/sam/Developer/ren/src/components/timeline/StepsGroup.tsx",
        ...(phase === "done"
          ? { oldString: "open={props.open}", newString: "open={open()}\ncompact={compact()}" }
          : {}),
      },
    },
    {
      key: "design-swap-run",
      type: "tool_call",
      callId: "w3",
      name: "Bash",
      status,
      detail: {
        type: "shell",
        command:
          phase === "started"
            ? "pnpm run check"
            : "pnpm exec vitest run src/lib/statusRow.test.ts src/components/timeline/StepsGroup.test.tsx --reporter verbose",
        ...(phase === "done" ? { exitCode: 0, output: "Passed" } : {}),
      },
    },
  ];
}

export const DONE_STEP_ITEMS: StepItem[] = [
  {
    key: "design-done-thought",
    type: "reasoning",
    text: "The halo should hug the dot instead of clouding around it.",
  },
  {
    key: "design-done-read",
    type: "tool_call",
    callId: "d1",
    name: "Read",
    status: "completed",
    detail: {
      type: "read",
      filePath: "/Users/sam/Developer/ren/src/styles/tokens.css",
      offset: 1,
      limit: 40,
    },
  },
  {
    key: "design-done-edit",
    type: "tool_call",
    callId: "d2",
    name: "Edit",
    status: "completed",
    detail: {
      type: "edit",
      filePath: "/Users/sam/Developer/ren/src/styles/tokens.css",
      oldString: "--dur-loading-delay: 300ms;",
      newString: "--dur-loading-delay: 300ms;\n--dur-loader: 1600ms;",
    },
  },
];

export const SWITCH_CATALOG: HarnessCatalogEntry[] = [
  ...HARNESS_CATALOG,
  {
    harnessId: "antigravity",
    label: "Antigravity",
    defaultPermissionId: "default",
    models: [
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", reasoningOptions: [] },
      { id: "claude-opus-4-1", label: "Claude Opus 4.1", reasoningOptions: [] },
    ],
    permissions: PERMISSIONS,
  },
];

export const AMBIGUOUS_SWITCH_CATALOG: HarnessCatalogEntry[] = [
  ...SWITCH_CATALOG.filter((entry) => entry.harnessId !== "antigravity"),
  {
    harnessId: "antigravity",
    label: "Antigravity",
    defaultPermissionId: "default",
    models: [
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", reasoningOptions: [] },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", reasoningOptions: [] },
    ],
    permissions: PERMISSIONS,
  },
  {
    harnessId: "gemini",
    label: "Gemini CLI",
    defaultPermissionId: "default",
    models: [{ id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", reasoningOptions: [] }],
    permissions: PERMISSIONS,
  },
];

export function harnessSwitch(key: string, change: Omit<HarnessSwitch, "context">): TimelineItem {
  return {
    key: `design-switch-${key}`,
    type: "provider_switch",
    harnessSwitch: { ...change, context: { includedItems: 64, truncated: false } },
  };
}

export const COMPACTION: TimelineItem = {
  key: "design-compaction",
  type: "compaction",
  status: "completed",
  preTokens: 184_000,
};

export function notice(level: "info" | "warning" | "error", text: string): TimelineItem {
  return { key: `design-notice-${level}`, type: "notification", level, text };
}

export function promptRequest(stressed: boolean): PromptRequest {
  const command = stressed
    ? `pnpm run check -- --reporter=verbose ${STRESS_PATH}`
    : "pnpm run check";
  return {
    id: stressed ? "design-prompt-stress" : "design-prompt-normal",
    provider: "claude",
    name: "Bash",
    kind: "tool",
    input: { command, description: "Run the project checks" },
    detail: { type: "shell", command },
    suggestions: [
      {
        type: "addRules",
        rules: [{ toolName: "Bash", ruleContent: "pnpm run check" }],
        behavior: "allow",
        destination: "localSettings",
      },
    ],
  };
}

const WEEK_SECONDS = 604_800;

const usageWindow = (
  id: string,
  label: string,
  usedPct: number,
  summary = true,
  pace: { durationSeconds?: number; resetsAt?: string | null; runsOutAt?: string } = {},
) => ({
  id,
  label,
  summary,
  usedPct,
  remainingPct: 100 - usedPct,
  durationSeconds: pace.durationSeconds ?? WEEK_SECONDS,
  resetsAt: pace.resetsAt === undefined ? "2026-12-20T11:00:00Z" : pace.resetsAt,
  runsOutAt: pace.runsOutAt ?? null,
  tone: usedPct >= 90 ? ("danger" as const) : ("ok" as const),
});

const usageReport = (
  sourceId: string,
  sourceLabel: string,
  windows: ReturnType<typeof usageWindow>[],
  options: {
    id?: string;
    harnessId?: string;
    accountLabel?: string;
    planLabel?: string;
    balances?: Extract<UsageReportEntry["report"], { status: "available" }>["balances"];
    details?: Extract<UsageReportEntry["report"], { status: "available" }>["details"];
  } = {},
): UsageReportEntry => ({
  id: options.id ?? `${sourceId}:1`,
  sourceId,
  providerId: options.harnessId ?? sourceId,
  sourceLabel,
  account: { label: options.accountLabel ?? "sam@example.com" },
  fetchedAt: "2026-12-14T03:52:17.913Z",
  successfulAt: "2026-12-14T03:52:17.913Z",
  report: {
    status: "available",
    ...(options.planLabel ? { planLabel: options.planLabel } : {}),
    windows,
    balances: options.balances ?? [],
    details: options.details ?? [],
  },
});

const USAGE_PERSONAL_ORG = "6f1d2c3b-4a59-4e8f-9a7b-1c2d3e4f5a6b";
const USAGE_WORK_ORG = "9e8d7c6b-5a49-4f3e-8d2c-1b0a9f8e7d6c";

export const USAGE_CLAUDE_REPORT_ID = `claude:0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d.${USAGE_PERSONAL_ORG}`;
const USAGE_CLAUDE_WORK_REPORT_ID = `claude:5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a.${USAGE_WORK_ORG}`;

export const USAGE_ALTERNATE_ACCOUNTS = [
  {
    id: "claude-work",
    parentHarnessId: "claude",
    label: "Work",
    enabled: true,
    configEnvKey: "CLAUDE_CONFIG_DIR",
    configDir: "/Users/sam/.claude-work",
  },
];

export const USAGE_REPORTS: UsageReportEntry[] = [
  usageReport(
    "claude",
    "Claude",
    [
      usageWindow("weekly", "Weekly", 6),
      usageWindow("five_hour", "5-hour", 100, false, {
        durationSeconds: 18_000,
        resetsAt: "2026-12-14T05:10:00Z",
      }),
      usageWindow("opus_weekly", "Opus Weekly", 100, false, { resetsAt: null }),
    ],
    {
      id: USAGE_CLAUDE_REPORT_ID,
      accountLabel: "sam@personal.test",
      planLabel: "Max 20x",
      balances: [
        {
          id: "extra_usage_monthly",
          label: "Extra usage",
          used: 12.4,
          limit: 50,
          unit: "usd",
          tone: "ok",
        },
      ],
      details: [{ id: "extra_usage", label: "Extra usage", value: "Enabled" }],
    },
  ),
  usageReport(
    "claude",
    "Claude",
    [
      usageWindow("weekly", "Weekly", 12, false, {
        resetsAt: "2026-12-19T19:00:00Z",
      }),
    ],
    {
      id: USAGE_CLAUDE_WORK_REPORT_ID,
      harnessId: "claude-work",
      accountLabel: "sam@work.test",
      planLabel: "Team 5x",
      details: [{ id: "extra_usage", label: "Extra usage", value: "Enabled" }],
    },
  ),
  usageReport("codex", "Codex", [usageWindow("weekly", "Weekly", 38)], {
    planLabel: "prolite",
    balances: [
      {
        id: "credits",
        label: "Credits",
        remaining: 62500,
        unit: "credits",
        tone: "ok",
      },
    ],
  }),
  usageReport("antigravity", "Antigravity", [
    usageWindow("gemini-weekly", "Gemini Weekly", 8, true, {
      resetsAt: "2026-12-28T09:00:00Z",
    }),
    usageWindow("3p-weekly", "Claude and GPT Weekly", 92, true, {
      runsOutAt: "2026-12-14T05:30:00Z",
    }),
  ]),
  {
    id: "copilot:__unresolved__",
    sourceId: "copilot",
    providerId: "copilot",
    sourceLabel: "Copilot",
    account: {},
    fetchedAt: "2026-12-14T03:52:17.913Z",
    report: { status: "error", error: "Not signed in" },
    unresolved: {
      tier: "attention",
      reason: "no_login",
      title: "Not signed in",
      shortReason: "Not signed in",
      detail: "Sign in to Copilot to report usage quota.",
    },
  },
  {
    id: "opencode-go:__unresolved__",
    sourceId: "opencode-go",
    providerId: "opencode",
    sourceLabel: "OpenCode Go",
    account: {},
    fetchedAt: "2026-12-14T03:52:17.913Z",
    defaultEnabled: false,
    report: {
      status: "unavailable",
      problem: { kind: "no_quota", detail: "OpenCode reports quota only for Go." },
    },
    unresolved: {
      tier: "not_reporting",
      reason: "no_go_login",
      title: "No OpenCode Go login",
      shortReason: "No OpenCode Go login",
      detail: "OpenCode reports quota only for an OpenCode Go login.",
    },
  },
];

function svgPhotoFixture(width: number, height: number, from: string, to: string): string {
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>`,
    `<rect width="${width}" height="${height}" fill="url(#g)"/>`,
    `<circle cx="${width * 0.72}" cy="${height * 0.3}" r="${Math.min(width, height) * 0.12}" fill="#f5f1e8" fill-opacity="0.85"/>`,
    `<path d="M0 ${height * 0.78} L${width * 0.3} ${height * 0.5} L${width * 0.55} ${height * 0.7} L${width * 0.8} ${height * 0.45} L${width} ${height * 0.62} L${width} ${height} L0 ${height} Z" fill="#0d1116" fill-opacity="0.55"/>`,
    `</svg>`,
  ].join("");
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const LANDSCAPE_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAABkAAAAOEBAMAAAALY+CRAAAAMFBMVEU9WoBJW3xWXHhiXXVvX3F8YG2IYWqVY2aiZGKuZV+7ZlvIaFfUaVThalDubE0NERZgAgY7AAAG8ElEQVR42u3WQQ2AUBBDQYIDLGABC1jAAhawgAXUgoLe+8mMhE1euvMERLMTgEBAICAQEAgIBAQCAgGBgEAAgYBAQCAgEBAICAQEAgIBgYBAAIGAQEAgIBAQCAgEBAICAYEAAgGBgEBAICAQEAgIBAQCAgGBAAIBgYBAQCAgEBAICAQEAgIBBAICAYGAQEAgIBAQCAgEBAICAQQCAgGBgEBAICAQGNECRBYEvFggEBAICAQEAgIBgYBAQCCAQEAgIBAQCAgEBAICAYGAQEAggEBAICAQEAgIBAQCAgGBgEAAgYBAQCAgEBAICAQEAgIBgYBAAIGAQEAgIBAQCAgEBAICAYEAAgGBgEBAICAQEAgIBAQCAgGBAAIBgYBAQCAgEOi1ApEFAS8WCAQEAgIBgYBAQCAgEBAIIBAQCAgEBAICAYGAQEAgIBAQCCAQEAgIBAQCAgGBgEBAICAQQCAgEBAICAQEAgIBgYBAQCAgEEAgIBAQCAgEBAICAYGAQEAggEBAICAQEAgIBAQCAgGBgEBAIIBAQCAgEBAICAR6bUBkQcCLBQIBgYBAQCAgEBAICAQEAggEBAICAYGAQEAgIBAQCAgEBAIIBAQCAgGBgEBAICAQEAgIBBAICAQEAgIBgYBAQCAgEBAICAQQCAgEBAICAYGAQEAgIBAQCCAQEAgIBAQCAgGBgEBAICAQEAggEBAICAQEAgKBXjsQWRDwYoFAQCAgEBAICAQEAgIBgQACAYGAQEAgIBAQCAgEBAICAYEAAgGBgEBAICAQEAgIBAQCAgEEAgIBgYBAQCAgEBAICAQEAgIBBAICAYGAQEAgIBAQCAgEBAIIBAQCAgGBgEBAICAQEAgIBAQCCAQEAgIBgYBAQCAwpAOILAh4sUAgIBAQCAgEBAICAYGAQACBgEBAICAQEAgIBAQCAgGBgEAAgYBAQCAgEBAICAQEAgIBgQACAYGAQEAgIBAQCAgEBAICAYEAAgGBgEBAICAQEAgIBAQCAgEEAgIBgYBAQCAgEBAICAQEAgIBBAICAYGAQEAg0OsEIgsCXiwQCAgEBAICAYGAQEAgIBBAICAQEAgIBAQCAgGBgEBAICAQQCAgEBAICAQEAgIBgYBAQCCAQEAgIBAQCAgEBAICAYGAQEAggEBAICAQEAgIBAQCAgGBgEAAgYBAQCAgEBAICAQEAgIBgYBAAIGAQEAgIBAQCPS6gMiCgBcLBAICAYGAQEAgIBAQCAgEEAgIBAQCAgGBgEBAICAQEAgIBBAICAQEAgIBgYBAQCAgEBAIIBAQCAgEBAICAYGAQEAgIBAQCCAQEAgIBAQCAgGBgEBAICAQQCAgEBAICAQEAgIBgYBAQCAgEEAgIBAQCAgEBAK9biCyIODFAoGAQEAgIBAQCAgEBAICAQQCAgGBgEBAICAQEAgIBAQCAgEEAgIBgYBAQCAgEBAICAQEAggEBAICAYGAQEAgIBAQCAgEBAIIBAQCAgGBgEBAICAQEAgIBBAICAQEAgIBgYBAQCAgEBAICAQQCAgEBAICAYFArweILAh4sUAgIBAQCAgEBAJje4HIgoAXCwQCAgGBgEBAICAQEAgIBBAICAQEAgIBgYBAQCAgEBAICAQQCAgEBAICAYGAQEAgIBAQCCAQEAgIBAQCAgGBgEBAICAQEAggEBAICAQEAgIBgYBAQCAgEEAgIBAQCAgEBAICAYGAQEAgIBBAICAQEAgIBAQCAgGBgEBAIIBAQCAgEBAICAQEAgIBgYBAQCCAQEAgIBAQCAgEBAICAYGAQACBgEBAICAQEAgIBAQCAgGBgEAAgYBAQCAgEBAICAQEAgIBgYBAAIGAQEAgIBAQCAgEBAICAYEAAgGBgEBAICAQEAgIBAQCAgGBAAIBgYBAQCAgEBAICAQEAgIBBAICAYGAQEAgIBAQCAgEBAICAQQCAgGBgEBAICAQEAgIBAQCCAQEAgIBgYBAQCAgEBAICAQEAggEBAICAYGAQEAgIBAQCAgEEAgIBAQCAgGBgEBAICAQEAgIBBAICAQEAgIBgYBAQCAgEBAICAQQCAgEBAICAYGAQEAgIBAQCCAQEAgIBAQCAgGBgEBAICAQEAggEBAICAQEAgIBgYBAQCAgEEAgIBAQCAgEBAICAYGAQEAgIBBAICAQEAgIBAQCAgGBgEBAIIBAQCAgEBAICAQEAgIBgYBAQCCAQEAgIBAQCAgEBAICAYGAQACBgEBAICAQEAgIBAQCAgGBgEAAgYBAQCAgEBAICAQEAgIBgYBAAIGAQEAgIBAQCAgEBAICAYEAAgGBgEBAICAQEAgIBAQCAgGBAAIBgYBAQCAgEBAICAQEAgIBBAICAYGAQEAgIBAQCPzAByibeymnMXxrAAAAAElFTkSuQmCC";

const PORTRAIT_PNG =
  "data:image/png;base64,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CBEKoRAKIUIhFEIhRCiEQojQCRAKoRAiFEIhFEKEQiiEQohQCIVQCBEKoRAKIUIhFEIhRCiEQiiECIVQCIUQoRAKoRAiFEIhFEKEQiiEQohQCIVQCBEKoRAKIUIhFEIhRCiEQiiECIVQCIUQoRAKoRAiFEIhFEKEQiiEQohQCIVQCBEKoRAKIUIhFEIhRCiEQiiECIVQCIUQoRAKoRAiFEIhFEKEQiiEQohQCIVQCBEKoRAKIUIhFEIhRCiEQiiECIVQCIUQoRAKIUIhFEIhRCiEQiiECIVQCIUQoRAKoRAiFEIhFEKEQiiEQohQCIVQCBEKoRAKIUIhFEIhRCiEQiiECIVQCIUQoRAKoRAiFEIhFEKEQiiEQohQCIVQCBEKoRAKIUIhFEIhRCiEQiiECIVQCIUQoRAKoRAiFEIhFEKEQiiEQohQCIVQCBEKoRAKIUIhFEIhRCiEQiiECIVQCIUQoRAKoRAiFEIhFEKEQiiEQohQCIVQCBEKoRAidAKEQiiECIVQCIUQoRAKoRAiFEIhFEKEQiiEQohQCIVQCBEKoRAKIUIhFEIhRCiEQiiECIVQCIUQoRAKoRAiFEIhFEKEQiiEQohQCIVQCBEKoRAKIUIhFEIhRCiEQiiECIVQCIUQoRAKoRAiFEIhFEKEQiiEQohQCIVQCBEKoRAKIUIhFEIhRCiEQiiECIVQCIUQoRAKoRAiFEIhFEKEQiiEQohQCIVQCBEKoRAKIUIhFEIhRCiEQohQCIVQCBEKoRAKIUIhFEIhRCiEQiiECIVQCIUQoRAKoRAiFEIhFEKEQiiEQohQCIVQCBEKob7sAa3KDc4Qo20/AAAAAElFTkSuQmCC";

const SQUARE_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAABLAAAASwBAMAAAAZD678AAAAMFBMVEVcZ31da4Reb4xfc5NgeJthfKNigKpkhbJlibpmjcFnkcloltFpmthqnuBso+gNERYfgzeLAAAIQUlEQVR42u3VUQ2AQBBDweYcYAELWMACFrCABSygFlT048KMhM1LdwQKhhMgLISFsEBYCAthgbAQFsICYSEshAXCQlgIC4SFsBAWCAthISwQFsJCWCAshIWwQFgIC2GBsBAWwgJhISyEBcJCWAgLhIWwEBYIC2EhLBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEsEBbCQlggLISFsEBYCAthgbAQFsICYSEshAVZoMBi4RUiLIQFwkJYCAuEhbAQFggLYSEsEBbCQlggLISFsEBYCAthgbAQFsICYSEshAXCQlgIC4SFsBAWCAthISwQFsJCWCAshIWwQFgIC2GBsBAWwgJhISyEBcJCWAgLhIWwEBYIC2EhLBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEsSFYosFh4hQgLYYGwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEsEBbCQlggLISFsEBYCAthgbAQFsICYSEshAXCQlgIC4SFsBAWCAthISwQFsJCWCAshIWwQFgIC2GBsBAWwgJhISyEBcJCWAgLhIWwEBYIC2EhLBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLIQFwkJYTGaDAouFV4iwEBYIC2EhLBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEsEBbCQlggLISFsEBYCAthgbAQFsICYSEshAXCQlgIC4SFsBAWCAthISwQFsJCWCAshIWwQFgIC2GBsBAWwgJhISyEBcJCWAgLhIWwEBYIC2EhLBAWwkJYICyEhbAg2aHAYuEVIiyEBcJCWAgLhIWwEBYIC2EhLBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEsEBbCQlggLISFsEBYCAthgbAQFsICYSEshAXCQlgIC4SFsBAWCAthISwQFsJCWCAshIWwQFgIC2GBsBAWwgJhISyEBcJCWAgLhIWwEBYIC2EhLEgOKLBYeIUIC2GBsBAWwgJhISyEBcJCWAgLhIWwEBYIC2EhLBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEsEBbCQlggLISFsEBYCAthgbAQFsICYSEshAXCQlgIC4SFsBAWCAthISwQFsJCWCAshIWwQFgIC2GBsBAWwgJhISyEBcJCWEzmhAKLhVeIsBAWCAthISwQFsJCWCAshIWwQFgIC2GBsBAWwgJhISyEBcJCWAgLhIWwEBYIC2EhLBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEsEBbCQlggLISFsEBYCAthgbAQFsICYSEshAXCQlgIC4SFsBAWCAthISwQFsJCWCAshIWwILmgwGLhFSIshAXCQlgIC4SFsBAWCAthISwQFsJCWCAshIWwQFgIC2GBsBAWwgJhISyEBcJCWAgLhIWwEBYIC2EhLBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEsEBbCQlggLISFsEBYCAthgbAQFsICYSEshAXCQlgIC4SFsBAWCAthISxIbiiwWHiFCAthgbAQFsICYSEshAXCQlgIC4SFsBAWCAthISwQFsJCWCAshIWwQFgIC2GBsBAWwgJhISyEBcJCWAgLhIWwEBYIC2EhLBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEsEBbCQlggLISFsEBYCAthgbAQFsICYSEshAXCQlhM5oECi4VXiLAQFggLYSEsEBbC4r9eKLBYeIUIC2GBsBAWwgJhISyEBcJCWAgLhIWwEBYIC2EhLBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEsEBbCQlggLISFsEBYCAthgbAQFsICYSEshAXCQlgIC4SFsBAWCAthISwQFsJCWCAshIWwQFgIC2GBsBAWwgJhISyEBcJCWAgLhIWwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEsEBbCQlggLISFsEBYCAthgbAQFsICYSEshAXCQlgIC4SFsBAWCAthISwQFsJCWCAshIWwQFgIC2GBsBAWwgJhISyEBcJCWAgLhIWwEBYIC2EhLBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEshOUECAthISwQFsJCWCAshIWwQFgIC2GBsBAWwgJhISyEBcJCWAgLhIWwEBYIC2EhLBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEsEBbCQlggLISFsEBYCAthgbAQFsICYSEshAXCQlgIC4SFsBAWCAthISwQFsJCWCAshIWwQFgIC2GBsBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEsEBbCQlggLISFsEBYCAthgbAQFsICYSEshAXCQlgIC4SFsBAWCAthISwQFsJCWCAshIWwQFgIC2GBsBAWwgJhISyEBcJCWAgLhIWwEBYIC2EhLBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLISFsEBYCAthgbAQFsICYSEshAXCQlgIC4SFsBAWCAthISwQFsJCWCAshIWwQFgIC2GBsBAWwgJhISyEBcJCWAgLhIWwEBYIC2EhLBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEsEBbCQlggLITFrD5UMGB0sxcLzQAAAABJRU5ErkJggg==";

export const MEDIA_VIEWER_PHOTOS = [
  {
    src: LANDSCAPE_PNG,
    alt: "Landscape specimen photo",
    cover: false,
  },
  {
    src: PORTRAIT_PNG,
    alt: "Portrait specimen photo",
    cover: true,
  },
  {
    src: SQUARE_PNG,
    alt: "Square specimen photo",
    cover: true,
  },
] as const;

export const LINKED_IMAGE_PATH =
  "/Users/sam/dev/horizon/reports/2026-12-latency/frame-commit-latency-p50-p95-p99.svg";

const utf8Encoder = new TextEncoder();

const linkedImageBytes = () =>
  utf8Encoder.encode(
    decodeURIComponent(svgPhotoFixture(1600, 900, "#3d5a80", "#ee6c4d").split(",")[1] ?? ""),
  );

const failedRead = (message: string) => async () => {
  throw new Error(message);
};

export const LINKED_IMAGE_READS: readonly {
  label: string;
  readFile: RenDaemonClient["readFile"] | null;
}[] = [
  {
    label: "Loaded",
    readFile: async (_dir, path) => {
      const bytes = linkedImageBytes();
      return {
        kind: "image",
        mime: "image/svg+xml",
        bytes,
        size: bytes.length,
        path,
        modifiedAt: "",
        revision: "",
      };
    },
  },
  { label: "Loading", readFile: () => new Promise(() => {}) },
  { label: "Not found", readFile: failedRead("ENOENT: no such file or directory") },
  { label: "Too large", readFile: failedRead("File is too large to display") },
  { label: "Failed", readFile: failedRead("Timed out waiting for the file") },
  { label: "Not connected", readFile: null },
];

export const SPECIMEN_SKILLS: SkillEntry[] = [
  { name: "review", description: "Review the current diff", argumentHint: "" },
  { name: "my-yeet", description: "Commit and push", argumentHint: "", kind: "skill" },
  { name: "my-panel", description: "Contrasting review", argumentHint: "", kind: "skill" },
];

const targetEntry = (
  harnessId: string,
  label: string,
  models: readonly [string, string][],
  parentHarnessId?: string,
): HarnessCatalogEntry => ({
  harnessId,
  label,
  parentHarnessId: parentHarnessId ?? null,
  models: models.map(([id, modelLabel]) => ({
    id,
    label: modelLabel,
    isDefault: false,
    reasoningOptions: [],
  })),
  permissions: [],
});

const TARGET_CATALOG: HarnessCatalogEntry[] = [
  targetEntry("claude-alt", "Claude Code (Alternate)", [["claude-opus-5-5", "Opus 5.5"]], "claude"),
  targetEntry("codex", "Codex", [["gpt-5.5", "GPT-5.5"]]),
];

const TARGET_ACCOUNTS = [
  { id: "claude-alt", parentHarnessId: "claude", label: "Alternate", enabled: true },
];

const designTarget = (harnessId: string, modelId: string) =>
  resolveTargetDisplay({
    harnessId,
    modelId,
    catalog: TARGET_CATALOG,
    alternateAccounts: TARGET_ACCOUNTS,
    disabledBaseHarnesses: ["claude"],
  });

export const TARGET_SOLE_ALTERNATE = designTarget("claude-alt", "claude-opus-5-5");
export const TARGET_SINGLE_DEFAULT = designTarget("codex", "gpt-5.5");

export const AUTO_LINE_SOLE_ALTERNATE = {
  text: "Auto is using Claude Code / Opus 5.5 (Alternate)",
  target: TARGET_SOLE_ALTERNATE,
};

export function turnDiffFixture(stress: boolean): TurnDiff {
  const firstPath = stress
    ? STRESS_PATH.replace("~/Developer/ren/", "")
    : "src/components/timeline/TurnDiffStrip.tsx";
  return {
    key: stress ? "design-turn-diff-stress" : "design-turn-diff",
    added: 48,
    removed: 19,
    files: [
      {
        path: firstPath,
        absolutePath: `/Users/sam/Developer/ren/${firstPath}`,
        added: 32,
        removed: 11,
        items: [],
      },
      {
        path: "src/components/timeline/TurnDiffStrip.module.css",
        absolutePath: "/Users/sam/Developer/ren/src/components/timeline/TurnDiffStrip.module.css",
        added: 16,
        removed: 8,
        items: [],
      },
      {
        path: "src/lib/timeline/stepsSummary.ts",
        absolutePath: "/Users/sam/Developer/ren/src/lib/timeline/stepsSummary.ts",
        added: 0,
        removed: 0,
        truncated: true,
        items: [],
      },
    ],
  };
}

export function promptQuestionsRequest(stressed: boolean): PromptRequest {
  return {
    id: stressed ? "design-prompt-questions-stress" : "design-prompt-questions",
    provider: "claude",
    name: "AskUserQuestion",
    kind: "question",
    input: {
      questions: [
        {
          header: "Surface",
          question: stressed
            ? `Where should the specimen render for ${STRESS_PATH}?`
            : "Which surface should lead the rollout?",
          multiSelect: false,
          allowOther: true,
          options: [
            {
              label: "Timeline first",
              description: "Align inline cards, receipts, and popovers before dialogs",
            },
            {
              label: "All surfaces together",
              description: "Update timeline cards and reading dialogs in one pass",
            },
          ],
        },
        {
          header: "Verification",
          question: "Which automated checks should run before handoff?",
          multiSelect: true,
          options: [
            { label: "WebKit captures", description: "Desktop and phone in Slate and Black" },
            { label: "Axe accessibility", description: "Built gallery contrast and ARIA rules" },
            { label: "CSS invariants", description: "Static token and corner-shape guardrails" },
          ],
        },
      ],
    },
  };
}

export function promptPlanRequest(stressed: boolean): PromptRequest {
  const plan = stressed
    ? `# Timeline alignment plan\n\nUpdate [${STRESS_PATH}](file://${STRESS_PATH.replace("~", "/Users/sam")}) and align inline stage surfaces.\n\n- Unify card elevation on \`--bg-surface\` and \`--bg-raised\`\n- Isolate dynamic titles with \`<bdi>\`\n- Verify desktop and phone captures in Slate and Black\n\n\`\`\`sh\npnpm run verify && pnpm run a11y -- --built\n\`\`\``
    : `# Timeline alignment plan\n\nAlign inline cards, receipts, and reading dialogs with the design system.\n\n- Keep one timestamp in the first wake card header\n- Share \`MessageCard\` framing across workflow and swarm rows\n- Verify desktop and phone captures in Slate and Black`;
  return {
    id: stressed ? "design-prompt-plan-stress" : "design-prompt-plan",
    provider: "claude",
    name: "ExitPlanMode",
    kind: "plan",
    input: { plan },
    detail: { type: "plan", text: plan },
    actions: [
      { id: "deny", label: "Request changes", behavior: "deny", variant: "secondary" },
      { id: "allow", label: "Approve plan", behavior: "allow", variant: "primary" },
    ],
  };
}

const VISUAL_THEME_HEAD = `<style id="ren-visual-theme">:root{--bg:#1b1f26;--surface:#20252d;--surface-subtle:#242932;--hairline:#2c323c;--ink:#eef0f5;--muted:#b4bbca;--fill-muted:#4a5468;--accent-soft:#1c2634;}</style>`;

export const DESIGN_STATIC_VISUAL_HTML = `<!doctype html><html><head>${VISUAL_THEME_HEAD}<style>body{margin:0;background:var(--bg);color:var(--ink);font:13px/1.45 system-ui,-apple-system,sans-serif}.wrap{padding:16px}.head{display:flex;justify-content:space-between;align-items:baseline;margin:0 0 12px}.title{font-weight:600;color:var(--ink)}.note{color:var(--muted);font-size:12px}.row{display:grid;grid-template-columns:84px 1fr 56px;align-items:center;gap:10px;margin:8px 0}.name{color:var(--muted)}.track{height:10px;border-radius:5px;background:var(--surface-subtle);border:1px solid var(--hairline);overflow:hidden}.fill{height:100%;border-radius:4px}.before{width:82%;background:var(--fill-muted)}.after{width:46%;background:#6ea8fe}.val{text-align:right;font-variant-numeric:tabular-nums;color:var(--ink)}</style></head><body><div class="wrap"><div class="head"><span class="title">Frame commit, p99</span><span class="note">Lower is better</span></div><div class="row"><span class="name">Before</span><div class="track"><div class="fill before"></div></div><span class="val">11.4 ms</span></div><div class="row"><span class="name">After</span><div class="track"><div class="fill after"></div></div><span class="val">6.4 ms</span></div></div></body></html>`;

export const DESIGN_INTERACTIVE_VISUAL_HTML = `<!doctype html><html><head><meta name="ren-visual-mode" content="interactive">${VISUAL_THEME_HEAD}</head><body><div style="padding:16px;color:var(--ink);background:var(--bg);font:13px system-ui">Interactive prototype</div><script>window.__designVisual=true;</script></body></html>`;

export function designDirectoryEntries(stress: boolean): readonly DirectoryEntry[] {
  const modifiedAt = "2026-12-18T10:00:00.000Z";
  const base = "/Users/sam/Developer/ren/src/components";
  const tsxName = stress
    ? "DesignSystemSpecimenWithAnUnreasonablyLongFileName.tsx"
    : "TimelineRow.tsx";
  return [
    { name: "design", path: `${base}/design`, kind: "directory", size: 0, modifiedAt },
    { name: "timeline", path: `${base}/timeline`, kind: "directory", size: 0, modifiedAt },
    { name: tsxName, path: `${base}/${tsxName}`, kind: "file", size: 18_420, modifiedAt },
    {
      name: "DESIGN_SYSTEM.md",
      path: `${base}/DESIGN_SYSTEM.md`,
      kind: "file",
      size: 4_810,
      modifiedAt,
    },
    {
      name: "stage-capture.png",
      path: `${base}/stage-capture.png`,
      kind: "file",
      size: 94_200,
      modifiedAt,
    },
    {
      name: "scroll-check.mp4",
      path: `${base}/scroll-check.mp4`,
      kind: "file",
      size: 1_420_000,
      modifiedAt,
    },
  ];
}

export function designMarkdownFile(stress: boolean): string {
  const pathLine = stress
    ? `Verify [long fixture](file://${STRESS_PATH.replace("~", "/Users/sam")}) alongside [tokens.css](file:///Users/sam/Developer/ren/src/styles/tokens.css#L12-L40).`
    : "Compare [tokens.css](file:///Users/sam/Developer/ren/src/styles/tokens.css#L12-L40) with [DESIGN_SYSTEM.md](file:///Users/sam/Developer/ren/docs/DESIGN_SYSTEM.md).";
  return [
    "---",
    "title: Timeline gallery notes",
    "surface: Slate & Black",
    "status: Verified",
    "---",
    "",
    "# Timeline surfaces",
    "",
    pathLine,
    "",
    "- Inline cards share `--bg-surface` and `--bg-raised` elevation tiers",
    "- Dynamic titles isolate bidirectional runs with `<bdi>`",
    "",
    "```ts",
    "export const concentric = (outer: number, inset: number) => Math.max(0, outer - inset);",
    "```",
  ].join("\n");
}

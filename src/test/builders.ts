import type { RenAgent, RenProject, RenWorkspace } from "@ren/client";
import type { AgentTimelineItem, ToolCallTimelineItem } from "@ren/protocol/agent-types";
import type { ModelOption } from "../lib/harnesses/models";
import type {
  RawTimelinePageEntry,
  RawTimelinePageResult,
  ToolItem,
  TimelineItem,
} from "../lib/timeline/timeline";

const AT = "2026-12-14T10:00:00.000Z";

export const makeThread = (id: string, overrides: Partial<RenAgent> = {}): RenAgent =>
  ({
    id,
    title: id,
    provider: "claude",
    status: "idle",
    createdAt: AT,
    updatedAt: AT,
    labels: {},
    pendingPermissions: [],
    ...overrides,
  }) as RenAgent;

export const makeProject = (
  projectId: string,
  overrides: Partial<RenProject> = {},
): RenProject => ({
  projectId,
  projectDisplayName: projectId,
  projectRootPath: `/Users/h/${projectId}`,
  projectKind: "git",
  ...overrides,
});

export const makeLocation = (id: string, overrides: Partial<RenWorkspace> = {}): RenWorkspace =>
  ({
    id,
    name: id,
    projectId: "ren",
    projectDisplayName: "ren",
    projectRootPath: "/Users/h/ren",
    projectKind: "git",
    workspaceKind: "worktree",
    workspaceDirectory: `/Users/h/worktrees/${id}`,
    branch: id,
    ...overrides,
  }) as RenWorkspace;

export const makeModel = (id: string, label = id): ModelOption => ({
  id,
  label,
  thinkingOptions: [],
});

export const makeToolCall = (
  callId: string,
  overrides: Record<string, unknown> = {},
): ToolCallTimelineItem => ({
  type: "tool_call",
  callId,
  name: "read_file",
  status: "completed",
  detail: { type: "unknown", input: null, output: null },
  error: null,
  ...overrides,
});

export const makeToolItem = (callId: string, overrides: Partial<ToolItem> = {}): ToolItem => ({
  key: `call:${callId}`,
  ...makeToolCall(callId),
  ...overrides,
});

export const rowText = (item: TimelineItem) => ("text" in item ? item.text : undefined);

export const makeTimelineEntry = (
  seqStart: number,
  item: AgentTimelineItem,
  seqEnd = seqStart,
): RawTimelinePageEntry => ({ item, timestamp: AT, seqStart, seqEnd });

export const makeTimelinePage = <TThread = unknown>(
  entries: RawTimelinePageEntry[],
  overrides: Partial<RawTimelinePageResult<TThread>> = {},
): RawTimelinePageResult<TThread> => ({
  epoch: "e1",
  reset: false,
  staleCursor: false,
  window: { maxSeq: Math.max(0, ...entries.map((entry) => entry.seqEnd)) },
  startCursor: null,
  hasOlder: false,
  entries,
  ...overrides,
});

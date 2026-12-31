import type { RenToolMetadata } from "../agent/tools/tool-metadata.js";

export const REN_TOOL_METADATA = {
  run_workflow: { group: "ren", scope: "agent", permission: "workspace.write" },
  workflow_status: { group: "ren", scope: "agent", permission: "workspace.write" },
  workflow_history: { group: "ren", scope: "agent", permission: "workspace.write" },
  list_workflows: { group: "ren", scope: "agent", permission: "workspace.write" },
  stop_workflow: { group: "ren", scope: "agent", permission: "workspace.write" },
  submit_workflow_result: { group: "ren", scope: "agent", permission: "workspace.write" },
  render_visual: { group: "ren", scope: "agent", permission: "workspace.write" },
  visual_guide: { group: "ren", scope: "agent", permission: "workspace.write" },
  get_sidebar: { group: "ren", scope: "agent", permission: "workspace.write" },
  organize_thread: { group: "ren", scope: "agent", permission: "workspace.write" },
  manage_folder: { group: "ren", scope: "agent", permission: "workspace.write" },
  watch_pull_request: { group: "ren", scope: "agent", permission: "workspace.write" },
  stop_pull_request_watch: { group: "ren", scope: "agent", permission: "workspace.write" },
  list_pull_request_watches: { group: "ren", scope: "agent", permission: "workspace.write" },
} as const satisfies Record<string, RenToolMetadata>;

export type RenToolName = keyof typeof REN_TOOL_METADATA;

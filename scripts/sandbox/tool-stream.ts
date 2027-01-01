import path from "node:path";
import type { AgentTimelineItem } from "@ren/server/sandbox";

export function toolStreamFrames(id: string) {
  const shell = (chunk: number, done = false): AgentTimelineItem => ({
    type: "tool_call",
    callId: `${id}-shell`,
    name: "Bash",
    status: done ? "completed" : "running",
    detail: {
      type: "shell",
      command: "pnpm test",
      output: Array.from({ length: chunk + 1 }, (_, i) => `Passed sample ${i}`).join("\n"),
      ...(done ? { exitCode: 0 } : {}),
    },
    error: null,
  });
  const edit = (chunk: number, done = false): AgentTimelineItem => ({
    type: "tool_call",
    callId: `${id}-edit`,
    name: "Edit",
    status: done ? "completed" : "running",
    detail: {
      type: "edit",
      filePath: "src/stream/coalescer.ts",
      oldString: "const limit = 10;",
      newString: `const limit = ${20 + chunk};`,
    },
    error: null,
  });
  const read = (status: "running" | "completed"): AgentTimelineItem => ({
    type: "tool_call",
    callId: `${id}-read`,
    name: "Read",
    status,
    detail: { type: "read", filePath: "src/stream/metrics.ts" },
    error: null,
  });
  return {
    single: [shell(0)],
    parallel: [edit(0)],
    first: [shell(1), edit(1)],
    second: [shell(2), edit(2)],
    collapsed: [shell(3), edit(3), read("running")],
    readDone: [shell(4), edit(4), read("completed")],
    editDone: [edit(4, true)],
    shellDone: [shell(5, true)],
    finish: [{ type: "assistant_message", text: `Finished tool stream ${id}.` }],
  } satisfies Record<string, AgentTimelineItem[]>;
}

export type ToolStreamFrame = keyof ReturnType<typeof toolStreamFrames>;

export function toolStreamGate(stateDir: string, id: string, frame: string) {
  return path.join(stateDir, `tool-stream-${id}-${frame}`);
}

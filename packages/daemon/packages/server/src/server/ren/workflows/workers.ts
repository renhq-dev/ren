import type { RenAgentConfig, RenApi } from "@ren/client";
import type { AgentProfile } from "@ren/protocol/agent-profile";
import type { ProviderSnapshotEntry } from "@ren/protocol/agent-types";
import { isRecord } from "@ren/protocol/ren/records";
import { Ajv } from "ajv";
import { z } from "zod";
import {
  resolveWorkspaceDisplayName,
  type PersistedWorkspaceRecord,
} from "../../workspace-registry.js";
import { defineRenTool, type RenTool } from "../tools.js";
import { errorText, raceAbort, sliceSafeHead } from "../utils.js";
import { WorkflowError } from "./scripts.js";
import { budgets } from "./runtime.js";

const id = z.string().trim().min(1).max(256);
const WorkerOptions = z.strictObject({
  workspaceId: id.optional(),
  session: id.max(120).optional(),
  profileId: id.optional(),
  provider: id.optional(),
  model: id.optional(),
  thinkingOptionId: id.optional(),
  modeId: id.optional(),
  options: z.record(z.string(), z.unknown()).optional(),
  schema: z.record(z.string(), z.unknown()).optional(),
  tools: z.enum(["allow", "deny"]).optional(),
  label: id.max(120).optional(),
  phase: id.max(120).optional(),
});
type Selection = Pick<
  AgentProfile,
  "provider" | "model" | "thinkingOptionId" | "modeId" | "options" | "systemPrompt"
>;
export interface Origin {
  cwd: string;
  workspaceId?: string | undefined;
  config: Selection;
  denyTools: boolean;
}
export interface WorkerHost {
  workflowOrigin(agentId: string): Promise<Origin>;
  workflowWorkspace(
    id: string,
  ): Promise<Pick<PersistedWorkspaceRecord, "cwd" | "archivedAt" | "title" | "displayName"> | null>;
  profiles(): AgentProfile[];
  workflowProvider(provider: string, cwd: string): Promise<ProviderSnapshotEntry>;
  canSubmit(provider: string): boolean;
}

export async function workspace(host: WorkerHost, workspaceId: string) {
  const target = await host.workflowWorkspace(workspaceId);
  if (!target || target.archivedAt) throw new WorkflowError("UNKNOWN_WORKSPACE", workspaceId);
  return { workspaceId, cwd: target.cwd, name: resolveWorkspaceDisplayName(target) };
}

export function profile(host: WorkerHost, id: string) {
  const found = host.profiles().find((p) => p.id === id);
  if (!found) throw new WorkflowError("UNKNOWN_PROFILE", id);
  return found;
}

export async function provider(host: WorkerHost, name: string, cwd: string) {
  const entry = await host.workflowProvider(name, cwd).catch(() => null);
  if (!entry?.enabled || entry.status !== "ready")
    throw new WorkflowError("PROVIDER_UNAVAILABLE", name);
  return entry;
}

const schemaKeys = new Set([
  "type",
  "title",
  "description",
  "properties",
  "additionalProperties",
  "required",
  "items",
  "enum",
  "const",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
]);

export function validator(schema: Record<string, unknown>) {
  let count = 0;
  function check(value: unknown, depth: number) {
    if (
      !isRecord(value) ||
      ++count > 128 ||
      depth > 10 ||
      Object.keys(value).some((key) => !schemaKeys.has(key))
    )
      throw new Error("Unsupported workflow schema");
    if (value.additionalProperties !== undefined && typeof value.additionalProperties !== "boolean")
      throw new Error("Expected boolean additionalProperties");
    if (isRecord(value.properties))
      for (const child of Object.values(value.properties)) check(child, depth + 1);
    if (value.items !== undefined) check(value.items, depth + 1);
  }
  if (JSON.stringify(schema).length > 16384) throw new Error("Workflow schema too large");
  check(schema, 0);
  return new Ajv({ strict: true, ownProperties: true }).compile(schema);
}

export async function resolveWorker(host: WorkerHost, origin: Origin, raw: unknown) {
  const opts = WorkerOptions.parse(raw);
  const explicit =
    opts.provider || opts.model || opts.modeId || opts.thinkingOptionId || opts.options;
  if (explicit && (opts.profileId || !opts.provider || !opts.model))
    throw new WorkflowError("INVALID_SELECTION", "Choose profileId or provider and model");
  const selected: Selection = opts.profileId
    ? profile(host, opts.profileId)
    : opts.provider
      ? { ...opts, provider: opts.provider }
      : origin.config;
  const workspaceId = opts.workspaceId ?? origin.workspaceId;
  const target = workspaceId ? await workspace(host, workspaceId) : origin;
  const entry = await provider(host, selected.provider, target.cwd);
  const model = selected.model ?? entry.models?.find((m) => m.isDefault)?.id;
  if (!model) throw new WorkflowError("MODEL_REQUIRED", selected.provider);
  if (selected.provider.includes("/") || !id.safeParse(model).success)
    throw new WorkflowError("INVALID_SELECTION", selected.provider);
  const denied = origin.denyTools || opts.tools === "deny";
  const config: RenAgentConfig = {
    provider: `${selected.provider}/${model}`,
    options: selected.options,
    modeId: selected.modeId,
    thinkingOptionId: selected.thinkingOptionId,
    systemPrompt: selected.systemPrompt,
  };
  const resultTool =
    !!(opts.schema || opts.session) && !denied && host.canSubmit(selected.provider);
  const submit = !!opts.schema && resultTool;
  if (denied) {
    config.toolPolicy = { preapproved: [], unmatched: "deny" };
    const family = entry.extends ?? selected.provider;
    if (family === "codex") {
      config.modeId = "auto";
      config.options = {
        ...config.options,
        sandbox_mode: "read-only",
        approval_policy: "never",
        web_search: "disabled",
        features: { multi_agent_v2: false },
      };
    } else if (family === "claude") {
      config.modeId = "plan";
      const settings = isRecord(config.options?.settings) ? config.options.settings : {};
      const permissions = isRecord(settings.permissions) ? settings.permissions : {};
      config.options = {
        ...config.options,
        extraArgs: {},
        allowedTools: [],
        settings: { ...settings, permissions: { ...permissions, allow: [] } },
        disallowedTools: [
          "Read",
          "Glob",
          "Grep",
          "WebSearch",
          "WebFetch",
          "Task",
          "Skill",
          "ToolSearch",
          ...(Array.isArray(config.options?.disallowedTools)
            ? (config.options.disallowedTools as unknown[])
            : []),
          "Write",
          "Edit",
          "NotebookEdit",
          "Bash",
          "Agent",
          "ExitPlanMode",
        ],
      };
    } else if (family === "antigravity") {
      config.modeId = "plan";
    } else throw new WorkflowError("TOOLS_DENY_UNSUPPORTED", family);
  } else if (resultTool) {
    config.toolPolicy = {
      preapproved: [{ kind: "mcp", server: "ren", tool: "submit_workflow_result" }],
      unmatched: "ask",
    };
  }
  return {
    opts,
    config,
    target,
    resultTool,
    provider: selected.provider,
    model,
    denied,
    submit,
    validate: opts.schema ? validator(opts.schema) : undefined,
  };
}

export function bounded(value: unknown) {
  const json = JSON.stringify(value);
  if (value === undefined || Buffer.byteLength(json) > 128 * 1024)
    throw new Error("Expected JSON result up to 128 KiB");
  return value;
}

export function createWorkers() {
  const active = new Map<string, { tools: RenTool[]; accept?: (value: unknown) => void }>();
  const resultTool = defineRenTool({
    name: "submit_workflow_result",
    title: "Submit workflow result",
    description:
      "Submit the final schema-valid JSON as result when requested. Correct any validation error and retry.",
    input: z.object({ result: z.unknown() }),
    async execute({ result }, context) {
      const accept = active.get(context.agentId)?.accept;
      if (!accept) throw new Error("Inactive workflow call");
      try {
        accept(result);
        return { text: "Accepted" };
      } catch (error) {
        return { isError: true, text: errorText(error) };
      }
    },
  });
  async function run(
    ren: RenApi,
    agentId: string,
    prompt: string,
    spec: Awaited<ReturnType<typeof resolveWorker>>,
    signal: AbortSignal,
    followUp = false,
    sameSchema = false,
    updateTitle = false,
  ) {
    signal.throwIfAborted();
    if (active.has(agentId)) throw new WorkflowError("SESSION_BUSY", agentId);
    const { config, opts, target, denied, submit, validate } = spec;
    let submitted: unknown;
    let failures = 0;
    let diagnostic = "";
    let schemaReminded = !sameSchema;
    function accept(value: unknown) {
      if (failures >= 3 || submitted !== undefined) throw new Error("Submission closed");
      try {
        bounded(value);
        if (!validate?.(value)) throw new Error(new Ajv().errorsText(validate?.errors));
        submitted = value;
      } catch (error) {
        failures++;
        diagnostic = sliceSafeHead(errorText(error), 400);
        const schemaNote =
          submit && !schemaReminded && failures < 3 && opts.schema
            ? ` Expected JSON Schema: ${JSON.stringify(opts.schema)}`
            : "";
        if (schemaNote) schemaReminded = true;
        throw new Error(`${diagnostic}${schemaNote}`, { cause: error });
      }
    }
    active.set(agentId, {
      tools: spec.resultTool ? [resultTool] : [],
      ...(submit ? { accept } : {}),
    });
    const fullFormat = opts.schema
      ? `${submit ? "Call submit_workflow_result with result" : "Return only JSON"} matching this JSON Schema. Correct validation errors up to twice. ${JSON.stringify(opts.schema)}`
      : "";
    const format =
      opts.schema && sameSchema
        ? `${submit ? "Call submit_workflow_result with result" : "Return only JSON"} matching the same JSON Schema as your previous turn. Correct validation errors up to twice.`
        : fullFormat;
    const instructions = [denied ? "Do not use tools or take actions." : "", format, prompt]
      .filter(Boolean)
      .join("\n");
    const request = {
      agentId,
      config,
      background: true,
      title: opts.label ?? "Workflow worker",
      metadata: { "ren.workflowWorker": true },
      prompt: instructions,
      ...(!submit && opts.schema ? { outputSchema: opts.schema } : {}),
    };
    const cancel = async () => {
      const handle = ren.agents.ref(agentId);
      await handle.cancel().catch(() => undefined);
      if (!followUp) await handle.archive().catch(() => undefined);
    };
    const abort = () => void cancel();
    signal.addEventListener("abort", abort, { once: true });
    try {
      const handle = followUp
        ? ren.agents.ref(agentId)
        : await (target.workspaceId
            ? ren.workspaces.ref(target.workspaceId).agents.create(request)
            : ren.agents.create({ ...request, cwd: target.cwd }));
      if (signal.aborted) {
        await cancel();
        signal.throwIfAborted();
      }
      if (followUp && updateTitle && opts.label) {
        await raceAbort(
          handle.update({ title: opts.label }).catch(() => undefined),
          signal,
        );
        signal.throwIfAborted();
      }
      const timeoutMs = budgets.callTimeoutMs;
      let turn = await raceAbort(
        followUp ? handle.run(instructions, { timeoutMs }) : handle.waitForFinish(timeoutMs),
        signal,
      );
      while (turn) {
        if (turn.status !== "idle" || turn.error) {
          if (turn.status === "timeout") await cancel();
          throw new Error(turn.error ?? `Worker ${turn.status}`);
        }
        if (!validate) return bounded(turn.lastMessage);
        if (submitted !== undefined) return submitted;
        if (!submit) {
          let value: unknown;
          try {
            value = JSON.parse(turn.lastMessage ?? "");
          } catch {
            value = undefined;
          }
          try {
            accept(value);
            return submitted;
          } catch (error) {
            diagnostic = errorText(error);
          }
        } else if (!diagnostic) {
          failures++;
          diagnostic = "Missing submit_workflow_result";
        }
        if (failures >= 3) throw new Error(`Invalid workflow result: ${diagnostic}`);
        const retry = `Correct your workflow result: ${diagnostic}. ${fullFormat}`;
        diagnostic = "";
        schemaReminded = true;
        signal.throwIfAborted();
        turn = await raceAbort(handle.run(retry, { timeoutMs }), signal);
      }
      signal.throwIfAborted();
      throw new Error("Worker stopped");
    } finally {
      signal.removeEventListener("abort", abort);
      active.delete(agentId);
    }
  }
  return { run, tools: (id: string) => active.get(id)?.tools };
}

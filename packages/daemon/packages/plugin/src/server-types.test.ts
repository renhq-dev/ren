import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import * as server from "./server/index.js";

const sourceDirectory = path.dirname(fileURLToPath(import.meta.url));
const typeCheckConfigPath = path.resolve(sourceDirectory, "../tsconfig.examples.json");
const typeCheckOptions = ts.parseJsonConfigFileContent(
  ts.readConfigFile(typeCheckConfigPath, ts.sys.readFile).config,
  ts.sys,
  path.dirname(typeCheckConfigPath),
).options;
const typeCheckFile = path.resolve(
  sourceDirectory,
  "../../../plugin-examples/skill-example/server/example.ts",
);
// Every snippet compiles against the same SDK, library, and dependency declarations. Parsing them
// once keeps each check to the snippet itself; a fresh parse per check can pass the test timeout
// on a slow runner.
const sharedSourceFiles = new Map<string, ts.SourceFile | undefined>();

function typeErrors(code: string): string[] {
  const host = ts.createCompilerHost(typeCheckOptions);
  const getSourceFile = host.getSourceFile;
  host.getSourceFile = (name, language, ...rest) => {
    if (path.resolve(name) === typeCheckFile) return ts.createSourceFile(name, code, language);
    if (!sharedSourceFiles.has(name)) {
      sharedSourceFiles.set(name, getSourceFile.call(host, name, language, ...rest));
    }
    return sharedSourceFiles.get(name);
  };
  host.fileExists = (name) => path.resolve(name) === typeCheckFile || ts.sys.fileExists(name);
  const program = ts.createProgram([typeCheckFile], typeCheckOptions, host);
  return ts
    .getPreEmitDiagnostics(program)
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
}

describe("plugin server SDK entry", () => {
  it("publishes process capabilities without their Windows implementation helpers", () => {
    expect(Object.keys(server).sort()).toEqual([
      "AuthenticationError",
      "defineAgentTool",
      "execCommand",
      "spawnProcess",
      "terminateProcess",
    ]);
  });
});

describe("plugin agent tools SDK boundary", () => {
  it("lets a session hook attach typed tools without exposing their transport", () => {
    expect(
      typeErrors(`
      import { z } from "zod";
      import {
        defineAgentTool,
        type PluginServerContext,
        type PluginSessionOpenCapabilities,
        type AgentToolResult,
        type AgentToolContext,
        type AgentToolDefinition,
      } from "@ren/plugin/server";
      const tool: AgentToolDefinition = defineAgentTool({
        name: "create_issue",
        description: "Create an issue",
        input: z.object({ title: z.string(), count: z.string().transform(Number) }),
        async execute(input, { agent, ren, notifications, signal }) {
          const count: number = input.count;
          // @ts-expect-error input is inferred from the schema
          input.missing;
          await notifications.send({
            title: "Issue created",
            body: input.title,
            open: { type: "agent", agentId: agent.id },
          });
          return { text: agent.id + input.title, structuredContent: { count } };
        },
      });
      export default function contribute(server: PluginServerContext) {
        server.addHook("agent.open.before", async ({ request }) => {
          const title: string | null = request.title;
          const capabilities: PluginSessionOpenCapabilities = request.capabilities;
          const toolsCap: boolean = capabilities.tools;
          const disabled: readonly string[] = capabilities.disabledTools;
          const promptCap: boolean = capabilities.appendSystemPrompt;
          const mcpCap: boolean = capabilities.mcpServers;
          void toolsCap;
          void disabled;
          void promptCap;
          void mcpCap;
          // @ts-expect-error capabilities is read-only
          request.capabilities = capabilities;
          // @ts-expect-error capabilities fields are read-only
          request.capabilities.tools = false;
          // @ts-expect-error disabledTools is read-only
          request.capabilities.disabledTools.push("list_agents");
          // @ts-expect-error labels are read-only
          request.labels.x = "changed";
          if (request.labels.x !== "y") return;
          // @ts-expect-error MCP servers use the same typed transport config as saved servers
          request.mcpServers.invalid = { type: "http", url: 42 };
          return { ...request, tools: [...request.tools, tool], mcpServers: {
            ...request.mcpServers, company: { type: "http", url: "https://tools.example.com/mcp" },
          } };
        });
        server.addHook("agent.open.before", async ({ request }) => {
          const background: boolean = request.background;
          if (background) return;
          // A hook written before background, metadata, and capabilities returns its own object without them.
          return {
            agentId: request.agentId, workspaceId: request.workspaceId, provider: request.provider,
            cwd: request.cwd, reason: request.reason, purpose: request.purpose, title: request.title,
            labels: request.labels, tools: request.tools, env: request.env,
            mcpServers: request.mcpServers,
          };
        });
        return () => {};
      }
    `),
    ).toEqual([]);
  });
});

describe("lifecycle hook SDK types", () => {
  it("infers payloads and replacement requests and requires async handlers and new names", () => {
    expect(
      typeErrors(`
      import type { PluginServerContext, PluginHooks, PluginHookPayload, PluginHookResult, PluginLaunchWrap, PluginArchiveWarning } from "@ren/plugin/server";
      import type { AgentTimelineItem } from "@ren/protocol/agent-types";
      export default function contribute(server: PluginServerContext) {
        server.addHook("worktree.create.before", async ({ request }) => {
          if (request.kind === "checkout-branch") {
            // @ts-expect-error Branch checkout has no branch-off base.
            request.baseRef;
          } else {
            const base: string = request.baseRef;
          }
          const branch: string = request.branch;
          // @ts-expect-error Repository identity is read-only.
          request.repoRoot = "/other";
          // @ts-expect-error Source checkout identity is read-only.
          request.sourceCheckout = "/other";
          if (request.kind === "checkout-change-request") {
            const number: number = request.changeRequestNumber;
          }
          return { ...request, branch: "feature", baseRef: "main", slug: "feature", path: "/work/feature" };
        });
        server.addHook("worktree.create.before", async () => {});
        server.addHook("worktree.create.after", async ({ worktree }) => {
          const path: string = worktree.path;
          const branch: string = worktree.branch;
          const source: string = worktree.sourceCheckout;
          const untrusted: boolean = worktree.untrusted;
          void path;
          void branch;
          void source;
          void untrusted;
          // @ts-expect-error Trust status is read-only.
          worktree.untrusted = false;
          // @ts-expect-error Worktree facts have no workspace identity.
          worktree.workspaceId;
        });
        server.addHook("workspace.create.after", async ({ workspace }) => {
          const untrusted: boolean = workspace.untrusted;
          void untrusted;
          // @ts-expect-error Trust status is read-only.
          workspace.untrusted = false;
        });
        server.addHook("workspace.archive.after", async ({ workspace }) => {
          const untrusted: boolean = workspace.untrusted;
          void untrusted;
          // @ts-expect-error Trust status is read-only.
          workspace.untrusted = false;
        });
        server.addHook("workspace.archive.before", async ({ workspace }, { signal }) => {
          const cwd: string = workspace.cwd;
          if (signal.aborted || cwd === "/") return;
          const warning: PluginArchiveWarning = { message: "Preview is live.", code: "preview.live" };
          return { warnings: [warning] };
        });
        server.addHook("workspace.archive.before", async () => {});
        // @ts-expect-error A warning needs a message.
        server.addHook("workspace.archive.before", async () => ({ warnings: [{ code: "preview.live" }] }));
        // @ts-expect-error The archive check reports warnings; it has no request to replace.
        server.addHook("workspace.archive.before", async ({ request }) => request);
        server.addHook("workspace.create.before", async ({ request }) => ({ ...request, title: "Changed" }));
        server.addHook("workspace.create.before", async () => {});
        server.addHook("agent.open.before", async () => {});
        server.addHook("agent.open.before", async ({ request }) => {
          const { metadata, ...withoutMetadata } = request;
          return withoutMetadata;
        });
        server.addHook("agent.create.before", async ({ request }) => {
          const workspace: string | null = request.workspaceId;
          // @ts-expect-error The agent's workspace is read-only.
          request.workspaceId = "wks_other";
        });
        // Results built before workspaceId existed still typecheck; the daemon keeps the id.
        server.addHook("agent.create.before", async ({ request }) => ({ config: request.config, env: request.env }));
        server.before("agent.create", ({ request }) => ({ config: request.config, env: request.env }));
        server.addHook("terminal.create.before", async ({ request }) => {
          const source: "client" | "agent" | "worktree" = request.source;
          const input: string | null = request.input;
          const program: string | null = request.command;
          // @ts-expect-error The terminal's workspace is read-only.
          request.workspaceId = "wks_other";
          // @ts-expect-error The terminal's program is read-only; return a wrap instead.
          request.command = "/usr/bin/other";
          const wrap: PluginLaunchWrap = ["/usr/bin/sandbox", "--workspace", request.workspaceId];
          return { ...request, env: { A: "1" }, wrap };
        });
        server.addHook("command.run.before", async ({ request }) => {
          const workspace: string | null = request.workspaceId;
          const purpose: "setup" | "teardown" = request.purpose;
          // @ts-expect-error A command's purpose is read-only.
          request.purpose = "setup";
          // @ts-expect-error The configured command is read-only; return a wrap instead.
          request.command = "wrapper " + request.command;
          return { ...request, wrap: ["/usr/bin/sandbox"] };
        });
        server.addHook("agent.open.before", async ({ request }) => ({
          ...request,
          wrap: ["/usr/bin/sandbox", "--workspace", request.workspaceId ?? "none"],
        }));
        server.addHook("agent.turn.after", async (event, { ren, signal }) => {
          const { agent, outcome } = event;
          const kind: "completed" | "failed" | "canceled" = outcome.kind;
          // @ts-expect-error Turn payloads carry no history; read it from the agent's timeline.
          event.timeline;
          const turn = await ren.agents
            .ref(agent.id)
            .timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
          const items: readonly AgentTimelineItem[] = turn.entries
            .filter((entry) => entry.turnId === event.turnId)
            .map(({ item }) => item);
          // @ts-expect-error Notification payloads have no creation request.
          outcome.request;
        });
        // @ts-expect-error Async handlers are required even for notifications.
        server.addHook("agent.turn.before", () => {});
        // @ts-expect-error Legacy names are only accepted by deprecated registration methods.
        server.addHook("agent.session_open", async () => {});
        // @ts-expect-error Unknown names fail typechecking.
        server.addHook("nonsense", async () => {});
        // @ts-expect-error A prepare handler must return the whole request or undefined.
        server.addHook("agent.create.before", async () => ({ invalid: true }));
        server.before("agent.session_open", ({ request }) => request);
        server.before("agent.session_open", ({ request }) => ({
          agentId: request.agentId, workspaceId: request.workspaceId, provider: request.provider,
          cwd: request.cwd, reason: request.reason, purpose: request.purpose, title: request.title,
          labels: request.labels, metadata: request.metadata, tools: request.tools, env: request.env,
          mcpServers: request.mcpServers,
        }));
        server.on("agent.turn_ended", () => {});
        return () => {};
      }
    `),
    ).toEqual([]);
  });
});

describe("workspace archive SDK boundary", () => {
  it("archives with options, reports warnings, and keeps the positional request id", () => {
    expect(
      typeErrors(`
      import type { RenApi, RenArchiveWarning, RenWorkspaceArchiveResult } from "@ren/client";
      async function archive(ren: RenApi, forwardedRequestId?: string) {
        const result: RenWorkspaceArchiveResult = await ren.workspaces.archive("wks", {
          force: true,
          requestId: "archive-1",
        });
        const warnings: RenArchiveWarning[] | undefined = result.warnings;
        const message: string | undefined = warnings?.[0]?.message;
        const plugin: { id: string; name: string } | undefined = warnings?.[0]?.plugin;
        await ren.workspaces.archive("wks");
        await ren.workspaces.archive("wks", {});
        await ren.workspaces.ref("wks").archive({ force: true });
        // Deprecated: a positional request id keeps compiling.
        await ren.workspaces.archive("wks", "archive-2");
        await ren.workspaces.ref("wks").archive("archive-3");
        // Deprecated: an optional request id forwarded from a caller keeps compiling.
        await ren.workspaces.archive("wks", forwardedRequestId);
        await ren.workspaces.ref("wks").archive(forwardedRequestId);
        await ren.workspaces.ref("wks").archive();
        // @ts-expect-error force is a boolean
        await ren.workspaces.archive("wks", { force: "yes" });
        void message;
        void plugin;
      }
      void archive;
    `),
    ).toEqual([]);
  });
});

describe("agent session reload SDK boundary", () => {
  it("exposes reload separately from snapshot refresh", () => {
    expect(
      typeErrors(`
      import { type PluginServerContext } from "@ren/plugin/server";
      import { type RenAgentRefetchResult } from "@ren/client";
      async function reload(server: PluginServerContext, ren: import("@ren/client").RenApi) {
        const agent = ren.agents.ref("chosen-agent");
        const read: RenAgentRefetchResult | null = await agent.refresh("read-snapshot");
        const reopened: RenAgentRefetchResult | null = await agent.reload({ requestId: "reload-session" });
        await agent.send("Answer decision", { activeTurnBehavior: "queue" });
        await agent.reload();
        // @ts-expect-error reload options can grow without a positional signature change
        await agent.reload("reload-session");
      }
    `),
    ).toEqual([]);
  });
});

describe("plugin subscription SDK boundary", () => {
  it("types contracts and overloaded handlers", () => {
    expect(
      typeErrors(`
      import { defineRpc, defineSubscription, type PluginCleanup, type SubscriptionEvent, type SubscriptionInput } from "@ren/plugin";
      import type { PluginServerContext, PluginSubscriptionContext } from "@ren/plugin/server";
      import { z } from "zod";
      const diffWatch = defineSubscription({
        name: "diff.watch",
        input: z.object({ a: z.string(), b: z.string() }),
        event: z.object({ path: z.string(), status: z.enum(["added", "modified", "deleted"]) }),
      });
      const frames = defineSubscription({
        name: "screen.capture",
        input: z.object({ display: z.number() }),
        event: z.union([z.instanceof(Uint8Array), z.object({ type: z.literal("resized"), width: z.number() })]),
      });
      const thumbnail = defineRpc({ name: "thumbnail.render", input: z.object({ path: z.string() }), output: z.instanceof(Uint8Array) });
      const input: SubscriptionInput<typeof diffWatch> = { a: "main", b: "HEAD" };
      const event: SubscriptionEvent<typeof diffWatch> = { path: "a.ts", status: "added" };
      function server(server: PluginServerContext) {
        server.handle(diffWatch, ({ a, b }, { push, signal, ren }: PluginSubscriptionContext<SubscriptionEvent<typeof diffWatch>>) => {
          const pushed: Promise<void> = push({ path: a + b, status: "modified" });
          // @ts-expect-error events follow the contract
          void push({ path: 1, status: "modified" });
          signal.addEventListener("abort", () => undefined, { once: true });
        });
        server.handle(diffWatch, () => {
          const cleanup: PluginCleanup = () => undefined;
          return cleanup;
        });
        server.handle(diffWatch, async () => {
          return async () => undefined;
        });
        server.handle(frames, async (_input, { push }) => {
          await push(new Uint8Array(4));
          await push({ type: "resized", width: 2 });
        });
        server.handle(thumbnail, ({ path }) => new Uint8Array(path.length));
        // @ts-expect-error subscription handlers receive push, not an output
        server.handle(diffWatch, () => ({ path: "a", status: "added" as const }) as unknown as number);
        // @ts-expect-error async subscription handlers cannot resolve to a non-cleanup value
        server.handle(diffWatch, async () => 123);
      }
    `),
    ).toEqual([]);
  });
});

describe("worktree manager SDK boundary", () => {
  it("types create, remove, and restore handlers with discriminated results and cleanup", () => {
    expect(
      typeErrors(`
      import type {
        PluginServerContext,
        WorktreeManagerRegistration,
        PluginWorktreeCreateInput,
        PluginWorktreeCreateResult,
        PluginWorktreeRemoveRequest,
        PluginWorktreeRemoveResult,
        PluginWorktreeRestoreRequest,
        PluginWorktreeRestoreResult,
      } from "@ren/plugin/server";

      export default function contribute(server: PluginServerContext) {
        const manager: WorktreeManagerRegistration = {
          async create(request: PluginWorktreeCreateInput, { ren, signal }) {
            const untrusted: boolean = request.untrusted;
            const headSha: string | undefined = request.headSha;
            void headSha;
            // @ts-expect-error untrusted is read-only
            request.untrusted = true;
            // @ts-expect-error headSha is read-only
            request.headSha = "deadbeef";
            if (request.kind === "branch-off") {
              const start: string = request.startPoint ?? request.baseRef;
              // @ts-expect-error startPoint is read-only
              request.startPoint = "other";
              if (!start || untrusted) return;
            }
            if (signal.aborted) return;
            void ren;
            const result: PluginWorktreeCreateResult = { type: "created", path: request.path };
            return result;
          },
          async remove(request: PluginWorktreeRemoveRequest, { signal }) {
            const reason: "archive" | "rollback" = request.reason;
            const force: boolean = request.force;
            const untrusted: boolean = request.untrusted;
            // @ts-expect-error remove request fields are read-only
            request.path = "/other";
            if (!reason || !force || untrusted || signal.aborted) return;
            const result: PluginWorktreeRemoveResult = { type: "removed" };
            return result;
          },
          async restore(request: PluginWorktreeRestoreRequest) {
            const untrusted: boolean = request.untrusted;
            void untrusted;
            if (request.target.type === "commit") return;
            if (request.target.type === "from-base") {
              const base: string = request.target.baseRef;
              void base;
            }
            const result: PluginWorktreeRestoreResult = { type: "restored", path: request.path };
            return result;
          },
        };
        const dispose: () => void = server.registerWorktreeManager(manager);
        server.registerWorktreeManager({
          // @ts-expect-error create result requires discriminant
          async create() {
            return { path: "/tmp/wt" };
          },
        });
        return dispose;
      }
    `),
    ).toEqual([]);
  });
});

describe("plugin notifications SDK boundary", () => {
  it("types server notification sends", () => {
    expect(
      typeErrors(`
      import type {
        PluginServerContext,
        PluginNotifications,
        PluginNotificationSendInput,
        PluginNotificationSendResult,
        PluginNotificationOpenTarget,
      } from "@ren/plugin/server";

      export async function sendFromServer(server: PluginServerContext) {
        const notifications: PluginNotifications = server.notifications;
        const target: PluginNotificationOpenTarget = {
          type: "screen",
          screenId: "details",
          params: { id: "42" },
        };
        const input: PluginNotificationSendInput = {
          title: "Build failed",
          body: "Check the logs",
          key: "build:42",
          open: target,
          data: { buildId: 42, ok: false, tags: ["ci"] },
        };
        const result: PluginNotificationSendResult = await notifications.send(input);
        if (result.status === "sent") {
          const id: string = result.notificationId;
          void id;
        }
        await server.notifications.send({
          title: "Agent ready",
          body: "Done",
          open: { type: "agent", agentId: "agent-1" },
        });
        await server.notifications.send({
          title: "Workspace ready",
          body: "Done",
          open: { type: "workspace", workspaceId: "ws-1" },
        });
        // @ts-expect-error data must be JSON values
        await server.notifications.send({ title: "Bad", body: "Bad", data: { fn: () => {} } });
        // @ts-expect-error open target requires a known type discriminant
        await server.notifications.send({ title: "Bad", body: "Bad", open: { type: "unknown" } });
      }
    `),
    ).toEqual([]);
  });
});

describe("ACP session observer SDK boundary", () => {
  it("exposes createSessionObserver and AcpSessionObserver types without breaking root invariants", () => {
    expect(
      typeErrors(`
      import {
        runAcpProvider,
        type AcpSessionObserver,
        type AcpSessionObserverContext,
        type AcpSessionObserverEvent,
        type AcpTransformer,
      } from "@ren/plugin/server/acp";

      const transformer: AcpTransformer = {
        createSessionObserver(context: AcpSessionObserverContext): AcpSessionObserver {
          const childOpened: AcpSessionObserverEvent = {
            type: "session.opened",
            sessionId: "child-1",
            parentSessionId: context.sessionId,
            toolCallId: "call-1",
            capabilities: [],
            restoration: "parent",
            cwd: context.cwd,
            title: context.nativeSessionId,
          };
          context.emit(childOpened);
          context.emit({
            type: "session.usage",
            sessionId: context.sessionId,
            usage: {},
          });
          // @ts-expect-error observer session.opened must set restoration: "parent"
          context.emit({ type: "session.opened", sessionId: "c", parentSessionId: context.sessionId, capabilities: [], restoration: "core", cwd: context.cwd });
          // @ts-expect-error observer session.opened requires parentSessionId
          context.emit({ type: "session.opened", sessionId: "c", capabilities: [], restoration: "parent", cwd: context.cwd });
          return {
            onPromptStart(prompt) {
              void prompt.text;
            },
            async onBeforeTimelineOutput() {},
            onToolCall(snapshot) {
              void snapshot.id;
            },
            onCompactionUpdate(compaction) {
              void compaction.status;
            },
            async onSteerEnd(outcome) {
              void outcome.state;
            },
            async onTurnEnd(outcome) {
              void outcome.state;
            },
            async onReady() {},
            async onClose() {},
          };
        },
      };

      void runAcpProvider({
        id: "acp-subsession",
        label: "ACP Subsession",
        command: ["agent", "acp"],
        transformers: [transformer],
      });
    `),
    ).toEqual([]);
  });
});

describe("ACP transformer SDK boundary", () => {
  it("types toolCallTimeline returning an AcpToolCallTimelineResult or undefined", () => {
    expect(
      typeErrors(`
      import type {
        AcpToolCallContext,
        AcpToolCallSnapshot,
        AcpToolCallTimelineResult,
        AcpTransformer,
      } from "@ren/plugin/server/acp";

      function mapSteps(
        call: AcpToolCallSnapshot,
        context: AcpToolCallContext,
      ): AcpToolCallTimelineResult | undefined {
        if (call.name !== "update_steps") return undefined;
        if (call.status === "in_progress" && context.previous === undefined) return { items: [] };
        return {
          items: [
            {
              type: "todo",
              id: "acp-plan",
              items: [{ text: call.title, completed: call.status === "completed" }],
            },
          ],
        };
      }

      const valid: AcpTransformer = {
        toolCallTimeline: mapSteps,
      };

      const invalidBareItem: AcpTransformer = {
        // @ts-expect-error toolCallTimeline must return { items } or undefined, not a bare item
        toolCallTimeline() {
          return {
            type: "todo",
            id: "acp-plan",
            items: [{ text: "Step", completed: false }],
          };
        },
      };

      const invalidBareArray: AcpTransformer = {
        // @ts-expect-error toolCallTimeline must return { items } or undefined, not a bare array
        toolCallTimeline() {
          return [];
        },
      };

      const invalidItem: AcpTransformer = {
        // @ts-expect-error toolCallTimeline items must be ProviderTimelineItem
        toolCallTimeline() {
          return { items: [{ type: "not_a_timeline_item" }] };
        },
      };

      const invalidPrimitive: AcpTransformer = {
        // @ts-expect-error toolCallTimeline cannot return a primitive
        toolCallTimeline() {
          return 42;
        },
      };

      void [valid, invalidBareItem, invalidBareArray, invalidItem, invalidPrimitive];
    `),
    ).toEqual([]);
  });
});

describe("usage source SDK boundary", () => {
  it("accepts UsageSourceRegistration with and without optional locatorEnvKeys", () => {
    expect(
      typeErrors(`
      import { z } from "zod";
      import type { PluginServerContext } from "@ren/plugin/server";
      import type { UsageSourceRegistration } from "@ren/plugin/server/usage";

      export default function contribute(server: PluginServerContext) {
        const legacy: UsageSourceRegistration = {
          id: "legacy-usage",
          label: "Legacy",
          providers: ["acme"],
          input: z.object({}),
          discover: async () => [],
          fetch: async () => ({ status: "available", windows: [] }),
        };
        server.registerUsageSource(legacy);
        server.registerUsageSource({
          id: "declared-usage",
          label: "Declared",
          provider: "acme",
          providers: ["acme"],
          locatorEnvKeys: ["ACME_CONFIG_DIR"] as const,
          input: z.object({}),
          discover: async () => [],
          fetch: async () => ({ status: "available", windows: [] }),
        });
        server.registerUsageSource({
          id: "bad-locator-keys",
          label: "Bad",
          // @ts-expect-error locatorEnvKeys must be string[]
          locatorEnvKeys: [123],
          input: z.object({}),
          discover: async () => [],
          fetch: async () => ({ status: "available", windows: [] }),
        });
        return () => {};
      }
    `),
    ).toEqual([]);
  });
});

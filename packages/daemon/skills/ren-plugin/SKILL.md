---
name: ren-plugin
description: Build and manage trusted ren plugins. Use when the user asks to create, edit, install, reload, enable, disable, remove, publish, or troubleshoot a ren plugin, or to add a plugin contribution such as a lifecycle hook, system prompt instructions, agent tools, MCP servers, agent provider, usage source, worktree manager, plugin RPC or subscription, or ren SDK calls from plugin code.
---

# ren plugins

Build or manage the plugin that the user asked for. Do the work yourself. Do not send the user to the docs in place of the work.

Use the user's request and the current conversation as input, including any arguments supplied with the skill invocation.

ren plugins run in the daemon only. ren has no plugin UI, so screens, sidebar views, panels, composer controls, settings screens, themes, and timeline renderers never appear. If the user asks for one, say so and do not build it.

This skill gives the workflow, a map of every contribution, and the rules that break plugins most often. The public docs hold the complete contract of each contribution.

## Read the current contract

ren's daemon is based on Paseo, and Paseo's public docs hold the plugin contract. ren renamed the parts that carry the product name, so translate as you read:

- `@getpaseo/plugin` is `@ren/plugin`, and `@getpaseo/client` is `@ren/client`.
- `paseo-plugin.json` is `ren-plugin.json`, and `requirements.paseo` is `requirements.ren`.
- `paseo` in a hook or handler context is `ren`.
- `paseo <command>` is `ren-daemon <command>`, and `PASEO_*` variables are `REN_DAEMON_*`.

Before you write a contribution, read its section in the docs:

- Fetch [https://paseo.sh/llms.txt](https://paseo.sh/llms.txt), then fetch the plugin pages that it lists.
- If the network is not available, continue from this skill.

| Page                                                           | Read it for                                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [Reference](https://paseo.sh/docs/plugins/reference.md)        | The ren SDK, RPCs, usage sources, worktree managers, and load failures   |
| [Hooks](https://paseo.sh/docs/plugins/hooks.md)                | Lifecycle hooks, payloads, ordering, agent tools, and MCP servers        |
| [Provider plugins](https://paseo.sh/docs/plugins/providers.md) | Coding agents added as providers, direct or through ACP                  |
| [Publishing](https://paseo.sh/docs/plugins/publishing.md)      | npm and Git packages, and plugins with a build step                      |

Skip everything there about client contributions. For the server API, follow the docs when they disagree with this skill.

## Choose the contributions

Build only on the registrations below. If no registration fits what the user wants, tell the user. Do not import ren internals.

Register these on `server` in `index.server.ts`.

| Registration                | Use it for                                                                                  | Docs section                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `addHook(name, handler)`    | Changing or observing workspace, worktree, and agent operations                             | Hooks                                                                              |
| `handle(contract, handler)` | Plugin RPCs from `defineRpc` and event streams from `defineSubscription`                    | Reference > Add plugin-specific backend behavior and Stream events from the daemon |
| `registerSettings`          | A persisted settings document from `defineSettings` that server code reads                  | Reference > Settings screens                                                       |
| `registerProvider`          | A coding agent as a ren provider. Use `runAcpProvider` from `/server/acp` for an ACP agent. | Provider plugins                                                                   |
| `registerUsageSource`       | Quota reports for the logins of a provider, with helpers from `/server/usage`               | Reference > Usage sources                                                          |
| `registerWorktreeManager`   | An outside tool, such as Worktrunk, that creates, removes, and restores Git worktrees       | Reference > Worktree managers                                                      |

Examples live in [`plugin-examples/`](https://github.com/getpaseo/paseo/tree/main/plugin-examples): `lifecycle-actions`, `lifecycle-logger`, `diff-watch`, `provider-direct`, `provider-acp-transformer`, and `worktrunk`. Copy only their server code.

Server handlers and hooks receive `{ ren }`, and the contribution itself gets the same API as `server.ren`, usable from load. To wake or message an agent without interrupting an active turn, call `ren.agents.ref(agentId).send(message, { activeTurnBehavior: "steer" })` (joins a running turn when the provider supports steering, otherwise waits for turn end) or `"queue"` (always waits for turn end). Plugins default to `"interrupt"`. `@ren/plugin/server` also exports `defineAgentTool`, `execCommand`, `spawnProcess`, and `terminateProcess`. Tools defined with `defineAgentTool` receive `{ agent, ren, signal }` in `execute` (`AgentToolContext`).

## Create the project

Use an absolute path on the daemon machine. `init` writes files but does not install packages.

```bash
ren-daemon plugin init /absolute/path/to/my-plugin
cd /absolute/path/to/my-plugin
npm install
```

`@ren/plugin` is not on npm. `init` links it as a `file:` devDependency from the ren installation that ran the command, so its types match that daemon. If ren moves, fix that path. At run time the daemon supplies `@ren/plugin` and `zod`.

The generated project contains:

```text
my-plugin/
  ren-plugin.json
  OVERVIEW.md
  package.json
  tsconfig.json
  index.server.ts
  server/greeting.ts
```

The manifest supplies the default installation ID and the supported ren versions:

```json
{ "id": "my-plugin", "requirements": { "ren": ">=<minimum ren version>" } }
```

Keep `requirements.ren` correct each time you create or edit a plugin:

- `init` writes `>=` followed by the version of the installed CLI. Keep that value. Do not replace it with a version from memory, an example, or this skill.
- Raise the minimum when you use an API from a newer release. The reference names the release for each newer API. Run `ren-daemon --version` to check the installed version before you edit the range, and use the release that the reference names, not a guess.
- Add an upper bound when a later release breaks the plugin.
- Always write `requirements.ren`. The daemon does not load a plugin without it.

The daemon checks the range against its own version when it installs, builds, and loads the plugin.

The plugin runs in its own daemon subprocess. Its entry is `index.server.ts`:

- Put every other code module in `server/`, or in `shared/` for Zod contracts and plain values.
- Import shared helpers such as `defineRpc` from `@ren/plugin`, and server contexts from `@ren/plugin/server`.
- Do not import `client/`, React, or React Native. The compiler does not stop you, but `ren` renders no plugin UI. The daemon ignores an `index.client.*` file beside `index.server.ts`, and refuses to load a plugin that has only a client entry.

The entry default-exports one function and returns cleanup:

```ts
// index.server.ts
import type { PluginServerContext } from "@ren/plugin/server";

export default function contribute(server: PluginServerContext) {
  // Register handlers, hooks, and providers here.
  return () => {};
}
```

Cleanup can be async. Use it to release the timers, watchers, sockets, and subscriptions that your code created. When a plugin stops, ren runs the entry cleanup, removes the remaining registrations, and stops the subprocess.

## Hook into agent and workspace operations

Register an async handler with `server.addHook(name, handler)`. This plugin checks `request.capabilities` and adds instructions and an MCP server when the session supports them:

```ts
// index.server.ts
import type { PluginServerContext } from "@ren/plugin/server";

export default function contribute(server: PluginServerContext) {
  server.addHook("agent.open.before", async ({ request }) => {
    if (request.background) return;
    return {
      ...request,
      ...(request.capabilities.appendSystemPrompt
        ? {
            appendSystemPrompt: [
              ...(request.appendSystemPrompt ?? []),
              "Follow the team engineering guide.",
            ],
          }
        : {}),
      ...(request.capabilities.mcpServers
        ? {
            mcpServers: {
              ...request.mcpServers,
              company: { type: "http", url: "https://tools.example.com/mcp" },
            },
          }
        : {}),
    };
  });
  return () => {};
}
```

| Hook                                                             | Waits | Use it to                                                                                       |
| ---------------------------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------- |
| `workspace.create.before`                                        | Yes   | Change the create request, such as the isolation                                                |
| `worktree.create.before`                                         | Yes   | Change the branch, slug, or path of a new worktree                                              |
| `worktree.create.after`                                          | Yes   | Prepare files in the worktree, or throw to stop creation                                        |
| `agent.create.before`                                            | Yes   | Change the saved configuration, `env`, or `metadata` of a new agent                             |
| `agent.open.before`                                              | Yes   | Add launch-only `env`, `appendSystemPrompt`, `tools`, and `mcpServers` each time an agent opens |
| `workspace.archive.before`                                       | Yes   | Return `{ warnings }` for work an archive would destroy; change nothing                         |
| `workspace.create.after`, `workspace.archive.after`              | No    | Observe workspaces                                                                              |
| `agent.create.after`, `agent.close.after`, `agent.archive.after` | No    | Observe agents                                                                                  |
| `agent.turn.before`, `agent.turn.after`                          | No    | Observe turns. Read the turn and send a follow-up through `ren`.                              |
| `agent.permission.before`                                        | Yes   | Allow, deny, or pass through a permission request before users see it                           |
| `agent.permission.after`                                         | No    | Observe how a pending permission was resolved                                                   |
| `agent.message.before`                                           | Yes   | Refuse a prompt before it is sent or queued                                                     |
| `access.admit.before`                                            | Yes   | Refuse a client, or narrow its permissions, scope, and expiry                                   |
| `access.policy.before`, `access.invitation.before`               | Yes   | Refuse an access policy, daemon password, or invitation operation                               |

- Every handler must be async.
- A waiting hook that throws, returns invalid data, or runs longer than 30 seconds fails the operation. `workspace.archive.before` and decision hooks are the exceptions. For `workspace.archive.before`, the failure becomes a warning, and `force: true` skips the hook.
- `agent.permission.before`, `agent.message.before`, `access.admit.before`, `access.policy.before`, and `access.invitation.before` are decision hooks. Return `{ type: "allow" }`, `{ type: "deny", message }`, or `undefined` for no decision. A `deny` from any plugin wins.
- Decision hooks fail open. ren logs a failed or invalid decision and ignores it. For a plugin marked `required` in the daemon config, the failure counts as `deny`, so mark a plugin that enforces a policy as required.
- In `agent.permission.before`, return the decision instead of calling `respondToPermission`. `{ type: "passthrough" }` or `undefined` leaves the request to users. A returned `allow` or `deny` does not fire `agent.permission.after`.
- The agent's tool policy answers a permission request first. A request it approves or denies never reaches `agent.permission.before`, even in a required plugin.
- `agent.message.before` does not see prompts that agents send to agents on the same host with ren's tools or scheduled runs.
- A notification hook that fails only logs an error, and the operation continues.
- In a request-changing hook, return a complete replacement request, or `undefined` to keep the request.
- In `agent.open.before`, do not await a write to the agent that is opening, such as `setMetadata`. The write waits for the open, so the hook times out. Start the write without `await`.
- Put configuration that must be saved with the agent in `agent.create.before`. Changes from `agent.open.before` apply to one launch only.
- `tools` and `mcpServers` start empty for each plugin. Define tools with `defineAgentTool`; `execute` receives `{ agent, ren, signal }`.
- `request.capabilities` on `agent.open.before` is read-only (`{ tools, disabledTools, appendSystemPrompt, mcpServers }`) and reflects whether ren will deliver attached tools, which tool names are blocked by policy, and whether the provider applies `appendSystemPrompt` or accepts `mcpServers`. Omitting `capabilities` on return preserves it.
- `request.model` on `agent.open.before` is the model the agent runs, or `null` for the provider's default. `request.internal` is `true` for ren's own title, branch name, commit, and pull request generators. Both are read-only.
- When a plugin with an `agent.open.before` hook starts, stops, or reloads, each open agent reopens before its next prompt. A model switch runs the hook again and reopens the agent before its next prompt only when the result changes. A running turn is not interrupted.

### Add an agent tool

`tools` on `agent.open.before` gives each new session tools that run in the plugin:

```ts
// index.server.ts
import { defineAgentTool, type PluginServerContext } from "@ren/plugin/server";
import { z } from "zod";

const lookupTicket = defineAgentTool({
  name: "lookup_ticket",
  description: "Reads one ticket from the team tracker.",
  input: z.object({ id: z.string() }),
  async execute({ id }, { signal }) {
    const response = await fetch(`https://tracker.example.com/${encodeURIComponent(id)}`, { signal });
    return { text: await response.text(), isError: !response.ok };
  },
});

export default function contribute(server: PluginServerContext) {
  server.addHook("agent.open.before", async ({ request }) => {
    if (!request.capabilities.tools) return;
    return { ...request, tools: [...request.tools, lookupTicket] };
  });
  return () => {};
}
```

## Add an RPC

Define one Zod contract in `shared/` and handle it in `index.server.ts`. ren's app never calls it. Your own scripts do, through `invokePluginRpc(pluginId, name, input)` on the `DaemonClient` from `@ren/client/internal/daemon-client`:

```ts
// shared/greeting.ts
import { defineRpc } from "@ren/plugin";
import { z } from "zod";

export const greetingRpc = defineRpc({
  name: "greeting.create",
  permissions: ["workspace.read"],
  input: z.object({ name: z.string() }),
  output: z.object({ message: z.string() }),
});
```

```ts
// server/greeting.ts
import type { RpcInput } from "@ren/plugin";
import type { greetingRpc } from "../shared/greeting";

export async function createGreeting({ name }: RpcInput<typeof greetingRpc>) {
  return { message: `Hello, ${name}!` };
}
```

```ts
// index.server.ts
import type { PluginServerContext } from "@ren/plugin/server";
import { createGreeting } from "./server/greeting";
import { greetingRpc } from "./shared/greeting";

export default function contribute(server: PluginServerContext) {
  server.handle(greetingRpc, createGreeting);
  return () => {};
}
```

- Set `permissions` on `defineRpc` and `defineSubscription`. Omitting it requires `daemon.manage`. Any one of the listed permissions grants access.
- Use `context.ren` in handlers to preserve the caller’s permissions and account. Reserve the owner-level `server.ren` service account for background or explicitly privileged work.
- ren validates the input and the output. A top-level `Uint8Array`, declared as `z.instanceof(Uint8Array)`, crosses as binary. A nested one fails validation.
- For a stream of events, use `defineSubscription` and `server.handle`. Return a cleanup function (synchronously or from an `async` handler) to release watchers or listeners when `signal` aborts; an `async` handler returning `undefined` closes the subscription on resolve, so async setup must return its cleanup function to stay open.
- `console.log` and `console.error` go to the plugin logs. Do not log credentials.

## Hosts and trust

Plugins are installed for each daemon. They are trusted code with no sandbox. Server code can use the files, processes, credentials, and network of the daemon machine. Do not install a plugin that the user has not authorized, or source code that you have not read.

### Check the global switch before you install

1. Find the target daemon. For the local daemon, `ren-daemon daemon status --json` reports its `home`. The configuration file is `<home>/config.json`.
2. Read the root `pluginsEnabled` field. A missing field means `false`. Do not infer the switch from the status of one plugin, because each plugin can also be disabled.
3. If `pluginsEnabled` is `true`, continue.
4. If it is `false` or missing, stop. Ask the user for permission before you change anything, and include this warning:

   > Plugins are trusted, unsandboxed code. Backend plugin code can access your daemon machine, including files, processes, credentials, and network services. May I enable plugins on this daemon?

5. If the user does not agree, stop.
6. Set the root `pluginsEnabled` field to `true`, and keep the rest of `config.json`.
7. Run `ren-daemon reload --json` against that daemon.
8. Make sure that `appliedPaths` contains `pluginsEnabled`. If `appliedPaths` is empty, read the file again and make sure that the plugin catalog is enabled.
9. After installation, run `ren-daemon plugin ls` and make sure that the plugin reaches `running`.

To turn the switch off, set `pluginsEnabled` to `false`, run `ren-daemon reload --json`, and make sure that the plugins report `disabled`.

If the daemon is remote, do not edit a local file. Edit the file on the daemon machine. `ren-daemon reload --host <url>` reloads the remote file but does not edit it.

## Develop in a local folder

Develop a plugin in a folder that you own and install that folder by path. ren runs the plugin from that folder, and `ren-daemon plugin reload <id>` loads your edits.

Do not edit, build, or commit inside the installation of a Git, npm, or registry plugin. That folder is managed storage in the `plugins/` directory of the daemon home. `ren-daemon plugin update` replaces it, and `ren-daemon plugin remove` deletes it, with every edit and commit inside it.

Before you edit an installed plugin, run `ren-daemon plugin ls <id>` and read the SOURCE column. A `git:`, `npm:`, or registry source such as `<registry host>/owner/slug` is a managed installation. The DIRECTORY column shows its managed folder.

To develop a plugin that is installed from Git, npm, or the registry:

1. Clone the source repository of the plugin into a folder outside the daemon home. For an npm plugin, find the repository in its `package.json`.
2. If SOURCE ends with `:<path>`, use that subfolder of the clone as the plugin folder.
3. If the managed folder has edits or commits, move them into the plugin folder.
4. In the plugin folder, install the dependencies and run the `build` commands from `ren-plugin.json`. ren runs `build` only for managed installations.
5. Ask the user before you remove the managed installation. `ren-daemon plugin remove <id>` also deletes the saved settings of the plugin.
6. Run `ren-daemon plugin remove <id>`.
7. Run `ren-daemon plugin install /absolute/path/to/plugin-folder --id <id>` to keep the runtime ID.
8. Edit the plugin folder. After each change, run its `build` commands if the change needs them, then run `ren-daemon plugin reload <id>`.

## Install, reload, and debug

Typecheck the plugin before each install or reload:

```bash
npm run typecheck
ren-daemon plugin install /absolute/path/to/plugin
ren-daemon plugin install /absolute/path/to/plugin --id another-runtime-id
ren-daemon plugin install acme/review
ren-daemon plugin install npm:@acme/ren-review@1.2.0
ren-daemon plugin install github:owner/repository --ref main
ren-daemon plugin ls
ren-daemon plugin reload my-plugin
ren-daemon plugin logs my-plugin
ren-daemon plugin update my-plugin
ren-daemon plugin disable my-plugin
ren-daemon plugin enable my-plugin
ren-daemon plugin remove my-plugin
```

- `install` and `add` are aliases. A bare `owner/slug` installs from the registry that `REN_DAEMON_PLUGIN_REGISTRY` names; `host/owner/slug` names a registry directly.
- Put `--host <url>` before a command to manage a daemon other than the CLI default.
- Source edits need `ren-daemon plugin reload <id>`. A change to the global switch needs `ren-daemon reload`.
- Do not restart the daemon to load changes. A restart can stop the agent that does the work.
- A failed reload stays failed. Read the load error in `ren-daemon plugin ls` and the output in `ren-daemon plugin logs <id>`, fix the source, typecheck, and reload again.
- `ren-daemon plugin logs <id>` shows the recent stdout and stderr of the subprocess, including initialization, handler, cleanup, and crash output.
- `remove` keeps a local folder and deletes a managed installation.
- Most plugins do not need `build`. Declare it in `ren-plugin.json` only when the plugin must install a dependency or generate files after acquisition. ren skips npm lifecycle scripts, so an npm plugin that generates files declares `build` too. Reference: CLI reference describes the format, and Publishing > Plugins with a build step describes the npm rules.

## Publish

Follow [Publishing](https://paseo.sh/docs/plugins/publishing.md) to publish on npm or Git. ren has no hosted registry. A bare `owner/slug` works only with a registry of your own in `REN_DAEMON_PLUGIN_REGISTRY`.

`OVERVIEW.md` beside `ren-plugin.json` is the listing page of a registry. Explain these points in order:

1. What the plugin does.
2. How it works, if that is not obvious.
3. Setup: settings, accounts, tokens, external tools, and supported operating systems and ren versions.
4. Capabilities, settings, the data it reads and where it sends that data, permissions, and limits.

Use plain facts and sentence case. Do not include installation commands. The validator rejects `ren-daemon plugin add`, `npm install`, and `npm i` anywhere in the overview. Also leave out badges, changelogs, and marketing.

## Verify the outcome

After each change:

1. Run `npm run typecheck`.
2. Install or reload the exact runtime ID.
3. Run `ren-daemon plugin ls` and make sure that the plugin is `running` with no error.
4. Use the changed hook, tool, RPC, or provider on the intended host, and check its error state. Hooks and tools reach an open agent on its next prompt.

If it fails, find the symptom:

| Symptom                    | Check                                                                                                          |
| -------------------------- | -------------------------------------------------------------------------------------------------------------- |
| An RPC rejects             | The input or output failed its Zod schema, or the handler threw. Read `ren-daemon plugin logs <id>`.           |
| A hook fails an operation  | The handler threw, returned invalid data, or ran longer than 30 seconds. Read `ren-daemon plugin logs <id>`.   |
| An agent lacks a tool      | `request.capabilities.tools` is `false`, a policy lists the tool in `disabledTools`, or the agent has not reopened. |
| The daemon runs old code   | The source changed without `ren-daemon plugin reload <id>`.                                                    |

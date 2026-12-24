# Terms and Copy

The words `ren` uses in its UI and in its code, and how UI copy is written.

`src/test/contracts/terminology.test.ts` holds the UI terms, and `src/test/contracts/copy.test.ts` keeps daemon errors going through `errorText`.

## Terms

Code names follow the UI terms. SDK fields, RPC names, and stored or wire keys (`sidebar.json`, `localStorage`, `/api/*`) keep theirs, and so does a `ren` type whose fields copy one of those shapes. Translate SDK nouns in `src/lib/daemon/daemon.ts`.

| UI term | Meaning | SDK / internal | Avoid in UI |
| --- | --- | --- | --- |
| **Left sidebar** | Left thread/navigation rail | sidebar pane | bare `sidebar` when ambiguous |
| **Right sidebar** | Docked/popover thread inspector (`Details`) | Details pane | bare `panel` when ambiguous |
| **Thread** | Any navigable chat session | `agent` | `Agent`, `Conversation` |
| **Subagent** | Delegated worker spawned by a thread | `parentAgentId`, `provider_subagents` | `Child`, `Child thread`, `Parent` (use `in <title>` / `Back to <title>`) |
| **Draft** | Unsent text and choices in a composer | `draft`; `newThread` names the code that creates the thread | — |
| **Queue** | Messages that wait for the current turn to end | `queue`, `RenAgentQueueItem` | — |
| **Background** | A thread's work outside its turn: tasks, heartbeats, and pull request watches | `backgroundWork` | — |
| **Waiting on** | Threads, subagents, and background work that a `waiting` thread needs before it continues | `waitingOn`, `waitingPeers` | — |
| **Harness** | Agent runtime or CLI (`Claude Code`, `Codex`) | `provider` | `Provider`, `Claude` as a harness |
| **Default account** | Primary built-in account (`claude`, `codex`) | base `provider` | `Personal account`, `Personal Claude` |
| **Alternate account** | Additional account extending a parent harness | `entry.extends` provider | `Work account`, `Extended account` |
| **Model** | Underlying LLM | `model` | — |
| **Reasoning** | How much the model thinks first | `thinkingOptionId` | `Effort` |
| **Permissions** | What the harness may do without asking | `modeId`, `currentModeId` | `Mode`, `Permission mode` |
| **Options** | Extra harness settings (`Options`, never `<Harness> options`) | `controls`, `options` | `Controls` |
| **Profile** | Named bundle of harness/model/reasoning/permissions/options/notes + creation-only instructions | `agentProfiles` | `Agent profile`, `Preset` |
| **ren server** | The software running on a host | daemon, web server | `daemon`, `ren's daemon`, `the daemon`, `web server`, `local server`, `the server and daemon` |
| **ren client** | The Mac app, iOS/iPadOS app, PWA, or browser tab connecting to a host | native shell, web client | `Mac app` / `iOS build` when meaning the client generically |
| **Host** | Machine running `ren server`: the `Primary host` serves the client, `Remote hosts` connect through it | `serverId`, `self`, `peer` in connection code | `This host`, `Connected hosts`, `Server ID`, `The server` (when meaning the host) |
| **Background service** | Optional login service that keeps `ren` running (`ren service install`) | `serverMode: "service"` | `daemon` |
| **Folder** | User sidebar group (`Pinned`, `Folders`, `Inbox`) | `SidebarFolder` | `Folder` for a filesystem directory |
| **Project** | Registered Git repo or root directory | `RenProject` | `All projects (N)` for dormant entries |
| **Worktree** | Isolated Git branch checkout (one word) | `workspaceKind: "worktree"` | `Work tree`, `work-tree`, `Workspace` |
| **Main checkout** | Primary checkout of a Git project | `checkout \| local_checkout` | `Workspace` |
| **Directory** | Non-Git filesystem location | `workspaceKind: "directory"` | `Workspace`, `Folder` |
| **Path** | Filesystem path shown or copied | `cwd` | `Copy directory` |
| **Git** | A location's branch, changes, and commits (right sidebar section and dialog) | `locationGit` | — |
| **Changes** | Uncommitted files, and on a branch also those that differ from its base | `LocationDiffFile`, `DiffMode` | — |
| **Files** | Read-only listing of a location's directory (right sidebar row and file preview) | `listDirectory` | `Browse`, `Explorer` |
| **Location** | Where a new thread runs (`Choose location`) | `NewThreadLocation` | `Destination`, `Workspace` |
| **Skill** | Every composer `/` entry + Settings `Skills` | `listCommands`, `kind: "skill"` | `Command`, `Slash command` |
| **Command** | Only what a shell or terminal runs | `command`, `commands` | `Command` for a skill |
| **Terminal** | Live host shell, shown by its title | `terminalId`, `TerminalInfo` | `PTY`, `Shell`, `Console` |
| **Schedule** | Recurring task starting a new thread each run | `schedule` | `Heartbeat`, `Cron`, `Cron job`, `Automation` |
| **Heartbeat** | Recurring wake-up of the same thread (`Background`) | `kind: "heartbeat"` | — |
| **Instructions** | System text appended on open (Settings › Instructions, and a profile's own) | `appendSystemPrompt` | `Rules`, `Custom instructions`, `System prompt` |

## Copy

- **Verbs:**
  - `Archive` a thread, then `Resume`, `Restore`, or `Import` it. `Close` only closes UI.
  - `Delete` is permanent, `Remove` takes something off a list, `Discard` drops a draft, and `Dismiss` hides a notice.
  - `Create` makes something new, `Add` connects something that exists, and `Save` commits edits.
  - `Pause`, `Resume`, and `Run now` are for schedules. `Allow` and `Deny` are for permissions: `Allow` is the accent primary button, while `Deny` and `Always allow` stay neutral.
  - `Stop` ends work. `Rewind`, `Fork`, `Reload`, and `Detach` act on a thread.
  - Don't use `Submit`, `OK`, `Apply`, or `Saving…`.
- **Style:** sentence case and contractions (`Couldn't`, not `Failed to`). No `please`, `successfully`, `(s)`, exclamation marks, or jargon.
- **Periods:** labels, titles, tooltips, placeholders, `aria-label`, statuses, and subtitles have none. Descriptions, errors in body text, and anything with several sentences do.
- **Punctuation:** `…`, `'`, `“ ”`, `–`, and a real `−`; the diff gutter keeps `-`. No em dashes, mid dots, or bullets.
- **Pickers** show `Choose <noun>`. `Select <noun>` is for screen readers only. Each picker uses one noun.
- **Empty states:** `No <things> yet`, `No <things>`, or `No matches for “<query>”`. Never a bare `Loading…`. First-run setup names the next step instead.
- **Subtitles** don't repeat the title, switch, or field they sit under.

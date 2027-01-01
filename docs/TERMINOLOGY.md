# Terms and Copy

The words `ren` uses in its UI and in its code, and how UI copy is written.

`src/test/contracts/terminology.test.ts` holds the UI terms, and `src/test/contracts/copy.test.ts` keeps daemon errors going through `errorText`.

## Terms

Code names follow the UI terms. SDK fields, RPC names, and stored or wire keys (`sidebar.json`, `localStorage`, `/api/*`) keep theirs, and so does a `ren` type whose fields copy one of those shapes. Translate SDK nouns in `src/lib/daemon/daemon.ts`.

| UI term | Meaning | SDK / internal | Avoid in UI |
| --- | --- | --- | --- |
| **Left sidebar** | Left thread/navigation rail | sidebar pane | bare `sidebar` when ambiguous |
| **Right sidebar** | Docked/popover thread inspector | `RightSidebarState`; persisted `detailsOpen` / `detailsWidth` | `Details`, bare `panel` when ambiguous |
| **Stage** | Main thread canvas holding the timeline and composer | `stageSwitch`, `AppMainStage` | — |
| **Surface** | App appearance: `Slate` (default) or `Black` (pure black) | `surface`, `data-surface="amoled"`, `ren:surface` | `AMOLED`, `Dark mode`, `Theme` |
| **Quick switcher** | Global search, navigation, and action overlay (`⌘K`) | `QuickSwitcher`, `quickSwitcher` | `Command palette`, `Spotlight` |
| **Peek** | Floating preview of another thread without leaving the stage | `ThreadPeek`, `peekThread` | — |
| **Thread** | Any navigable chat session in `ren` | `agent` | `Agent`, `Conversation` |
| **Session** | External CLI session imported through Quick switcher (`Sessions`) | `fetchRecentProviderSessions` | `Session` for a `ren` thread |
| **Swarm** / **Board** | Peers work in one worktree and share a chronological board. A peer signs off explicitly. The swarm finishes when every peer has signed off. | `ren-swarm`, `swarm_done` | channels, chat rooms |
| **Subagent** | Delegated worker spawned by a thread | `parentAgentId`, `provider_subagents` | `Child`, `Child thread`, `Parent` (use `in <title>` / `Back to <title>`) |
| **Completed** | Subsection of completed or canceled harness subagents in the right sidebar (failed harness subagents stay visible above it) | `completedEntries` | `Finished` for the subsection header |
| **Thread actions** / **Thread menu** | `Thread actions` for the action trigger and menu; `Thread menu` for the open surface | `ThreadActions`, `ThreadTitleMenu` | — |
| **Draft** | Unsent text and choices in a composer | `draft`; `newThread` names the code that creates the thread | — |
| **Queue** | Messages that wait for the current turn to end | `queue`, `RenAgentQueueItem` | — |
| **Turn** / **Step** / **Chapter** | `Turn` is one user-to-assistant exchange; `Step` is tool or reasoning work inside a turn; `Chapter` is a timeline boundary marker for a harness switch, completed compaction, or API key switch | `TurnBoundary`, `StepsGroup`, `isStepItem`, `isChapterItem` | — |
| **Prompt** / **Approval** | Interactive harness permission request or question card (`Allow`, `Deny`, `Always allow`) | `PromptCard`, `respondToPermission` | — |
| **Prompt predictions** / **Suggested reply** / **Accept suggestion** | `Prompt predictions` is the setting; `Suggested reply` is the generated text; `Accept suggestion` is the action | `promptPredictions` | `Autocomplete`, `Ghost text` |
| **Dictation** | Voice input feature (`Voice dictation` in Settings, `Dictate` in composer; `Speech to text` only for local transcription models) | `dictation`, `SpeechModel` | — |
| **Visual** | Inline rendered HTML/SVG figure inside a reply | `VisualDialog`, `visuals` | — |
| **Background** | A thread's work outside its turn: tasks, heartbeats, and pull request watches | `backgroundWork` | — |
| **Pull request** / **PR** | `Pull request` in prose and labels; `PR` only in compact Git or watch badges | `prWatch`, `PrWatchRowCard` | — |
| **Waiting on** | Threads, subagents, and background work that a `waiting` thread needs before it continues | `waitingOn`, `waitingPeers` | — |
| **Harness** | Agent runtime or CLI (`Claude Code`, `Codex`) | `provider` | `Provider`, `Claude` as a harness |
| **Default account** | Primary built-in account (`claude`, `codex`) | base `provider` | `Personal account`, `Personal Claude` |
| **Alternate account** | Additional account extending a parent harness | `entry.extends` provider | `Work account`, `Extended account`, `Extra account` |
| **Model** | Underlying LLM | `model` | — |
| **Reasoning** | How much the model thinks first | `thinkingOptionId` | `Effort` |
| **Permissions** | What the harness may do without asking | `modeId`, `currentModeId` | `Mode`, `Permission mode` |
| **Options** | Extra harness settings (`Options`, never `<Harness> options`) | `controls`, `options` | `Controls` |
| **Profile** | Named bundle of harness/model/reasoning/permissions/options/notes + creation-only instructions | `agentProfiles` | `Agent profile`, `Preset` |
| **Usage** / **API key** | Subscription quota meter and pay-per-token fallback key | `usageReports`, `ApiKeySection`, `apiKeyFallback` | — |
| **ren server** | The software running on a host | daemon, web server | `daemon`, `ren's daemon`, `the daemon`, `web server`, `local server`, `the server and daemon` |
| **ren client** | The Mac app, iOS/iPadOS app, PWA, or browser tab connecting to a host | native shell, web client | `Mac app` / `iOS build` when meaning the client generically |
| **Host** | Machine running `ren server`: the `Primary host` serves the client, `Remote hosts` connect through it | `serverId`, `self`, `peer` in connection code | `This host`, `Other hosts`, `Connected hosts`, `Server ID`, `The server` (when meaning the host) |
| **Remote access** | Tailscale HTTPS access to the primary host from other devices | `RemoteAccessSettings`, `remoteAccess` | — |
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
| **Media viewer** / **File preview** | `Media viewer` inspects images and video; `File preview` inspects read-only code, text, and Markdown files | `MediaViewer`, `filePreview` | — |
| **Location** | Where a new thread runs (`Choose location`) | `NewThreadLocation` | `Destination`, `Workspace` |
| **Skill** | Every composer `/` entry + Settings `Skills` | `listSkills`, `kind: "skill"` | `Command`, `Slash command` |
| **Command** | Only what a shell or terminal runs | `command`, `commands` | `Command` for a skill |
| **Terminal** | Live host shell, shown by its title | `terminalId`, `TerminalInfo` | `PTY`, `Shell`, `Console` |
| **Schedule** | Recurring task starting a new thread each run | `schedule` | `Heartbeat`, `Cron`, `Cron job`, `Automation` |
| **Heartbeat** | Recurring wake-up of the same thread (`Background`) | `kind: "heartbeat"` | — |
| **Instructions** | System text appended on open from `Settings > Instructions` or a profile | `appendSystemPrompt` | `Rules`, `Custom instructions`, `System prompt` |

### Thread statuses

`THREAD_STATUS_KEYS` in `src/lib/daemon/threads.ts` maps each status to a translation key. The English labels are listed below.

- `needs_input` → **needs input** (waiting for a prompt or permission reply)
- `failed` → **failed** (last turn ended in an error)
- `working` → **working** (currently running a turn)
- `waiting` → **waiting** (idle while waiting on subagents or background work)
- `finished` → **finished** (completed work not yet seen)
- `idle` → **idle** (ready for input)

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

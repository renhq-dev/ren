# Terms and Copy

The words `ren` uses in its UI and in its code, and how UI copy is written.

The [terminology contract](../src/test/contracts/terminology.test.ts) checks names in English catalogs and visible source text. The [copy contract](../src/test/contracts/copy.test.ts) checks punctuation and ensures daemon errors go through `errorText`.

## Terms

Code names follow the UI terms. Import `@ren/client` only inside `src/lib/daemon/`. [Domain types](../src/lib/daemon/domain.ts) alias SDK snapshots without copying them. Read SDK fields such as `thread.provider`, `thread.workspaceId` and `thread.thinkingOptionId` directly on those snapshots. The [client adapter](../src/lib/daemon/client.ts) translates operations and IDs. RPC names, SDK payloads and wire keys keep their original names.

Use `harnessId`, `reasoningId`, `permissionId` and `instructions` in app state. Map stored field names when reading and writing [drafts](../src/lib/threads/draftStorage.ts), [layout](../src/lib/shell/layout.ts), [harness catalogs](../src/lib/harnesses/harnesses.ts) and [profiles](../src/lib/daemon/profileRecords.ts). Shared protocol records such as sidebar preferences keep their stored shape.

| UI term | Meaning | SDK / internal | Avoid in UI |
| --- | --- | --- | --- |
| **Left sidebar** | Thread navigation, folders and pins. On mobile the left sidebar opens as a drawer. | sidebar pane, drawer | bare `sidebar`, `Drawer` as a label |
| **Right sidebar** | Docked/popover thread inspector | `RightSidebarState`; persisted `detailsOpen` / `detailsWidth` | `Details`, bare `sidebar` or `panel` |
| **Stage** | Main canvas holding the timeline and composer. In a workflow, a stage is a named part of a run. | `stageSwitch`, `AppMainStage` | — |
| **Surface** | App appearance: `Slate` (default) or `Black` (pure black) | `surface`, `data-surface="amoled"`, `ren:surface` | `AMOLED`, `Dark mode`, `Theme` |
| **Quick switcher** | Global search, navigation, and action overlay (`⌘K`) | `QuickSwitcher`, `quickSwitcher` | `Command palette`, `Spotlight` |
| **Peek** | Floating preview of another thread without leaving the stage | `ThreadPeek`, `peekThread` | — |
| **Thread** | A navigable history of messages and work in `ren` | `Thread` (SDK `RenAgent`) | `Agent`, `Conversation`, `Chat` |
| **Session** | External CLI session imported through Quick switcher (`Sessions`) | `fetchRecentHarnessSessions` | `Session` for a `ren` thread |
| **Workflow** | A reusable program that a thread runs in the background. **Stages** show progress. **Subagents** do the delegated work. On interruption the saved count measures reusable subagent results. | `WorkflowRun`, `phases`, `calls`, `cachedCallCount` | `Steps`, `Phases`, `Workers` |
| **Swarm** / **Board** | **Peers** work in one worktree and share a chronological board. **Active claims** show what peers have reserved. A peer signs off explicitly. The swarm finishes when every peer has signed off. | `ren-swarm`, `swarm_done` | channels, chat rooms |
| **Subagent** | Delegated worker spawned by a thread | `parentThreadId` (SDK `parentAgentId`), `provider_subagents` | `Child`, `Child thread`, `Parent` (use `in <title>` / `Back to <title>`) |
| **Started by** / **Same worktree** / **Subscribed to** | The right sidebar separates who started a thread, which threads share its worktree and which threads it receives updates from. | `startedBy`, `sameWorktreeThreads` | `Parent`, `Siblings` |
| **Completed** | Subsection of completed or canceled harness subagents in the right sidebar (failed harness subagents stay visible above it) | `completedEntries` | `Finished` for the subsection header |
| **Thread actions** / **Thread menu** | `Thread actions` for the action trigger and menu; `Thread menu` for the open surface | `ThreadActions`, `ThreadTitleMenu` | — |
| **Timeline** / **Composer** | The timeline shows messages and work. The composer holds the next message, attachments, and thread settings. | `Timeline`, `Composer` | `Chat`, `Focus message` |
| **Draft** | Unsent text and choices in a composer | `draft`; `newThread` names the code that creates the thread | — |
| **Queue** | Messages that wait for the current turn to end | `queue`, `ThreadQueueItem` | — |
| **Turn** / **Step** / **Chapter** | `Turn` is one user-to-assistant exchange. `Step` is tool or reasoning work inside a turn. `Chapter` is a timeline boundary marker for a harness switch, completed compaction, or API key switch | `TurnBoundary`, `StepsGroup`, `timelineStep`, `isChapterItem` | — |
| **Checklist** | The active turn's tasks and progress, shown from the turn status row | `currentTurnTodos` | `Todos` |
| **Advisor** | A tool the harness consults for advice, shown as a timeline step | `advisor`, `consultAdvisor` | `Subagent` for this tool |
| **Prompt** (input) | Text sent as a message or supplied to each run of a schedule. Prompt history recalls previous inputs. | `prompt` | `Instructions` for a single request |
| **Prompt** (interactive) / **Approval** | A harness can ask a question or request permission. **Send** answers a question and **Decline** skips it. **Allow**, **Always allow** and **Deny** answer a permission request. | `PromptCard`, `respondToPermission` | `Deny` for a question, `Decline` for a permission |
| **Plan review** | A prompt to review a proposed plan. Use **Review plan** for the heading and **Plan preview** for the proposed text. | `readPlanText` | `Checklist` |
| **Prompt predictions** / **Suggested reply** / **Accept suggestion** | `Prompt predictions` is the setting; `Suggested reply` is the generated text; `Accept suggestion` is the action | `promptPredictions` | `Autocomplete`, `Ghost text` |
| **Dictation** | `Voice dictation` in Settings, `Dictate` in the composer. **Host dictation** transcribes on the primary host after recording. **Live dictation** streams speech through Gemini Live. **Speech to text** names local models. | `dictation`, `SpeechModel` | `Voice settings` |
| **Visual** | Inline rendered HTML/SVG figure inside a reply | `VisualDialog`, `visuals` | — |
| **Background** | Tasks, heartbeats, pull request watches, workflows and swarms can outlast a turn. The right sidebar gives workflows and swarms their own sections alongside Background. | `backgroundWork` | — |
| **Pull request** / **PR** | `Pull request` in prose and labels; `PR` only in compact Git or watch badges | `prWatch`, `PrWatchRowCard` | — |
| **GitHub Actions run** | A pull request watch can wait for a named GitHub Actions workflow to finish on the merge commit. | `workflow_finished` | Bare `Workflow` for a GitHub run |
| **Waiting on** | Threads, subagents, and background work that a `waiting` thread needs before it continues | `waitingOn`, `waitingPeers` | — |
| **Harness** | Agent runtime or CLI (`Claude Code`, `Codex`) | `harnessId` (SDK `provider`) | `Provider`, `Claude` as a harness |
| **Default account** | Primary built-in account (`claude`, `codex`) | base `provider` | `Personal account`, `Personal Claude` |
| **Alternate account** | Additional account extending a parent harness | `entry.extends` provider | `Work account`, `Extended account`, `Extra account` |
| **Model** | Underlying LLM | `model` | — |
| **Reasoning** | Control for how much the model thinks. **Thinking…** marks live reasoning and **Thought** labels a recorded reasoning step. | `reasoningId` (SDK `thinkingOptionId`) | `Effort`, `Thinking` for the control |
| **Permissions** | What the harness may do without asking | `permissionId` (SDK `modeId`, `currentModeId`) | `Mode`, `Permission mode` |
| **Options** | Extra harness settings (`Options`, never `<Harness> options`) | `controls`, `options` | `Controls` |
| **Profile** | Named bundle of harness/model/reasoning/permissions/options/notes + creation-only instructions | `agentProfiles` | `Agent profile`, `Preset` |
| **Usage** / **API key** | Subscription quota meter and pay-per-token fallback key | `usageReports`, `ApiKeySection`, `apiKeyFallback` | — |
| **ren server** | The software running on a host | daemon, web server | `ren host`, `daemon`, `ren's daemon`, `the daemon`, `web server`, `local server`, `the server and daemon` |
| **ren client** | The Mac app, iOS/iPadOS app, PWA, or browser tab connecting to a host | native shell, web client | `Mac app` / `iOS build` when meaning the client generically |
| **Host** | Machine running `ren server`: the `Primary host` serves the client, `Remote hosts` connect through it | `serverId`, `self`, `peer` in connection code | `This host`, `Other hosts`, `Connected hosts`, `Server ID`, `The server` (when meaning the host) |
| **This Mac** | The computer running the Mac client. **Use this Mac** chooses it as the primary host. The primary host can also be remote. | `MacChoice` | `This host` |
| **Managed host** | A host where ren handles server installation and updates | `ManagedSetup` | `ren host` for the software |
| **What's new** | In-app update dialog, action, and region. **Full changelog** opens the longer release history. | `WhatsNewDialog`, `releaseNotes` | `Release notes` as a label |
| **Remote access** | Tailscale HTTPS access to the primary host from other devices | `RemoteAccessSettings`, `remoteAccess` | — |
| **Background service** | Optional login service that keeps `ren` running (`ren service install`) | `serverMode: "service"` | `daemon` |
| **Folder** | User group in the left sidebar (`Pinned`, `Folders`, `Inbox`) | `SidebarFolder` | `Folder` for a filesystem directory |
| **Project** | Registered Git repo or root directory | `Project` (SDK `RenProject`) | `All projects (N)` for dormant entries |
| **Worktree** | Isolated Git branch checkout (one word) | `workspaceKind: "worktree"` | `Work tree`, `work-tree`, `Workspace` |
| **Main checkout** | Primary checkout of a Git project | `checkout \| local_checkout` | `Workspace` |
| **Directory** | Non-Git filesystem location | `workspaceKind: "directory"` | `Workspace`, `Folder` |
| **Path** | Filesystem path shown or copied | `cwd` | `Copy directory` |
| **Git** | A location's branch, changes, and commits (right sidebar section and dialog) | `locationGit` | — |
| **Changes** | Uncommitted files, and on a branch also those that differ from its base | `LocationDiffFile`, `DiffMode` | — |
| **Files** | Read-only listing of a location's directory (right sidebar row and file preview) | `listDirectory` | `Browse`, `Explorer` |
| **Media viewer** / **File preview** | `Media viewer` inspects images and video. `File preview` inspects read-only code, text, and Markdown files | `MediaViewerDialog`, `filePreview` | `Image preview` or `Video preview` for the viewer |
| **Location** | Where a new thread runs (`Choose location`) | `Location` (SDK `RenWorkspace`), `NewThreadLocation` | `Destination`, `Workspace` |
| **Skill** | Every composer `/` entry + Settings `Skills` | `listSkills`, `kind: "skill"` | `Command`, `Slash command` |
| **Command** | Only what a shell or terminal runs | `command`, `commands` | `Command` for a skill |
| **Terminal** | Live host shell, shown by its title | `terminalId`, `TerminalInfo` | `PTY`, `Shell`, `Console` |
| **Schedule** | Recurring task starting a new thread each run | `schedule` | `Heartbeat`, `Cron`, `Cron job`, `Scheduled job`, `Automation` |
| **Custom cron** | Schedule repeat option that accepts a five-field expression | `schedules.preset.custom` | `Cron` for the schedule itself |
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
  - Use `Retry` to repeat a failed action. When a control arms in place, use `Confirm <verb>` and keep the target or consequence clear. Warning dialogs can name both actions, such as `Stop and archive`.
  - Don't use `Submit`, `OK`, `Apply`, or `Saving…`.
- **Style:** sentence case and contractions (`Couldn't`, not `Failed to`). No `please`, `successfully`, `(s)`, exclamation marks, or jargon.
- **Periods:** labels, titles, tooltips, placeholders, `aria-label`, statuses, and subtitles have none. Use periods for body descriptions, hints, errors and multi-sentence text. Keep short shared statuses like `Not connected` unpunctuated.
- **Punctuation:** `…`, `'`, `“ ”`, `–`, and a real `−`. The diff gutter keeps `-`. Use `and` in labels and keep official names like `Language & Region` intact. Introduce examples with `For example`. Use the `ExternalLink` icon for web links. No em dashes, mid dots, or bullets in prose.
- **Pickers** show `Choose <noun>`. `Select <noun>` is for screen readers only. Each picker uses one noun.
- **Empty states:** `No <things> yet`, `No <things>`, or `No matches for “<query>”`. Name the next action in first-run setup. Loading labels name the content (`Loading skills`, `Loading result`) without an ellipsis. Live activity can use one (`Checking…`).
- **Subtitles** don't repeat the title, switch, or field they sit under.

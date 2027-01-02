# Terms and copy

## Terms

Use UI concepts for new code. [Domain types](../src/lib/daemon/domain.ts) alias SDK snapshots, so a `Thread` still exposes `provider`, `workspaceId` and `thinkingOptionId`. The [client adapter](../src/lib/daemon/client.ts) translates operations and IDs. `RenDaemonClient` takes raw IDs and `RoutedRenDaemonClient` takes host keys. The [host registry](../src/lib/shell/hostRegistry.ts) shares state across views of the same host.

Use `harnessId`, `reasoningId`, `permissionId` and `instructions` in app state. Preserve RPC names, wire payloads and stored keys. Translate at the [draft](../src/lib/threads/draftStorage.ts), [layout](../src/lib/shell/layout.ts), [catalog](../src/lib/harnesses/harnesses.ts) and [profile](../src/lib/daemon/profileRecords.ts) boundaries.

### Navigation and threads

| UI term | Meaning | Code |
| --- | --- | --- |
| **Left sidebar** | Thread navigation, folders and pins. On mobile the left sidebar opens as a drawer. | sidebar pane, drawer |
| **Right sidebar** | Docked or floating thread inspector | `RightSidebarState`, `rightSidebarOpen`, `rightSidebarWidth` |
| **Stage** | Main canvas holding the timeline and composer. In a workflow, a stage is a named part of a run. | `stageSwitch`, `AppMainStage` |
| **Surface** | Slate by default or pure Black | `surface`, `data-surface="amoled"` for Black |
| **Quick switcher** | Global search, navigation, and action overlay (`⌘K`) | `QuickSwitcher`, `quickSwitcher` |
| **Peek** | Floating preview of another thread without leaving the stage | `ThreadPeek`, `peekThread` |
| **Thread** | A navigable history of messages and work in `ren` | `Thread` (SDK `RenAgent`) |
| **Session** | External CLI session imported through Quick switcher (`Sessions`) | `fetchRecentHarnessSessions` |

### Background work

| UI term | Meaning | Code |
| --- | --- | --- |
| **Workflow** | A thread runs a program in stages. Subagents perform delegated work. Saved results can be reused after interruption. | `WorkflowRun`, `phases`, `calls`, `cachedCallCount` |
| **Swarm** / **Board** | Peers share a worktree and chronological board. Active claims reserve work. Completion requires every peer to sign off. | `ren-swarm`, `swarm_done` |
| **Subagent** | A thread delegates work to a subagent. Use `in <title>` or `Back to <title>` for the return path. | `parentThreadId` (SDK `parentAgentId`) |
| **Started by** / **Same worktree** / **Subscribed to** | The right sidebar separates who started a thread, which threads share its worktree and which threads it receives updates from. | `startedBy`, `sameWorktreeThreads` |
| **Completed** | Subsection of completed or canceled harness subagents in the right sidebar (failed harness subagents stay visible above it) | `completedEntries` |
| **Background** | Tasks, heartbeats and PR watches. Workflows and swarms have separate sections in the right sidebar. | `backgroundWork` |
| **Pull request** / **PR** | Spell out Pull request in prose and labels. Use PR in compact Git or watch badges. | `prWatch`, `PrWatchRowCard` |
| **GitHub Actions run** | A pull request watch can wait for a named GitHub Actions workflow to finish on the merge commit. | `workflow_finished` |
| **Waiting on** | Threads, subagents, and background work that a `waiting` thread needs before it continues | `waitingOn`, `waitingPeers` |

### Messages and actions

| UI term | Meaning | Code |
| --- | --- | --- |
| **Thread actions** / **Thread menu** | Use Thread actions for the trigger and Thread menu for the open surface. | `ThreadActions`, `ThreadTitleMenu` |
| **Timeline** / **Composer** | The timeline shows messages and work. The composer holds the next message, attachments, and thread settings. | `Timeline`, `Composer` |
| **Draft** | Unsent text and composer choices. Thread creation belongs to `newThread`. | `draft` |
| **Queue** | Messages that wait for the current turn to end | `queue`, `ThreadQueueItem` |
| **Turn** / **Step** / **Chapter** | A turn spans one exchange. Steps show tool or reasoning work. Chapters mark a fork origin, harness switch, completed compaction or a labeled API key switch. | [timelineStep and isChapterItem](../src/lib/timeline/turns.ts), `StepsGroup`, `TurnBoundary` |
| **Checklist** | The active turn's tasks and progress, shown from the turn status row | `currentTurnTodos` |
| **Advisor** | A tool the harness consults for advice, shown as a timeline step | `advisor`, `consultAdvisor` |
| **Prompt** (input) | Text sent as a message or supplied to each run of a schedule. Prompt history recalls previous inputs. | `prompt` |
| **Prompt** (interactive) / **Approval** | A harness can ask a question or request permission. **Send** answers a question and **Decline** skips it. **Allow**, **Always allow** and **Deny** answer a permission request. | `PromptCard`, `respondToPermission` |
| **Plan review** | A prompt to review a proposed plan. Use **Review plan** for the heading and **Plan preview** for the proposed text. | `readPlanText` |
| **Prompt predictions** / **Suggested reply** / **Accept suggestion** | The setting, the generated text and the action to use it, respectively | `promptPredictions` |
| **Dictation** | Voice dictation in Settings, Dictate in the composer. Host dictation transcribes after recording on the primary host. Live dictation streams through Gemini Live. Speech to text names local models. | [src/lib/dictation/](../src/lib/dictation/), `SpeechModel` |
| **Visual** | Inline rendered HTML/SVG figure inside a reply | `VisualDialog`, `visuals` |
### Harnesses and accounts

| UI term | Meaning | Code |
| --- | --- | --- |
| **Harness** | Agent runtime or CLI (`Claude Code`, `Codex`) | `harnessId` (SDK `provider`) |
| **Default account** | Primary built-in account (`claude`, `codex`) | base `provider` |
| **Alternate account** | Additional account extending a parent harness | `entry.extends` provider |
| **Model** | Underlying LLM | `model` |
| **Reasoning** | How much the model thinks. Thinking… is live and Thought is recorded. | `reasoningId` (SDK `thinkingOptionId`) |
| **Permissions** | What the harness may do without asking | `permissionId` (SDK `modeId`, `currentModeId`) |
| **Options** | Additional harness settings | `harnessOptions` (SDK `providerOptions`) |
| **Profile** | Saved harness, model, reasoning, permissions, options and notes with creation-only instructions | `Profile`, `agentProfiles` |
| **Usage** / **API key** | Subscription quota meter and pay-per-token fallback key | `usageReports`, `ApiKeySection`, `apiKeyFallback` |

### Hosts and clients

| UI term | Meaning | Code |
| --- | --- | --- |
| **ren server** | The software running on a host | daemon, web server |
| **ren client** | The Mac app, iOS/iPadOS app, PWA, or browser tab connecting to a host | native shell, web client |
| **Host** | Machine running ren server. The primary host serves the client. Remote hosts connect through it. | [HostSetup](../src/components/setup/HostSetup.tsx), `HostId`, SDK `serverId` |
| **This Mac** | The computer running the Mac client. Use this Mac selects it as primary. A remote host can also be primary. | `MacChoice` |
| **Managed host** | A host where ren handles server installation and updates | `ManagedSetup` |
| **What's new** | In-app update dialog. Full changelog opens release history. | `WhatsNewDialog`, `releaseNotes` |
| **Remote access** | Tailscale HTTPS access to the primary host from other devices | `RemoteAccessSettings`, `remoteAccess` |
| **Background service** | Optional login service that keeps `ren` running (`ren service install`) | `serverMode: "service"` |

### Locations and files

| UI term | Meaning | Code |
| --- | --- | --- |
| **Folder** | User grouping in the left sidebar. Use Directory for filesystem paths. | `SidebarFolder` |
| **Project** | Registered Git repo or root directory | `Project` (SDK `RenProject`) |
| **Worktree** | Isolated Git branch checkout (one word) | `workspaceKind: "worktree"` |
| **Main checkout** | Primary checkout of a Git project | `checkout \| local_checkout` |
| **Directory** | Non-Git filesystem location | `workspaceKind: "directory"` |
| **Path** | Filesystem path shown or copied | `cwd` |
| **Git** | A location's branch, changes, and commits (right sidebar section and dialog) | `locationGit` |
| **Changes** | Uncommitted files, and on a branch also those that differ from its base | `LocationDiffFile`, `DiffMode` |
| **Files** | Read-only listing of a location's directory (right sidebar row and file preview) | `listDirectory` |
| **Media viewer** / **File preview** | `Media viewer` inspects images and video. `File preview` inspects read-only code, text, and Markdown files | `MediaViewerDialog`, `filePreview` |
| **Location** | Where a thread runs. Choose location offers a worktree, main checkout or directory. | `Location` (SDK `RenWorkspace`), `NewThreadLocation` |

### Tools and scheduling

| UI term | Meaning | Code |
| --- | --- | --- |
| **Skill** | Every composer `/` entry and Settings › Skills | `listSkills`, `kind: "skill"` |
| **Command** | Only what a shell or terminal runs | `command`, `commands` |
| **Terminal** | Live host shell, shown by its title | `terminalId`, `TerminalInfo` |
| **Schedule** | Recurring task starting a new thread each run | `schedule` |
| **Custom cron** | Schedule repeat option that accepts a five-field expression | `schedules.preset.custom` |
| **Heartbeat** | Recurring wake-up of the same thread (`Background`) | `kind: "heartbeat"` |
| **Instructions** | System text added on open from Settings › Instructions or a profile | `instructions` |

### Thread statuses

[Thread state](../src/lib/daemon/threads.ts) distinguishes **needs input** (a reply or permission), **failed** (error), **working** (starting or running), **waiting** (dependencies), **finished** (unseen or marked unread) and **idle** (ready). A pending approval takes priority over background activity. Completed names a subagent group, separate from the finished status.

## Copy

Use sentence case and contractions. Write the next useful action, omit filler and keep subtitles distinct from the control they explain. See the [English catalogs](../src/lib/i18n/catalogs/en/), [terminology contract](../src/test/contracts/terminology.test.ts) and [copy contract](../src/test/contracts/copy.test.ts).

- Archive a thread, then Resume, Restore or Import it. Close dismisses UI. Delete is permanent, Remove takes something off a list, Discard drops a draft and Dismiss hides a notice.
- Create makes something new, Add connects something existing and Save commits edits. Retry repeats a failed action. Use Confirm followed by the verb when arming in place. A warning can name both outcomes, as in Stop and archive.
- Use Pause, Resume and Run now for schedules. A schedule starts a fresh thread. A heartbeat wakes the same one.
- Label pickers Choose followed by a single noun. Reserve Select for screen readers. Separate menu levels with ›.
- Give descriptions, hints and errors sentence punctuation. Keep titles, labels, tips and short statuses unpunctuated. Preserve official names such as Language & Region.
- Distinguish a first use (No threads yet) from a filtered result (No matches for “query”). Give the next action in setup. Name loading content (Loading skills) and reserve an ellipsis for live activity (Checking…).

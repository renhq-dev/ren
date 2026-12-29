import Foundation
import RenProtocol
import Testing
@testable import RenState

private let a = AgentId("a")
private let b = AgentId("b")

private func decode<T: Decodable>(_ json: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

@MainActor
private func fixture(readOnly: Bool = false, preferences: InMemoryPreferencesStore = .init(),
                     server: String = "primary") throws -> RenAppCoordinator {
    let app = try RenAppCoordinator(config: .init(serverURL: "example.invalid", readOnly: readOnly),
                                    appVersion: "1", preferences: preferences)
    app.connection.transition(to: .connected(try decode(#"{"serverId":"\#(server)"}"#), epoch: 1))
    app.stage.select(a)
    app.stage.ready(a)
    return app
}

private func agent(_ id: String, status: String = "idle", extra: String = "", provider: String = "p") throws -> AgentEntry {
    try decode("""
        {"agent":{"id":"\(id)","title":"\(id)","status":"\(status)","provider":"\(provider)","cwd":"/project",
        "createdAt":"t","updatedAt":"t","labels":{},"capabilities":{},"availableModes":[],
        "pendingPermissions":[]\(extra)}}
        """)
}

private func page(_ entries: String = "", end: Int = 0, epoch: String = "e") throws -> TimelinePage {
    try decode("""
        {"agentId":"a","epoch":"\(epoch)","direction":"tail","gap":false,"reset":false,"staleCursor":false,
        "hasNewer":false,"hasOlder":false,"window":{"minSeq":1,"maxSeq":\(end),"nextSeq":\(end+1)},
        "entries":[\(entries)]}
        """)
}

private func stream(_ seq: Int, anchor: Int = 1, type: String = "assistant_message",
                    text: String = "word") throws -> AgentStream {
    let encoded = String(decoding: try JSONEncoder().encode(text), as: UTF8.self)
    return try decode("""
        {"agentId":"a","epoch":"e","timestamp":"t","seqStart":\(anchor),"seq":\(seq),
        "event":{"type":"timeline","provider":"p","item":{"type":"\(type)","text":\(encoded)}}}
        """)
}

@MainActor
@Test func stagingAndReadOnly() async throws {
    let app = try fixture(readOnly: true)
    let store = app.connection
    let client = store.client
    store.staged = .init(serverURL: "sandbox.invalid", readOnly: false)
    #expect(store.readOnly && store.client === client)
    store.discardDraft()
    #expect(store.staged.readOnly && store.staged.serverURL == store.serverURL)
    #expect(client.readOnly && store.client === client)
    store.staged = .init(serverURL: "file:///invalid", readOnly: false)
    await #expect(throws: DaemonClientError.invalidURL) { try await store.commitAndConnect() }
    #expect(store.readOnly && store.client === client)
    #expect(app.composer.appendVisualDraft("selection") == .copyToClipboard("selection"))
    app.composer.draft.text = "ignored"
    #expect(app.composer.draft.text.isEmpty)
    await #expect(throws: DaemonClientError.readOnlyBlocked) { try await app.sidebar.rename(a, to: "test") }
}

@MainActor
@Test func preferencesIgnoreLegacyReadOnlyKey() {
    let suite = "dev.renhq.tests.\(UUID().uuidString)"
    guard let defaults = UserDefaults(suiteName: suite) else {
        Issue.record("unable to create suite")
        return
    }
    defer { defaults.removePersistentDomain(forName: suite) }
    defaults.set("https://example.invalid:5173", forKey: "serverURL")
    defaults.set(true, forKey: "serverReadOnly")
    let store = UserDefaultsPreferencesStore(defaults: defaults)
    #expect(store.savedConnection == StagedConnectionDraft(serverURL: "https://example.invalid:5173", readOnly: false))
    store.savedConnection = StagedConnectionDraft(serverURL: "https://other.invalid:5173")
    #expect(defaults.object(forKey: "serverReadOnly") == nil)
    #expect(store.savedConnection == StagedConnectionDraft(serverURL: "https://other.invalid:5173", readOnly: false))
}

@MainActor
@Test func sidebarProjection() throws {
    let app = try fixture()
    let store = app.sidebar
    let input = try agent("input", status: "running", extra: #","requiresAttention":true,"attentionReason":"permission""#)
    let error = try agent("error", status: "error")
    let working = try agent("working", status: "running", extra: #","waitingOn":2"#)
    let waiting = try agent("waiting", extra: #","waitingOn":1"#)
    for entry in [input, error, working, waiting, try agent("a"), try agent("b"), try agent("c")] {
        app.receive(.agent(nil, .upsert(entry)))
    }
    func settings(_ rev: Int, _ sort: String) throws -> SidebarState {
        try decode("""
            {"rev":\(rev),"version":1,"folders":[{"name":"first","id":"f"}],"agentFolders":{"working":"f"},
            "pinnedIds":["waiting","c"],"unreadIds":["b"],"sortMode":"\(sort)","recentDestinations":[],"providerPrefs":{}}
            """)
    }
    store.apply(try settings(2, "attention"))
    store.apply(try settings(1, "name"))
    #expect(store.orderedThreads.map(\.id.rawValue) == ["waiting", "c", "working", "input", "error", "b", "a"])
    #expect(store.orderedThreads.map(store.status) == [.waiting, .idle, .working, .needsInput, .failed, .finished, .idle])
    #expect(store.attentionCount == 3)
    store.apply(try settings(3, "name"))
    #expect(store.orderedThreads.suffix(4).map(\.id.rawValue) == ["a", "b", "error", "input"])
    store.searchQuery = "INP"
    #expect(store.orderedThreads.map(\.id.rawValue) == ["input"])
}

@MainActor
@Test func heldSwitchAndPersistedDrafts() throws {
    let storage = InMemoryPreferencesStore()
    let app = try fixture(preferences: storage)
    let file: UploadedFile = try decode("""
        {"type":"uploaded_file","id":"f","fileName":"test","mimeType":"text/plain","size":4,"path":"/test"}
        """)
    app.composer.draft.text = "alpha"
    app.composer.draft.attachments = [file]
    app.composer.draft.delivery = .queue
    app.stage.select(b)
    #expect(app.stage.presented == a && app.stage.selected == b)
    app.stage.ready(a)
    #expect(app.stage.isSwitching && app.composer.isComposerLocked)
    #expect(app.composer.appendVisualDraft("new") == .copyToClipboard("new"))
    app.stage.ready(b)
    #expect(app.composer.draft.text.isEmpty)
    #expect(app.composer.appendVisualDraft("beta") == .appended)
    app.stage.select(a)
    app.stage.cancelSwitch()
    #expect(app.composer.draft.text == "beta")
    let restored = try fixture(preferences: storage)
    #expect(restored.composer.draft.text == "alpha")
    #expect(restored.composer.draft.attachments.map(\.id) == ["f"])
    #expect(restored.composer.draft.delivery == .queue)
    let other = try fixture(preferences: storage, server: "other")
    #expect(other.composer.draft.text.isEmpty && other.composer.draft.attachments.isEmpty)
}

@MainActor
@Test func confirmedHarnessAndPromptOwnership() async throws {
    let app = try fixture()
    let composer = app.composer
    composer.draft.text = "send"
    app.receive(.agent(nil, .upsert(try agent("a", extra: #","currentModeId":"same""#))))
    #expect(composer.canSend)
    app.receive(.agent(nil, .upsert(try agent("a", provider: "other"))))
    #expect(composer.modeId == nil && !composer.canSend)
    await #expect(throws: DaemonClientError.invalidMessage) { try await composer.send(.queue) }
    let request: PermissionRequest = try decode("""
        {"id":"r","kind":"question","name":"ask","provider":"other",
        "suggestions":[{"type":"addRules","behavior":"allow","rules":[]},{"type":"other"}]}
        """)
    app.receive(.permission(agentId: a, request: request))
    app.receive(.permission(agentId: a, request: request))
    guard case .question = composer.activePrompt else { Issue.record("missing question"); return }
    #expect(composer.activePrompt?.allowRules.count == 1)
    await #expect(throws: DaemonClientError.invalidMessage) { try await composer.reply(to: RequestId("old"), with: .deny) }
    app.stage.select(b)
    app.stage.ready(b)
    #expect(composer.activePrompt == nil)
    app.stage.select(a)
    app.stage.ready(a)
    composer.resolve(request.id, for: a)
    #expect(composer.activePrompt == nil)
}

@MainActor
@Test func incrementalProjectionAndSearch() throws {
    let store = try fixture().timeline
    store.apply(try page())
    store.apply(try stream(1, type: "reasoning"))
    store.apply(try stream(2, anchor: 2, type: "tool_call"))
    store.toggleSteps(1, for: a)
    store.apply(try stream(3, anchor: 2, type: "tool_call", text: "complete"))
    store.apply(try stream(4, anchor: 4, text: "first\n\nsec"))
    let before = store.state(for: a)
    store.apply(try stream(5, anchor: 4, text: "ond"))
    let after = store.state(for: a)
    #expect(before.items.map(\.id) == after.items.map(\.id))
    #expect(after.streamingEntryId == 4 && after.liveArrivalIds == [1, 2, 4])
    guard after.items.count == 3, case .steps(let group) = after.items[0],
          case .markdown(_, let first, true) = after.items[1],
          case .markdown(_, let second, false) = after.items[2] else {
        Issue.record("expected grouped steps, settled paragraph and live tail")
        return
    }
    #expect(group.isExpanded && group.entries.count == 2)
    #expect(group.entries.last?.item.text == "complete")
    #expect(first.text == "first" && second.text == "second")
    store.apply(try stream(6, anchor: 6, type: "user_message", text: "first again"))
    #expect(store.state(for: a).streamingEntryId == nil)
    store.search("FIRST", for: a)
    #expect(store.state(for: a).currentMatch == .block(4, 0))
    store.moveMatch(backward: true, for: a)
    #expect(store.state(for: a).currentMatch == .entry(6))
    store.followBottom(false, for: a)
    store.jumpToBottom(for: a)
    #expect(store.state(for: a).isFollowingBottom && store.state(for: a).jumpToBottomSignal == 1)
    store.replace(a, epoch: "next")
    store.apply(try stream(7, anchor: 7))
    #expect(store.state(for: a).items.isEmpty && store.state(for: a).liveArrivalIds.isEmpty)
}

@MainActor
@Test func terminalLifecycle() throws {
    let app = try fixture()
    let terminal = app.terminal
    let info: TerminalInfo = try decode(#"{"id":"t","name":"shell"}"#)
    let sub: TerminalSubscription = try decode(#"{"terminalId":"t","slot":1,"subscriptionId":"first"}"#)
    terminal.open()
    terminal.isExpanded = true
    terminal.close()
    #expect(terminal.hasMountedSurface && !terminal.isOpen && !terminal.isExpanded)
    terminal.select(.daemon(info))
    terminal.attach(sub)
    #expect(terminal.setGrid(cols: 90, rows: 32) == .claim)
    app.connection.transition(to: .reconnecting(attempt: 1))
    #expect(terminal.subscription == nil && terminal.claimedResizeTerminalId == nil)
    #expect(terminal.setGrid(cols: 91, rows: 32) == nil)
    let next: TerminalSubscription = try decode(#"{"terminalId":"t","slot":1,"subscriptionId":"second"}"#)
    app.connection.transition(to: .connected(try decode(#"{"serverId":"primary"}"#), epoch: 2))
    terminal.select(.daemon(info))
    terminal.attach(next)
    app.receive(.terminal(sub, .init(opcode: .output, slot: 1, payload: Data([1]))))
    app.receive(.terminalExit(info.id, sub.subscriptionId, error: "late"))
    #expect(terminal.bytesReceived == 0 && terminal.errorText == nil)
    #expect(terminal.setGrid(cols: 91, rows: 32) == .claim)
}

@MainActor
@Test func bufferedDeltasAndLateToolResults() throws {
    let store = try fixture().timeline
    store.apply(try stream(2, anchor: 2, text: "first"))
    store.apply(try page("""
        {"seqStart":1,"seqEnd":1,"provider":"p","timestamp":"t","item":{"type":"tool_call","text":"running"}}
        """, end: 1))
    store.toggleSteps(1, for: a)
    store.apply(try stream(4, anchor: 2, text: " second"))
    #expect(store.state(for: a).timeline.hasGap)
    store.apply(try stream(3, anchor: 1, type: "tool_call", text: "done"))
    store.apply(try stream(5, anchor: 2, text: "\n\nthird"))
    store.apply(try decode("""
        {"agentId":"a","timestamp":"t","event":{"type":"turn_completed","provider":"p"}}
        """) as AgentStream)
    let state = store.state(for: a)
    #expect(!state.timeline.hasGap && state.streamingEntryId == nil)
    guard state.items.count == 3, case .steps(let group) = state.items[0],
          case .markdown(_, let first, true) = state.items[1],
          case .markdown(_, let last, true) = state.items[2] else {
        Issue.record("incomplete projection")
        return
    }
    #expect(group.isExpanded && group.entries.first?.item.text == "done")
    #expect(first.text == "first second" && last.text == "third")
}

@MainActor
@Test func replayAndExitBeforeAttach() throws {
    let app = try fixture()
    let terminal = app.terminal
    let info: TerminalInfo = try decode(#"{"id":"t","name":"shell"}"#)
    let old: TerminalSubscription = try decode(#"{"terminalId":"t","slot":1,"subscriptionId":"old"}"#)
    let sub: TerminalSubscription = try decode(#"{"terminalId":"t","slot":1,"subscriptionId":"new"}"#)
    var output: [TerminalStreamOpcode] = []
    terminal.onFrame = { output.append($0.opcode) }
    terminal.select(.daemon(info))
    app.receive(.terminal(old, .init(opcode: .output, slot: 1, payload: Data([1]))))
    app.receive(.terminalExit(info.id, old.subscriptionId, error: "stale"))
    for opcode in [TerminalStreamOpcode.replayBegin, .replayData, .replayEnd] {
        app.receive(.terminal(sub, .init(opcode: opcode, slot: 1, payload: Data([2, 3]))))
    }
    app.receive(.terminalExit(info.id, sub.subscriptionId, error: "exit"))
    #expect(output.isEmpty)
    terminal.attach(sub)
    #expect(output == [.replayBegin, .replayData, .replayEnd])
    #expect(terminal.bytesReceived == 2)
    #expect(terminal.subscription == nil && terminal.errorText == "exit")
    terminal.select(.daemon(info))
    app.receive(.terminal(sub, .init(opcode: .output, slot: 1, payload: Data([4]))))
    terminal.markDisconnected()
    terminal.attach(sub)
    #expect(terminal.subscription == nil && terminal.bytesReceived == 0)
}

@MainActor
@Test func loadOlderBatchesVisibleMessagesAtomically() async throws {
    let store = try fixture().timeline
    func makePage(direction: String, seqs: ClosedRange<Int>, type: String, hasOlder: Bool) throws -> TimelinePage {
        let entries = seqs.map { seq in
            """
            {"seqStart":\(seq),"seqEnd":\(seq),"provider":"p","timestamp":"t",
             "item":{"type":"\(type)","text":"m\(seq)"}}
            """
        }.joined(separator: ",")
        return try decode("""
            {"agentId":"a","epoch":"e","direction":"\(direction)","gap":false,"reset":false,"staleCursor":false,
            "hasNewer":false,"hasOlder":\(hasOlder ? "true" : "false"),
            "startCursor":{"epoch":"e","seq":\(seqs.lowerBound)},
            "endCursor":{"epoch":"e","seq":\(seqs.upperBound)},
            "window":{"minSeq":1,"maxSeq":200,"nextSeq":201},
            "entries":[\(entries)]}
            """)
    }
    store.apply(try makePage(direction: "tail", seqs: 191...200, type: "assistant_message", hasOlder: true))
    let beforeRev = store.state(for: a).revision
    var cursors: [Int] = []
    let queued = [
        try makePage(direction: "before", seqs: 171...190, type: "tool_call", hasOlder: true),
        try makePage(direction: "before", seqs: 161...170, type: "assistant_message", hasOlder: true),
        try makePage(direction: "before", seqs: 146...160, type: "assistant_message", hasOlder: true),
        try makePage(direction: "before", seqs: 130...145, type: "assistant_message", hasOlder: false),
    ]
    var index = 0
    try await store.loadOlder(for: a) { cursor in
        cursors.append(cursor.seq)
        defer { index += 1 }
        return queued[index]
    }
    #expect(cursors == [191, 171, 161])
    #expect(store.state(for: a).revision == beforeRev + 1)
    #expect(store.state(for: a).timeline.startCursor?.seq == 146)
    #expect(store.state(for: a).timeline.hasOlder)
}

@MainActor
@Test func loadOlderResetMidBatchDiscardsSupersededEpochAndPreservesCompletedStream() async throws {
    let app = try fixture()
    let store = app.timeline
    let tail: TimelinePage = try decode("""
        {"agentId":"a","epoch":"e1","direction":"tail","gap":false,"reset":false,"staleCursor":false,
        "hasNewer":false,"hasOlder":true,"startCursor":{"epoch":"e1","seq":50},"endCursor":{"epoch":"e1","seq":50},
        "window":{"minSeq":1,"maxSeq":50,"nextSeq":51},
        "entries":[{"seqStart":50,"seqEnd":50,"provider":"p","timestamp":"t",
        "item":{"type":"assistant_message","text":"tail"}}]}
        """)
    store.apply(tail)
    let firstOld: TimelinePage = try decode("""
        {"agentId":"a","epoch":"e1","direction":"before","gap":false,"reset":false,"staleCursor":false,
        "hasNewer":false,"hasOlder":true,"startCursor":{"epoch":"e1","seq":40},"endCursor":{"epoch":"e1","seq":49},
        "window":{"minSeq":1,"maxSeq":50,"nextSeq":51},
        "entries":[{"seqStart":40,"seqEnd":40,"provider":"p","timestamp":"t",
        "item":{"type":"tool_call","text":"tool"}}]}
        """)
    let resetTail: TimelinePage = try decode("""
        {"agentId":"a","epoch":"e2","direction":"tail","gap":false,"reset":true,"staleCursor":true,
        "hasNewer":false,"hasOlder":false,"startCursor":{"epoch":"e2","seq":1},"endCursor":{"epoch":"e2","seq":1},
        "window":{"minSeq":1,"maxSeq":1,"nextSeq":2},
        "entries":[{"seqStart":1,"seqEnd":1,"provider":"p","timestamp":"t",
        "item":{"type":"assistant_message","text":"fresh"}}]}
        """)
    var step = 0
    try await store.loadOlder(for: a) { _ in
        defer { step += 1 }
        if step == 0 {
            let delta: AgentStream = try decode("""
                {"agentId":"a","epoch":"e1","timestamp":"t","seqStart":51,"seq":51,
                "event":{"type":"timeline","provider":"p","item":{"type":"assistant_message","text":"live"}}}
                """)
            let done: AgentStream = try decode("""
                {"agentId":"a","epoch":"e1","timestamp":"t",
                "event":{"type":"turn_completed","provider":"p"}}
                """)
            store.apply(delta)
            store.apply(done)
            #expect(store.state(for: a).streamingEntryId == nil)
            return firstOld
        }
        return resetTail
    }
    #expect(store.state(for: a).timeline.epoch == "e2")
    #expect(store.state(for: a).timeline.entries.map(\.item.text) == ["fresh"])
    #expect(store.state(for: a).streamingEntryId == nil)
}

@MainActor
@Test func reopenedCachedThreadCountsMergedVisibleMessages() throws {
    let store = try fixture().timeline
    let cachedEntries = (40...55).map { seq in
        """
        {"seqStart":\(seq),"seqEnd":\(seq),"provider":"p","timestamp":"t",
         "item":{"type":"assistant_message","text":"m\(seq)"}}
        """
    }.joined(separator: ",")
    let cached: TimelinePage = try decode("""
        {"agentId":"a","epoch":"e","direction":"tail","gap":false,"reset":false,"staleCursor":false,
        "hasNewer":false,"hasOlder":true,"startCursor":{"epoch":"e","seq":40},"endCursor":{"epoch":"e","seq":55},
        "window":{"minSeq":1,"maxSeq":55,"nextSeq":56},"entries":[\(cachedEntries)]}
        """)
    store.apply(cached)
    let smallTail: TimelinePage = try decode("""
        {"agentId":"a","epoch":"e","direction":"tail","gap":false,"reset":false,"staleCursor":false,
        "hasNewer":false,"hasOlder":true,"startCursor":{"epoch":"e","seq":54},"endCursor":{"epoch":"e","seq":56},
        "window":{"minSeq":1,"maxSeq":56,"nextSeq":57},
        "entries":[{"seqStart":54,"seqEnd":54,"provider":"p","timestamp":"t","item":{"type":"tool_call","text":"t"}},
        {"seqStart":55,"seqEnd":55,"provider":"p","timestamp":"t","item":{"type":"assistant_message","text":"m55"}},
        {"seqStart":56,"seqEnd":56,"provider":"p","timestamp":"t","item":{"type":"assistant_message","text":"m56"}}]}
        """)
    store.apply(smallTail)
    #expect(store.visibleMessageCount(for: a) >= TimelineStore.initialTargetMessages)
    #expect(store.state(for: a).timeline.startCursor?.seq == 40)
}

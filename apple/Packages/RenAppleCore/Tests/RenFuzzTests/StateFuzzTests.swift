import Foundation
import RenProtocol
import Testing
@testable import RenState

private func fixture<T: Decodable>(_ json: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

private struct ThreadFixture {
    let id: AgentId
    let request: PermissionRequest
    let terminal: TerminalInfo
    let subscription: TerminalSubscription
    let page: TimelinePage
    let deltas: [AgentStream]

    init(_ name: String) throws {
        id = AgentId(name)
        request = try fixture(#"{"id":"\#(name)","provider":"p","name":"ask","kind":"question"}"#)
        terminal = try fixture(#"{"id":"\#(name)","name":"shell"}"#)
        subscription = try fixture(#"{"subscriptionId":"\#(name)","terminalId":"\#(name)","slot":1}"#)
        page = try fixture("""
            {"agentId":"\(name)","epoch":"e","direction":"tail","gap":false,"reset":false,
            "staleCursor":false,"hasNewer":false,"hasOlder":false,"window":{"minSeq":1,"maxSeq":0,"nextSeq":1},
            "entries":[]}
            """)
        deltas = try (1...64).map { seq in
            try fixture("""
                {"agentId":"\(name)","epoch":"e","timestamp":"t","seqStart":1,"seq":\(seq),
                "event":{"type":"timeline","provider":"p","item":{"type":"assistant_message","text":"\(name)"}}}
                """)
        }
    }
}

@MainActor
@Test func stateMachineFuzz() async throws {
    let threads = try ["a", "b", "c"].map(ThreadFixture.init)
    let server: ServerInfo = try fixture(#"{"serverId":"server"}"#)
    let resolution: PermissionResolution = try fixture(#"{"behavior":"allow"}"#)
    for seed in 1...1_000 {
        var random = Xorshift64(state: UInt64(seed))
        let app = try RenAppCoordinator(config: .init(serverURL: "example.invalid", readOnly: false),
                                        appVersion: "1", preferences: InMemoryPreferencesStore())
        app.connection.transition(to: .connected(server, epoch: 1))
        for thread in threads { app.timeline.apply(thread.page) }
        var active = 0
        var target: Int?
        var connected = true
        var drafts = ["", "", ""]
        var text = ["", "", ""]
        var prompts = Set<Int>()
        var terminal: Int?
        var trace: [String] = []
        app.stage.select(threads[active].id)
        app.stage.ready(threads[active].id)
        for step in 0..<64 {
            let index = random.below(threads.count)
            let thread = threads[index]
            let action = random.below(13)
            trace.append("\(action)/\(index)")
            switch action {
            case 0:
                app.stage.select(thread.id)
                target = index
            case 1:
                let next = random.below(2) == 0 ? target ?? index : index
                app.stage.ready(threads[next].id)
                if target == next {
                    active = next
                    target = nil
                }
            case 2:
                app.stage.cancelSwitch()
                target = nil
            case 3, 4:
                if connected {
                    app.receive(.stream(thread.deltas[text[index].count]))
                    text[index] += thread.id.rawValue
                }
            case 5:
                app.connection.transition(to: .reconnecting(attempt: 1))
                connected = false
                target = nil
                terminal = nil
            case 6:
                if !connected {
                    app.connection.transition(to: .connected(server, epoch: app.connection.epoch + 1))
                    connected = true
                    prompts.removeAll()
                }
            case 7:
                let edit = "\(threads[active].id.rawValue)-\(step)"
                app.composer.draft.text = edit
                if connected && target == nil { drafts[active] = edit }
            case 8:
                if connected {
                    app.receive(.permission(agentId: thread.id, request: thread.request))
                    prompts.insert(index)
                }
            case 9:
                app.receive(.resolved(agentId: thread.id, requestId: thread.request.id, resolution: resolution))
                prompts.remove(index)
            case 10:
                if connected {
                    app.terminal.select(.daemon(thread.terminal))
                    app.terminal.attach(thread.subscription)
                    terminal = index
                }
            case 11:
                let canReply = target == nil && index == active && prompts.contains(active)
                let expected: DaemonClientError = !connected || canReply ? .disconnected : .invalidMessage
                do {
                    try await app.composer.reply(to: thread.request.id, with: random.below(2) == 0 ? .allow() : .deny)
                    Issue.record("seed \(seed), reply succeeded without transport after \(trace)")
                    return
                } catch {
                    guard error as? DaemonClientError == expected else {
                        Issue.record("seed \(seed), unexpected reply failure \(error) after \(trace)")
                        return
                    }
                }
            default:
                app.terminal.select(.localDemo)
                terminal = nil
            }
            let expected = threads[active]
            let expectedPhase: StageSwitch = target.map { .loading(target: threads[$0].id) } ?? .ready(expected.id)
            let expectedPrompt = prompts.contains(active) ? expected.request.id : nil
            guard app.stage.phase == expectedPhase, app.stage.presented == expected.id,
                  app.connection.isConnected == connected, app.composer.isComposerLocked == (!connected || target != nil),
                  app.composer.draft.text == drafts[active], app.composer.activePrompt?.request.id == expectedPrompt,
                  app.terminal.subscription?.terminalId == terminal.map({ threads[$0].terminal.id }),
                  app.terminal.claimedResizeTerminalId == nil else {
                Issue.record("seed \(seed), step \(step), state mismatch after \(trace)")
                return
            }
            for (i, fixture) in threads.enumerated() {
                let state = app.timeline.state(for: fixture.id)
                let displayed = state.items.compactMap { item -> String? in
                    if case .markdown(_, let block, _) = item { return block.text }
                    return nil
                }.joined()
                guard displayed == text[i], state.timeline.agentId == fixture.id,
                      (state.timeline.entries.first?.item.text ?? "") == text[i],
                      connected || state.streamingEntryId == nil else {
                    Issue.record("seed \(seed), step \(step), thread \(i) mismatch after \(trace)")
                    return
                }
            }
        }
    }
}

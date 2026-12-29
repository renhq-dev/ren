import Foundation
import Observation
import RenProtocol
import Synchronization
import Testing
@testable import RenState

@MainActor
private func observationFailures(inject: Bool) throws -> Set<String> {
    let app = try RenAppCoordinator(config: .init(serverURL: "example.invalid"), appVersion: "1",
                                    preferences: InMemoryPreferencesStore())
    let a = AgentId("a")
    func decode<T: Decodable>(_ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }
    let sidebar = Mutex(0), connection = Mutex(0)
    let info: TerminalInfo = try decode(#"{"id":"t","name":"session"}"#)
    let sub: TerminalSubscription = try decode(#"{"terminalId":"t","slot":1,"subscriptionId":"s"}"#)
    app.terminal.select(.daemon(info))
    app.terminal.attach(sub)
    let page: TimelinePage = try decode("""
        {"agentId":"a","epoch":"e","direction":"tail","gap":false,"reset":false,"staleCursor":false,
        "hasNewer":false,"hasOlder":false,"window":{"minSeq":1,"maxSeq":0,"nextSeq":1},"entries":[]}
        """)
    app.timeline.apply(page)
    withObservationTracking {
        _ = (app.sidebar.orderedThreads, app.sidebar.attentionCount, app.sidebar.projects,
             app.sidebar.workspaces, app.sidebar.settings, app.sidebar.searchQuery)
    } onChange: { sidebar.withLock { $0 += 1 } }
    withObservationTracking {
        _ = (app.connection.status, app.connection.epoch, app.connection.serverURL,
             app.connection.readOnly, app.connection.staged)
    } onChange: { connection.withLock { $0 += 1 } }
    for i in 1...128 {
        app.receive(.stream(try decode("""
            {"agentId":"a","epoch":"e","timestamp":"t","seqStart":1,"seq":\(i),
             "event":{"type":"timeline","provider":"p","item":{"type":"assistant_message","text":"word"}}}
            """)))
        app.timeline.followBottom(i.isMultiple(of: 2), for: a)
        app.receive(.terminal(sub, .init(opcode: .output, slot: 1, payload: Data([1, 2]))))
        _ = app.terminal.setGrid(cols: i, rows: 24)
    }
    let state = app.timeline.state(for: a)
    #expect(state.timeline.entries.first?.item.text == String(repeating: "word", count: 128))
    #expect(state.revision >= 128)
    #expect(app.terminal.bytesReceived == 256)
    #expect(app.terminal.gridCols == 128)
    #expect(!app.terminal.statusText.isEmpty)
    if inject {
        app.sidebar.searchQuery = "a"
        app.connection.staged.readOnly.toggle()
    }
    var invalidated = Set<String>()
    if sidebar.withLock({ $0 }) > 0 { invalidated.insert("SidebarStore") }
    if connection.withLock({ $0 }) > 0 { invalidated.insert("ConnectionStore") }
    return invalidated
}

@MainActor @Test func isolatedObservation() throws {
    let file = "Sources/RenState/RenAppCoordinator.swift"
    let source = try String(contentsOf: packageRoot.appending(path: file), encoding: .utf8)
    try #require(!source.isEmpty, "RenAppCoordinator.swift:1 Observation isolation: restore the event router.")
    let line = source.components(separatedBy: "\n").firstIndex { $0.contains("func receive(") } ?? 0
    for store in try observationFailures(inject: false) {
        Issue.record("\(file):\(line + 1) Observation isolation: keep stream writes in TimelineStore and TerminalStore, outside \(store).")
    }
}

@MainActor @Test func rejectsCrossStoreWrites() throws {
    #expect(try observationFailures(inject: true) == ["SidebarStore", "ConnectionStore"])
}

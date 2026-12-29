import Foundation
import Observation
import RenProtocol
import Synchronization
import Testing
@testable import RenState
@testable import RenUI

@Test func launchURLPrecedence() {
    func resolve(_ arguments: [String], _ env: String?, _ saved: String?) -> String? {
        LaunchConnection(arguments: arguments, environment: env.map { ["REN_WS_URL": $0] } ?? [:],
                         saved: saved, bundled: "embedded").address
    }
    #expect(resolve(["ren", "--ws-url", "cli"], "env", "saved") == "cli")
    #expect(resolve(["ren", "--ws-url"], "env", "saved") == "env")
    #expect(resolve([], "  ", "saved") == "saved")
    #expect(resolve([], nil, nil) == "embedded")
    let saved = LaunchConnection(arguments: [], environment: [:], saved: "localhost:5181", bundled: nil,
                                 savedReadOnly: true)
    #expect(saved.readOnly)
}

@MainActor
@Test func terminalSessionIsolatesDemoReplayAndDisconnect() async throws {
    let app = try RenAppCoordinator(config: .init(serverURL: "localhost:5181", readOnly: true), appVersion: "1",
                                    preferences: InMemoryPreferencesStore())
    let store = app.terminal
    store.open()
    let session = TerminalSession(app: app)
    let demo = try #require(session.activeSession)
    let initial = demo.pendingOutputByteCount
    demo.sendInput(Data("hello".utf8))
    for _ in 0..<100 where demo.pendingOutputByteCount == initial { await Task.yield() }
    #expect(demo.pendingOutputByteCount == initial + 5)
    session.runBurst()
    let info = try JSONDecoder().decode(TerminalInfo.self, from: Data(#"{"id":"term","name":"shell"}"#.utf8))
    let sub = try JSONDecoder().decode(TerminalSubscription.self, from: Data(
        #"{"terminalId":"term","subscriptionId":"sub","slot":2}"#.utf8))
    store.select(.daemon(info))
    let remote = try #require(session.activeSession)
    #expect(demo !== remote)
    store.attach(sub)
    #expect(store.setGrid(cols: 90, rows: 30) == nil)
    let changes = Mutex(0)
    withObservationTracking {
        _ = SidebarGroup.groups(in: app.sidebar)
        _ = app.timeline.state(for: AgentId("thread"))
        _ = store.isOpen
        _ = store.hasMountedSurface
        _ = store.isExpanded
    } onChange: { changes.withLock { $0 += 1 } }
    for opcode in TerminalStreamOpcode.allCases {
        app.receive(.terminal(sub, .init(opcode: opcode, slot: 2, payload: Data([42]))))
    }
    demo.sendInput(Data("late".utf8))
    try await Task.sleep(for: .milliseconds(35))
    #expect(remote.pendingOutputByteCount == 3)
    #expect(changes.withLock { $0 } == 0)
    store.close()
    app.receive(.terminal(sub, .init(opcode: .output, slot: 2, payload: Data([43]))))
    store.open()
    #expect(session.activeSession === remote)
    #expect(remote.pendingOutputByteCount == 4)
    app.connection.transition(to: .disconnected)
    app.receive(.terminal(sub, .init(opcode: .output, slot: 2, payload: Data([44]))))
    #expect(remote.pendingOutputByteCount == 4)
    #expect(session.surface == nil)
}

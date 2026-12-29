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
    #expect(!session.acceptsInput)
    app.receive(.terminal(sub, .init(opcode: .restore, slot: 2, payload: Data(repeating: 42, count: 100))))
    #expect(remote.pendingOutputByteCount >= 100)
    for opcode in [TerminalStreamOpcode.replayBegin, .replayData, .replayEnd, .output] {
        app.receive(.terminal(sub, .init(opcode: opcode, slot: 2, payload: Data([42]))))
    }
    demo.sendInput(Data("late".utf8))
    try await Task.sleep(for: .milliseconds(35))
    let afterReplay = remote.pendingOutputByteCount
    #expect(afterReplay == 4)
    #expect(changes.withLock { $0 } == 0)
    store.close()
    app.receive(.terminal(sub, .init(opcode: .output, slot: 2, payload: Data([43]))))
    store.open()
    #expect(session.activeSession === remote)
    #expect(remote.pendingOutputByteCount == afterReplay + 1)
    app.connection.transition(to: .disconnected)
    app.receive(.terminal(sub, .init(opcode: .output, slot: 2, payload: Data([44]))))
    #expect(remote.pendingOutputByteCount == afterReplay + 1)
    #expect(session.surface == nil)
}

@MainActor
@Test(.enabled(if: ProcessInfo.processInfo.environment["REN_TEST_ALLOW_PTY"] == "1" &&
               ProcessInfo.processInfo.environment["REN_TEST_SANDBOX_ID"] != nil))
func terminalHostReplacementRestoresSnapshot() async throws {
    let env = ProcessInfo.processInfo.environment
    let address = try #require(env["REN_TEST_WS_URL"])
    let url = try RenURLHelper.webSocketURL(from: address)
    try #require(url.host == "127.0.0.1" || url.host == "localhost")
    try #require((url.port ?? 0) > 1024 && url.port != 5174 && !RenURLHelper.shouldDefaultToReadOnly(urlString: address))
    let app = try RenAppCoordinator(config: .init(serverURL: address, readOnly: false), appVersion: "1",
                                    preferences: InMemoryPreferencesStore())
    try await app.connection.commitAndConnect()
    let client = app.connection.client
    let store = app.terminal
    func waitFor(_ ready: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while !ready() {
            if ContinuousClock.now >= deadline { throw DaemonClientError.timedOut }
            try await Task.sleep(for: .milliseconds(20))
        }
    }
    do {
        guard case .connected(let host, _) = app.connection.status,
              host.serverId.rawValue == env["REN_TEST_SANDBOX_ID"] else { throw DaemonClientError.invalidURL }
        try await waitFor { !app.sidebar.agents.isEmpty }
        let cwd = try #require(app.sidebar.orderedThreads.first?.cwd)
        let terminal = try await client.createTerminal(cwd: cwd)
        let other = try await client.createTerminal(cwd: cwd)
        store.open()
        try await store.discover()
        try await store.switchTo(.daemon(terminal))
        try await client.sendTerminalInput(terminal.id, data: "echo restored\r")
        try await waitFor { store.bytesReceived > 0 }
        let original = try #require(store.subscription)
        let replacement = TerminalSession(app: app)
        await replacement.restoreIfNeeded()
        let renewed = try #require(store.subscription)
        #expect(original.subscriptionId != renewed.subscriptionId)
        try await waitFor { (replacement.activeSession?.pendingOutputByteCount ?? 0) > 2 }
        await replacement.restoreIfNeeded()
        #expect(store.subscription?.subscriptionId == renewed.subscriptionId)
        try await client.killTerminal(terminal.id)
        try await waitFor { store.subscription == nil }
        #expect(!store.discovered.contains { $0.id == terminal.id })
        #expect(store.discovered.contains { $0.id == other.id })
        try await client.killTerminal(other.id)
    } catch {
        await app.connection.disconnect()
        throw error
    }
    await app.connection.disconnect()
}

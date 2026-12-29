import Foundation
@testable import RenProtocol
import RenState
import Testing

@MainActor
private func waitFor(fileID: String = #fileID, line: Int = #line, _ condition: () -> Bool) async throws {
    let deadline = ContinuousClock.now + .seconds(8)
    while !condition() {
        if ContinuousClock.now >= deadline {
            Issue.record("Timed out at \(fileID):\(line)")
            throw DaemonClientError.timedOut
        }
        try await Task.sleep(for: .milliseconds(20))
    }
}

@MainActor
@Test(.enabled(if: ProcessInfo.processInfo.environment["REN_TEST_SANDBOX_ID"] != nil))
func stateSandbox() async throws {
    let environment = ProcessInfo.processInfo.environment
    let address = try #require(environment["REN_TEST_WS_URL"])
    let server = try #require(environment["REN_TEST_SANDBOX_ID"])
    let url = try RenURLHelper.webSocketURL(from: address)
    try #require(url.host == "127.0.0.1" || url.host == "localhost")
    try #require((url.port ?? 0) > 1024 && url.port != 5174 && !RenURLHelper.shouldDefaultToReadOnly(urlString: address))
    let preferences = InMemoryPreferencesStore()
    let app = try RenAppCoordinator(config: .init(serverURL: address), appVersion: "1",
                                    preferences: preferences)
    let draft = StagedConnectionDraft(serverURL: address, readOnly: false)
    try await app.connection.connectAndSave(draft, password: nil)
    #expect(preferences.savedConnection == draft)
    do {
        guard case .connected(let info, _) = app.connection.status, info.serverId == HostId(server) else {
            throw DaemonClientError.invalidURL
        }
        try await waitFor { app.sidebar.settings != nil && !app.sidebar.agents.isEmpty }
        let seed = try #require(app.sidebar.orderedThreads.first)
        let agent = try await app.sidebar.newThread(provider: seed.provider, cwd: seed.cwd, workspace: seed.workspaceId)
        try await app.sidebar.rename(agent.id, to: "fixture")
        try await app.sidebar.save(.pin(agent.id, true))
        try await app.sidebar.save(.unread(agent.id, true))
        #expect(app.sidebar.settings?.pinnedIds.contains(agent.id) == true)
        #expect(app.sidebar.settings?.unreadIds.contains(agent.id) == true)
        try await app.select(agent.id)
        #expect(app.stage.presented == agent.id)
        try await waitFor { app.composer.modeId != nil }
        app.composer.draft.text = "ask permission"
        try await app.composer.send(.steer)
        #expect(app.composer.draft.text.isEmpty)
        try await waitFor { app.composer.activePrompt != nil }
        let prompt = try #require(app.composer.activePrompt)
        try await app.composer.reply(to: prompt.request.id, with: .deny)
        try await waitFor { app.composer.activePrompt == nil && !app.timeline.state(for: agent.id).items.isEmpty }
        if environment["REN_TEST_ALLOW_PTY"] == "1" {
            let client = app.connection.client
            let terminal = try await client.createTerminal(cwd: seed.cwd)
            var replay: [TerminalStreamOpcode] = []
            app.terminal.onFrame = { replay.append($0.opcode) }
            try await app.terminal.switchTo(.daemon(terminal))
            #expect(app.terminal.claimedResizeTerminalId == terminal.id)
            try await app.terminal.resize(cols: 98, rows: 42)
            try await client.sendTerminalInput(terminal.id, data: "echo output\r")
            try await waitFor { replay.contains(.replayEnd) && replay.contains(.output) }
            #expect(replay.first == .replayBegin && app.terminal.bytesReceived > 0)
            let original = try #require(app.terminal.subscription)
            try await app.sidebar.archive(agent.id)
            try await client.deleteAgent(agent.id)
            await app.connection.handleSystemWake()
            #expect(await app.connection.client.state == .connected(info, epoch: 1))
            #expect(app.connection.isConnected && app.connection.epoch == 1)
            #expect(app.terminal.subscription?.subscriptionId == original.subscriptionId)
            await app.connection.client.dropTransport()
            try await waitFor {
                app.connection.epoch == 2 && app.stage.selected == nil &&
                app.terminal.claimedResizeTerminalId == terminal.id
            }
            let restored = try #require(app.terminal.subscription)
            #expect(restored.subscriptionId != original.subscriptionId)
            try await app.terminal.switchTo(.localDemo)
            try await client.killTerminal(terminal.id)
        } else {
            try await app.sidebar.archive(agent.id)
        }
    } catch {
        await app.connection.disconnect()
        throw error
    }
    await app.connection.disconnect()
}

import Foundation
import Observation
import RenProtocol
import Synchronization
import Testing
@testable import RenState
@testable import RenUI

private func decode<T: Decodable>(_ json: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

@MainActor private func shellApp() throws -> RenAppCoordinator {
    try RenAppCoordinator(config: .init(serverURL: "localhost:5173"), appVersion: "1",
                          preferences: InMemoryPreferencesStore())
}

@MainActor
@Test func stagedPresetsLeaveLiveClientAndStoreUntouched() async throws {
    let connection = try shellApp().connection
    let client = connection.client
    let initial = connection.staged
    var form = ConnectionForm.local
    form.draftPassword = "fixture"
    form = .sandbox
    #expect(form.draftPassword.isEmpty && !form.draftReadOnly)
    form.draftPassword = "sandbox"
    form.setURL("localhost:6768")
    #expect(form.draftReadOnly && form.draftPassword.isEmpty)
    form.setURL("file:///invalid")
    await #expect(throws: DaemonClientError.invalidURL) { try await form.connect(connection) }
    #expect(connection.staged == initial)
    #expect(connection.client === client && connection.readOnly)
    #expect(connection.status == .disconnected)
}

@MainActor
@Test func sidebarGroupingObservesDirectoryButIgnoresStreams() throws {
    let app = try shellApp()
    app.sidebar.apply(try decode("""
        {"version":1,"rev":1,"folders":[{"id":"f","name":"Updates"}],"agentFolders":{"pin":"f","fold":"f"},
        "pinnedIds":["pin"],"unreadIds":["other"],"providerPrefs":{},"sortMode":"name","recentDestinations":[]}
        """) as SidebarState)
    for id in ["pin", "fold", "other"] {
        let entry: AgentEntry = try decode("""
            {"agent":{"id":"\(id)","title":"\(id)","status":"idle","provider":"p","cwd":"/project",
            "createdAt":"t","updatedAt":"t","labels":{},"capabilities":{},"availableModes":[],"pendingPermissions":[]}}
            """)
        app.receive(.agent(nil, .upsert(entry)))
    }
    let changes = Mutex(0)
    let groups = withObservationTracking {
        SidebarGroup.groups(in: app.sidebar)
    } onChange: { changes.withLock { $0 += 1 } }
    #expect(groups.map(\.id) == [.pinned, .folder("f"), .inbox])
    #expect(groups.flatMap(\.threads).count == 3)
    app.receive(.stream(try decode("""
        {"agentId":"pin","epoch":"e","timestamp":"t","seqStart":1,"seq":1,
         "event":{"type":"timeline","provider":"p","item":{"type":"assistant_message","text":"hello"}}}
        """)))
    _ = app.terminal.setGrid(cols: 90, rows: 30)
    #expect(app.terminal.gridCols == 90)
    #expect(app.timeline.state(for: AgentId("pin")).revision > 0)
    #expect(changes.withLock { $0 } == 0)
    app.sidebar.searchQuery = "FOLD"
    #expect(changes.withLock { $0 } == 1)
    #expect(SidebarGroup.groups(in: app.sidebar).map(\.id) == [.folder("f")])
}

@Test func editorOnlyMeasuresForTextOrWidthChanges() {
    var cache = EditorMeasurement()
    var calls = 0
    func measure(_ width: CGFloat) -> CGFloat {
        calls += 1
        return width
    }
    #expect(cache.size(text: "", width: nil, measure: measure) == nil)
    #expect(cache.size(text: "", width: 40, measure: measure)?.height == 40)
    _ = cache.size(text: "", width: 40, measure: measure)
    #expect(calls == 1)
    _ = cache.size(text: "line", width: 40, measure: measure)
    #expect(cache.size(text: "line", width: 300, measure: measure)?.height == 148)
    #expect(calls == 3)
}

@Test func promptAnswersRespectRequiredFieldsAndHarnessKeys() throws {
    let request: PermissionRequest = try decode("""
        {"id":"prompt","kind":"question","name":"Choose","provider":"codex","input":{"questions":[
        {"question":"Which?","header":"Pick","multiSelect":true,"options":[{"label":"One"},{"label":"Two"}]},
        {"question":"Why?","header":"Pick","isSecret":true}]}}
        """)
    let questions = PromptQuestion.questions(in: request)
    var answers: [Int: PromptQuestion.Answer] = [0: .init(selected: ["One", "Two"])]
    #expect(PromptQuestion.input(for: questions, answers: answers, provider: "codex") == nil)
    answers[1] = .init(text: "  Reason ")
    #expect(PromptQuestion.input(for: questions, answers: answers, provider: "codex") ==
        ["answers": .object(["Pick": .string("Which?: One, Two\nWhy?: Reason")])])
    #expect(PromptQuestion.input(for: questions, answers: answers, provider: "claude") ==
        ["answers": .object(["Which?": .string("One, Two"), "Why?": .string("Reason")])])
}

#if os(macOS)
import AppKit
import SwiftUI

@MainActor
@Test func macEditorHandlesReturnAndShiftReturn() throws {
    _ = NSApplication.shared
    var sends = 0
    let editor = ComposerEditor.Editor(frame: NSRect(x: 0, y: 0, width: 320, height: 44))
    editor.configure(placeholder: "Draft")
    editor.owner = ComposerEditor(text: .constant(""), send: { sends += 1 })
    func press(_ modifiers: NSEvent.ModifierFlags, repeatKey: Bool = false) throws {
        let event = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: modifiers,
                                                  timestamp: 0, windowNumber: 0, context: nil, characters: "\r",
                                                  charactersIgnoringModifiers: "\r", isARepeat: repeatKey, keyCode: 36))
        editor.keyDown(with: event)
    }
    try press(.shift)
    #expect(editor.string == "\n" && sends == 0)
    try press([])
    try press(.command)
    try press([], repeatKey: true)
    #expect(editor.string == "\n" && sends == 2)
}
#endif

@Test func profilesAreReadableButCreationNeedsWriteAccess() async throws {
    let client = try DaemonClient(urlString: "localhost:5173", appVersion: "1", readOnly: true)
    await #expect(throws: DaemonClientError.disconnected) { try await client.listProfiles() }
    await #expect(throws: DaemonClientError.readOnlyBlocked) {
        try await client.createAgent(provider: "p", cwd: "/project", newBranch: "draft")
    }
}

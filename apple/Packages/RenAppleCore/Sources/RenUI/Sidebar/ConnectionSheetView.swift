import RenDesign
import RenProtocol
import RenState
import SwiftUI

struct ConnectionForm {
    var draftURL: String
    var draftPassword = ""
    var draftReadOnly: Bool

    mutating func setURL(_ url: String) {
        guard draftURL != url else { return }
        draftURL = url
        draftPassword = ""
        if RenURLHelper.shouldDefaultToReadOnly(urlString: url) { draftReadOnly = true }
    }

    static let local = ConnectionForm(draftURL: "http://127.0.0.1:5173", draftReadOnly: true)
    static let sandbox = ConnectionForm(draftURL: "http://127.0.0.1:5181", draftReadOnly: false)

    @MainActor func connect(_ connection: ConnectionStore) async throws {
        _ = try RenURLHelper.webSocketURL(from: draftURL)
        connection.staged = .init(serverURL: draftURL, readOnly: draftReadOnly)
        try await connection.commitAndConnect(password: draftPassword.isEmpty ? nil : draftPassword)
        UserDefaults.standard.set(draftURL, forKey: LaunchConnection.savedKey)
        UserDefaults.standard.set(draftReadOnly, forKey: LaunchConnection.readOnlyKey)
    }
}

struct ConnectionSheetView: View {
    let connection: ConnectionStore
    @State private var form: ConnectionForm

    init(connection: ConnectionStore) {
        self.connection = connection
        _form = State(initialValue: ConnectionForm(draftURL: connection.serverURL, draftReadOnly: connection.readOnly))
    }

    var body: some View {
        ShellForm(title: "Connection", action: "Connect",
                  enabled: (try? RenURLHelper.webSocketURL(from: form.draftURL)) != nil,
                  failure: "Couldn’t connect. Check the address and password.") {
            try await form.connect(connection)
        } fields: {
            Section("Host") {
                TextField("Server URL", text: Binding(get: { form.draftURL }, set: { form.setURL($0) }))
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.URL)
                    #endif
                SecureField("Password", text: $form.draftPassword)
                Toggle("Read-Only", isOn: $form.draftReadOnly)
            }
            Section("Presets") {
                Button("Local :5173 (Read-Only)") { form = .local }
                Button("Sandbox :5181") { form = .sandbox }
            }
        }
    }
}

struct ShellForm<Fields: View>: View {
    let title: String
    let action: String
    let enabled: Bool
    let failure: String
    let save: () async throws -> Void
    @ViewBuilder let fields: () -> Fields

    @Environment(\.renPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    @State private var saving = false
    @State private var failed = false

    var body: some View {
        NavigationStack {
            Form {
                fields()
                if failed { RenCallout(failure, tone: .error) }
            }
            .formStyle(.grouped)
            .scrollContentBackground(.hidden)
            .background(palette.bgCanvas)
            .disabled(saving)
            .navigationTitle(title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView()
                    } else {
                        Button(action) {
                            saving = true
                            failed = false
                            Task {
                                defer { saving = false }
                                do {
                                    try await save()
                                    dismiss()
                                } catch {
                                    failed = true
                                }
                            }
                        }
                        .disabled(!enabled)
                    }
                }
            }
        }
        .interactiveDismissDisabled(saving)
        #if os(macOS)
        .frame(width: 440, height: 400)
        #endif
    }
}

struct RenameSheet: View {
    let agent: AgentSnapshot
    let store: SidebarStore
    @State private var title: String

    init(agent: AgentSnapshot, store: SidebarStore) {
        self.agent = agent
        self.store = store
        _title = State(initialValue: agent.title ?? "")
    }

    var body: some View {
        ShellForm(title: "Rename thread", action: "Save", enabled: !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  failure: "Couldn’t rename the thread.") {
            try await store.rename(agent.id, to: title)
        } fields: {
            TextField("Title", text: $title)
        }
    }
}

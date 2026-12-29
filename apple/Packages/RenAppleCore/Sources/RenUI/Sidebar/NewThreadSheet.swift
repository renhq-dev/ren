import RenDesign
import RenProtocol
import RenState
import SwiftUI

extension ProvidersSnapshot.Entry {
    var displayName: String {
        label ?? (provider == "claude" ? "Claude Code" : provider.capitalized)
    }

    var choices: [ProviderModel] {
        (models ?? []).filter { $0.isSelectable != false && (shownModels?.contains($0.id) ?? true) }
    }
}

struct NewThreadSheet: View {
    let store: SidebarStore
    let connection: ConnectionStore
    let select: (AgentId) -> Void

    private enum Location: Hashable {
        case main, directory, worktree, existing(WorkspaceId)
    }

    @State private var projectID: String?
    @State private var location = Location.main
    @State private var directory = ""
    @State private var branch = ""
    @State private var title = ""
    @State private var providers: [ProvidersSnapshot.Entry] = []
    @State private var profiles: [ThreadProfile] = []
    @State private var profileID: String?
    @State private var harness = ""
    @State private var model: String?
    @State private var loadError: String?

    private var project: Project? { store.projects.first { $0.projectId == projectID } }
    private var profile: ThreadProfile? { profiles.first { $0.id == profileID } }
    private var provider: String { profile?.provider ?? harness }

    private var cwd: String {
        switch location {
        case .main, .worktree: project?.projectRootPath ?? ""
        case .directory: directory.trimmingCharacters(in: .whitespacesAndNewlines)
        case .existing(let id): store.workspaces[id]?.workspaceDirectory ?? ""
        }
    }

    private var newBranch: String? {
        location == .worktree ? branch.trimmingCharacters(in: .whitespacesAndNewlines) : nil
    }

    var body: some View {
        ShellForm(title: "New thread", action: "Create",
                  enabled: connection.isConnected && !connection.readOnly && !cwd.isEmpty &&
                      newBranch != "" && !provider.isEmpty,
                  failure: "Couldn’t create the thread. Check the location and harness.") {
            let client = connection.client
            let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
            var workspace: WorkspaceId?
            if case .existing(let id) = location { workspace = id }
            let agent = try await client.createAgent(provider: provider, cwd: cwd, workspaceId: workspace,
                                                     title: name.isEmpty ? nil : name,
                                                     model: profile == nil ? model : nil,
                                                     profile: profile, newBranch: newBranch)
            guard connection.client === client else { return }
            select(agent.id)
        } fields: {
            Section {
                TextField("Thread title", text: $title)
                locationFields
            }
            Section {
                if !profiles.isEmpty {
                    Picker("Profile", selection: $profileID) {
                        Text("None").tag(String?.none)
                        ForEach(profiles) { Text($0.name).tag(Optional($0.id)) }
                    }
                }
                let entry = providers.first { $0.provider == provider }
                if let profile {
                    LabeledContent("Harness", value: entry?.displayName ?? profile.provider)
                    LabeledContent("Model", value: entry?.models?.first { $0.id == profile.model }?.label ?? profile.model ?? "Default")
                    if let mode = profile.modeId {
                        LabeledContent("Permissions", value: entry?.modes?.first { $0.id == mode }?.label ?? mode)
                    }
                } else if !providers.isEmpty {
                    Picker("Harness", selection: $harness) {
                        ForEach(providers, id: \.provider) { Text($0.displayName).tag($0.provider) }
                    }
                    .onChange(of: harness) { model = nil }
                    Picker("Model", selection: $model) {
                        Text("Default").tag(String?.none)
                        ForEach(entry?.choices ?? [], id: \.id) { Text($0.label).tag(Optional($0.id)) }
                    }
                } else if loadError == nil {
                    ProgressView("Loading harnesses…")
                }
                if let loadError { RenCallout(loadError, tone: .warning) }
            }
        }
        .task {
            projectID = (store.projects.first { $0.projectId == store.settings?.defaultProjectId } ?? store.projects.first)?.projectId
            if projectID == nil { location = .directory }
            do {
                let snapshot = try await connection.client.getProvidersSnapshot()
                providers = snapshot.entries.filter { $0.enabled != false }
                harness = (providers.first { $0.provider == store.settings?.lastProvider } ?? providers.first)?.provider ?? ""
                if providers.isEmpty { loadError = "No harnesses available" }
                profiles = try await connection.client.listProfiles()
            } catch {
                loadError = providers.isEmpty ? "Couldn’t load harnesses." : "Couldn’t load profiles."
            }
        }
    }

    @ViewBuilder private var locationFields: some View {
        if !store.projects.isEmpty {
            Picker("Project", selection: $projectID) {
                ForEach(store.projects, id: \.projectId) {
                    Text($0.projectCustomName ?? $0.projectDisplayName).tag(Optional($0.projectId))
                }
            }
            .onChange(of: projectID) { if projectID != nil { location = .main } }
        }
        if let project {
            Picker("Location", selection: $location) {
                Text(project.projectKind == "git" ? "Main checkout" : project.projectDisplayName).tag(Location.main)
                if project.projectKind == "git" {
                    Text("Worktree").tag(Location.worktree)
                    let trees = store.workspaces.values.filter {
                        $0.projectId == project.projectId && $0.workspaceKind == "worktree"
                    }.sorted { $0.name < $1.name }
                    ForEach(trees, id: \.id) { tree in
                        Text(tree.branch ?? tree.name).tag(Location.existing(tree.id))
                    }
                }
                Text("Directory").tag(Location.directory)
            }
        }
        if location == .directory {
            technicalField("Directory", text: $directory)
        } else if location == .worktree {
            technicalField("New branch", text: $branch)
        }
    }

    private func technicalField(_ label: String, text: Binding<String>) -> some View {
        TextField(label, text: text)
            .autocorrectionDisabled()
            #if os(iOS)
            .textInputAutocapitalization(.never)
            #endif
    }
}

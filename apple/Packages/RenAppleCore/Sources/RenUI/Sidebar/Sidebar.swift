import RenDesign
import RenProtocol
import RenState
import SwiftUI

extension AgentSnapshot {
    var shellTitle: String { title ?? "Untitled thread" }
}

struct SidebarGroup: Identifiable {
    enum ID: Hashable {
        case pinned, folder(String), inbox
    }

    let id: ID
    let title: String
    let threads: [AgentSnapshot]

    @MainActor static func groups(in store: SidebarStore) -> [Self] {
        let settings = store.settings
        let pinned = Set(settings?.pinnedIds ?? [])
        let folders = settings?.folders ?? []
        let known = Set(folders.map(\.id))
        let grouped = Dictionary(grouping: store.orderedThreads) { agent -> ID in
            let key = agent.id.rawValue
            if pinned.contains(key) { return .pinned }
            if let folder = settings?.agentFolders[key], known.contains(folder) { return .folder(folder) }
            return .inbox
        }
        var result: [Self] = []
        if let pins = grouped[.pinned] {
            result.append(Self(id: .pinned, title: "Pinned", threads: pins))
        }
        for folder in folders {
            let id = ID.folder(folder.id)
            if let threads = grouped[id] {
                result.append(Self(id: id, title: folder.name, threads: threads))
            }
        }
        if let inbox = grouped[.inbox] {
            result.append(Self(id: .inbox, title: "Inbox", threads: inbox))
        }
        return result
    }
}

struct Sidebar: View {
    @Bindable var store: SidebarStore
    let connection: ConnectionStore
    let selected: AgentId?
    let newThread: () -> Void
    let connect: () -> Void
    let select: (AgentId) -> Void
    let actions: (AgentSnapshot) -> ThreadActions

    @Environment(\.renPalette) private var palette
    @State private var collapsed: Set<SidebarGroup.ID> = []

    var body: some View {
        RenSidebar {
            HStack {
                Button(action: connect) {
                    Label(connectionLabel, systemImage: "server.rack")
                        .lineLimit(1)
                        .frame(minHeight: RenLayout.minTouchTarget)
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.textSecondary)
                .accessibilityHint("Connection")
                Spacer(minLength: 4)
                Button(action: newThread) {
                    Label("New thread", systemImage: "plus")
                        .fixedSize()
                        .frame(minHeight: RenLayout.minTouchTarget)
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.accent)
                .disabled(!connection.isConnected || connection.readOnly)
                .keyboardShortcut("n", modifiers: .command)
            }
            .font(RenTypography.button)
            .padding(.horizontal, 16)
            .padding(.top, 8)
            HStack(spacing: 8) {
                RenIcon(.search)
                TextField("Search threads…", text: $store.searchQuery)
                    .textFieldStyle(.plain)
                    .autocorrectionDisabled()
                    .foregroundStyle(palette.textPrimary)
                if !store.searchQuery.isEmpty {
                    RenButton("Clear search", icon: .clearSearch) { store.searchQuery = "" }
                }
            }
            .foregroundStyle(palette.textMuted)
            .font(RenTypography.chrome)
            .padding(.leading, 12)
            .frame(height: RenLayout.minTouchTarget)
            .background(palette.bgControl, in: RoundedRectangle(cornerRadius: 12))
            .padding(.horizontal, 12)
            .padding(.bottom, 4)
            let groups = SidebarGroup.groups(in: store)
            List {
                ForEach(groups) { group in
                    header(group)
                    if !collapsed.contains(group.id) || !store.searchQuery.isEmpty {
                        rows(group)
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .environment(\.defaultMinListRowHeight, 0)
            .overlay {
                if groups.isEmpty {
                    Text(store.searchQuery.isEmpty ? "No threads yet" : "No matches for “\(store.searchQuery)”")
                        .font(RenTypography.chrome)
                        .foregroundStyle(palette.textMuted)
                        .padding()
                }
            }
        }
    }

    private var connectionLabel: String {
        switch connection.status {
        case .connected(let info, _): info.hostname ?? "Connected"
        case .connecting, .reconnecting: "Connecting…"
        default: "Connect"
        }
    }

    private func header(_ group: SidebarGroup) -> some View {
        Group {
            if case .folder = group.id, store.searchQuery.isEmpty {
                Button {
                    if collapsed.remove(group.id) == nil { collapsed.insert(group.id) }
                } label: {
                    HStack(spacing: 6) {
                        RenIcon(.folder)
                        Text(group.title)
                        Spacer()
                        RenIcon(collapsed.contains(group.id) ? .forward : .down, size: 11)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(collapsed.contains(group.id) ? "Collapsed" : "Expanded")
            } else {
                Text(group.title)
            }
        }
        .font(RenTypography.button)
        .foregroundStyle(palette.textMuted)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .padding(.horizontal, 8)
        .accessibilityAddTraits(.isHeader)
        .sidebarItem()
    }

    @ViewBuilder private func rows(_ group: SidebarGroup) -> some View {
        if group.id == .inbox {
            let grouped = Dictionary(grouping: group.threads, by: \.workspaceId)
            let firstRows = group.threads.filter { grouped[$0.workspaceId]?.first?.id == $0.id }
            ForEach(firstRows, id: \.workspaceId) { first in
                let id = first.workspaceId
                if let id, let workspace = store.workspaces[id] {
                    let project = workspace.projectCustomName ?? workspace.projectDisplayName
                    let name = workspace.title ?? workspace.branch ?? workspace.name
                    Label([project, project == name ? nil : name].compactMap { $0 }.joined(separator: " / "),
                          systemImage: workspace.workspaceKind == "worktree" ? "arrow.triangle.branch" : "folder")
                        .font(RenTypography.chrome)
                        .foregroundStyle(palette.textMuted)
                        .lineLimit(1)
                        .padding(.leading, 8)
                        .frame(minHeight: 32)
                        .sidebarItem()
                }
                ForEach(grouped[id] ?? [], id: \.id) { thread($0) }
            }
        } else {
            ForEach(group.threads, id: \.id) { thread($0) }
        }
    }

    private func thread(_ agent: AgentSnapshot) -> some View {
        let menu = actions(agent)
        let status = store.status(of: agent)
        let active = selected == agent.id
        let shape = RoundedRectangle(cornerRadius: 10)
        return RenRow(selected: active, action: { select(agent.id) }) {
            HStack(spacing: 6) {
                RenStatusGlyph(status.glyph, label: status.rawValue.replacingOccurrences(of: "_", with: " "))
                Text(agent.shellTitle).lineLimit(1)
                Spacer(minLength: 0)
                if menu.unread {
                    Circle().fill(palette.accent).frame(width: 7, height: 7).accessibilityLabel("Unread")
                }
            }
        }
        .clipShape(shape)
        .overlay { if active { shape.strokeBorder(palette.accent.opacity(0.42)) } }
        .contextMenu { menu }
        #if os(iOS)
        .swipeActions(edge: .leading, allowsFullSwipe: false) { menu.organize }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) { menu.manage }
        #endif
        .sidebarItem()
    }
}

private extension View {
    func sidebarItem() -> some View {
        listRowInsets(EdgeInsets(top: 0, leading: 10, bottom: 0, trailing: 10))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }
}

private extension ThreadStatus {
    var glyph: RenStatusGlyph.State {
        switch self {
        case .needsInput: .needsInput
        case .working: .working
        case .waiting: .waiting
        case .finished: .finished
        case .failed: .failed
        case .idle: .idle
        }
    }
}

struct ThreadActions: View {
    let agent: AgentSnapshot
    let settings: SidebarState?
    let writable: Bool
    let save: (SidebarAction) -> Void
    let rename: () -> Void
    let archive: () -> Void

    var unread: Bool { settings?.unreadIds.contains(agent.id.rawValue) == true }
    private var pinned: Bool { settings?.pinnedIds.contains(agent.id.rawValue) == true }

    var body: some View {
        organize
        manage
    }

    var organize: some View {
        Group {
            Button { save(.pin(agent.id, !pinned)) } label: {
                Label(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash" : "pin")
            }
            Button { save(.unread(agent.id, !unread)) } label: {
                Label(unread ? "Mark read" : "Mark unread", systemImage: unread ? "envelope.open" : "envelope")
            }
        }
        .disabled(!writable || settings == nil)
    }

    var manage: some View {
        Group {
            Button("Rename", systemImage: "pencil", action: rename)
            Button("Archive", systemImage: "archivebox", action: archive)
        }
        .disabled(!writable)
    }
}

import RenDesign
import RenProtocol
import RenState
import SwiftUI

struct StageTopChrome: ViewModifier {
    let compact: Bool
    let agent: AgentSnapshot?
    @Bindable var stage: StageStore
    let terminal: TerminalStore
    @Binding var showingSearch: Bool
    let actions: (AgentSnapshot) -> ThreadActions

    func body(content: Content) -> some View {
        #if os(iOS)
        if compact {
            content
                .navigationBarTitleDisplayMode(.inline)
                .toolbar(.visible, for: .navigationBar)
                .toolbarBackground(.hidden, for: .navigationBar)
                .toolbar {
                    ToolbarItem(placement: .principal) {
                        title.frame(maxWidth: 208)
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu {
                            terminalButton
                            searchButton
                            surfacePicker
                        } label: {
                            Label("More actions", systemImage: "ellipsis")
                        }
                    }
                }
                .overlay(alignment: .top) {
                    Color.clear.frame(height: RenLayout.minTouchTarget)
                        .background { RenProgressiveTopFade().ignoresSafeArea(edges: .top) }
                        .allowsHitTesting(false)
                }
        } else {
            wide(content)
        }
        #else
        wide(content)
        #endif
    }

    private func wide(_ content: Content) -> some View {
        content
            .safeAreaInset(edge: .top, spacing: 0) {
                HStack(spacing: 8) {
                    title
                    Spacer(minLength: 0)
                    RenJoinedGlassPill {
                        terminalButton
                    } trailing: {
                        searchButton
                    }
                    .labelStyle(.iconOnly)
                    .fixedSize()
                    Menu {
                        surfacePicker
                    } label: {
                        RenGlassPill { Image(systemName: "circle.lefthalf.filled") }
                    }
                    .accessibilityLabel("Surface")
                    .menuStyle(.button).buttonStyle(.plain)
                    .menuIndicator(.hidden)
                    .fixedSize()
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .background(alignment: .top) {
                    RenProgressiveTopFade().ignoresSafeArea(edges: .top).frame(height: 92)
                }
            }
    }

    private var title: some View {
        Menu {
            if let agent { actions(agent) }
        } label: {
            RenGlassPill {
                Text(agent?.shellTitle ?? "ren")
                    .lineLimit(1)
                    .truncationMode(.tail)
                RenIcon(.down, size: 10).padding(.leading, 6)
            }
        }
        .menuStyle(.button).buttonStyle(.plain)
        .menuIndicator(.hidden)
        .accessibilityHint("Thread actions")
    }

    private var terminalButton: some View {
        Button {
            if terminal.isOpen { terminal.close() } else { terminal.open() }
        } label: {
            Label("Terminal", systemImage: terminal.isOpen ? "terminal.fill" : "terminal")
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help("Toggle terminal")
    }

    private var searchButton: some View {
        Button {
            terminal.close()
            showingSearch.toggle()
        } label: {
            Label("Search", systemImage: "magnifyingglass")
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(agent == nil)
        .help("Search thread")
        .keyboardShortcut("f", modifiers: .command)
    }

    private var surfacePicker: some View {
        Picker("Surface", selection: $stage.surface) {
            Text("Slate").tag(StageSurface.slate)
            Text("Black").tag(StageSurface.black)
        }
    }
}

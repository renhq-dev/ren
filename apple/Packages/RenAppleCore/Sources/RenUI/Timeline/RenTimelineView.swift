import RenDesign
import RenProtocol
import RenState
import SwiftUI

public struct RenTimelineView: View {
    let coordinator: RenAppCoordinator
    let agentId: AgentId
    let onThread: (HostKey) -> Void
    @Binding private var searching: Bool
    @Environment(\.renTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduced
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    #endif

    private var isCompact: Bool {
        #if os(iOS)
        sizeClass == .compact
        #else
        false
        #endif
    }

    public init(coordinator: RenAppCoordinator, agentId: AgentId, searching: Binding<Bool>,
                onThread: @escaping (HostKey) -> Void) {
        self.coordinator = coordinator
        self.agentId = agentId
        self.onThread = onThread
        _searching = searching
    }

    private var store: TimelineStore { coordinator.timeline }
    private var serverURL: String { coordinator.connection.serverURL }

    private func draft(_ text: String) {
        guard coordinator.stage.presented == agentId else { return }
        coordinator.stage.visual = nil
        if case .copyToClipboard(let value) = coordinator.composer.appendVisualDraft(text) {
            TimelineClipboard.copy(value)
            coordinator.stage.notify("Copied to clipboard")
        }
    }

    private var actions: TimelineActions {
        TimelineActions(serverURL: serverURL, thread: onThread,
                        toggle: { store.toggleSteps($0, for: agentId) },
                        visual: { coordinator.stage.visual = $0 }, draft: draft,
                        follow: { store.followBottom($0, for: agentId) },
                        older: { done in
                            Task {
                                defer { done() }
                                guard coordinator.stage.presented == agentId else { return }
                                do { try await coordinator.loadOlder() }
                                catch { coordinator.stage.notify("Couldn’t load earlier messages") }
                            }
                        })
    }

    public var body: some View {
        let state = store.state(for: agentId)
        @Bindable var stage = coordinator.stage
        GeometryReader { readingArea in
            let wideNarrow = !isCompact && readingArea.size.width < RenLayout.readingColumnMaxWidth + 420
            let searchTop: CGFloat = !isCompact && readingArea.size.width < 840 ? 60 : 12
            let restTop: CGFloat = isCompact ? 0 : (wideNarrow ? 48 : 8)
            let searchInset: CGFloat = searching ? RenLayout.minTouchTarget + searchTop + 12 : 0
            GeometryReader { viewport in
                let frame = viewport.frame(in: .named("readingArea"))
                let safeTop = max(0, -frame.minY)
                NativeTimeline(state: state, actions: actions, size: viewport.size,
                               top: safeTop + max(restTop, searchInset),
                               bottom: max(0, frame.maxY - readingArea.size.height) + 24,
                               theme: theme, reduced: reduced)
                    .frame(width: viewport.size.width, height: viewport.size.height)
                    .id(Identity(agent: agentId, server: serverURL, epoch: state.timeline.epoch, theme: theme))
                    .overlay(alignment: .top) {
                        if !isCompact {
                            RenTopEdgeFade().frame(height: max(64, safeTop + 56))
                        }
                    }
            }
            .ignoresSafeArea(.container, edges: .vertical)
            .coordinateSpace(name: "readingArea")
            .overlay(alignment: .bottom) {
                if !state.isFollowingBottom {
                    JumpToLatestPill {
                        store.search("", for: agentId)
                        searching = false
                        store.jumpToBottom(for: agentId)
                    }
                    .padding(.bottom, 12)
                }
            }
            .overlay(alignment: .top) {
                if searching {
                    TimelineSearchBar(state: state, query: { store.search($0, for: agentId) },
                                      move: { store.moveMatch(backward: $0, for: agentId) },
                                      close: { searching = false })
                        .padding(.horizontal, 12)
                        .padding(.top, searchTop)
                } else if state.loadingOlder {
                    ProgressView().padding(.top, 12)
                }
            }
        }
        .background(theme.palette.bgCanvas)
        .onChange(of: searching) { _, active in
            if !active { store.search("", for: agentId) }
        }
        .sheet(isPresented: Binding(get: { stage.visual != nil }, set: { if !$0 { stage.visual = nil } })) {
            if let descriptor = stage.visual {
                VisualModalSheet(serverURL: serverURL, descriptor: descriptor, draft: draft)
            }
        }
    }

    private struct Identity: Hashable {
        let agent: AgentId
        let server: String
        let epoch: String?
        let theme: RenTheme
    }
}

@MainActor
struct NativeTimeline {
    let state: TimelineState
    let actions: TimelineActions
    let size: CGSize
    let top: CGFloat
    let bottom: CGFloat
    let theme: RenTheme
    let reduced: Bool
}

struct TimelineSearchBar: View {
    let state: TimelineState
    let query: (String) -> Void
    let move: (Bool) -> Void
    let close: () -> Void
    @FocusState private var focused: Bool
    @Environment(\.renPalette) private var palette

    var body: some View {
        let matches = state.matches
        let ordinal = state.currentMatch.flatMap(matches.firstIndex).map { $0 + 1 } ?? 0
        RenGlassPill {
            TextField("Find in thread", text: Binding(get: { state.searchQuery }, set: { query($0) }))
                .textFieldStyle(.plain)
                .focused($focused)
                .onSubmit { move(false) }
                .onAppear { focused = true }
            Text("\(ordinal)/\(matches.count)")
                .font(RenTypography.metrics)
                .foregroundStyle(palette.textSecondary)
                .lineLimit(1)
                .fixedSize()
            RenButton("Previous match", icon: .up) { move(true) }.disabled(matches.isEmpty)
            RenButton("Next match", icon: .down) { move(false) }.disabled(matches.isEmpty)
            RenButton("Close search", icon: .dismiss, action: close).keyboardShortcut(.cancelAction)
        }
        .frame(maxWidth: 420)
    }
}

struct JumpToLatestPill: View {
    let jump: () -> Void

    var body: some View {
        Button(action: jump) {
            RenGlassPill {
                RenIcon(.down)
                Text("Latest").padding(.leading, 6)
            }
        }
        .buttonStyle(.plain)
    }
}

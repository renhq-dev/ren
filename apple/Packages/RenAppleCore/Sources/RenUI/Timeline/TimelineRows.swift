import RenDesign
import RenMarkdown
import RenProtocol
import RenState
import SwiftUI

enum TimelineCellKind: String, CaseIterable {
    case text, code, media, visual, steps, notice
}

extension TimelineDisplayItem {
    var kind: TimelineCellKind {
        switch self {
        case .steps: return .steps
        case .entry: return .notice
        case .markdown(_, let block, _):
            switch block.kind {
            case .visual: return .visual
            case .image, .video: return .media
            case .codeBlock: return .code
            default: return .text
            }
        }
    }

    func sameContent(as other: Self) -> Bool {
        guard id == other.id else { return false }
        switch (self, other) {
        case let (.markdown(_, lhs, settled), .markdown(_, rhs, finished)):
            return lhs == rhs && (settled == finished || kind == .visual || kind == .media)
        case let (.entry(lhs), .entry(rhs)):
            return lhs.item.fields == rhs.item.fields
        case let (.steps(lhs), .steps(rhs)):
            return lhs.isExpanded == rhs.isExpanded && lhs.entries.elementsEqual(rhs.entries) {
                $0.id == $1.id && $0.item.fields == $1.item.fields
            }
        default: return false
        }
    }

    var gap: CGFloat {
        switch self {
        case .entry(let row) where row.item.type == .user: 32
        case .steps: 4
        case .markdown(_, let block, _) where block.listIndent > 0: 4
        default: 12
        }
    }
}

@MainActor
struct TimelineActions {
    let serverURL: String
    let thread: (HostKey) -> Void
    let toggle: (Int) -> Void
    let visual: (VisualDescriptor) -> Void
    let draft: (String) -> Void
    let follow: (Bool) -> Void
    let older: (@escaping @MainActor () -> Void) -> Void
}

@MainActor
struct TimelineRow {
    let item: TimelineDisplayItem
    let width: CGFloat
    let theme: RenTheme
    let presentation: TextPresentation?
    var bodyHeight: CGFloat
    var height: CGFloat { item.gap + bodyHeight }
    var id: TimelineDisplayItem.ID { item.id }

    init(_ item: TimelineDisplayItem, width: CGFloat, theme: RenTheme, serverURL: String = "",
         measuredHeight: CGFloat? = nil) {
        self.item = item
        self.width = width
        self.theme = theme
        switch item {
        case .markdown(_, let block, _) where item.kind == .text || item.kind == .code:
            let code = item.kind == .code
            let text = TextPresentation(block, width: max(1, width - (code ? 32 : 0)), palette: theme.palette)
            presentation = text
            bodyHeight = text.height + (code ? RenLayout.minTouchTarget + 16 : 0)
        case .markdown(_, let block, _):
            presentation = nil
            switch block.kind {
            case .visual:
                bodyHeight = measuredHeight ?? 244
            case .image(_, let src), .video(_, let src):
                bodyHeight = TimelineMediaCache.shared.cachedHeight(serverURL: serverURL, source: src, width: width)
                    ?? measuredHeight
                    ?? min(360, width * 0.5625)
            default:
                bodyHeight = min(360, width * 0.5625)
            }
        case .steps(let group) where !group.isExpanded:
            presentation = nil
            bodyHeight = RenLayout.minTouchTarget
        default:
            presentation = nil
            bodyHeight = 0
        }
    }
}

struct TimelineCell: View {
    let row: TimelineRow
    let actions: TimelineActions
    let resize: (CGFloat) -> Void
    var matched: Bool
    private var palette: RenPalette { row.theme.palette }

    var body: some View {
        content
            .frame(width: row.width, alignment: .leading)
            .font(RenTypography.body)
            .foregroundStyle(palette.textPrimary)
            .background(matched ? palette.softFill(palette.accent) : .clear, in: RoundedRectangle(cornerRadius: 10))
            .padding(.top, row.item.gap)
            .frame(maxWidth: .infinity, alignment: .top)
            .environment(\.renTheme, row.theme)
            .environment(\.colorScheme, .dark)
            .id(row.id)
    }

    @ViewBuilder private var content: some View {
        switch row.item {
        case .steps(let group):
            StepsGroupCell(group: group) { actions.toggle(group.id) }
        case .entry(let entry):
            ChecklistAndNoticeCells(item: entry.item, serverURL: actions.serverURL, width: row.width)
        case .markdown(_, let block, let settled):
            switch block.kind {
            case .visual(let title, let path):
                visual(VisualDescriptor(title: title, path: path))
            case .image(let caption, let src), .video(let caption, let src):
                let media = TimelineMedia(source: src, caption: caption, video: isVideo(block))
                MediaCell(media: media, serverURL: actions.serverURL, width: row.width, resize: resize)
                    .frame(width: row.width, alignment: .leading)
                    .frame(maxHeight: .infinity, alignment: .top)
                    .id(src)
            default:
                if let presentation = row.presentation {
                    let text = TextBlockCell(presentation: presentation,
                                             background: row.item.kind == .code ? palette.bgSurface : palette.bgCanvas,
                                             streaming: !settled, onThread: actions.thread)
                    if case .codeBlock(let language) = block.kind {
                        CodeWell(language: language, code: block.text, content: text)
                    } else if presentation.width > row.width {
                        ScrollView(.horizontal) {
                            text.frame(width: presentation.width, height: presentation.height)
                        }
                        .frame(height: presentation.height)
                    } else {
                        text.frame(width: row.width, height: presentation.height)
                            .overlay(alignment: .leading) {
                                if case .quote = block.kind {
                                    Capsule().fill(palette.borderControl).frame(width: 3)
                                }
                            }
                    }
                }
            }
        }
    }

    private func isVideo(_ block: MarkdownBlock) -> Bool {
        if case .video = block.kind { return true }
        return false
    }

    private struct VisualKey: Hashable {
        let path: String
        let theme: RenTheme
    }

    private func visual(_ descriptor: VisualDescriptor) -> some View {
        VStack(spacing: 0) {
            Button { actions.visual(descriptor) } label: {
                HStack(spacing: 8) {
                    RenIcon(.visual)
                    Text(descriptor.title).lineLimit(1)
                    Spacer()
                    RenIcon(.expand)
                }
                .font(RenTypography.button)
                .foregroundStyle(palette.textSecondary)
                .padding(.horizontal, 16)
                .frame(height: RenLayout.minTouchTarget)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            VisualDocumentView(serverURL: actions.serverURL, descriptor: descriptor, mode: .inline,
                               height: { resize($0 + RenLayout.minTouchTarget) }, draft: actions.draft)
                .frame(maxHeight: .infinity)
                .id(VisualKey(path: descriptor.path, theme: row.theme))
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(palette.bgRaised)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(palette.textMuted.opacity(0.14)))
    }
}

@MainActor
struct TimelineAnchor {
    struct Entry {
        let id: TimelineDisplayItem.ID
        let firstEntryId: Int
        let entryIds: Set<Int>
        let minY: CGFloat
        let height: CGFloat
        let isSteps: Bool
    }

    let entries: [Entry]
    let scrollY: CGFloat

    init(rows: [TimelineRow], startingAt first: Int, scrollY: CGFloat, offset: (Int) -> CGFloat) {
        self.scrollY = scrollY
        guard !rows.isEmpty else {
            entries = []
            return
        }
        let start = min(max(0, first), rows.count - 1)
        let end = min(rows.count, start + 16)
        entries = (start..<end).map { index in
            let row = rows[index]
            let item = row.item
            switch item {
            case .markdown(let entryId, _, _):
                return Entry(id: item.id, firstEntryId: entryId, entryIds: [entryId], minY: offset(index),
                             height: row.height, isSteps: false)
            case .entry(let entry):
                return Entry(id: item.id, firstEntryId: entry.id, entryIds: [entry.id], minY: offset(index),
                             height: row.height, isSteps: false)
            case .steps(let group):
                return Entry(id: item.id, firstEntryId: group.entries.first?.id ?? group.id,
                             entryIds: Set(group.entries.map(\.id)), minY: offset(index),
                             height: row.height, isSteps: true)
            }
        }
    }

    func targetOffset(in rows: [TimelineRow], topInset: CGFloat, bottomOffset: CGFloat,
                      offset: (Int) -> CGFloat) -> CGFloat? {
        let clamp: (CGFloat) -> CGFloat = { min(bottomOffset, max(-topInset, $0)) }
        for candidate in entries {
            if let index = rows.firstIndex(where: { $0.id == candidate.id }) {
                if candidate.isSteps, case .steps(let group) = rows[index].item,
                   group.entries.first?.id != candidate.firstEntryId {
                    continue
                }
                return clamp(offset(index) + scrollY - candidate.minY)
            }
        }
        for candidate in entries {
            if let index = rows.firstIndex(where: { row in
                switch row.item {
                case .steps(let group): group.entries.contains { candidate.entryIds.contains($0.id) }
                case .markdown(let entryId, _, _): candidate.entryIds.contains(entryId)
                case .entry(let entry): candidate.entryIds.contains(entry.id)
                }
            }) {
                var growth: CGFloat = 0
                if candidate.isSteps, case .steps(let group) = rows[index].item, group.isExpanded {
                    growth = max(0, rows[index].height - candidate.height)
                }
                return clamp(offset(index) + growth + scrollY - candidate.minY)
            }
        }
        return nil
    }

    static func shouldAnchorResize(kind: TimelineCellKind, frame: CGRect, topEdge: CGFloat) -> Bool {
        switch kind {
        case .media, .visual: frame.minY < topEdge
        default: frame.maxY <= topEdge
        }
    }

    static func batchAnchorDelta(_ changes: [(kind: TimelineCellKind, frame: CGRect, newHeight: CGFloat)],
                                 topEdge: CGFloat) -> CGFloat {
        changes.reduce(0) { total, item in
            let delta = item.newHeight - item.frame.height
            guard delta != 0, shouldAnchorResize(kind: item.kind, frame: item.frame, topEdge: topEdge) else {
                return total
            }
            return total + delta
        }
    }

    static func adjustedOffset(originalY: CGFloat, delta: CGFloat, topInset: CGFloat, bottomOffset: CGFloat) -> CGFloat {
        min(bottomOffset, max(-topInset, originalY + delta))
    }
}

@MainActor
final class TimelineRows {
    struct Changes {
        var reset = false
        var update = IndexSet()
        var replace = IndexSet()
        var insert = IndexSet()
        var delete = IndexSet()
        var jump = false
        var target: Int?
    }

    private(set) var rows = [TimelineRow]()
    private(set) var match: TimelineDisplayItem.ID?
    private(set) var following = true
    private var revision: Int?
    private var jumpSignal = 0
    private var width: CGFloat = 0
    private var theme: RenTheme?
    private var hasOlder = false
    private var loadingOlder = false
    private var pendingOlder = false
    private var measuredHeights: [TimelineDisplayItem.ID: (width: CGFloat, height: CGFloat)] = [:]
    private var canLoadOlder: Bool { hasOlder && !loadingOlder && !pendingOlder }
    var actions: TimelineActions
    var resize: ((Int, CGFloat) -> Void)?

    init(actions: TimelineActions) {
        self.actions = actions
    }

    func willReset(for state: TimelineState, containerWidth: CGFloat, theme: RenTheme) -> Bool {
        let nextWidth = max(1, min(containerWidth - 28, RenLayout.readingColumnMaxWidth))
        let count = min(rows.count, state.items.count)
        return width != nextWidth || self.theme != theme || rows.isEmpty || (count > 0 && rows[0].id != state.items[0].id)
    }

    @discardableResult
    func scrolled(toBottom: Bool, nearTop: Bool, atTop: Bool = false) -> Bool {
        let loading = nearTop && canLoadOlder
        let nextFollowing = (loading || ((loadingOlder || pendingOlder) && atTop)) ? false : toBottom
        if following != nextFollowing {
            following = nextFollowing
            actions.follow(nextFollowing)
        }
        if loading {
            pendingOlder = true
            actions.older { [weak self] in
                self?.pendingOlder = false
            }
            return true
        }
        return false
    }

    func cell(_ index: Int) -> TimelineCell {
        let row = rows[index]
        return TimelineCell(row: row, actions: actions, resize: { [weak self] height in
            guard let self, self.width == row.width,
                  let index = self.rows.firstIndex(where: { $0.id == row.id }),
                  self.rows[index].item.sameContent(as: row.item), self.rows[index].bodyHeight != height else { return }
            self.measuredHeights[row.id] = (row.width, height)
            self.rows[index].bodyHeight = height
            self.resize?(index, self.rows[index].height)
        }, matched: match == row.id)
    }

    func apply(_ state: TimelineState, containerWidth: CGFloat, theme: RenTheme) -> Changes? {
        let nextWidth = max(1, min(containerWidth - 28, RenLayout.readingColumnMaxWidth))
        hasOlder = state.timeline.hasOlder
        loadingOlder = state.loadingOlder
        if state.loadingOlder || !state.timeline.hasOlder || revision != state.revision {
            pendingOlder = false
        }
        following = state.isFollowingBottom
        var changes = Changes()
        changes.jump = revision != nil && state.isFollowingBottom && jumpSignal != state.jumpToBottomSignal
        let resized = width != nextWidth
        let themeChanged = self.theme != theme
        guard resized || themeChanged || revision != state.revision || changes.jump || match != state.currentMatch else { return nil }
        let oldMatch = match
        match = state.currentMatch
        if match != oldMatch, let match {
            changes.target = state.items.firstIndex { $0.id == match }
        }
        jumpSignal = state.jumpToBottomSignal
        revision = state.revision
        width = nextWidth
        self.theme = theme

        let count = min(rows.count, state.items.count)
        changes.reset = resized || themeChanged || rows.isEmpty || (count > 0 && rows[0].id != state.items[0].id)
        var reusable: [TimelineDisplayItem.ID: TimelineRow] = [:]
        if changes.reset {
            if !resized && !themeChanged {
                reusable = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
            }
            rows.removeAll(keepingCapacity: true)
        } else {
            for index in 0..<count {
                let item = state.items[index]
                let old = rows[index]
                if !old.item.sameContent(as: item) {
                    if old.id != item.id || old.item.kind != item.kind {
                        changes.replace.insert(index)
                    } else {
                        changes.update.insert(index)
                    }
                    rows[index] = make(item, theme)
                } else if oldMatch != match && (old.id == oldMatch || old.id == match) {
                    changes.update.insert(index)
                }
            }
            if rows.count > count {
                changes.delete = IndexSet(count..<rows.count)
                rows.removeLast(rows.count - count)
            }
        }
        changes.insert = IndexSet(rows.count..<state.items.count)
        for item in state.items.dropFirst(rows.count) {
            if item.kind != .media, let existing = reusable[item.id], existing.item.sameContent(as: item) {
                rows.append(existing)
            } else {
                rows.append(make(item, theme))
            }
        }
        if !measuredHeights.isEmpty {
            let liveIds = Set(rows.map(\.id))
            measuredHeights = measuredHeights.filter { liveIds.contains($0.key) }
        }
        return changes
    }

    private func make(_ item: TimelineDisplayItem, _ theme: RenTheme) -> TimelineRow {
        let cachedHeight = measuredHeights[item.id].flatMap { $0.width == width ? $0.height : nil }
        var row = TimelineRow(item, width: width, theme: theme, serverURL: actions.serverURL,
                              measuredHeight: cachedHeight)
        if row.bodyHeight == 0 {
            let view = TimelineCell(row: row, actions: actions, resize: { _ in }, matched: false)
            #if os(iOS)
            let size = UIHostingController(rootView: view).sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
            #else
            let size = NSHostingView(rootView: view.frame(width: width)).fittingSize
            #endif
            row.bodyHeight = max(1, ceil(size.height) - item.gap)
        }
        return row
    }
}

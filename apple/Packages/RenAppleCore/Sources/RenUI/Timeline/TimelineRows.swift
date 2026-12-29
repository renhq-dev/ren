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
    let older: () -> Void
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

    init(_ item: TimelineDisplayItem, width: CGFloat, theme: RenTheme) {
        self.item = item
        self.width = width
        self.theme = theme
        switch item {
        case .markdown(_, let block, _) where item.kind == .text || item.kind == .code:
            let code = item.kind == .code
            let text = TextPresentation(block, width: max(1, width - (code ? 32 : 0)), palette: theme.palette)
            presentation = text
            bodyHeight = text.height + (code ? RenLayout.minTouchTarget + 16 : 0)
        case .markdown:
            presentation = nil
            bodyHeight = item.kind == .visual ? 244 : min(360, width * 0.5625)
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
            ChecklistAndNoticeCells(item: entry.item)
        case .markdown(_, let block, let settled):
            switch block.kind {
            case .visual(let title, let path):
                visual(VisualDescriptor(title: title, path: path))
            case .image(let caption, let src), .video(let caption, let src):
                let media = TimelineMedia(source: src, caption: caption, video: isVideo(block))
                MediaCell(media: media, serverURL: actions.serverURL, width: row.width, resize: resize)
                    .frame(width: row.width, height: row.bodyHeight, alignment: .leading)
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
                .frame(height: max(1, row.bodyHeight - RenLayout.minTouchTarget))
                .id(descriptor.path)
        }
        .background(palette.bgRaised)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(palette.textMuted.opacity(0.14)))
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
    private var canLoadOlder = false
    var actions: TimelineActions
    var resize: ((Int, CGFloat) -> Void)?

    init(actions: TimelineActions) {
        self.actions = actions
    }

    @discardableResult
    func scrolled(toBottom: Bool, nearTop: Bool) -> Bool {
        if following != toBottom {
            following = toBottom
            actions.follow(toBottom)
        }
        if nearTop && canLoadOlder {
            canLoadOlder = false
            actions.older()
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
            self.rows[index].bodyHeight = height
            self.resize?(index, self.rows[index].height)
        }, matched: match == row.id)
    }

    func apply(_ state: TimelineState, containerWidth: CGFloat, theme: RenTheme) -> Changes? {
        let nextWidth = max(1, min(containerWidth - 28, RenLayout.readingColumnMaxWidth))
        canLoadOlder = state.timeline.hasOlder && !state.loadingOlder
        following = state.isFollowingBottom
        var changes = Changes()
        changes.jump = revision != nil && state.isFollowingBottom && jumpSignal != state.jumpToBottomSignal
        let resized = width != nextWidth
        guard resized || revision != state.revision || changes.jump || match != state.currentMatch else { return nil }
        let oldMatch = match
        match = state.currentMatch
        if match != oldMatch, let match {
            changes.target = state.items.firstIndex { $0.id == match }
        }
        jumpSignal = state.jumpToBottomSignal
        revision = state.revision
        width = nextWidth

        let count = min(rows.count, state.items.count)
        changes.reset = resized || rows.isEmpty || (count > 0 && rows[0].id != state.items[0].id)
        if changes.reset {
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
        for item in state.items.dropFirst(rows.count) { rows.append(make(item, theme)) }
        return changes
    }

    private func make(_ item: TimelineDisplayItem, _ theme: RenTheme) -> TimelineRow {
        var row = TimelineRow(item, width: width, theme: theme)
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

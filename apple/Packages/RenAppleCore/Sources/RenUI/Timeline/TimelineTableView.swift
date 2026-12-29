#if os(macOS)
import AppKit
import SwiftUI

private final class TimelineTableCell: NSTableCellView {
    private var pending: TimelineCell?
    private var host: NSHostingView<TimelineCell>?

    override func prepareForReuse() {
        super.prepareForReuse()
        pending = nil
        host?.removeFromSuperview()
        host = nil
    }

    func display(_ cell: TimelineCell) {
        pending = cell
        needsLayout = true
    }

    override func layout() {
        super.layout()
        guard let cell = pending else { return }
        pending = nil
        if let host {
            host.rootView = cell
        } else {
            let host = NSHostingView(rootView: cell)
            host.sizingOptions = []
            host.frame = bounds
            host.autoresizingMask = [.width, .height]
            addSubview(host)
            self.host = host
        }
    }
}

extension NativeTimeline: NSViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator(actions: actions) }

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSScrollView(frame: CGRect(origin: .zero, size: size))
        let table = context.coordinator.table
        let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("Timeline"))
        column.minWidth = 0
        column.resizingMask = .autoresizingMask
        table.addTableColumn(column)
        table.columnAutoresizingStyle = .uniformColumnAutoresizingStyle
        table.autoresizingMask = [.width]
        table.headerView = nil
        table.backgroundColor = .clear
        table.style = .plain
        table.intercellSpacing = .zero
        table.selectionHighlightStyle = .none
        table.usesAutomaticRowHeights = false
        table.dataSource = context.coordinator
        table.delegate = context.coordinator
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        scroll.automaticallyAdjustsContentInsets = false
        scroll.documentView = table
        context.coordinator.attach(scroll)
        return scroll
    }

    func updateNSView(_ view: NSScrollView, context: Context) {
        context.coordinator.apply(self, view)
    }

    static func dismantleNSView(_ view: NSScrollView, coordinator: Coordinator) {
        coordinator.chase.cancel()
        NotificationCenter.default.removeObserver(coordinator)
    }

    @MainActor final class Coordinator: NSObject, NSTableViewDataSource, NSTableViewDelegate {
        let table = NSTableView()
        let rows: TimelineRows
        let chase = BottomChase()
        private weak var scroll: NSScrollView?
        private var scrolling = false
        private var updating = false
        private var olderArmed = true
        private var lastOrigin: CGFloat = 0
        private var lastScrollY: CGFloat?
        private var reduced = false
        private var size = CGSize.zero

        init(actions: TimelineActions) {
            rows = TimelineRows(actions: actions)
            super.init()
            rows.resize = { [weak self] index, height in
                guard let self, let scroll = self.scroll else { return }
                self.updating = true
                defer { self.finishUpdate(scroll) }
                let rect = self.table.rect(ofRow: index)
                let delta = height - rect.height
                guard delta != 0 else { return }
                let y = scroll.contentView.bounds.minY
                let topEdge = y + scroll.contentInsets.top
                let anchorAbove = !self.rows.following
                    && TimelineAnchor.shouldAnchorResize(kind: self.rows.rows[index].item.kind, frame: rect, topEdge: topEdge)
                self.changeHeights(IndexSet(integer: index))
                self.refresh(index)
                if anchorAbove {
                    let targetY = TimelineAnchor.adjustedOffset(originalY: y, delta: delta,
                                                                topInset: scroll.contentInsets.top,
                                                                bottomOffset: self.bottom(scroll))
                    self.move(scroll, to: targetY)
                } else if self.rows.following {
                    self.follow(scroll, immediate: true)
                }
            }
        }

        func attach(_ scroll: NSScrollView) {
            self.scroll = scroll
            scroll.contentView.postsBoundsChangedNotifications = true
            let center = NotificationCenter.default
            center.addObserver(self, selector: #selector(boundsChanged), name: NSView.boundsDidChangeNotification,
                               object: scroll.contentView)
            center.addObserver(self, selector: #selector(begin), name: NSScrollView.willStartLiveScrollNotification, object: scroll)
            center.addObserver(self, selector: #selector(sync), name: NSScrollView.didLiveScrollNotification, object: scroll)
            center.addObserver(self, selector: #selector(end), name: NSScrollView.didEndLiveScrollNotification, object: scroll)
        }

        @objc private func boundsChanged() {
            guard let scroll, !updating, !scrolling, lastOrigin != scroll.contentView.bounds.minY else { return }
            lastOrigin = scroll.contentView.bounds.minY
            chase.cancel()
            sync()
        }

        private func finishUpdate(_ scroll: NSScrollView) {
            lastOrigin = scroll.contentView.bounds.minY
            lastScrollY = lastOrigin
            updating = false
        }

        @objc private func begin() {
            scrolling = true
            olderArmed = true
            lastScrollY = scroll?.contentView.bounds.minY
            chase.cancel()
        }

        @objc private func end() {
            scrolling = false
            sync()
        }

        @objc private func sync() {
            guard !updating, let scroll else { return }
            let y = scroll.contentView.bounds.minY
            let topOffset = y + scroll.contentInsets.top
            let movingUp = lastScrollY.map { y < $0 } ?? false
            lastScrollY = y
            let atTop = topOffset < 80
            let nearTop = olderArmed && atTop && (movingUp || topOffset <= 0)
            if rows.scrolled(toBottom: bottom(scroll) - y < 24, nearTop: nearTop, atTop: atTop) {
                olderArmed = false
            }
        }

        func apply(_ input: NativeTimeline, _ scroll: NSScrollView) {
            guard input.size.width > 0, input.size.height > 0 else { return }
            updating = true
            defer { finishUpdate(scroll) }
            let resized = size != input.size || scroll.contentInsets.top != input.top || scroll.contentInsets.bottom != input.bottom
            if resized {
                scroll.contentInsets = NSEdgeInsets(top: input.top, left: 0, bottom: input.bottom, right: 0)
            }
            size = input.size
            reduced = input.reduced
            rows.actions = input.actions
            let anchor: TimelineAnchor?
            if !input.state.isFollowingBottom && rows.willReset(for: input.state, containerWidth: size.width) {
                let y = scroll.contentView.bounds.minY
                let first = table.rows(in: scroll.documentVisibleRect).location
                anchor = TimelineAnchor(rows: rows.rows, startingAt: first, scrollY: y) { table.rect(ofRow: $0).minY }
            } else {
                anchor = nil
            }
            guard let changes = rows.apply(input.state, containerWidth: size.width, theme: input.theme) else {
                if resized || reduced { follow(scroll, immediate: true) }
                return
            }
            if changes.reset {
                table.tableColumns[0].width = size.width
                table.reloadData()
                if !rows.following,
                   let targetY = anchor?.targetOffset(in: rows.rows, topInset: scroll.contentInsets.top,
                                                      bottomOffset: bottom(scroll),
                                                      offset: { table.rect(ofRow: $0).minY }) {
                    move(scroll, to: targetY)
                }
                if !scrolling { olderArmed = true }
            } else {
                if !changes.delete.isEmpty { table.removeRows(at: changes.delete, withAnimation: []) }
                if !changes.insert.isEmpty { table.insertRows(at: changes.insert, withAnimation: []) }
                if !changes.replace.isEmpty {
                    table.reloadData(forRowIndexes: changes.replace, columnIndexes: IndexSet(integer: 0))
                }
                let resizedRows = changes.update.union(changes.replace).filter {
                    table.rect(ofRow: $0).height != rows.rows[$0].height
                }
                let yBefore = scroll.contentView.bounds.minY
                let topEdge = yBefore + scroll.contentInsets.top
                var anchorDelta: CGFloat = 0
                if !rows.following {
                    for index in resizedRows.sorted() {
                        let rect = table.rect(ofRow: index)
                        if TimelineAnchor.shouldAnchorResize(kind: rows.rows[index].item.kind, frame: rect, topEdge: topEdge) {
                            anchorDelta += rows.rows[index].height - rect.height
                        }
                    }
                }
                changeHeights(IndexSet(resizedRows))
                for index in changes.update { refresh(index) }
                if anchorDelta != 0 {
                    let targetY = TimelineAnchor.adjustedOffset(originalY: yBefore, delta: anchorDelta,
                                                                topInset: scroll.contentInsets.top,
                                                                bottomOffset: bottom(scroll))
                    move(scroll, to: targetY)
                }
            }
            if let index = changes.target {
                chase.cancel()
                let center = table.rect(ofRow: index).midY - (scroll.contentView.bounds.height + input.top - input.bottom) / 2
                move(scroll, to: min(bottom(scroll), max(-input.top, center)))
                Task { @MainActor [weak self] in self?.rows.scrolled(toBottom: false, nearTop: false) }
            } else if changes.jump, rows.following {
                chase.cancel()
                move(scroll, to: bottom(scroll))
            } else {
                follow(scroll, immediate: changes.reset || resized)
            }
        }

        private func changeHeights(_ indexes: IndexSet) {
            guard !indexes.isEmpty else { return }
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0
                table.noteHeightOfRows(withIndexesChanged: indexes)
            }
        }

        private func refresh(_ index: Int) {
            let cell = table.view(atColumn: 0, row: index, makeIfNecessary: false) as? TimelineTableCell
            cell?.display(rows.cell(index))
        }

        private func bottom(_ scroll: NSScrollView) -> CGFloat {
            SpringChase.bottomOffset(contentHeight: table.bounds.height, viewport: scroll.contentView.bounds.height,
                                     top: scroll.contentInsets.top, bottom: scroll.contentInsets.bottom)
        }

        private func move(_ scroll: NSScrollView, to y: CGFloat) {
            let previous = updating
            updating = true
            defer {
                lastOrigin = scroll.contentView.bounds.minY
                lastScrollY = lastOrigin
                updating = previous
            }
            scroll.contentView.scroll(to: CGPoint(x: 0, y: y))
            scroll.reflectScrolledClipView(scroll.contentView)
        }

        private func follow(_ scroll: NSScrollView, immediate: Bool = false) {
            guard rows.following, !scrolling else { chase.cancel(); return }
            if immediate || reduced {
                chase.cancel()
                move(scroll, to: bottom(scroll))
            } else if abs(scroll.contentView.bounds.minY - bottom(scroll)) > 0.1 {
                chase.start(in: table) { [weak self, weak scroll] spring, dt in
                    guard let self, let scroll, self.rows.following, !self.scrolling else { return false }
                    let target = self.bottom(scroll)
                    let next = spring.advance(from: scroll.contentView.bounds.minY, to: target, seconds: dt)
                    self.move(scroll, to: next)
                    return next != target
                }
            }
        }

        func numberOfRows(in tableView: NSTableView) -> Int { rows.rows.count }

        func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat {
            rows.rows[row].height
        }

        func tableView(_ tableView: NSTableView, shouldSelectRow row: Int) -> Bool { false }

        func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
            let id = NSUserInterfaceItemIdentifier(rows.rows[row].item.kind.rawValue)
            let cell = tableView.makeView(withIdentifier: id, owner: nil) as? TimelineTableCell ?? TimelineTableCell()
            cell.identifier = id
            cell.display(rows.cell(row))
            return cell
        }
    }
}
#endif

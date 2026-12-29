#if os(iOS)
import SwiftUI
import UIKit

final class TimelineCollectionLayout: UICollectionViewLayout {
    private var frames: [CGRect] = []
    private var width: CGFloat = 0

    override var collectionViewContentSize: CGSize {
        CGSize(width: width, height: frames.last?.maxY ?? 0)
    }

    func reset(_ rows: [TimelineRow], width: CGFloat) {
        self.width = width
        frames.removeAll(keepingCapacity: true)
        append(rows[...])
    }

    func resize(to newWidth: CGFloat) {
        guard newWidth != width else { return }
        let context = UICollectionViewLayoutInvalidationContext()
        context.contentSizeAdjustment.width = newWidth - width
        width = newWidth
        context.invalidateItems(at: collectionView?.indexPathsForVisibleItems ?? [])
        invalidateLayout(with: context)
    }

    func append(_ rows: ArraySlice<TimelineRow>) {
        for row in rows {
            frames.append(CGRect(x: 0, y: frames.last?.maxY ?? 0, width: width, height: row.height))
        }
    }

    func removeLast(_ count: Int) {
        frames.removeLast(count)
    }

    func updateHeight(_ height: CGFloat, at index: Int) {
        let delta = height - frames[index].height
        guard delta != 0 else { return }
        let context = UICollectionViewLayoutInvalidationContext()
        context.contentSizeAdjustment = CGSize(width: 0, height: delta)
        frames[index].size.height = height
        for later in (index + 1)..<frames.count { frames[later].origin.y += delta }
        var affected = collectionView?.indexPathsForVisibleItems.filter { $0.item > index } ?? []
        affected.append(IndexPath(item: index, section: 0))
        context.invalidateItems(at: affected)
        invalidateLayout(with: context)
    }

    func frame(at index: Int) -> CGRect { frames[index] }

    func offset(at index: Int) -> CGFloat { frames[index].minY }

    func firstVisible(at y: CGFloat) -> Int {
        var low = 0
        var high = frames.count
        while low < high {
            let mid = (low + high) / 2
            if frames[mid].maxY <= y { low = mid + 1 } else { high = mid }
        }
        return low
    }

    override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        guard frames.indices.contains(indexPath.item) else { return nil }
        let attributes = UICollectionViewLayoutAttributes(forCellWith: indexPath)
        var frame = frames[indexPath.item]
        frame.size.width = width
        attributes.frame = frame
        return attributes
    }

    override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
        var index = firstVisible(at: rect.minY)
        var result = [UICollectionViewLayoutAttributes]()
        while index < frames.count, frames[index].minY < rect.maxY {
            if let attributes = layoutAttributesForItem(at: IndexPath(item: index, section: 0)) {
                result.append(attributes)
            }
            index += 1
        }
        return result
    }
}

private final class TimelineCollectionView: UICollectionView {
    override var safeAreaInsets: UIEdgeInsets { .zero }
}

private final class TimelineCollectionCell: UICollectionViewCell {
    override var safeAreaInsets: UIEdgeInsets { .zero }

    override init(frame: CGRect) {
        super.init(frame: frame)
        insetsLayoutMarginsFromSafeArea = false
        contentView.insetsLayoutMarginsFromSafeArea = false
    }

    required init?(coder: NSCoder) { nil }

    override func preferredLayoutAttributesFitting(_ attributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
        attributes
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        contentConfiguration = nil
    }

    func display(_ cell: TimelineCell) {
        contentConfiguration = UIHostingConfiguration {
            cell.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).ignoresSafeArea()
        }.margins(.all, 0).minSize(width: 0, height: 0)
    }
}

extension NativeTimeline: UIViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator(actions: actions) }

    func makeUIView(context: Context) -> UICollectionView {
        let coordinator = context.coordinator
        let view = TimelineCollectionView(frame: CGRect(origin: .zero, size: size), collectionViewLayout: coordinator.layout)
        view.backgroundColor = .clear
        view.contentInsetAdjustmentBehavior = .never
        view.automaticallyAdjustsScrollIndicatorInsets = false
        view.insetsLayoutMarginsFromSafeArea = false
        view.keyboardDismissMode = .onDrag
        if #available(iOS 26, *) { view.topEdgeEffect.isHidden = true }
        view.alwaysBounceVertical = true
        view.dataSource = coordinator
        view.delegate = coordinator
        for kind in TimelineCellKind.allCases {
            view.register(TimelineCollectionCell.self, forCellWithReuseIdentifier: kind.rawValue)
        }
        coordinator.view = view
        return view
    }

    func updateUIView(_ view: UICollectionView, context: Context) {
        context.coordinator.apply(self, view)
    }

    static func dismantleUIView(_ view: UICollectionView, coordinator: Coordinator) {
        coordinator.chase.cancel()
    }

    final class Coordinator: NSObject, UICollectionViewDataSource, UICollectionViewDelegate {
        let layout = TimelineCollectionLayout()
        let rows: TimelineRows
        let chase = BottomChase()
        weak var view: UICollectionView?
        private var programmaticScroll = false
        private var olderArmed = true
        private var lastScrollY: CGFloat?
        private var reduced = false
        private var size = CGSize.zero

        init(actions: TimelineActions) {
            rows = TimelineRows(actions: actions)
            super.init()
            rows.resize = { [weak self] index, height in
                guard let self, let view = self.view else { return }
                var shifted = false
                UIView.performWithoutAnimation {
                    self.programmaticScroll = true
                    defer {
                        self.lastScrollY = view.contentOffset.y
                        self.programmaticScroll = false
                    }
                    let originalY = view.contentOffset.y
                    let frame = self.layout.frame(at: index)
                    let delta = height - frame.height
                    guard delta != 0 else { return }
                    let topEdge = originalY + view.adjustedContentInset.top
                    let anchorAbove = !self.rows.following
                        && TimelineAnchor.shouldAnchorResize(kind: self.rows.rows[index].item.kind, frame: frame, topEdge: topEdge)
                    self.layout.updateHeight(height, at: index)
                    self.refresh(index, view)
                    view.layoutIfNeeded()
                    if anchorAbove {
                        let targetY = TimelineAnchor.adjustedOffset(originalY: originalY, delta: delta,
                                                                    topInset: view.adjustedContentInset.top,
                                                                    bottomOffset: self.bottom(view))
                        view.contentOffset = CGPoint(x: 0, y: targetY)
                        view.layoutIfNeeded()
                        shifted = true
                    }
                }
                if !shifted && self.rows.following {
                    self.follow(view, immediate: true)
                }
            }
        }

        func apply(_ input: NativeTimeline, _ view: UICollectionView) {
            guard input.size.width > 0, input.size.height > 0 else { return }
            let insets = UIEdgeInsets(top: input.top, left: 0, bottom: input.bottom, right: 0)
            let resized = size != input.size || view.contentInset != insets
            if view.contentInset != insets {
                view.contentInset = insets
                view.verticalScrollIndicatorInsets = insets
            }
            if view.bounds.size != input.size { view.bounds.size = input.size }
            size = input.size
            layout.resize(to: size.width)
            reduced = input.reduced
            rows.actions = input.actions
            let anchor: TimelineAnchor?
            if !input.state.isFollowingBottom && rows.willReset(for: input.state, containerWidth: size.width) {
                let topEdge = view.contentOffset.y + view.adjustedContentInset.top
                let first = layout.firstVisible(at: max(0, topEdge))
                anchor = TimelineAnchor(rows: rows.rows, startingAt: first, scrollY: view.contentOffset.y, offset: layout.offset(at:))
            } else {
                anchor = nil
            }
            guard let changes = rows.apply(input.state, containerWidth: size.width, theme: input.theme) else {
                if resized || reduced || !chase.isRunning { follow(view, immediate: true) }
                return
            }
            UIView.performWithoutAnimation {
                if changes.reset {
                    programmaticScroll = true
                    defer {
                        lastScrollY = view.contentOffset.y
                        programmaticScroll = false
                    }
                    layout.reset(rows.rows, width: size.width)
                    view.reloadData()
                    view.layoutIfNeeded()
                    if !rows.following,
                       let targetY = anchor?.targetOffset(in: rows.rows, topInset: view.adjustedContentInset.top,
                                                          bottomOffset: bottom(view), offset: layout.offset(at:)) {
                        if view.isDragging {
                            view.contentOffset = CGPoint(x: 0, y: targetY)
                        } else {
                            view.setContentOffset(CGPoint(x: 0, y: targetY), animated: false)
                        }
                        view.layoutIfNeeded()
                    }
                } else {
                    applyChanges(changes, view)
                }
            }
            if let index = changes.target {
                chase.cancel()
                programmaticScroll = true
                view.setContentOffset(view.contentOffset, animated: false)
                view.scrollToItem(at: IndexPath(item: index, section: 0), at: .centeredVertically, animated: false)
                programmaticScroll = false
                Task { @MainActor [weak self] in self?.rows.scrolled(toBottom: false, nearTop: false) }
            } else if changes.jump, rows.following {
                chase.cancel()
                move(view, to: bottom(view))
            } else {
                follow(view, immediate: changes.reset || resized)
            }
        }

        private func applyChanges(_ changes: TimelineRows.Changes, _ view: UICollectionView) {
            let paths: (IndexSet) -> [IndexPath] = { $0.map { IndexPath(item: $0, section: 0) } }
            if !changes.insert.isEmpty || !changes.delete.isEmpty || !changes.replace.isEmpty {
                view.performBatchUpdates {
                    layout.removeLast(changes.delete.count)
                    layout.append(rows.rows.suffix(changes.insert.count))
                    view.insertItems(at: paths(changes.insert))
                    view.deleteItems(at: paths(changes.delete))
                    view.reloadItems(at: paths(changes.replace))
                }
            }
            let originalY = view.contentOffset.y
            let topEdge = originalY + view.adjustedContentInset.top
            var anchorDelta: CGFloat = 0
            for index in changes.update.union(changes.replace).sorted() {
                let frame = layout.frame(at: index)
                let delta = rows.rows[index].height - frame.height
                if !rows.following
                    && TimelineAnchor.shouldAnchorResize(kind: rows.rows[index].item.kind, frame: frame,
                                                         topEdge: topEdge + anchorDelta) {
                    anchorDelta += delta
                }
                layout.updateHeight(rows.rows[index].height, at: index)
                if changes.update.contains(index) { refresh(index, view) }
            }
            if anchorDelta != 0 {
                programmaticScroll = true
                defer {
                    lastScrollY = view.contentOffset.y
                    programmaticScroll = false
                }
                view.layoutIfNeeded()
                let targetY = TimelineAnchor.adjustedOffset(originalY: originalY, delta: anchorDelta,
                                                            topInset: view.adjustedContentInset.top,
                                                            bottomOffset: bottom(view))
                view.contentOffset = CGPoint(x: 0, y: targetY)
                view.layoutIfNeeded()
            }
        }

        private func refresh(_ index: Int, _ view: UICollectionView) {
            let cell = view.cellForItem(at: IndexPath(item: index, section: 0)) as? TimelineCollectionCell
            cell?.display(rows.cell(index))
        }

        func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int {
            rows.rows.count
        }

        func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
            let kind = rows.rows[indexPath.item].item.kind
            let cell = collectionView.dequeueReusableCell(withReuseIdentifier: kind.rawValue, for: indexPath)
            (cell as? TimelineCollectionCell)?.display(rows.cell(indexPath.item))
            return cell
        }

        private func interacting(_ view: UIScrollView) -> Bool {
            view.isDragging || view.isTracking || view.isDecelerating
        }

        private func bottom(_ view: UIScrollView) -> CGFloat {
            SpringChase.bottomOffset(contentHeight: layout.collectionViewContentSize.height, viewport: view.bounds.height,
                                     top: view.adjustedContentInset.top, bottom: view.adjustedContentInset.bottom)
        }

        private func move(_ view: UICollectionView, to y: CGFloat) {
            programmaticScroll = true
            defer {
                lastScrollY = view.contentOffset.y
                programmaticScroll = false
            }
            view.setContentOffset(CGPoint(x: 0, y: y), animated: false)
        }

        private func follow(_ view: UICollectionView, immediate: Bool = false) {
            guard rows.following, !interacting(view) else { chase.cancel(); return }
            if immediate || reduced {
                chase.cancel()
                move(view, to: bottom(view))
            } else if abs(bottom(view) - view.contentOffset.y) > 0.1 {
                chase.start(in: view) { [weak self, weak view] spring, dt in
                    guard let self, let view, self.rows.following, !self.interacting(view) else { return false }
                    let target = self.bottom(view)
                    let next = spring.advance(from: view.contentOffset.y, to: target, seconds: dt)
                    self.move(view, to: next)
                    return next != target
                }
            }
        }

        func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
            chase.cancel()
            rows.scrolled(toBottom: false, nearTop: false)
            return true
        }

        func scrollViewDidScrollToTop(_ scrollView: UIScrollView) { sync(scrollView, allowOlder: false) }

        func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
            chase.cancel()
            olderArmed = true
            lastScrollY = scrollView.contentOffset.y
        }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            if interacting(scrollView) { sync(scrollView) }
        }

        func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
            if !decelerate { sync(scrollView) }
        }

        func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { sync(scrollView) }

        private func sync(_ view: UIScrollView, allowOlder: Bool = true) {
            guard !programmaticScroll else { return }
            let y = view.contentOffset.y
            let topOffset = y + view.adjustedContentInset.top
            let movingUp = lastScrollY.map { y < $0 } ?? false
            lastScrollY = y
            let atTop = topOffset < 80
            let nearTop = allowOlder && olderArmed && atTop && (movingUp || topOffset <= 0)
            if rows.scrolled(toBottom: bottom(view) - y < 24, nearTop: nearTop, atTop: atTop) {
                olderArmed = false
            }
        }
    }
}
#endif

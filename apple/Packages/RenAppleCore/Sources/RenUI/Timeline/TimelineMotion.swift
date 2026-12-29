import Foundation
import QuartzCore
#if os(iOS)
import UIKit
#else
import AppKit
#endif

struct SpringChase {
    private(set) var velocity: CGFloat = 0

    static func bottomOffset(contentHeight: CGFloat, viewport: CGFloat, top: CGFloat, bottom: CGFloat) -> CGFloat {
        max(-top, contentHeight + bottom - viewport)
    }

    mutating func advance(from position: CGFloat, to target: CGFloat, seconds: TimeInterval) -> CGFloat {
        let stiffness: CGFloat = 484
        let damping: CGFloat = 44
        let displacement = position - target
        let slope = velocity + damping / 2 * displacement
        let decay = exp(-sqrt(stiffness) * seconds)
        velocity = (velocity - damping / 2 * slope * seconds) * decay
        let next = target + (displacement + slope * seconds) * decay
        if abs(next - target) < 0.25 || (next - target) * displacement <= 0 {
            velocity = 0
            return target
        }
        return next
    }
}

@MainActor
final class BottomChase {
    private var spring = SpringChase()
    private var link: CADisplayLink?
    var isRunning: Bool { link != nil }
    private var tick: ((inout SpringChase, TimeInterval) -> Bool)?

    func start(in view: TimelinePlatformView, tick: @escaping (inout SpringChase, TimeInterval) -> Bool) {
        guard link == nil else { return }
        self.tick = tick
        #if os(iOS)
        let link = CADisplayLink(target: self, selector: #selector(frame))
        #else
        let link = view.displayLink(target: self, selector: #selector(frame))
        #endif
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    @objc private func frame(_ link: CADisplayLink) {
        if tick?(&spring, link.targetTimestamp - link.timestamp) != true { cancel() }
    }

    func cancel() {
        link?.invalidate()
        link = nil
        tick = nil
        spring = SpringChase()
    }
}

struct WordFadeTracker {
    private var previous = ""

    mutating func append(_ next: String) -> [NSRange] {
        defer { previous = next }
        guard !previous.isEmpty, next.hasPrefix(previous), next != previous else { return [] }
        let range = NSRange(location: previous.utf16.count, length: next.utf16.count - previous.utf16.count)
        guard let suffix = Range(range, in: next) else { return [] }
        return next[suffix].matches(of: #/\S+/#).map { NSRange($0.range, in: next) }
    }
}

#if os(iOS)
typealias TimelinePlatformView = UIView
typealias TimelineInk = UIColor
typealias NativeText = UITextView
#else
typealias TimelinePlatformView = NSView
typealias TimelineInk = NSColor
typealias NativeText = NSTextView
#endif

@MainActor
final class WordVeils {
    private var tracker = WordFadeTracker()
    private var layers = [CALayer]()

    func clear() {
        tracker = WordFadeTracker()
        for layer in layers { layer.removeFromSuperlayer() }
        layers.removeAll()
    }

    func reveal(_ view: NativeText, text: String, color: CGColor, animated: Bool) {
        let ranges = tracker.append(text)
        guard animated, !ranges.isEmpty else {
            if !animated { clear() }
            return
        }
        layers.removeAll { $0.superlayer == nil }
        for (index, range) in ranges.enumerated() {
            let delay = min(0.24, Double(index) * 0.032)
            #if os(iOS)
            guard let start = view.position(from: view.beginningOfDocument, offset: range.location),
                  let end = view.position(from: start, offset: range.length),
                  let selection = view.textRange(from: start, to: end) else { continue }
            for rect in view.selectionRects(for: selection) {
                add(rect.rect, to: view.layer, color: color, delay: delay)
            }
            #else
            guard let manager = view.layoutManager, let container = view.textContainer, let layer = view.layer else {
                continue
            }
            let glyphs = manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            manager.enumerateEnclosingRects(forGlyphRange: glyphs,
                                            withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0),
                                            in: container) { rect, _ in
                self.add(rect, to: layer, color: color, delay: delay)
            }
            #endif
        }
    }

    private func add(_ rect: CGRect, to parent: CALayer, color: CGColor, delay: TimeInterval) {
        guard !rect.isEmpty else { return }
        let veil = CALayer()
        veil.backgroundColor = color
        veil.frame = rect
        veil.opacity = 0
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 1
        fade.toValue = 0
        fade.duration = 0.52
        fade.timingFunction = CAMediaTimingFunction(controlPoints: 0.22, 1, 0.36, 1)
        fade.beginTime = CACurrentMediaTime() + delay
        fade.fillMode = .backwards
        CATransaction.begin()
        CATransaction.setCompletionBlock { [weak veil] in veil?.removeFromSuperlayer() }
        parent.addSublayer(veil)
        veil.add(fade, forKey: "fade")
        CATransaction.commit()
        layers.append(veil)
    }
}

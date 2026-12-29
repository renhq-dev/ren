import SwiftUI

public struct RenIcon: View {
    public enum Symbol: String, CaseIterable, Sendable {
        case worktree = "folder.badge.gearshape"
        case mainCheckout = "folder.fill"
        case folder
        case branch = "arrow.triangle.branch"
        case commit = "point.topleft.down.to.point.bottomright.curvepath"
        case changes = "arrow.left.arrow.right"
        case unpushed = "icloud.and.arrow.up"
        case pullRequest = "arrow.triangle.pull"
        case pullRequestDraft = "doc.badge.ellipsis"
        case pullRequestClosed = "xmark.circle"
        case merged = "arrow.triangle.merge"
        case host = "server.rack"
        case send = "arrow.up"
        case fork = "arrow.branch"
        case subagent = "point.3.connected.trianglepath.dotted"
        case silent = "bell.slash"
        case waiting = "clock"
        case watch = "eye"
        case visual = "play"
        case instructions = "scroll"
        case skills = "puzzlepiece"
        case harness = "chevron.left.forwardslash.chevron.right"
        case apiKey = "key"
        case plan = "person.crop.circle"
        case https = "lock"
        case usageReset = "timer"
        case usage = "gauge.with.dots.needle.50percent"
        case switchHarness = "arrow.triangle.2.circlepath"
        case options = "slider.horizontal.3"
        case remoteAccess = "desktopcomputer.and.macbook"
        case failed = "exclamationmark.circle"
        case warning = "exclamationmark.triangle"
        case stop = "square.fill"
        case dismiss = "xmark"
        case clearSearch = "xmark.circle.fill"
        case forward = "chevron.right"
        case jump = "arrow.up.right"
        case external = "arrow.up.right.square"
        case expand = "arrow.up.left.and.arrow.down.right"
        case back = "chevron.left"
        case acceptPrediction = "arrow.right.to.line"
        case up = "chevron.up"
        case down = "chevron.down"
        case reorder = "line.3.horizontal"
        case add = "plus"
        case file = "doc"
        case more = "ellipsis"
        case search = "magnifyingglass"
    }

    public enum Brand: CaseIterable, Sendable {
        case claude, codex, gemini
    }

    private enum Mark {
        case symbol(Symbol)
        case brand(Brand)
    }

    private let mark: Mark
    private let size: CGFloat

    public init(_ symbol: Symbol, size: CGFloat = 14) {
        mark = .symbol(symbol)
        self.size = size
    }

    public init(brand: Brand, size: CGFloat = 18) {
        mark = .brand(brand)
        self.size = size
    }

    public var body: some View {
        Group {
            switch mark {
            case .symbol(let symbol):
                Image(systemName: symbol.rawValue)
                    .font(.system(size: size, weight: .medium))
            case .brand(let brand):
                HarnessMark(brand: brand).fill(style: FillStyle(eoFill: true))
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

private struct HarnessMark: Shape {
    let brand: RenIcon.Brand

    func path(in rect: CGRect) -> Path {
        var path = Path()
        switch brand {
        case .claude:
            path.addLines([
                .init(x: 3, y: 5), .init(x: 21, y: 5), .init(x: 21, y: 11), .init(x: 24, y: 11),
                .init(x: 24, y: 14), .init(x: 21, y: 14), .init(x: 21, y: 17), .init(x: 3, y: 17),
                .init(x: 3, y: 14), .init(x: 0, y: 14), .init(x: 0, y: 11), .init(x: 3, y: 11)
            ])
            path.closeSubpath()
            for x: CGFloat in [6, 16.5] {
                path.addRect(CGRect(x: x, y: 8, width: 1.5, height: 3))
            }
            for x: CGFloat in [4.5, 7.5, 15, 18] {
                path.addRect(CGRect(x: x, y: 17, width: 1.5, height: 3))
            }
        case .codex:
            path.move(to: .init(x: 14.8, y: 1.8))
            for i in 0..<6 {
                let angle = Double(i) * .pi / 3
                func point(_ x: Double, _ y: Double) -> CGPoint {
                    CGPoint(x: 12 + x * cos(angle) - y * sin(angle), y: 12 + x * sin(angle) + y * cos(angle))
                }
                path.addCurve(to: point(10.23, -2.675), control1: point(7.5, -11.5), control2: point(11.6, -7.3))
            }
            path.closeSubpath()
            var prompt = Path()
            prompt.addLines([.init(x: 6.5, y: 8.7), .init(x: 8.5, y: 12), .init(x: 6.5, y: 15.4)])
            prompt.addLines([.init(x: 12.7, y: 15.4), .init(x: 17.5, y: 15.4)])
            path.addPath(prompt.strokedPath(.init(lineWidth: 1.8, lineCap: .round, lineJoin: .round)))
        case .gemini:
            path.move(to: .init(x: 12, y: 0))
            path.addQuadCurve(to: .init(x: 24, y: 12), control: .init(x: 14, y: 10))
            path.addQuadCurve(to: .init(x: 12, y: 24), control: .init(x: 14, y: 14))
            path.addQuadCurve(to: .init(x: 0, y: 12), control: .init(x: 10, y: 14))
            path.addQuadCurve(to: .init(x: 12, y: 0), control: .init(x: 10, y: 10))
        }
        return path.applying(CGAffineTransform(translationX: rect.minX, y: rect.minY)
            .scaledBy(x: rect.width / 24, y: rect.height / 24))
    }
}

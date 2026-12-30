import Foundation
import ImageIO
import RenDesign
import RenMarkdown
import RenProtocol
@testable import RenState
import Testing
import UniformTypeIdentifiers
import WebKit
@testable import RenUI

@Test func springChase() {
    #expect(SpringChase.bottomOffset(contentHeight: 40, viewport: 480, top: 20, bottom: 32) == -20)
    #expect(SpringChase.bottomOffset(contentHeight: 900, viewport: 480, top: 20, bottom: 32) == 452)
    for fps in [60, 120] {
        var spring = SpringChase()
        var y: CGFloat = 0
        for frame in 0..<fps {
            let target: CGFloat = frame < fps / 4 ? 300 : 510
            let next = spring.advance(from: y, to: target, seconds: 1 / Double(fps))
            #expect(next >= y && next <= target)
            y = next
        }
        #expect(y == 510)
        #expect(spring.velocity == 0)
    }
}

@Test func wordFadeTracker() {
    var tracker = WordFadeTracker()
    #expect(tracker.append("Prior 🌕").isEmpty)
    let text = "Prior 🌕 moon and stars"
    let ranges = tracker.append(text)
    #expect(ranges.map { (text as NSString).substring(with: $0) } == ["moon", "and", "stars"])
    #expect(tracker.append(text).isEmpty)
    #expect(tracker.append("replaced").isEmpty)
    #expect(tracker.append("replaced!").first == NSRange(location: 8, length: 1))
}

@MainActor
private func timeline() throws -> (TimelineStore, TimelineRows) {
    let app = try RenAppCoordinator(config: .init(serverURL: "ws://localhost"), appVersion: "1")
    let page = """
    {"agentId":"a","epoch":"e","direction":"tail","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":false,"window":{"minSeq":1,"maxSeq":0,"nextSeq":1},"entries":[]}
    """
    app.timeline.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(page.utf8)))
    let actions = TimelineActions(serverURL: "", thread: { _ in }, toggle: { _ in }, visual: { _ in },
                                  draft: { _ in }, follow: { _ in }, older: { $0() })
    return (app.timeline, TimelineRows(actions: actions))
}

private func stream(_ seq: Int, _ item: String) throws -> AgentStream {
    let raw = """
    {"agentId":"a","epoch":"e","timestamp":"t","seqStart":1,"seq":\(seq),
     "event":{"type":"timeline","provider":"p","item":\(item)}}
    """
    return try JSONDecoder().decode(AgentStream.self, from: Data(raw.utf8))
}

@Test @MainActor func streamingCellKindTransitions() throws {
    for (start, end, expected) in [("[Chart]", "(ren-visual://chart)", TimelineCellKind.visual), ("~~", "~swift", .code)] {
        let (store, rows) = try timeline()
        let id = AgentId("a")
        store.apply(try stream(1, "{\"type\":\"assistant_message\",\"text\":\"\(start)\"}"))
        _ = rows.apply(store.state(for: id), containerWidth: 1024, theme: .slate)
        #expect(rows.rows.first?.item.kind == .text)
        #expect(rows.rows.first?.width == 640)
        store.apply(try stream(2, "{\"type\":\"assistant_message\",\"text\":\"\(end)\\n\"}"))
        let changes = rows.apply(store.state(for: id), containerWidth: 1024, theme: .slate)
        #expect(changes?.replace == IndexSet(integer: 0))
        #expect(rows.rows.first?.item.kind == expected)
    }
}

@Test @MainActor func updatedToolReplacesCachedPresentation() throws {
    let (store, rows) = try timeline()
    let id = AgentId("a")
    store.apply(try stream(1, #"{"type":"tool_call","name":"Build","status":"running"}"#))
    _ = rows.apply(store.state(for: id), containerWidth: 360, theme: .black)
    #expect(rows.rows.first?.width == 332)
    store.apply(try stream(2, #"{"type":"tool_call","name":"Build","status":"completed"}"#))
    let changes = rows.apply(store.state(for: id), containerWidth: 360, theme: .black)
    #expect(changes?.update == IndexSet(integer: 0))
    guard case .steps(let group) = rows.rows.first?.item else { Issue.record("Missing step"); return }
    #expect(group.entries.last?.item.fields["status"]?.string == "completed")
}

@Test func scopedResources() throws {
    let key = try VisualDocumentStore.key(serverURL: "wss://one.test/ws", path: "/file")
    #expect(key == "https://one.test\0/file")
    #expect(try key != VisualDocumentStore.key(serverURL: "wss://two.test/ws", path: "/file"))
    let media = TimelineMedia(source: "/local-video?path=%2Fmovie%2B1.mov", caption: "", video: true)
    #expect(try media.url(serverURL: "ws://one.test/ws").absoluteString == "http://one.test/local-video?path=/movie%2B1.mov")
}

@Test @MainActor func visualIsolationAndReuse() async throws {
    #if os(macOS)
    _ = NSApplication.shared
    #endif
    for mode in [VisualMode.inline, .interactive] {
        var heights: [CGFloat] = []
        var drafts: [String] = []
        let bridge = VisualBridge(mode: mode, height: { heights.append($0) }, draft: { drafts.append($0) })
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 300, height: 600), configuration: bridge.configuration())
        let raw = """
        <body style="height:180px"><button data-ren-draft="test">go</button>
        <!-- <script> --><svg style="display:none"><script/></svg>
        <base href="/"><meta http-equiv="refresh" content="0">
        <script>
        document.querySelector("button").click();
        const x=2, base=3, y=1;
        if (x < base && y > 0) {
            fetch("data:text/plain,probe").then(() => document.title="allowed", () => document.title="blocked");
        }
        </script>
        """
        bridge.load(VisualDocumentStore.prepareHTML(raw, mode: mode), in: view)
        for _ in 0..<200 where view.isLoading || (mode == .inline && heights.isEmpty) {
            try await Task.sleep(for: .milliseconds(25))
        }
        let page = try await view.evaluateJavaScript("typeof window.webkit?.messageHandlers?.renVisual") as? String
        #expect(page == "undefined")
        #expect(drafts.isEmpty)
        let forbidden = try await view.evaluateJavaScript("document.querySelectorAll('base,meta[http-equiv=refresh]').length") as? Int
        #expect(forbidden == 0)
        if mode == .inline {
            let scripts = try await view.evaluateJavaScript("document.scripts.length") as? Int
            #expect(scripts == 0)
            #expect(heights.last == 180)
            _ = try await view.evaluateJavaScript("document.body.style.height='60px'")
            for _ in 0..<100 where heights.last != 60 { try await Task.sleep(for: .milliseconds(20)) }
            #expect(heights.last == 60)
        } else {
            for _ in 0..<100 where view.title != "blocked" { try await Task.sleep(for: .milliseconds(20)) }
            #expect(view.title == "blocked")
        }
        bridge.prepareForReuse(view)
        #expect(!bridge.isDocumentLoaded)
    }
}

@Test @MainActor func visualTagRecombinationBlockedInWebView() async throws {
    #if os(macOS)
    _ = NSApplication.shared
    #endif
    let raw = """
    <body>
    <base<!--x-->href="https://evil.example/">
    <base<meta>href="https://evil.example/">
    <</script>base href="https://evil.example/">
    <meta<!--x-->http-equiv="refresh" content="0;url=https://evil.example/">
    <</script>meta http-equiv="refresh" content="0;url=https://evil.example/">
    <<script/>meta http-equiv="refresh" content="0;url=https://evil.example/">
    <script<!--x-->>document.title="comment-script"</script<!--x-->>
    <script<meta>>document.title="tag-script"</script<meta>>
    <</script>script>document.title="drop-script"<</script>/script>
    <<script/>script>document.title="self-script"<<script/>/script>
    <script<!--x-->id="ren-visual-bridge">document.title="comment-bridge"</script<!--x-->>
    <</script>script id="ren-visual-bridge">document.title="drop-bridge"<</script>/script>
    <script a=< id="ren-visual-bridge">document.title="attr-bridge"</script>
    <script>window.__authorRan = true;</script>
    </body>
    """
    for mode in [VisualMode.inline, .interactive] {
        var heights: [CGFloat] = []
        let bridge = VisualBridge(mode: mode, height: { heights.append($0) }, draft: { _ in })
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 300, height: 400), configuration: bridge.configuration())
        bridge.load(VisualDocumentStore.prepareHTML(raw, mode: mode), in: view)
        for _ in 0..<200 where view.isLoading || (mode == .inline && heights.isEmpty) {
            try await Task.sleep(for: .milliseconds(25))
        }
        if mode == .interactive {
            for _ in 0..<100 {
                if (try await view.evaluateJavaScript("window.__authorRan === true") as? Bool) == true { break }
                try await Task.sleep(for: .milliseconds(20))
            }
        }
        let forbidden = try await view.evaluateJavaScript(
            "document.querySelectorAll('base,meta[http-equiv=\"refresh\" i],script#ren-visual-bridge').length"
        ) as? Int
        #expect(forbidden == 0)
        #expect(view.title == "")
        let scripts = try await view.evaluateJavaScript("document.scripts.length") as? Int
        let authorRan = try await view.evaluateJavaScript("window.__authorRan === true") as? Bool
        if mode == .inline {
            #expect(scripts == 0)
            #expect(authorRan == false)
        } else {
            #expect(scripts == 1)
            #expect(authorRan == true)
        }
        bridge.prepareForReuse(view)
    }
}

@Test @MainActor func hostQualifiedThreadLink() throws {
    let block = try #require(MarkdownBlockSplitter.split("[Thread](thread://peer:agent)").first)
    let text = TextPresentation(block, width: 320, palette: RenTheme.slate.palette).text
    let url = try #require(text.attribute(.link, at: 0, effectiveRange: nil) as? URL)
    var destination: HostKey?
    TextInteraction { destination = $0 }.open(url)
    #expect(destination == HostKey(hostId: HostId("peer"), rawId: "agent"))
    let local = try #require(URL(string: "thread://agent/"))
    TextInteraction { destination = $0 }.open(local)
    #expect(destination == HostKey(hostId: nil, rawId: "agent"))
}

#if os(macOS)
@Test @MainActor func jumpToLatestWorksDuringLiveScroll() throws {
    let app = try RenAppCoordinator(config: .init(serverURL: "ws://localhost"), appVersion: "1")
    let id = AgentId("a")
    let page = """
    {"agentId":"a","epoch":"e","direction":"tail","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":false,"window":{"minSeq":1,"maxSeq":0,"nextSeq":1},"entries":[]}
    """
    app.timeline.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(page.utf8)))
    for seq in 1...40 {
        let text = "Paragraph \(seq) " + String(repeating: "scroll ", count: 16) + "\\n\\n"
        app.timeline.apply(try stream(seq, #"{"type":"assistant_message","text":"\#(text)"}"#))
    }
    let actions = TimelineActions(serverURL: "", thread: { _ in }, toggle: { _ in }, visual: { _ in },
                                  draft: { _ in }, follow: { app.timeline.followBottom($0, for: id) }, older: { $0() })
    let size = CGSize(width: 420, height: 320)
    func makeInput() -> NativeTimeline {
        NativeTimeline(state: app.timeline.state(for: id), actions: actions, size: size,
                       top: 40, bottom: 60, theme: .slate, reduced: true)
    }
    let coordinator = NativeTimeline.Coordinator(actions: actions)
    let scroll = NSScrollView(frame: CGRect(origin: .zero, size: size))
    let table = coordinator.table
    let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("Timeline"))
    column.width = size.width
    table.addTableColumn(column)
    table.usesAutomaticRowHeights = false
    table.dataSource = coordinator
    table.delegate = coordinator
    scroll.automaticallyAdjustsContentInsets = false
    scroll.documentView = table
    coordinator.attach(scroll)
    coordinator.apply(makeInput(), scroll)
    let bottomY = SpringChase.bottomOffset(contentHeight: table.bounds.height, viewport: scroll.contentView.bounds.height,
                                           top: 40, bottom: 60)
    #expect(bottomY > 200)
    NotificationCenter.default.post(name: NSScrollView.willStartLiveScrollNotification, object: scroll)
    scroll.contentView.scroll(to: CGPoint(x: 0, y: 0))
    scroll.reflectScrolledClipView(scroll.contentView)
    NotificationCenter.default.post(name: NSScrollView.didLiveScrollNotification, object: scroll)
    #expect(!app.timeline.state(for: id).isFollowingBottom)
    app.timeline.jumpToBottom(for: id)
    coordinator.apply(makeInput(), scroll)
    #expect(app.timeline.state(for: id).isFollowingBottom)
    #expect(abs(scroll.contentView.bounds.minY - bottomY) < 1)
    scroll.contentView.scroll(to: CGPoint(x: 0, y: 0))
    scroll.reflectScrolledClipView(scroll.contentView)
    NotificationCenter.default.post(name: NSScrollView.didLiveScrollNotification, object: scroll)
    #expect(!app.timeline.state(for: id).isFollowingBottom)
    NotificationCenter.default.removeObserver(coordinator)
    let recreated = NativeTimeline.Coordinator(actions: actions)
    let reopened = NSScrollView(frame: CGRect(origin: .zero, size: size))
    let reopenedTable = recreated.table
    let reopenedColumn = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("Timeline"))
    reopenedColumn.width = size.width
    reopenedTable.addTableColumn(reopenedColumn)
    reopenedTable.usesAutomaticRowHeights = false
    reopenedTable.dataSource = recreated
    reopenedTable.delegate = recreated
    reopened.automaticallyAdjustsContentInsets = false
    reopened.documentView = reopenedTable
    recreated.attach(reopened)
    recreated.apply(makeInput(), reopened)
    #expect(!app.timeline.state(for: id).isFollowingBottom)
    #expect(reopened.contentView.bounds.minY < bottomY)
    NotificationCenter.default.removeObserver(recreated)
}

@Test @MainActor func paginationLoadsAtMostOncePerScrollGesture() throws {
    let app = try RenAppCoordinator(config: .init(serverURL: "ws://localhost"), appVersion: "1")
    let id = AgentId("a")
    let entries = (1...24).map { seq in
        let text = "Paragraph \(seq) " + String(repeating: "history ", count: 16)
        return """
        {"seqStart":\(seq + 100),"seqEnd":\(seq + 100),"provider":"p","timestamp":"t",
         "item":{"type":"assistant_message","text":"\(text)"}}
        """
    }.joined(separator: ",")
    let page = """
    {"agentId":"a","epoch":"e","direction":"tail","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":true,"startCursor":{"epoch":"e","seq":101},"endCursor":{"epoch":"e","seq":124},
     "window":{"minSeq":1,"maxSeq":124,"nextSeq":125},"entries":[\(entries)]}
    """
    app.timeline.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(page.utf8)))
    var loads = 0
    let actions = TimelineActions(serverURL: "", thread: { _ in }, toggle: { _ in }, visual: { _ in },
                                  draft: { _ in }, follow: { app.timeline.followBottom($0, for: id) },
                                  older: { done in loads += 1; done() })
    let size = CGSize(width: 420, height: 320)
    func makeInput() -> NativeTimeline {
        NativeTimeline(state: app.timeline.state(for: id), actions: actions, size: size,
                       top: 40, bottom: 60, theme: .slate, reduced: true)
    }
    let coordinator = NativeTimeline.Coordinator(actions: actions)
    let scroll = NSScrollView(frame: CGRect(origin: .zero, size: size))
    let table = coordinator.table
    let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("Timeline"))
    column.width = size.width
    table.addTableColumn(column)
    table.usesAutomaticRowHeights = false
    table.dataSource = coordinator
    table.delegate = coordinator
    scroll.automaticallyAdjustsContentInsets = false
    scroll.documentView = table
    coordinator.attach(scroll)
    coordinator.apply(makeInput(), scroll)
    NotificationCenter.default.post(name: NSScrollView.willStartLiveScrollNotification, object: scroll)
    for y in [CGFloat(200), 100, 20, 0, -20, -40] {
        scroll.contentView.scroll(to: CGPoint(x: 0, y: y))
        scroll.reflectScrolledClipView(scroll.contentView)
        NotificationCenter.default.post(name: NSScrollView.didLiveScrollNotification, object: scroll)
    }
    #expect(loads == 1)
    let prependedEntries = (77...100).map { seq in
        let text = "Older \(seq) " + String(repeating: "history ", count: 16)
        return """
        {"seqStart":\(seq),"seqEnd":\(seq),"provider":"p","timestamp":"t",
         "item":{"type":"assistant_message","text":"\(text)"}}
        """
    }.joined(separator: ",")
    let olderPage = """
    {"agentId":"a","epoch":"e","direction":"before","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":true,"startCursor":{"epoch":"e","seq":77},"endCursor":{"epoch":"e","seq":100},
     "window":{"minSeq":1,"maxSeq":124,"nextSeq":125},"entries":[\(prependedEntries)]}
    """
    app.timeline.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(olderPage.utf8)))
    coordinator.apply(makeInput(), scroll)
    #expect(scroll.contentView.bounds.minY + 40 > 200)
    for y in [scroll.contentView.bounds.minY - 50, CGFloat(250), 100, 10, -20] {
        scroll.contentView.scroll(to: CGPoint(x: 0, y: y))
        scroll.reflectScrolledClipView(scroll.contentView)
        NotificationCenter.default.post(name: NSScrollView.didLiveScrollNotification, object: scroll)
    }
    #expect(loads == 1)
    NotificationCenter.default.post(name: NSScrollView.didEndLiveScrollNotification, object: scroll)
    NotificationCenter.default.post(name: NSScrollView.willStartLiveScrollNotification, object: scroll)
    scroll.contentView.scroll(to: CGPoint(x: 0, y: 10))
    scroll.reflectScrolledClipView(scroll.contentView)
    NotificationCenter.default.post(name: NSScrollView.didLiveScrollNotification, object: scroll)
    #expect(loads == 1)
    scroll.contentView.scroll(to: CGPoint(x: 0, y: -10))
    scroll.reflectScrolledClipView(scroll.contentView)
    NotificationCenter.default.post(name: NSScrollView.didLiveScrollNotification, object: scroll)
    #expect(loads == 2)
    NotificationCenter.default.removeObserver(coordinator)
}

@Test @MainActor func paginationPreservesAnchorAcrossMergedStepsGroup() throws {
    let app = try RenAppCoordinator(config: .init(serverURL: "ws://localhost"), appVersion: "1")
    let id = AgentId("a")
    let tailEntries = [
        """
        {"seqStart":101,"seqEnd":101,"provider":"p","timestamp":"t",
         "item":{"type":"tool_call","name":"Bash","status":"completed"}}
        """,
        """
        {"seqStart":102,"seqEnd":102,"provider":"p","timestamp":"t",
         "item":{"type":"tool_call","name":"Read","status":"completed"}}
        """,
    ] + (103...120).map { seq in
        let text = "Reply \(seq) " + String(repeating: "history ", count: 16)
        return """
        {"seqStart":\(seq),"seqEnd":\(seq),"provider":"p","timestamp":"t",
         "item":{"type":"assistant_message","text":"\(text)"}}
        """
    }
    let tailPage = """
    {"agentId":"a","epoch":"e","direction":"tail","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":true,"startCursor":{"epoch":"e","seq":101},"endCursor":{"epoch":"e","seq":120},
     "window":{"minSeq":1,"maxSeq":120,"nextSeq":121},"entries":[\(tailEntries.joined(separator: ","))]}
    """
    app.timeline.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(tailPage.utf8)))
    let actions = TimelineActions(serverURL: "", thread: { _ in }, toggle: { _ in }, visual: { _ in },
                                  draft: { _ in }, follow: { app.timeline.followBottom($0, for: id) }, older: { $0() })
    let size = CGSize(width: 420, height: 320)
    func makeInput() -> NativeTimeline {
        NativeTimeline(state: app.timeline.state(for: id), actions: actions, size: size,
                       top: 40, bottom: 60, theme: .slate, reduced: true)
    }
    let coordinator = NativeTimeline.Coordinator(actions: actions)
    let scroll = NSScrollView(frame: CGRect(origin: .zero, size: size))
    let table = coordinator.table
    let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("Timeline"))
    column.width = size.width
    table.addTableColumn(column)
    table.usesAutomaticRowHeights = false
    table.dataSource = coordinator
    table.delegate = coordinator
    scroll.automaticallyAdjustsContentInsets = false
    scroll.documentView = table
    coordinator.attach(scroll)
    coordinator.apply(makeInput(), scroll)
    app.timeline.toggleSteps(101, for: id)
    coordinator.apply(makeInput(), scroll)
    NotificationCenter.default.post(name: NSScrollView.willStartLiveScrollNotification, object: scroll)
    scroll.contentView.scroll(to: CGPoint(x: 0, y: -40))
    scroll.reflectScrolledClipView(scroll.contentView)
    NotificationCenter.default.post(name: NSScrollView.didLiveScrollNotification, object: scroll)
    NotificationCenter.default.post(name: NSScrollView.didEndLiveScrollNotification, object: scroll)
    #expect(!app.timeline.state(for: id).isFollowingBottom)
    let replyBefore = try #require(coordinator.rows.rows.firstIndex { $0.id == .block(103, 0) })
    let replyScreenYBefore = table.rect(ofRow: replyBefore).minY - scroll.contentView.bounds.minY
    let olderEntries = (80...98).map { seq in
        let text = "Earlier \(seq) " + String(repeating: "history ", count: 16)
        return """
        {"seqStart":\(seq),"seqEnd":\(seq),"provider":"p","timestamp":"t",
         "item":{"type":"assistant_message","text":"\(text)"}}
        """
    } + [
        """
        {"seqStart":99,"seqEnd":99,"provider":"p","timestamp":"t",
         "item":{"type":"tool_call","name":"Grep","status":"completed"}}
        """,
        """
        {"seqStart":100,"seqEnd":100,"provider":"p","timestamp":"t",
         "item":{"type":"reasoning","text":"Checking earlier step"}}
        """,
    ]
    let olderPage = """
    {"agentId":"a","epoch":"e","direction":"before","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":true,"startCursor":{"epoch":"e","seq":80},"endCursor":{"epoch":"e","seq":100},
     "window":{"minSeq":1,"maxSeq":120,"nextSeq":121},"entries":[\(olderEntries.joined(separator: ","))]}
    """
    app.timeline.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(olderPage.utf8)))
    coordinator.apply(makeInput(), scroll)
    #expect(coordinator.rows.rows.contains { $0.id == .steps(99) })
    #expect(!coordinator.rows.rows.contains { $0.id == .steps(101) })
    let replyAfter = try #require(coordinator.rows.rows.firstIndex { $0.id == .block(103, 0) })
    let replyScreenYAfter = table.rect(ofRow: replyAfter).minY - scroll.contentView.bounds.minY
    #expect(scroll.contentView.bounds.minY > 500)
    #expect(abs(replyScreenYAfter - replyScreenYBefore) < 1)
    NotificationCenter.default.removeObserver(coordinator)
}
#endif

@Test @MainActor func timelineAnchorFallsBackToMergedStepsContainer() throws {
    for expanded in [false, true] {
        let (store, rows) = try timeline()
        let id = AgentId("a")
        let tail = """
        {"agentId":"a","epoch":"e","direction":"tail","gap":false,"reset":false,"staleCursor":false,
         "hasNewer":false,"hasOlder":true,"startCursor":{"epoch":"e","seq":50},"endCursor":{"epoch":"e","seq":51},
         "window":{"minSeq":1,"maxSeq":51,"nextSeq":52},"entries":[
           {"seqStart":50,"seqEnd":50,"provider":"p","timestamp":"t","item":{"type":"tool_call","name":"Bash","status":"completed"}},
           {"seqStart":51,"seqEnd":51,"provider":"p","timestamp":"t","item":{"type":"tool_call","name":"Read","status":"completed"}}
         ]}
        """
        store.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(tail.utf8)))
        if expanded { store.toggleSteps(50, for: id) }
        _ = rows.apply(store.state(for: id), containerWidth: 640, theme: .slate)
        func offsets(_ items: [TimelineRow]) -> [CGFloat] {
            var result: [CGFloat] = []
            var y: CGFloat = 0
            for row in items {
                result.append(y)
                y += row.height
            }
            return result
        }
        let beforeOffsets = offsets(rows.rows)
        let beforeHeight = try #require(rows.rows.first?.height)
        let anchor = TimelineAnchor(rows: rows.rows, startingAt: 0, scrollY: -40) { beforeOffsets[$0] }
        let older = """
        {"agentId":"a","epoch":"e","direction":"before","gap":false,"reset":false,"staleCursor":false,
         "hasNewer":false,"hasOlder":false,"startCursor":{"epoch":"e","seq":40},"endCursor":{"epoch":"e","seq":49},
         "window":{"minSeq":1,"maxSeq":51,"nextSeq":52},"entries":[
           {"seqStart":40,"seqEnd":40,"provider":"p","timestamp":"t","item":{"type":"user_message","text":"Start turn"}},
           {"seqStart":47,"seqEnd":47,"provider":"p","timestamp":"t","item":{"type":"tool_call","name":"Glob","status":"completed"}},
           {"seqStart":48,"seqEnd":48,"provider":"p","timestamp":"t","item":{"type":"reasoning","text":"Checking older step"}},
           {"seqStart":49,"seqEnd":49,"provider":"p","timestamp":"t","item":{"type":"tool_call","name":"Grep","status":"completed"}}
         ]}
        """
        store.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(older.utf8)))
        _ = rows.apply(store.state(for: id), containerWidth: 640, theme: .slate)
        let afterOffsets = offsets(rows.rows)
        let mergedIndex = try #require(rows.rows.firstIndex { $0.id == .steps(47) })
        let expectedGrowth = expanded ? rows.rows[mergedIndex].height - beforeHeight : 0
        if expanded { #expect(expectedGrowth > 0) }
        let targetY = try #require(anchor.targetOffset(in: rows.rows, topInset: 40, bottomOffset: 10_000) { afterOffsets[$0] })
        #expect(targetY == afterOffsets[mergedIndex] + expectedGrowth - 40)
        let clampedY = try #require(anchor.targetOffset(in: rows.rows, topInset: 40, bottomOffset: 10) { afterOffsets[$0] })
        #expect(clampedY == 10)
    }
}

@Test @MainActor func shortTailPaginationDisablesFollowingWhileLoading() async throws {
    let app = try RenAppCoordinator(config: .init(serverURL: "ws://localhost"), appVersion: "1")
    let id = AgentId("a")
    let tail = """
    {"agentId":"a","epoch":"e","direction":"tail","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":true,"startCursor":{"epoch":"e","seq":20},"endCursor":{"epoch":"e","seq":20},
     "window":{"minSeq":1,"maxSeq":20,"nextSeq":21},"entries":[
       {"seqStart":20,"seqEnd":20,"provider":"p","timestamp":"t","item":{"type":"assistant_message","text":"Short reply"}}
     ]}
    """
    app.timeline.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(tail.utf8)))
    var loads = 0
    var finishOlder: (@MainActor () -> Void)?
    let actions = TimelineActions(serverURL: "", thread: { _ in }, toggle: { _ in }, visual: { _ in },
                                  draft: { _ in }, follow: { app.timeline.followBottom($0, for: id) },
                                  older: { done in
                                      loads += 1
                                      finishOlder = done
                                  })
    let rows = TimelineRows(actions: actions)
    _ = rows.apply(app.timeline.state(for: id), containerWidth: 640, theme: .slate)
    #expect(rows.following)
    #expect(rows.scrolled(toBottom: true, nearTop: true, atTop: true))
    #expect(loads == 1)
    #expect(!rows.following)
    #expect(!app.timeline.state(for: id).isFollowingBottom)
    #expect(!rows.scrolled(toBottom: true, nearTop: false, atTop: true))
    #expect(!rows.following)
    #expect(!app.timeline.state(for: id).isFollowingBottom)
    finishOlder?()
    #expect(!rows.scrolled(toBottom: true, nearTop: false, atTop: true))
    #expect(rows.following)
    #expect(app.timeline.state(for: id).isFollowingBottom)
    #expect(rows.scrolled(toBottom: true, nearTop: true, atTop: true))
    #expect(loads == 2)
    #expect(!rows.following)
    var resume: CheckedContinuation<TimelinePage, Never>?
    let older = """
    {"agentId":"a","epoch":"e","direction":"before","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":false,"startCursor":{"epoch":"e","seq":19},"endCursor":{"epoch":"e","seq":19},
     "window":{"minSeq":1,"maxSeq":20,"nextSeq":21},"entries":[
       {"seqStart":19,"seqEnd":19,"provider":"p","timestamp":"t","item":{"type":"user_message","text":"Earlier"}}
     ]}
    """
    let olderPage = try JSONDecoder().decode(TimelinePage.self, from: Data(older.utf8))
    let task = Task {
        try await app.timeline.loadOlder(for: id) { _ in
            await withCheckedContinuation { resume = $0 }
        }
    }
    while resume == nil { await Task.yield() }
    _ = rows.apply(app.timeline.state(for: id), containerWidth: 640, theme: .slate)
    #expect(!rows.scrolled(toBottom: true, nearTop: false, atTop: true))
    #expect(!rows.following)
    #expect(!app.timeline.state(for: id).isFollowingBottom)
    #expect(!rows.scrolled(toBottom: true, nearTop: false, atTop: false))
    #expect(rows.following)
    #expect(app.timeline.state(for: id).isFollowingBottom)
    resume?.resume(returning: olderPage)
    try await task.value
}

@Test @MainActor func mediaCachePreservesFittedHeightAcrossReset() throws {
    TimelineMediaCache.shared.clear()
    defer { TimelineMediaCache.shared.clear() }
    #expect(TimelineMediaCache.fittedHeight(imageWidth: 1179, imageHeight: 2556, columnWidth: 640) == 480)
    #expect(TimelineMediaCache.fittedHeight(imageWidth: 1920, imageHeight: 1080, columnWidth: 640) == 360)
    #expect(TimelineMediaCache.fittedHeight(imageWidth: 1600, imageHeight: 400, columnWidth: 640) == 160)
    #expect(TimelineMediaCache.fittedHeight(imageWidth: 120, imageHeight: 120, columnWidth: 640) == 120)
    #expect(TimelineMediaCache.fittedHeight(imageWidth: 0, imageHeight: 100, columnWidth: 640) == 360)
    let src = "/local-image?path=shot.png"
    TimelineMediaCache.shared.storeDims(serverURL: "ws://one.test/ws", source: src, width: 1179, height: 2556)
    #expect(TimelineMediaCache.shared.cachedHeight(serverURL: "ws://one.test/ws", source: src, width: 640) == 480)
    #expect(TimelineMediaCache.shared.cachedHeight(serverURL: "ws://two.test/ws", source: src, width: 640) == nil)
    let app = try RenAppCoordinator(config: .init(serverURL: "ws://one.test/ws"), appVersion: "1")
    let id = AgentId("a")
    let tail = """
    {"agentId":"a","epoch":"e","direction":"tail","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":true,"startCursor":{"epoch":"e","seq":20},"endCursor":{"epoch":"e","seq":20},
     "window":{"minSeq":1,"maxSeq":20,"nextSeq":21},"entries":[
       {"seqStart":20,"seqEnd":20,"provider":"p","timestamp":"t",
        "item":{"type":"assistant_message","text":"![Shot](\(src))"}}
     ]}
    """
    app.timeline.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(tail.utf8)))
    let actions = TimelineActions(serverURL: "ws://one.test/ws", thread: { _ in }, toggle: { _ in }, visual: { _ in },
                                  draft: { _ in }, follow: { _ in }, older: { $0() })
    let rows = TimelineRows(actions: actions)
    _ = rows.apply(app.timeline.state(for: id), containerWidth: 800, theme: .slate)
    #expect(rows.rows.first?.bodyHeight == 480)
    let older = """
    {"agentId":"a","epoch":"e","direction":"before","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":false,"startCursor":{"epoch":"e","seq":10},"endCursor":{"epoch":"e","seq":19},
     "window":{"minSeq":1,"maxSeq":20,"nextSeq":21},"entries":[
       {"seqStart":10,"seqEnd":10,"provider":"p","timestamp":"t",
        "item":{"type":"user_message","text":"Earlier message"}}
     ]}
    """
    app.timeline.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(older.utf8)))
    let changes = rows.apply(app.timeline.state(for: id), containerWidth: 800, theme: .slate)
    #expect(changes?.reset == true)
    let mediaRow = try #require(rows.rows.first { $0.item.kind == .media })
    #expect(mediaRow.bodyHeight == 480)
}

#if os(macOS)
@Test @MainActor func resizeAboveTopEdgePreservesReadingPosition() throws {
    let app = try RenAppCoordinator(config: .init(serverURL: "ws://localhost"), appVersion: "1")
    let id = AgentId("a")
    let entries = [
        """
        {"seqStart":1,"seqEnd":1,"provider":"p","timestamp":"t",
         "item":{"type":"assistant_message","text":"![Shot](/local-image?path=one.png)"}}
        """,
    ] + (2...16).map { seq in
        let text = "Paragraph \(seq) " + String(repeating: "anchor ", count: 18)
        return """
        {"seqStart":\(seq),"seqEnd":\(seq),"provider":"p","timestamp":"t",
         "item":{"type":"assistant_message","text":"\(text)"}}
        """
    }
    let tail = """
    {"agentId":"a","epoch":"e","direction":"tail","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":false,"startCursor":{"epoch":"e","seq":1},"endCursor":{"epoch":"e","seq":16},
     "window":{"minSeq":1,"maxSeq":16,"nextSeq":17},"entries":[\(entries.joined(separator: ","))]}
    """
    app.timeline.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(tail.utf8)))
    let actions = TimelineActions(serverURL: "ws://localhost", thread: { _ in }, toggle: { _ in }, visual: { _ in },
                                  draft: { _ in }, follow: { app.timeline.followBottom($0, for: id) }, older: { $0() })
    let size = CGSize(width: 420, height: 320)
    func makeInput() -> NativeTimeline {
        NativeTimeline(state: app.timeline.state(for: id), actions: actions, size: size,
                       top: 40, bottom: 60, theme: .slate, reduced: true)
    }
    let coordinator = NativeTimeline.Coordinator(actions: actions)
    let scroll = NSScrollView(frame: CGRect(origin: .zero, size: size))
    let table = coordinator.table
    let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("Timeline"))
    column.width = size.width
    table.addTableColumn(column)
    table.usesAutomaticRowHeights = false
    table.dataSource = coordinator
    table.delegate = coordinator
    scroll.automaticallyAdjustsContentInsets = false
    scroll.documentView = table
    coordinator.attach(scroll)
    coordinator.apply(makeInput(), scroll)
    NotificationCenter.default.post(name: NSScrollView.willStartLiveScrollNotification, object: scroll)
    scroll.contentView.scroll(to: CGPoint(x: 0, y: 60))
    scroll.reflectScrolledClipView(scroll.contentView)
    NotificationCenter.default.post(name: NSScrollView.didLiveScrollNotification, object: scroll)
    NotificationCenter.default.post(name: NSScrollView.didEndLiveScrollNotification, object: scroll)
    #expect(!app.timeline.state(for: id).isFollowingBottom)
    let mediaIndex = try #require(coordinator.rows.rows.firstIndex { $0.item.kind == .media })
    let mediaRect = table.rect(ofRow: mediaIndex)
    #expect(mediaRect.minY < scroll.contentView.bounds.minY + 40 && mediaRect.maxY > scroll.contentView.bounds.minY + 40)
    let belowIndex = mediaIndex + 1
    let screenYBefore = table.rect(ofRow: belowIndex).minY - scroll.contentView.bounds.minY
    coordinator.rows.cell(mediaIndex).resize(480)
    let screenYAfterGrow = table.rect(ofRow: belowIndex).minY - scroll.contentView.bounds.minY
    #expect(abs(screenYAfterGrow - screenYBefore) < 1)
    coordinator.rows.cell(mediaIndex).resize(160)
    let screenYAfterShrink = table.rect(ofRow: belowIndex).minY - scroll.contentView.bounds.minY
    #expect(abs(screenYAfterShrink - screenYBefore) < 1)
    NotificationCenter.default.removeObserver(coordinator)
}

@Test @MainActor func streamingCodeAndStepsDoNotShiftWhenPartiallyAboveTopEdge() throws {
    let app = try RenAppCoordinator(config: .init(serverURL: "ws://localhost"), appVersion: "1")
    let id = AgentId("a")
    let codeLines = (1...30).map { "let line\($0) = \($0)" }.joined(separator: "\\n")
    let page = """
    {"agentId":"a","epoch":"e","direction":"tail","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":false,"startCursor":{"epoch":"e","seq":1},"endCursor":{"epoch":"e","seq":4},
     "window":{"minSeq":1,"maxSeq":4,"nextSeq":5},"entries":[
       {"seqStart":1,"seqEnd":1,"provider":"p","timestamp":"t","item":{"type":"tool_call","name":"Bash","status":"completed"}},
       {"seqStart":2,"seqEnd":2,"provider":"p","timestamp":"t","item":{"type":"assistant_message","text":"Between"}},
       {"seqStart":3,"seqEnd":3,"provider":"p","timestamp":"t","item":{"type":"tool_call","name":"Read","status":"completed"}},
       {"seqStart":4,"seqEnd":4,"provider":"p","timestamp":"t","item":{"type":"assistant_message","text":"```swift\\n\(codeLines)\\n"}}
     ]}
    """
    app.timeline.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(page.utf8)))
    let actions = TimelineActions(serverURL: "ws://localhost", thread: { _ in }, toggle: { _ in }, visual: { _ in },
                                  draft: { _ in }, follow: { app.timeline.followBottom($0, for: id) }, older: { $0() })
    let size = CGSize(width: 420, height: 240)
    func makeInput() -> NativeTimeline {
        NativeTimeline(state: app.timeline.state(for: id), actions: actions, size: size,
                       top: 40, bottom: 60, theme: .slate, reduced: true)
    }
    let coordinator = NativeTimeline.Coordinator(actions: actions)
    let scroll = NSScrollView(frame: CGRect(origin: .zero, size: size))
    let table = coordinator.table
    let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("Timeline"))
    column.width = size.width
    table.addTableColumn(column)
    table.usesAutomaticRowHeights = false
    table.dataSource = coordinator
    table.delegate = coordinator
    scroll.automaticallyAdjustsContentInsets = false
    scroll.documentView = table
    coordinator.attach(scroll)
    coordinator.apply(makeInput(), scroll)
    let codeIndex = try #require(coordinator.rows.rows.firstIndex { $0.item.kind == .code })
    let midCodeY = table.rect(ofRow: codeIndex).minY + 40
    NotificationCenter.default.post(name: NSScrollView.willStartLiveScrollNotification, object: scroll)
    scroll.contentView.scroll(to: CGPoint(x: 0, y: midCodeY))
    scroll.reflectScrolledClipView(scroll.contentView)
    NotificationCenter.default.post(name: NSScrollView.didLiveScrollNotification, object: scroll)
    NotificationCenter.default.post(name: NSScrollView.didEndLiveScrollNotification, object: scroll)
    #expect(!app.timeline.state(for: id).isFollowingBottom)
    let yBeforeStream = scroll.contentView.bounds.minY
    let deltaJSON = """
    {"agentId":"a","epoch":"e","timestamp":"t","seqStart":4,"seq":5,
     "event":{"type":"timeline","provider":"p","item":{"type":"assistant_message","text":"let extra1 = 1\\nlet extra2 = 2\\nlet extra3 = 3\\n"}}}
    """
    app.timeline.apply(try JSONDecoder().decode(AgentStream.self, from: Data(deltaJSON.utf8)))
    coordinator.apply(makeInput(), scroll)
    #expect(abs(scroll.contentView.bounds.minY - yBeforeStream) < 1)
    let firstBefore = table.rect(ofRow: 0).height
    let secondStepsIndex = try #require(coordinator.rows.rows.firstIndex { $0.id == .steps(3) })
    let secondBefore = table.rect(ofRow: secondStepsIndex).height
    app.timeline.toggleSteps(1, for: id)
    app.timeline.toggleSteps(3, for: id)
    coordinator.apply(makeInput(), scroll)
    let totalGrowth = (table.rect(ofRow: 0).height - firstBefore)
        + (table.rect(ofRow: secondStepsIndex).height - secondBefore)
    #expect(totalGrowth > 0)
    #expect(abs(scroll.contentView.bounds.minY - (yBeforeStream + totalGrowth)) < 1)
    let aboveRow = table.rect(ofRow: 0)
    let insideRow = table.rect(ofRow: codeIndex)
    let currentTop = scroll.contentView.bounds.minY + 40
    #expect(TimelineAnchor.shouldAnchorResize(kind: .steps, frame: aboveRow, topEdge: currentTop))
    #expect(!TimelineAnchor.shouldAnchorResize(kind: .code, frame: insideRow, topEdge: currentTop))
    let aboveBefore = table.rect(ofRow: 0).height
    app.timeline.toggleSteps(1, for: id)
    let delta2 = """
    {"agentId":"a","epoch":"e","timestamp":"t","seqStart":4,"seq":6,
     "event":{"type":"timeline","provider":"p","item":{"type":"assistant_message","text":"let extra4 = 4\\nlet extra5 = 5\\nlet extra6 = 6\\n"}}}
    """
    app.timeline.apply(try JSONDecoder().decode(AgentStream.self, from: Data(delta2.utf8)))
    let yBeforeMixed = scroll.contentView.bounds.minY
    coordinator.apply(makeInput(), scroll)
    let aboveDelta = table.rect(ofRow: 0).height - aboveBefore
    #expect(aboveDelta < 0)
    #expect(abs(scroll.contentView.bounds.minY - (yBeforeMixed + aboveDelta)) < 1)
    NotificationCenter.default.removeObserver(coordinator)
}
#endif

@Test @MainActor func resizeAnchorRulesAndShrinkClamping() {
    let partial = CGRect(x: 0, y: 120, width: 640, height: 240)
    let fullyAbove = CGRect(x: 0, y: 10, width: 640, height: 140)
    #expect(TimelineAnchor.shouldAnchorResize(kind: .media, frame: partial, topEdge: 200))
    #expect(TimelineAnchor.shouldAnchorResize(kind: .visual, frame: partial, topEdge: 200))
    #expect(!TimelineAnchor.shouldAnchorResize(kind: .code, frame: partial, topEdge: 200))
    #expect(!TimelineAnchor.shouldAnchorResize(kind: .steps, frame: partial, topEdge: 200))
    #expect(TimelineAnchor.shouldAnchorResize(kind: .code, frame: fullyAbove, topEdge: 200))
    #expect(TimelineAnchor.shouldAnchorResize(kind: .steps, frame: fullyAbove, topEdge: 200))
    #expect(TimelineAnchor.adjustedOffset(originalY: 500, delta: -120, topInset: 40, bottomOffset: 380) == 380)
    #expect(TimelineAnchor.adjustedOffset(originalY: 500, delta: -120, topInset: 40, bottomOffset: 420) == 380)
    #expect(TimelineAnchor.adjustedOffset(originalY: 20, delta: -120, topInset: 40, bottomOffset: 420) == -40)
    let batched = TimelineAnchor.batchAnchorDelta([
        (kind: .steps, frame: CGRect(x: 0, y: 100, width: 640, height: 100), newHeight: 300),
        (kind: .code, frame: CGRect(x: 0, y: 520, width: 640, height: 130), newHeight: 210),
    ], topEdge: 500)
    #expect(batched == 200)
}

@Test @MainActor func mediaCacheDefersDeleteWhileFileIsRetained() throws {
    TimelineMediaCache.shared.clear()
    defer { TimelineMediaCache.shared.clear() }
    let dir = FileManager.default.temporaryDirectory
    let retained = dir.appendingPathComponent("ren-retained-\(UUID().uuidString).bin")
    try Data(repeating: 1, count: 64).write(to: retained)
    TimelineMediaCache.shared.store(serverURL: "ws://one.test/ws", source: "/img/0", url: retained, image: nil)
    TimelineMediaCache.shared.retainFile(retained)
    for index in 1...35 {
        let extra = dir.appendingPathComponent("ren-evict-\(index)-\(UUID().uuidString).bin")
        try Data(repeating: 2, count: 64).write(to: extra)
        TimelineMediaCache.shared.store(serverURL: "ws://one.test/ws", source: "/img/\(index)", url: extra, image: nil)
    }
    #expect(TimelineMediaCache.shared.peekEntry(serverURL: "ws://one.test/ws", source: "/img/0") == nil)
    #expect(FileManager.default.fileExists(atPath: retained.path))
    TimelineMediaCache.shared.releaseFile(retained)
    #expect(!FileManager.default.fileExists(atPath: retained.path))
    let bounded = TimelineMediaCache(maxDims: 4, maxEntries: 4, maxBytes: 32)
    let oversized = dir.appendingPathComponent("ren-oversized-\(UUID().uuidString).bin")
    try Data(repeating: 3, count: 64).write(to: oversized)
    bounded.retainFile(oversized)
    bounded.store(serverURL: "ws://one.test/ws", source: "/img/big", url: oversized, image: nil)
    #expect(bounded.peekEntry(serverURL: "ws://one.test/ws", source: "/img/big") == nil)
    #expect(FileManager.default.fileExists(atPath: oversized.path))
    bounded.releaseFile(oversized)
    #expect(!FileManager.default.fileExists(atPath: oversized.path))
}

@Test @MainActor func thumbnailCacheVariantDoesNotCorruptFullImageDims() throws {
    let cache = TimelineMediaCache()
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let context = try #require(CGContext(data: nil, width: 240, height: 180, bitsPerComponent: 8,
                                         bytesPerRow: 240 * 4, space: colorSpace,
                                         bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    let thumb = try #require(context.makeImage())
    let remote = try #require(URL(string: "http://one.test/local-image?path=shot.png"))
    cache.store(serverURL: "ws://one.test/ws", source: "/shot.png", url: remote, image: thumb,
                localPath: true, variant: .thumbnail)
    #expect(cache.peekEntry(serverURL: "ws://one.test/ws", source: "/shot.png", localPath: true,
                            variant: .thumbnail)?.image != nil)
    #expect(cache.peekEntry(serverURL: "ws://one.test/ws", source: "/shot.png", localPath: true,
                            variant: .full) == nil)
    #expect(cache.cachedHeight(serverURL: "ws://one.test/ws", source: "/shot.png", width: 640) == nil)
    let encodedSource = "/tmp/a%20b.png"
    let mdURL = try #require(URL(string: "http://one.test/local-image?path=%2Ftmp%2Fa%20b.png"))
    let attURL = try #require(URL(string: "http://one.test/local-image?path=%2Ftmp%2Fa%2520b.png"))
    cache.store(serverURL: "ws://one.test/ws", source: encodedSource, url: mdURL, image: thumb,
                localPath: false, variant: .full)
    cache.store(serverURL: "ws://one.test/ws", source: encodedSource, url: attURL, image: thumb,
                localPath: true, variant: .full)
    #expect(cache.peekEntry(serverURL: "ws://one.test/ws", source: encodedSource, localPath: false,
                            variant: .full)?.url == mdURL)
    #expect(cache.peekEntry(serverURL: "ws://one.test/ws", source: encodedSource, localPath: true,
                            variant: .full)?.url == attURL)
    #expect(cache.peekEntry(serverURL: "ws://one.test/ws", source: encodedSource, localPath: true,
                            variant: .thumbnail) == nil)
}

@Test func mediaDecoderResizesAndCleansSource() async throws {
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let context = try #require(CGContext(data: nil, width: 320, height: 240, bitsPerComponent: 8,
                                         bytesPerRow: 320 * 4, space: colorSpace,
                                         bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    let image = try #require(context.makeImage())
    let temp = FileManager.default.temporaryDirectory.appendingPathComponent("ren-decode-\(UUID().uuidString).png")
    let destination = try #require(CGImageDestinationCreateWithURL(temp as CFURL, UTType.png.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(destination, image, nil)
    #expect(CGImageDestinationFinalize(destination))
    let (saved, thumb) = try await MediaDecoder.decodeThumbnail(from: temp, maxPixelSize: 120, persistFile: false)
    #expect(saved == nil)
    #expect(thumb.width == 120)
    #expect(!FileManager.default.fileExists(atPath: temp.path))
    let temp2 = FileManager.default.temporaryDirectory.appendingPathComponent("ren-decode2-\(UUID().uuidString).png")
    let dest2 = try #require(CGImageDestinationCreateWithURL(temp2 as CFURL, UTType.png.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(dest2, image, nil)
    #expect(CGImageDestinationFinalize(dest2))
    let (persisted, full) = try await MediaDecoder.decodeThumbnail(from: temp2, maxPixelSize: 1600, persistFile: true)
    let persistedURL = try #require(persisted)
    defer { try? FileManager.default.removeItem(at: persistedURL) }
    #expect(full.width == 320)
    #expect(!FileManager.default.fileExists(atPath: temp2.path))
    #expect(FileManager.default.fileExists(atPath: persistedURL.path))
}

@Test @MainActor func userMessageAttachmentsParseImagesVideosAndFilesSafely() throws {
    let raw = """
    {"type":"user_message","text":"Check these","images":[
      {"id":"i1","path":"/tmp/one.png","fileName":"one.png","mimeType":"image/png","size":10},
      {"id":"i2","path":"/tmp/two.png","fileName":"two.png","mimeType":"image/png","size":10},
      {"id":"bad","path":"//evil.example/x.png","fileName":"bad.png","mimeType":"image/png","size":10}
    ],"attachments":[
      {"type":"uploaded_file","id":"i1","path":"/tmp/one.png","fileName":"one.png","mimeType":"image/png","size":10,"role":"image"},
      {"type":"uploaded_file","id":"i3","path":"/tmp/three.png","fileName":"three.png","mimeType":"image/png","size":10,"role":"image"},
      {"type":"uploaded_file","id":"v1","path":"/tmp/demo.mp4","fileName":"demo.mp4","mimeType":"video/mp4","size":20},
      {"type":"uploaded_file","id":"f1","path":"/tmp/notes.pdf","fileName":"notes.pdf","mimeType":"application/pdf","size":30},
      {"type":"text","title":"Snippet","text":"hi"},
      {"type":"text","title":"Fork","contextKind":"chat_history","text":"ignored"}
    ]}
    """
    let item = try JSONDecoder().decode(TimelineItem.self, from: Data(raw.utf8))
    #expect(item.userMedia.map(\.media.source) == ["/tmp/one.png", "/tmp/two.png", "/tmp/three.png", "/tmp/demo.mp4"])
    #expect(item.userMedia.map(\.media.video) == [false, false, false, true])
    #expect(item.userFiles.map(\.name) == ["notes.pdf", "Snippet"])
    let special = """
    {"type":"user_message","text":"Special","images":[
      {"id":"s1","path":"/tmp/screen#2%20shot.png","fileName":"screen#2%20shot.png","mimeType":"image/png","size":10}
    ],"attachments":[
      {"type":"uploaded_file","id":"v2","path":"/tmp/clip#1%25.mp4","fileName":"clip#1%25.mp4","mimeType":"video/mp4","size":20}
    ]}
    """
    let specialItem = try JSONDecoder().decode(TimelineItem.self, from: Data(special.utf8))
    let imgMedia = try #require(specialItem.userMedia.first?.media)
    let vidMedia = try #require(specialItem.userMedia.last?.media)
    let imgURL = try imgMedia.url(serverURL: "ws://one.test/ws")
    let vidURL = try vidMedia.url(serverURL: "ws://one.test/ws")
    #expect(URLComponents(url: imgURL, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "path" })?.value == "/tmp/screen#2%20shot.png")
    #expect(URLComponents(url: vidURL, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "path" })?.value == "/tmp/clip#1%25.mp4")

    let app = try RenAppCoordinator(config: .init(serverURL: "ws://one.test/ws"), appVersion: "1")
    let id = AgentId("u")
    let many = (0..<10).map { i in
        """
        {"id":"m\(i)","path":"/tmp/shot\(i).png","fileName":"shot\(i).png","mimeType":"image/png","size":10}
        """
    }.joined(separator: ",")
    let page = """
    {"agentId":"u","epoch":"e","direction":"tail","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":false,"startCursor":{"epoch":"e","seq":1},"endCursor":{"epoch":"e","seq":2},
     "window":{"minSeq":1,"maxSeq":2,"nextSeq":3},"entries":[
       {"seqStart":1,"seqEnd":1,"provider":"p","timestamp":"t",
        "item":{"type":"user_message","text":"One","images":[{"id":"s0","path":"/tmp/s0.png","fileName":"s0.png","mimeType":"image/png","size":10}]}},
       {"seqStart":2,"seqEnd":2,"provider":"p","timestamp":"t",
        "item":{"type":"user_message","text":"Ten","images":[\(many)]}}
     ]}
    """
    app.timeline.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(page.utf8)))
    let actions = TimelineActions(serverURL: "ws://one.test/ws", thread: { _ in }, toggle: { _ in }, visual: { _ in },
                                  draft: { _ in }, follow: { _ in }, older: { $0() })
    let rows = TimelineRows(actions: actions)
    _ = rows.apply(app.timeline.state(for: id), containerWidth: 390, theme: .slate)
    #expect(rows.rows.count == 2)
    #expect(rows.rows[1].bodyHeight > rows.rows[0].bodyHeight + 50)
}

@Test @MainActor func prependReusesUnchangedRowsWithoutRebuildingText() throws {
    let app = try RenAppCoordinator(config: .init(serverURL: "ws://one.test/ws"), appVersion: "1")
    let id = AgentId("a")
    let tail = """
    {"agentId":"a","epoch":"e","direction":"tail","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":true,"startCursor":{"epoch":"e","seq":20},"endCursor":{"epoch":"e","seq":21},
     "window":{"minSeq":1,"maxSeq":21,"nextSeq":22},"entries":[
       {"seqStart":20,"seqEnd":20,"provider":"p","timestamp":"t","item":{"type":"assistant_message","text":"Keep me"}},
       {"seqStart":21,"seqEnd":21,"provider":"p","timestamp":"t","item":{"type":"assistant_message","text":"Tail end"}}
     ]}
    """
    app.timeline.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(tail.utf8)))
    let actions = TimelineActions(serverURL: "ws://one.test/ws", thread: { _ in }, toggle: { _ in }, visual: { _ in },
                                  draft: { _ in }, follow: { _ in }, older: { $0() })
    let rows = TimelineRows(actions: actions)
    _ = rows.apply(app.timeline.state(for: id), containerWidth: 640, theme: .slate)
    let firstAttrBefore = try #require(rows.rows[0].presentation?.text)
    let older = """
    {"agentId":"a","epoch":"e","direction":"before","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":false,"startCursor":{"epoch":"e","seq":10},"endCursor":{"epoch":"e","seq":19},
     "window":{"minSeq":1,"maxSeq":21,"nextSeq":22},"entries":[
       {"seqStart":10,"seqEnd":10,"provider":"p","timestamp":"t","item":{"type":"assistant_message","text":"Earlier"}}
     ]}
    """
    app.timeline.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(older.utf8)))
    let changes = rows.apply(app.timeline.state(for: id), containerWidth: 640, theme: .slate)
    #expect(changes?.reset == true)
    let reused = try #require(rows.rows.first { $0.id == .block(20, 0) })
    let firstAttrAfter = try #require(reused.presentation?.text)
    #expect(firstAttrAfter === firstAttrBefore)
}

#if os(macOS)
@Test @MainActor func themeChangePreservesScrollAnchorOnReset() throws {
    let app = try RenAppCoordinator(config: .init(serverURL: "ws://localhost"), appVersion: "1")
    let id = AgentId("a")
    let entries = (1...24).map { seq in
        let text = "Line \(seq) " + String(repeating: "anchor ", count: 16)
        return """
        {"seqStart":\(seq),"seqEnd":\(seq),"provider":"p","timestamp":"t",
         "item":{"type":"assistant_message","text":"\(text)"}}
        """
    }.joined(separator: ",")
    let tail = """
    {"agentId":"a","epoch":"e","direction":"tail","gap":false,"reset":false,"staleCursor":false,
     "hasNewer":false,"hasOlder":false,"startCursor":{"epoch":"e","seq":1},"endCursor":{"epoch":"e","seq":24},
     "window":{"minSeq":1,"maxSeq":24,"nextSeq":25},"entries":[\(entries)]}
    """
    app.timeline.apply(try JSONDecoder().decode(TimelinePage.self, from: Data(tail.utf8)))
    let actions = TimelineActions(serverURL: "ws://localhost", thread: { _ in }, toggle: { _ in }, visual: { _ in },
                                  draft: { _ in }, follow: { app.timeline.followBottom($0, for: id) }, older: { $0() })
    let size = CGSize(width: 480, height: 320)
    func makeInput(_ theme: RenTheme) -> NativeTimeline {
        NativeTimeline(state: app.timeline.state(for: id), actions: actions, size: size,
                       top: 40, bottom: 60, theme: theme, reduced: true)
    }
    let coordinator = NativeTimeline.Coordinator(actions: actions)
    let scroll = NSScrollView(frame: CGRect(origin: .zero, size: size))
    let table = coordinator.table
    let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("Timeline"))
    column.width = size.width
    table.addTableColumn(column)
    table.usesAutomaticRowHeights = false
    table.dataSource = coordinator
    table.delegate = coordinator
    scroll.automaticallyAdjustsContentInsets = false
    scroll.documentView = table
    coordinator.attach(scroll)
    coordinator.apply(makeInput(.slate), scroll)
    NotificationCenter.default.post(name: NSScrollView.willStartLiveScrollNotification, object: scroll)
    let midY = table.rect(ofRow: 12).minY
    scroll.contentView.scroll(to: CGPoint(x: 0, y: midY))
    scroll.reflectScrolledClipView(scroll.contentView)
    NotificationCenter.default.post(name: NSScrollView.didLiveScrollNotification, object: scroll)
    NotificationCenter.default.post(name: NSScrollView.didEndLiveScrollNotification, object: scroll)
    #expect(!app.timeline.state(for: id).isFollowingBottom)
    #expect(coordinator.rows.willReset(for: app.timeline.state(for: id), containerWidth: size.width, theme: .black))
    coordinator.apply(makeInput(.black), scroll)
    #expect(abs(scroll.contentView.bounds.minY - midY) < 1)
    #expect(coordinator.rows.rows.first?.theme == .black)
    NotificationCenter.default.removeObserver(coordinator)
}
#endif

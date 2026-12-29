import Foundation
import RenDesign
import RenMarkdown
import RenProtocol
@testable import RenState
import Testing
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

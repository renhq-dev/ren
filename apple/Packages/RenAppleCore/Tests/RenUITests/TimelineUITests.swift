import Foundation
import RenDesign
import RenMarkdown
import RenProtocol
import RenState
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
                                  draft: { _ in }, follow: { _ in }, older: {})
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
                                  draft: { _ in }, follow: { app.timeline.followBottom($0, for: id) }, older: {})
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
                                  older: { loads += 1 })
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
#endif

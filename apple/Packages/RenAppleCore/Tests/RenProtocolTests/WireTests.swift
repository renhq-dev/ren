import Foundation
import Testing
@testable import RenProtocol

@Test func urlsAndEdgeRoutes() throws {
    #expect(try RenURLHelper.webSocketURL(from: " localhost:8080 ").absoluteString == "ws://localhost:8080/ws")
    #expect(try RenURLHelper.webSocketURL(from: "https://example.invalid/").absoluteString == "wss://example.invalid/ws")
    #expect(try RenURLHelper.httpOrigin(from: "ws://[::1]:8080/ws?q=1").absoluteString == "http://[::1]:8080")
    #expect(throws: DaemonClientError.invalidURL) { try RenURLHelper.webSocketURL(from: "file:///private") }
    #expect(RenURLHelper.shouldDefaultToReadOnly(urlString: "localhost:5173"))
    #expect(RenURLHelper.shouldDefaultToReadOnly(urlString: "ws://localhost:6768/ws"))
    #expect(!RenURLHelper.shouldDefaultToReadOnly(urlString: "http://localhost:8080"))
    let builder = try RenEdgeURLBuilder(urlString: "wss://example.invalid/ws?q=1")
    #expect(try builder.image(path: "/file").path == "/local-image")
    #expect(try builder.video(path: "/file").path == "/local-video")
    let url = try builder.visual(path: "/file +&?.html", token: "a+b")
    #expect(url.path == "/local-visual")
    #expect(url.scheme == "https")
    #expect(!url.absoluteString.contains("+"))
    #expect(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems == [
        URLQueryItem(name: "path", value: "/file +&?.html"), URLQueryItem(name: "token", value: "a+b"),
    ])
    #expect(URLRequest(url: url).value(forHTTPHeaderField: "Origin") == nil)
}

@Test func typedIdentifiers() throws {
    func roundTrip<T: Codable & Equatable>(_ id: T) throws {
        let data = try JSONEncoder().encode(id)
        #expect(try JSONDecoder().decode(T.self, from: data) == id)
    }
    try roundTrip(HostId("host"))
    try roundTrip(AgentId("agent"))
    try roundTrip(WorkspaceId("workspace"))
    try roundTrip(TerminalId("terminal"))
    try roundTrip(SubscriptionId("subscription"))
    try roundTrip(RequestId("request"))
    let peer = HostKey(hostId: HostId("host"), rawId: "a")
    try roundTrip(peer)
    #expect(peer != HostKey(hostId: nil, rawId: "a"))
    #expect(try JSONEncoder().encode(AgentId("a")) == Data(#""a""#.utf8))
}

@Test func frames() throws {
    for opcode in TerminalStreamOpcode.allCases {
        let frame = TerminalStreamFrame(opcode: opcode, slot: 255, payload: Data([0, 255, 4]))
        #expect(TerminalStreamFrame.decode(frame.encode()) == frame)
    }
    #expect(TerminalStreamFrame.decode(Data([7, 42, 65]))?.opcode == .replayData)
    let id = RequestId("文")
    let metadata = FileBeginMetadata(mime: "text/plain", size: 1, encoding: .utf8, modifiedAt: "now")
    let frames: [FileTransferFrame] = [.begin(id, metadata), .chunk(id, Data([65])), .end(id)]
    for frame in frames {
        let data = try frame.encode()
        #expect(FileTransferFrame.decode((Data([0]) + data).dropFirst()) == frame)
    }
    #expect(try frames[1].encode() == Data([0x11, 3, 0xe6, 0x96, 0x87, 65]))
    #expect(FileTransferFrame.decode(try frames[0].encode().dropLast()) == nil)
    #expect(FileTransferFrame.decode(Data([0x12, 1, 65, 0])) == nil)
    #expect(throws: DaemonClientError.invalidMessage) {
        try FileTransferFrame.end(RequestId(String(repeating: "a", count: 256))).encode()
    }
}

@Test func timelineReconciliation() throws {
    func page(_ epoch: String, _ seq: Int, direction: String = "tail", gap: Bool = false) throws -> TimelinePage {
        let json = """
        {"agentId":"a","direction":"\(direction)","epoch":"\(epoch)","reset":\(gap),"staleCursor":false,"gap":\(gap),
        "window":{"minSeq":1,"maxSeq":\(seq),"nextSeq":\(seq+1)},"hasOlder":true,"hasNewer":false,
        "startCursor":{"epoch":"\(epoch)","seq":\(seq)},"endCursor":{"epoch":"\(epoch)","seq":\(seq)},
        "entries":[{"seqStart":\(seq),"seqEnd":\(seq),"timestamp":"t","provider":"p",
        "item":{"type":"assistant_message","text":"a"}}]}
        """
        return try JSONDecoder().decode(TimelinePage.self, from: Data(json.utf8))
    }
    func delta(_ seq: Int, _ text: String) throws -> AgentStream {
        let json = """
        {"agentId":"a","seq":\(seq),"seqStart":2,"epoch":"first","timestamp":"t","event":{
        "type":"timeline","provider":"p","item":{"type":"assistant_message","text":"\(text)"}}}
        """
        return try JSONDecoder().decode(AgentStream.self, from: Data(json.utf8))
    }
    var reducer = TimelineReducer(agentId: AgentId("a"))
    reducer.apply(try delta(4, "c"))
    reducer.apply(try page("first", 2))
    #expect(reducer.hasGap)
    reducer.apply(try delta(3, "b"))
    reducer.apply(try delta(3, "b"))
    reducer.apply(try page("first", 1, direction: "before"))
    reducer.apply(try page("first", 2))
    #expect(reducer.entries.map(\.id) == [1, 2])
    #expect(reducer.entries.last?.item.text == "abc")
    #expect(reducer.endCursor?.seq == 4)
    #expect(!reducer.hasGap)
    reducer.apply(.replacement(agentId: AgentId("a"), epoch: "second"))
    reducer.apply(try page("first", 3))
    reducer.apply(try delta(5, "d"))
    #expect(reducer.entries.isEmpty)
    #expect(reducer.needsTail)
    reducer.apply(try page("second", 1))
    reducer.apply(try page("second", 9, direction: "after", gap: true))
    #expect(reducer.entries.map(\.id) == [9])
    #expect(!reducer.hasGap)
}

@Test func boundedWindowIgnoresEarlierAnchorsAndStaleTails() throws {
    let decoder = JSONDecoder()
    func page(_ direction: String, seq: Int, anchor: Int) throws -> TimelinePage {
        let json = """
        {"agentId":"a","direction":"\(direction)","epoch":"e","reset":false,"staleCursor":false,"gap":false,
        "window":{"minSeq":1,"maxSeq":\(seq),"nextSeq":\(seq + 1)},"hasOlder":\(seq > 1),"hasNewer":false,
        "startCursor":{"epoch":"e","seq":\(seq)},"endCursor":{"epoch":"e","seq":\(seq)},
        "entries":[{"seqStart":\(anchor),"seqEnd":\(seq),"timestamp":"t","provider":"p",
        "item":{"type":"tool_call","callId":"c","status":"completed"}}]}
        """
        return try decoder.decode(TimelinePage.self, from: Data(json.utf8))
    }
    func event(_ seq: Int, anchor: Int) throws -> AgentStream {
        let json = """
        {"agentId":"a","seq":\(seq),"seqStart":\(anchor),"epoch":"e","timestamp":"t","event":{
        "type":"timeline","provider":"p","item":{"type":"tool_call","callId":"c","status":"completed"}}}
        """
        return try decoder.decode(AgentStream.self, from: Data(json.utf8))
    }

    let empty = """
    {"agentId":"a","direction":"tail","epoch":"e","reset":false,"staleCursor":false,"gap":false,
    "window":{"minSeq":0,"maxSeq":0,"nextSeq":1},"hasOlder":false,"hasNewer":false,
    "startCursor":null,"endCursor":null,"entries":[]}
    """
    var growing = TimelineReducer(agentId: AgentId("a"))
    growing.apply(try decoder.decode(TimelinePage.self, from: Data(empty.utf8)))
    for seq in 1...3 { growing.apply(try event(seq, anchor: seq)) }
    growing.apply(try page("tail", seq: 3, anchor: 3))
    var restored = growing
    growing.apply(try event(4, anchor: 1))
    restored.apply(try page("after", seq: 4, anchor: 1))
    for reducer in [growing, restored] {
        #expect(reducer.entries.map(\.seqEnd) == [4, 2, 3])
        #expect(reducer.startCursor?.seq == 1)
        #expect(!reducer.hasOlder)
        #expect(!reducer.hasGap)
    }

    var live = TimelineReducer(agentId: AgentId("a"))
    live.apply(try page("tail", seq: 30, anchor: 30))
    var catchUp = live
    live.apply(try event(31, anchor: 2))
    catchUp.apply(try page("after", seq: 31, anchor: 2))
    for var reducer in [live, catchUp] {
        reducer.apply(try event(32, anchor: 32))
        reducer.apply(try page("tail", seq: 1, anchor: 1))
        #expect(reducer.entries.map(\.id) == [30, 32])
        #expect(reducer.startCursor?.seq == 30)
        #expect(reducer.endCursor?.seq == 32)
        #expect(reducer.hasOlder)
        #expect(!reducer.hasGap)
    }
}

@Test func resourceRedirectsStayOnOrigin() async throws {
    let delegate = RenResourceLoader.Redirects()
    let session = URLSession(configuration: .ephemeral)
    defer { session.invalidateAndCancel() }
    let url = try #require(URL(string: "https://one.invalid/start"))
    let task = session.dataTask(with: url)
    let response = try #require(HTTPURLResponse(url: url, statusCode: 302, httpVersion: nil, headerFields: nil))
    for (target, allowed) in [
        ("https://one.invalid/next", true), ("https://ONE.invalid:443/path", true),
        ("http://one.invalid/path", false), ("https://two.invalid/path", false),
        ("https://one.invalid:8080/path", false), ("https://user@" + "one.invalid/path", false),
    ] {
        let request = URLRequest(url: try #require(URL(string: target)))
        let result = await delegate.urlSession(session, task: task, willPerformHTTPRedirection: response, newRequest: request)
        #expect(result?.url == (allowed ? request.url : nil), "Redirect \(target)")
    }
}

@Test func mediaRoutesEncodeLocalPathsOnce() throws {
    let edge = try RenEdgeURLBuilder(urlString: "ws://example.invalid")
    for source in ["file:///tmp/a%20b%2B.mov", "sandbox:/tmp/a%20b%2B.mov", "/tmp/a%20b+.mov"] {
        #expect(try edge.media(source: source, video: true) == edge.video(path: "/tmp/a b+.mov"))
    }
    #expect(throws: DaemonClientError.invalidURL) { try edge.media(source: "file://peer/file", video: false) }
    #expect(throws: DaemonClientError.invalidURL) { try edge.media(source: "relative.png", video: false) }
}

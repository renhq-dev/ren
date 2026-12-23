import XCTest

final class Driver: XCTestCase {
  func testScript() throws {
    let env = ProcessInfo.processInfo.environment
    guard let commands = env["REN_SIM_COMMANDS"], !commands.isEmpty else {
      XCTFail("REN_SIM_COMMANDS is not set")
      return
    }
    let text = try String(contentsOfFile: commands, encoding: .utf8)
    let bundle = env["REN_SIM_BUNDLE"].flatMap { $0.isEmpty ? nil : $0 } ?? "dev.renhq.ren"
    let shots = env["REN_SIM_SHOTS"].flatMap { $0.isEmpty ? nil : $0 } ?? NSTemporaryDirectory()
    let app = XCUIApplication(bundleIdentifier: bundle)
    var log = ""
    defer {
      if let path = env["REN_SIM_LOG"], !path.isEmpty {
        try? log.write(toFile: path, atomically: true, encoding: .utf8)
      } else {
        print(log)
      }
    }
    func at(_ x: Double, _ y: Double) -> XCUICoordinate {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0)).withOffset(CGVector(dx: x, dy: y))
    }
    for raw in text.components(separatedBy: .newlines) {
      let line = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      if line.isEmpty || line.hasPrefix("#") { continue }
      let parts = line.split(separator: " ", maxSplits: 1).map(String.init)
      let cmd = parts[0]
      let rest = (parts.count > 1 ? parts[1] : "").replacingOccurrences(of: "\\n", with: "\n")
      let n = rest.split(separator: " ").compactMap { Double($0) }
      let started = Date()
      switch cmd {
      case "launch": app.launch()
      case "activate": app.activate()
      case "terminate": app.terminate()
      case "tap": at(n[0], n[1]).tap()
      case "dtap": at(n[0], n[1]).doubleTap()
      case "press": at(n[0], n[1]).press(forDuration: n[2])
      case "drag":
        at(n[0], n[1]).press(
          forDuration: n[4], thenDragTo: at(n[2], n[3]),
          withVelocity: XCUIGestureVelocity(n.count > 5 ? n[5] : 1500), thenHoldForDuration: 0.05)
      case "scroll": at(n[0], n[1]).scroll(byDeltaX: n[2], deltaY: n[3])
      case "flicktap":
        try flickThenTap(
          from: CGPoint(x: n[0], y: n[1]), to: CGPoint(x: n[2], y: n[3]), seconds: n[4],
          tapAfter: n[5], tap: CGPoint(x: n[6], y: n[7]))
      case "type": app.typeText(rest)
      case "ftype": app.textFields.firstMatch.typeText(rest)
      case "vtype": app.textViews.firstMatch.typeText(rest)
      case "key": app.keyboards.keys[rest].firstMatch.tap()
      case "keys":
        for ch in rest { app.keyboards.keys[String(ch)].firstMatch.tap() }
      case "copy": UIPasteboard.general.string = rest
      case "clearpb": UIPasteboard.general.items = []
      case "tapmenu": app.menuItems[rest].firstMatch.tap()
      case "wait": Thread.sleep(forTimeInterval: n[0])
      case "shot":
        let url = URL(fileURLWithPath: shots).appendingPathComponent("\(rest).png")
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: url)
        log += "shot \(url.path)\n"
      case "portrait": XCUIDevice.shared.orientation = .portrait
      case "landscape", "landscape-left": XCUIDevice.shared.orientation = .landscapeLeft
      case "landscape-right": XCUIDevice.shared.orientation = .landscapeRight
      case "upside-down": XCUIDevice.shared.orientation = .portraitUpsideDown
      case "dump": log += app.debugDescription + "\n"
      case "kbd":
        let kb = app.keyboards.firstMatch
        log += "keyboard exists=\(kb.exists) frame=\(kb.exists ? NSCoder.string(for: kb.frame) : "-")\n"
      default:
        log += "unknown command: \(line)\n"
        XCTFail("Unknown command: \(line)")
        return
      }
      log += String(format: "%.3f %@ %.0fms\n", started.timeIntervalSince1970, line, Date().timeIntervalSince(started) * 1000)
    }
  }

  private func flickThenTap(from: CGPoint, to: CGPoint, seconds: Double, tapAfter: Double, tap: CGPoint) throws {
    typealias InitTouch = @convention(c) (AnyObject, Selector, CGPoint, Double) -> AnyObject
    typealias MoveTo = @convention(c) (AnyObject, Selector, CGPoint, Double) -> Void
    typealias LiftUp = @convention(c) (AnyObject, Selector, Double) -> Void
    typealias InitRecord = @convention(c) (AnyObject, Selector, NSString, Int64) -> AnyObject
    typealias AddPath = @convention(c) (AnyObject, Selector, AnyObject) -> Void
    typealias Synthesize = @convention(c) (AnyObject, Selector, AnyObject, @escaping @convention(block) (Bool, NSError?) -> Void) -> Void
    func alloc(_ name: String) throws -> AnyObject {
      guard let cls = NSClassFromString(name) as? NSObject.Type else {
        throw NSError(domain: "RenSimDriver", code: 1, userInfo: [NSLocalizedDescriptionKey: "missing \(name)"])
      }
      return cls.perform(NSSelectorFromString("alloc")).takeUnretainedValue()
    }
    func call<T>(_ target: AnyObject, _ name: String, as type: T.Type) -> (Selector, T) {
      let sel = NSSelectorFromString(name)
      return (sel, unsafeBitCast(target.method(for: sel), to: type))
    }
    func touch(at point: CGPoint, offset: Double) throws -> AnyObject {
      let raw = try alloc("XCPointerEventPath")
      let (sel, fn) = call(raw, "initForTouchAtPoint:offset:", as: InitTouch.self)
      return fn(raw, sel, point, offset)
    }
    guard let synthesizer = XCUIDevice.shared.perform(NSSelectorFromString("eventSynthesizer"))?.takeUnretainedValue() else {
      throw NSError(domain: "RenSimDriver", code: 2, userInfo: [NSLocalizedDescriptionKey: "no eventSynthesizer"])
    }
    func play(_ path: AnyObject, _ name: String, _ seconds: Double) throws {
      let rawRecord = try alloc("XCSynthesizedEventRecord")
      let (recordSel, initRecord) = call(rawRecord, "initWithName:interfaceOrientation:", as: InitRecord.self)
      let record = initRecord(rawRecord, recordSel, name as NSString, 1)
      let (addSel, add) = call(record, "addPointerEventPath:", as: AddPath.self)
      add(record, addSel, path)
      let (synthSel, synthesize) = call(synthesizer, "synthesizeEvent:completion:", as: Synthesize.self)
      let done = expectation(description: name)
      var failure: NSError?
      synthesize(synthesizer, synthSel, record) { ok, error in
        if !ok { failure = error ?? NSError(domain: "RenSimDriver", code: 3) }
        done.fulfill()
      }
      wait(for: [done], timeout: seconds + 10)
      if let failure { throw failure }
    }
    let flick = try touch(at: from, offset: 0)
    let (moveSel, move) = call(flick, "moveToPoint:atOffset:", as: MoveTo.self)
    move(flick, moveSel, to, seconds)
    let (liftSel, lift) = call(flick, "liftUpAtOffset:", as: LiftUp.self)
    lift(flick, liftSel, seconds)
    let press = try touch(at: tap, offset: 0)
    lift(press, liftSel, 0.05)
    let lifted = Date()
    try play(flick, "flick", seconds)
    let remaining = tapAfter - Date().timeIntervalSince(lifted) + seconds
    if remaining > 0 { Thread.sleep(forTimeInterval: remaining) }
    try play(press, "tap", 0.05)
  }
}

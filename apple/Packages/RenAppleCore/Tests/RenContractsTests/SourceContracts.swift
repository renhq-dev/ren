import Foundation
import Testing

let packageRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
let appleRoot = packageRoot.deletingLastPathComponent().deletingLastPathComponent()

private let pii = try! NSRegularExpression(pattern: [
    #"/Users\/|/home/[\w.-]+/"#,
    #"(?i:tail[0-9a-f]{5,}|[\w.-]+\.ts\.net\b|\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+\b)"#,
    #"[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}"#,
    #"(?i:\b[0-9a-f]{8}-(?:[0-9a-f]{16}|[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b)"#,
    #"(?:DEVELOPMENT_TEAM|APPLE_API_KEY|teamID)["']?\s*[:=]\s*["']?[A-Z0-9]{10}\b"#,
].joined(separator: "|"))

private let device = try! NSRegularExpression(pattern: #"(?i)\b[0-9a-f]{40}\b"#)

private struct Boundary {
    let pattern: NSRegularExpression
    let owners: Set<String>
    let fix: String

    init(_ pattern: String, _ owners: [String], _ fix: String) {
        self.pattern = try! NSRegularExpression(pattern: pattern)
        self.owners = Set(owners.map { "Packages/RenAppleCore/Sources/" + $0 })
        self.fix = fix
    }
}

private let boundaries = [
    Boundary(#"\bURLSession\b"#, ["RenProtocol/DaemonClient.swift", "RenProtocol/RenEdgeURLBuilder.swift"], "use RenResourceLoader or DaemonClient"),
    Boundary(#"\bWKWebView\b"#, ["RenUI/Visuals/VisualWebView.swift"], "use VisualDocumentView"),
    Boundary(#"\bUserDefaults\b"#, ["RenState/PreferencesStore.swift"], "inject PreferencesStore"),
    Boundary(#""/local-"#, ["RenProtocol/RenEdgeURLBuilder.swift"], "call RenEdgeURLBuilder"),
    Boundary(#"\b(?:CADisplayLink|Timer)\b"#, ["RenUI/Timeline/TimelineMotion.swift"], "use BottomChase"),
]

private func violations(in source: String, file: String, owners: inout [Int: Set<String>]) -> [String] {
    var failures: [String] = []
    let range = NSRange(location: 0, length: source.utf16.count)
    func report(_ match: NSTextCheckingResult, _ message: String) {
        let line = (source as NSString).substring(to: match.range.location).utf8.count { $0 == 10 } + 1
        failures.append("\(file):\(line) \(message)")
    }
    for match in pii.matches(in: source, range: range) {
        report(match, "Zero PII: use CLI arguments, environment variables or runtime discovery.")
    }
    for match in device.matches(in: source, range: range) {
        if file.hasSuffix("Package.resolved") {
            let text = source as NSString
            let line = text.substring(with: text.lineRange(for: match.range))
            if line.contains(#/^\s*"revision"\s*:\s*"[0-9a-f]{40}",?\s*$/#) { continue }
        }
        report(match, "Zero PII: discover device identifiers at runtime.")
    }
    if file.hasSuffix(".swift"), !file.hasPrefix("Packages/RenAppleCore/Tests/") {
        for (ruleIndex, rule) in boundaries.enumerated() {
            for match in rule.pattern.matches(in: source, range: range) {
                if rule.owners.contains(file) {
                    owners[ruleIndex, default: []].insert(file)
                } else {
                    report(match, "Single owner \(rule.owners.sorted().joined(separator: ", ")): \(rule.fix).")
                }
            }
        }
        if let match = source.firstMatch(of: #/@unchecked\s+Sendable/#) {
            let line = source[..<match.range.lowerBound].utf8.count { $0 == 10 } + 1
            failures.append("\(file):\(line) Swift concurrency: use checked Sendable or actor isolation.")
        }
    }
    let ext = (file as NSString).pathExtension
    let script = ["sh", "bash", "zsh", "py"].contains(ext) || source.hasPrefix("#!")
    for (index, line) in source.components(separatedBy: "\n").enumerated() {
        let location = "\(file):\(index + 1)"
        if ext == "swift" {
            if file.hasSuffix("Package.swift"), index == 0, line == "// swift-tools-version: 6.2" { continue }
            guard line.contains("//") || line.contains("/*") else { continue }
            let code = line.replacing(#/"(?:\\.|[^"\\])*"/#, with: "")
            if code.contains("//") || code.contains("/*") {
                failures.append("\(location) Zero comments: remove the Swift comment and use descriptive names.")
            }
        } else if script || ext == "yml" || ext == "yaml" {
            if index == 0 && line.hasPrefix("#!") { continue }
            if line.contains(#/(?:^|\s)#/#) {
                failures.append("\(location) Zero comments: remove the script or YAML comment.")
            }
        }
    }
    return failures
}

@Test func appleSourcesAreGeneric() throws {
    let process = Process()
    let output = Pipe()
    process.executableURL = URL(filePath: "/usr/bin/git")
    process.currentDirectoryURL = appleRoot
    process.arguments = ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."]
    process.standardOutput = output
    try process.run()
    let data = output.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    try #require(process.terminationStatus == 0, "apple/:1 Source coverage: run inside a Git checkout.")
    let files = String(decoding: data, as: UTF8.self).split(separator: "\0").map(String.init)
    try #require(!files.isEmpty, "apple/:1 Source coverage: restore tracked files.")
    var owners: [Int: Set<String>] = [:]
    for file in files {
        let source = try String(contentsOf: appleRoot.appending(path: file), encoding: .utf8)
        for failure in violations(in: source, file: file, owners: &owners) {
            Issue.record(Comment(rawValue: failure))
        }
    }
    for (ruleIndex, rule) in boundaries.enumerated() {
        for owner in rule.owners {
            #expect(owners[ruleIndex, default: []].contains(owner),
                    "\(owner):1 Single owner: remove the stale exception or restore the owner.")
        }
    }
    for directory in ["App/", "Packages/RenAppleCore/Sources/", "Packages/RenAppleCore/Tests/"] {
        #expect(files.contains { $0.hasPrefix(directory) && $0.hasSuffix(".swift") }, "\(directory):1 Restore Swift coverage.")
    }
    for file in ["project.yml", "AGENTS.md", "App/Info-iOS.plist", "Packages/RenAppleCore/Sources/RenUI/Resources/Localizable.xcstrings"] {
        #expect(files.contains(file), "\(file):1 Source coverage: restore this tracked file.")
    }
    #expect(files.contains { $0.hasPrefix("scripts/") && $0.hasSuffix(".sh") }, "scripts/:1 Restore the shell scan.")
}

private func rejects(_ source: String, file: String, rule: String) {
    var owners: [Int: Set<String>] = [:]
    let result = violations(in: "\n\(source)", file: file, owners: &owners)
    #expect(result.contains { $0.hasPrefix("\(file):2 \(rule)") }, "\(file):2 Restore detection for \(rule).")
}

@Test func rejectsPersonalData() {
    let samples = [
        "/" + "Users/example", "tail" + "abcde", "example@" + "example.invalid",
        "100." + "64.1.2", "DEVELOPMENT_TEAM: " + String(repeating: "X", count: 10),
        "DEVELOPMENT_TEAM: '" + String(repeating: "0", count: 10) + "'",
        String(repeating: "0", count: 8) + "-" + String(repeating: "0", count: 16),
        String(repeating: "0", count: 40), UUID().uuidString,
    ]
    for sample in samples {
        for file in ["project.yml", "AGENTS.md", "file.plist", "catalog.xcstrings", "asset.json", "dev.sh", "App.swift"] {
            rejects(sample, file: file, rule: "Zero PII")
        }
    }
}

@Test func rejectsCommentsAndBoundaryLeaks() {
    for (file, text) in [("App.swift", "let a = 1 // trailing"), ("Test.swift", "/* block */"),
                         ("dev.sh", "# note"), ("project.yml", "name: ren # note"), ("extra.yaml", "# note")] {
        rejects(text, file: file, rule: "Zero comments")
    }
    for text in ["URLSession.shared", "URLSession\n .shared", "WKWebView()", "UserDefaults.standard",
                 "\"/local-image\"", "CADisplayLink()", "Timer.scheduledTimer"] {
        rejects(text, file: "App/Feature.swift", rule: "Single owner")
    }
    rejects("@unchecked Sendable", file: "App/Feature.swift", rule: "Swift concurrency")
}

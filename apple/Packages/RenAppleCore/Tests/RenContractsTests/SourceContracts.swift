import Foundation
import Testing

let packageRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

private func violations(in source: String, file: String) -> [String] {
    let personal = [
        #"/Users\/"#,
        #"(?i)tail[0-9a-f]{5,}|[\w.-]+\.ts\.net\b"#,
        #"[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}"#,
        #"(?i)\b[0-9a-f]{8}-(?:[0-9a-f]{16}|[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b"#,
        #"DEVELOPMENT_TEAM["']?\s*[:=]\s*["']?[A-Z0-9]{10}\b"#,
    ]
    let legacyDevice = #"(?i)\b[0-9a-f]{40}\b"#
    var failures: [String] = []
    for (index, line) in source.components(separatedBy: "\n").enumerated() {
        let location = "\(file):\(index + 1)"
        let revision = file.hasSuffix("Package.resolved") && line.contains(#""revision""#)
        if personal.contains(where: { line.range(of: $0, options: .regularExpression) != nil })
            || (!revision && line.range(of: legacyDevice, options: .regularExpression) != nil) {
            failures.append("\(location) Zero PII: use CLI arguments, environment variables or runtime discovery.")
        }
        if file.hasSuffix(".swift") {
            if file.hasSuffix("Package.swift"), index == 0, line == "// swift-tools-version: 6.2" { continue }
            let code = line.replacingOccurrences(of: #""(?:\\.|[^"\\])*""#, with: "", options: .regularExpression)
            if code.contains("//") || code.contains("/*") {
                failures.append("\(location) Zero comments: remove the Swift comment and use descriptive names.")
            }
        } else if file.hasSuffix(".sh") || file.hasSuffix(".yml") || file.hasSuffix(".py") {
            if file.hasSuffix(".sh"), index == 0, line == "#!/usr/bin/env bash" { continue }
            if line.range(of: #"(?:^|\s)#"#, options: .regularExpression) != nil {
                failures.append("\(location) Zero comments: remove the script or YAML comment.")
            }
        }
    }
    return failures
}

@Test func appleSourcesAreGeneric() throws {
    let root = packageRoot.deletingLastPathComponent().deletingLastPathComponent()
    let files = try #require(FileManager.default.enumerator(atPath: root.path))
    var scanned: [String] = []
    for case let file as String in files {
        let url = root.appendingPathComponent(file)
        if [".build", ".swiftpm", "DerivedData"].contains(url.lastPathComponent) || file.hasSuffix(".xcodeproj") {
            files.skipDescendants()
            continue
        }
        guard ["swift", "yml", "plist", "xcstrings", "resolved", "sh", "py"].contains(url.pathExtension) else { continue }
        scanned.append(file)
        for failure in violations(in: try String(contentsOf: url, encoding: .utf8), file: file) {
            Issue.record(Comment(rawValue: failure))
        }
    }
    for directory in ["App/", "Packages/RenAppleCore/Sources/", "Packages/RenAppleCore/Tests/"] {
        #expect(scanned.contains { $0.hasPrefix(directory) && $0.hasSuffix(".swift") }, "Restore Swift coverage in \(directory)")
    }
    #expect(scanned.contains("project.yml"), "Restore the XcodeGen project in apple/project.yml")
    #expect(scanned.contains { $0.hasPrefix("scripts/") && $0.hasSuffix(".sh") }, "Restore the apple/scripts scan")
}

private let personalSamples: [String] = [
    "/" + "Users/example",
    "tail" + "abcde",
    "example@" + "example.invalid",
    "DEVELOPMENT_TEAM: " + String(repeating: "X", count: 10),
    "DEVELOPMENT_TEAM: '" + String(repeating: "0", count: 10) + "'",
    String(repeating: "0", count: 8) + "-" + String(repeating: "0", count: 16),
    String(repeating: "0", count: 40),
    UUID().uuidString,
]

@Test(arguments: personalSamples)
func rejectsPersonalData(_ text: String) {
    let result = violations(in: "\n\(text)", file: "project.yml")
    #expect(result.first?.hasPrefix("project.yml:2 Zero PII") == true)
}

@Test(arguments: [
    ("App.swift", "let a = 1 // trailing"),
    ("Test.swift", "/* block */"),
    ("dev.sh", "# note"),
    ("project.yml", "name: ren # note"),
])
func rejectsComments(file: String, text: String) {
    let result = violations(in: "\n\(text)", file: file)
    #expect(result.first?.hasPrefix("\(file):2 Zero comments") == true)
}

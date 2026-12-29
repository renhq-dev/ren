import Foundation
import Testing

private let allowed: [String: Set<String>] = [
    "RenProtocol": [],
    "RenMarkdown": [],
    "RenDesign": [],
    "RenState": ["RenProtocol", "RenMarkdown"],
    "RenUI": ["RenProtocol", "RenMarkdown", "RenState", "RenDesign", "libghostty-spm.GhosttyTerminal"],
]

private struct Manifest: Decodable {
    struct Target: Decodable {
        let name: String
        let type: String
        let dependencies: [[String: [String?]]]
    }
    let targets: [Target]
}

private func graphViolations(_ source: String) throws -> [String] {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: directory) }
    try source.write(to: directory.appendingPathComponent("Package.swift"), atomically: true, encoding: .utf8)

    let output = Pipe()
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/swift")
    process.arguments = ["package", "--package-path", directory.path, "dump-package"]
    process.standardOutput = output
    try process.run()
    let data = output.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    try #require(process.terminationStatus == 0, "Package.swift:1 Fix the SwiftPM manifest before checking dependencies.")
    let manifest = try JSONDecoder().decode(Manifest.self, from: data)
    try #require(!manifest.targets.isEmpty, "Package.swift:1 Dependency graph: declare the SwiftPM targets.")
    var libraries = Set<String>()
    var graph: [String: Set<String>] = [:]
    for target in manifest.targets {
        if target.type != "test" { libraries.insert(target.name) }
        graph[target.name] = try Set(target.dependencies.map { dependency in
            let values = try #require(dependency.values.first)
            let name = try #require(values.first ?? nil)
            if dependency["product"] != nil {
                return try #require(values[1]) + "." + name
            }
            return name
        })
    }

    let lines = source.components(separatedBy: "\n")
    var failures: [String] = []
    for name in Set(graph.keys).union(allowed.keys).sorted() {
        let line = lines.firstIndex { $0.contains("name: \"\(name)\"") && !$0.contains(".library") } ?? 0
        let location = "Package.swift:\(line + 1) \(name)"
        if (libraries.contains(name) || allowed[name] != nil) && graph[name] != allowed[name] {
            let fix = allowed[name].map { "declare exactly \($0.sorted())" } ?? "remove this extra library"
            failures.append("\(location) Dependency boundary: \(fix).")
        }
        var pending = Array(graph[name] ?? [])
        var visited = Set<String>()
        while let next = pending.popLast() {
            if next == name {
                failures.append("\(location) Dependency cycle: remove the back edge to \(name).")
                break
            }
            if visited.insert(next).inserted {
                pending.append(contentsOf: graph[next] ?? [])
            }
        }
    }
    return failures
}

@Test func libraryBoundaries() throws {
    let source = try String(contentsOf: packageRoot.appendingPathComponent("Package.swift"), encoding: .utf8)
    try #require(!source.isEmpty, "Package.swift:1 Dependency graph: restore the manifest.")
    for failure in try graphViolations(source) {
        Issue.record(Comment(rawValue: failure))
    }
}

@Test func rejectsCyclesAndUnexpectedEdges() throws {
    let manifest = """
    \("/" + "/") swift-tools-version: 6.2
    import PackageDescription
    let package = Package(name: "Invalid", targets: [
        .target(name: "RenState", dependencies: ["RenProtocol", "RenMarkdown", "RenUI", "RenDesign"]),
        .target(name: "RenUI", dependencies: [.target(name: "RenState")]),
        .target(name: "RenDesign", dependencies: ["RenMarkdown"]),
    ])
    """
    let failures = try graphViolations(manifest)
    #expect(failures.contains { $0.contains("Package.swift:4 RenState Dependency cycle") })
    #expect(failures.contains { $0.contains("Package.swift:4 RenState Dependency boundary") })
    #expect(failures.contains { $0.contains("Package.swift:6 RenDesign Dependency boundary") })
}

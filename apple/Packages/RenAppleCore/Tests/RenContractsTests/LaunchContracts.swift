import Foundation
import Testing

private func opaqueLaunchColor(_ channels: [String: String]) -> Bool {
    let normalized = channels.compactMapValues { channel in
        Double(channel).map { channel.contains(".") ? $0 : $0 / 255 }
    }
    return normalized == ["red": 0, "green": 0, "blue": 0, "alpha": 1]
}

@Test func launchBackgroundIsOpaqueBlack() throws {
    let app = appleRoot.appending(path: "App")
    let plist = try Data(contentsOf: app.appending(path: "Info-iOS.plist"))
    let fix = "App/Info-iOS.plist:1 Launch surface: set UILaunchScreen.UIColorName to an opaque black asset."
    let info = try #require(PropertyListSerialization.propertyList(from: plist, format: nil) as? [String: Any], Comment(rawValue: fix))
    let launch = try #require(info["UILaunchScreen"] as? [String: String], Comment(rawValue: fix))
    let name = try #require(launch["UIColorName"], Comment(rawValue: fix))
    let file = "Launch.xcassets/\(name).colorset/Contents.json"
    let data = try Data(contentsOf: app.appending(path: file))
    let lines = String(decoding: data, as: UTF8.self).components(separatedBy: "\n")
    let components = lines.indices.filter { lines[$0].contains("\"components\"") }
    let asset = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    let colors = try #require(asset["colors"] as? [[String: Any]])
    try #require(!colors.isEmpty, "App/\(file):1 Launch surface: define at least one opaque black color.")
    for (i, entry) in colors.enumerated() {
        let line = components.indices.contains(i) ? components[i] + 1 : 1
        let color = entry["color"] as? [String: Any]
        let channels = color?["components"] as? [String: String] ?? [:]
        #expect(opaqueLaunchColor(channels), "App/\(file):\(line) Launch surface: set RGB to zero and alpha to 1.000.")
    }
}

@Test func rejectsTransparentLaunchAsset() {
    #expect(!opaqueLaunchColor(["red": "0", "green": "0", "blue": "0", "alpha": "0.500"]))
}

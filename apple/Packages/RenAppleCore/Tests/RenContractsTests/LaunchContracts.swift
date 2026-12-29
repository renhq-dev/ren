import Foundation
import Testing

@Test func launchBackgroundIsOpaqueBlack() throws {
    let app = packageRoot.deletingLastPathComponent().deletingLastPathComponent().appending(path: "App")
    let plist = try Data(contentsOf: app.appending(path: "Info-iOS.plist"))
    let info = try #require(PropertyListSerialization.propertyList(from: plist, format: nil) as? [String: Any])
    let launch = try #require(info["UILaunchScreen"] as? [String: String])
    let name = try #require(launch["UIColorName"])
    let data = try Data(contentsOf: app.appending(path: "Launch.xcassets/\(name).colorset/Contents.json"))
    let asset = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    let colors = try #require(asset["colors"] as? [[String: Any]])
    #expect(!colors.isEmpty)
    for entry in colors {
        let color = try #require(entry["color"] as? [String: Any])
        let channels = try #require(color["components"] as? [String: String])
        let normalized = channels.compactMapValues { channel in
            Double(channel).map { channel.contains(".") ? $0 : $0 / 255 }
        }
        #expect(normalized == ["red": 0, "green": 0, "blue": 0, "alpha": 1])
    }
}

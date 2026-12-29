// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "RenAppleCore",
    defaultLocalization: "en",
    platforms: [.macOS(.v15), .iOS(.v18)],
    products: [
        .library(name: "RenProtocol", targets: ["RenProtocol"]),
        .library(name: "RenMarkdown", targets: ["RenMarkdown"]),
        .library(name: "RenDesign", targets: ["RenDesign"]),
        .library(name: "RenState", targets: ["RenState"]),
        .library(name: "RenUI", targets: ["RenUI"]),
    ],
    dependencies: [
        .package(url: "https://github.com/Lakr233/libghostty-spm.git", from: "2.2.2026122402"),
    ],
    targets: [
        .target(name: "RenProtocol"),
        .target(name: "RenMarkdown"),
        .target(name: "RenDesign"),
        .target(name: "RenState", dependencies: ["RenProtocol", "RenMarkdown"]),
        .target(
            name: "RenUI",
            dependencies: [
                "RenProtocol", "RenMarkdown", "RenState", "RenDesign",
                .product(name: "GhosttyTerminal", package: "libghostty-spm"),
            ],
            resources: [.process("Resources")]
        ),
        .testTarget(name: "RenProtocolTests", dependencies: ["RenProtocol"]),
        .testTarget(name: "RenMarkdownTests", dependencies: ["RenMarkdown"]),
        .testTarget(name: "RenStateTests", dependencies: ["RenState", "RenProtocol"]),
        .testTarget(name: "RenDesignTests", dependencies: ["RenDesign"]),
        .testTarget(name: "RenUITests", dependencies: ["RenUI"]),
        .testTarget(name: "RenContractsTests", dependencies: ["RenDesign", "RenState", "RenProtocol"]),
        .testTarget(name: "RenFuzzTests", dependencies: ["RenProtocol", "RenMarkdown", "RenState", "RenUI"]),
    ]
)

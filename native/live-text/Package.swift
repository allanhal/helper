// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "live-text",
    platforms: [.macOS(.v14)],
    dependencies: [.package(url: "https://github.com/FluidInference/FluidAudio.git", exact: "0.18.8")],
    targets: [
        .executableTarget(
            name: "live-text",
            dependencies: [.product(name: "FluidAudio", package: "FluidAudio")],
            swiftSettings: [.swiftLanguageMode(.v5)])
    ]
)

// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "TradingCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "TradingCore", targets: ["TradingCore"]),
    ],
    targets: [
        .target(name: "TradingCore"),
        .testTarget(name: "TradingCoreTests", dependencies: ["TradingCore"]),
    ]
)

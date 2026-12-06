import Foundation

/// Deterministic, Codable random number generator (SplitMix64) so simulations and tests are reproducible.
public struct SeededRandom: RandomNumberGenerator, Codable, Hashable, Sendable {
    public private(set) var state: UInt64
    private var spareGaussian: Double?

    public init(seed: UInt64) {
        self.state = seed
    }

    public mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }

    /// Uniform in (0, 1).
    public mutating func nextUnit() -> Double {
        let value = Double(next() >> 11) / Double(1 << 53)
        return min(max(value, 1e-12), 1 - 1e-12)
    }

    /// Standard normal sample (Box–Muller).
    public mutating func nextGaussian() -> Double {
        if let spare = spareGaussian {
            spareGaussian = nil
            return spare
        }
        let u1 = nextUnit()
        let u2 = nextUnit()
        let radius = (-2 * Foundation.log(u1)).squareRoot()
        let angle = 2 * Double.pi * u2
        spareGaussian = radius * Foundation.sin(angle)
        return radius * Foundation.cos(angle)
    }
}

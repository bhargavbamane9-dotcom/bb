import Foundation

public extension Decimal {
    /// Rounds to `scale` decimal places.
    func rounded(scale: Int = 2, mode: NSDecimalNumber.RoundingMode = .plain) -> Decimal {
        var value = self
        var result = Decimal()
        NSDecimalRound(&result, &value, scale, mode)
        return result
    }

    /// Rounds to a multiple of `tick` (for example 0.05 for NSE options, 0.25 for ES futures).
    func roundedToTick(_ tick: Decimal, mode: NSDecimalNumber.RoundingMode = .plain) -> Decimal {
        guard tick > 0 else { return self }
        let units = (self / tick).rounded(scale: 0, mode: mode)
        return (units * tick).rounded(scale: 6)
    }

    /// True when the value is an exact multiple of `tick`.
    func isMultiple(ofTick tick: Decimal) -> Bool {
        guard tick > 0 else { return true }
        return roundedToTick(tick) == self.rounded(scale: 6)
    }

    var doubleValue: Double { NSDecimalNumber(decimal: self).doubleValue }

    /// Converts a binary floating-point value to a Decimal without the noise that `Decimal(Double)` carries.
    init(fromDouble value: Double, scale: Int = 6) {
        self = Decimal(value).rounded(scale: scale)
    }
}

public func max(_ a: Decimal, _ b: Decimal) -> Decimal { a > b ? a : b }
public func min(_ a: Decimal, _ b: Decimal) -> Decimal { a < b ? a : b }

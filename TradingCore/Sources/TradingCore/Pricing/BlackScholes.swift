import Foundation

/// European option pricing, used by the simulator so that option prices move consistently with their underlying,
/// lose time value as expiry approaches, and settle at intrinsic value.
public enum BlackScholes {
    public static func normalCDF(_ x: Double) -> Double { 0.5 * erfc(-x / 2.0.squareRoot()) }

    public static func price(_ right: OptionRight, spot: Double, strike: Double, years: Double, rate: Double,
                             volatility: Double) -> Double {
        guard spot > 0, strike > 0 else { return 0 }
        guard years > 0, volatility > 0 else { return intrinsic(right, spot: spot, strike: strike) }
        let sqrtT = years.squareRoot()
        let d1 = (log(spot / strike) + (rate + 0.5 * volatility * volatility) * years) / (volatility * sqrtT)
        let d2 = d1 - volatility * sqrtT
        let discount = exp(-rate * years)
        switch right {
        case .call: return spot * normalCDF(d1) - strike * discount * normalCDF(d2)
        case .put: return strike * discount * normalCDF(-d2) - spot * normalCDF(-d1)
        }
    }

    public static func intrinsic(_ right: OptionRight, spot: Double, strike: Double) -> Double {
        right == .call ? max(0, spot - strike) : max(0, strike - spot)
    }

    public static func intrinsic(_ right: OptionRight, spot: Decimal, strike: Decimal) -> Decimal {
        right == .call ? max(0, spot - strike) : max(0, strike - spot)
    }

    /// Simple volatility smile with a put skew, so OTM puts are a little richer than OTM calls.
    public static func smiledVolatility(atm: Double, spot: Double, strike: Double) -> Double {
        let m = log(strike / spot)
        return max(0.05, atm * (1 + 2.5 * m * m) - 0.25 * m * atm)
    }
}

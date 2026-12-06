import Foundation

/// Estimated margin. Brokers compute the binding number at order time; these estimates are shown with an "est." label.
public enum MarginCalculator {
    /// Initial margin to open `contracts` futures at `price`.
    public static func futuresMargin(_ instrument: Instrument, price: Decimal, contracts: Int) -> Decimal {
        let q = Decimal(contracts)
        switch instrument.margin {
        case .percentOfNotional(let rate)?:
            return (price * q * instrument.unitsPerContract * rate).rounded(scale: 2)
        case .fixedPerContract(let perContract)?:
            return perContract * q
        default:
            // Conservative fallback: 20% of notional.
            return (price * q * instrument.unitsPerContract * Decimal(string: "0.2")!).rounded(scale: 2)
        }
    }

    /// Margin to hold `contracts` short options.
    ///
    /// - US (Cboe / Reg-T naked rule, per contract): premium + max(20% × underlying − out-of-the-money amount,
    ///   10% × underlying for calls or 10% × strike for puts), × multiplier.
    /// - India: % of underlying notional (approximates SPAN + exposure for a naked short).
    public static func shortOptionMargin(_ instrument: Instrument, optionPrice: Decimal, underlyingPrice: Decimal,
                                         contracts: Int) -> Decimal {
        guard let strike = instrument.strike, let right = instrument.right else { return 0 }
        let q = Decimal(contracts)
        switch instrument.margin {
        case .regT?:
            let s = underlyingPrice
            let otm = right == .call ? max(0, strike - s) : max(0, s - strike)
            let floor = right == .call ? s * Decimal(string: "0.10")! : strike * Decimal(string: "0.10")!
            let perShare = optionPrice + max(s * Decimal(string: "0.20")! - otm, floor)
            return (perShare * instrument.multiplier * Decimal(instrument.lotSize) * q).rounded(scale: 2)
        case .percentOfUnderlying(let rate)?:
            return (underlyingPrice * q * instrument.unitsPerContract * rate).rounded(scale: 2)
        default:
            return (underlyingPrice * q * instrument.unitsPerContract * Decimal(string: "0.2")!).rounded(scale: 2)
        }
    }
}

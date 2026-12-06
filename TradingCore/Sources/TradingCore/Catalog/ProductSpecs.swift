import Foundation

/// Lot sizes are set per contract. NSE/BSE revise them periodically, so a lot size can differ between expiries
/// of the same product (e.g. SENSEX 20 for Dec 2026 contracts, 25 from Jan 2027).
public enum LotSizeRule: Codable, Hashable, Sendable {
    case fixed(Int)
    case changesFrom(YearMonth, before: Int, after: Int)

    public func lotSize(for contractMonth: YearMonth) -> Int {
        switch self {
        case .fixed(let size): return size
        case .changesFrom(let month, let before, let after): return contractMonth < month ? before : after
        }
    }
}

public enum SymbolStyle: String, Codable, Hashable, Sendable {
    /// NSE/BSE: NIFTY26DECFUT, NIFTY26DEC26000CE (monthly), NIFTY26D0826000CE (weekly)
    case india
    /// CME: ESH7. OCC options: AAPL261218C00250000
    case us
}

public struct UnderlyingSpec: Codable, Hashable, Sendable {
    public var symbol: String
    public var name: String
    public var market: Market
    public var exchange: Exchange
    public var kind: InstrumentKind
    public var schedule: MarketSchedule
    public var tickSize: Decimal
    /// Starting price for the simulator (sample value, not real market data).
    public var samplePrice: Double
    /// Annualised volatility used by the simulator and for option pricing.
    public var volatility: Double

    public var id: String { "\(exchange.rawValue):\(symbol)" }

    public func instrument() -> Instrument {
        Instrument(symbol: symbol, name: name, market: market, exchange: exchange, kind: kind,
                   schedule: schedule, tickSize: tickSize)
    }
}

public struct FuturesSpec: Codable, Hashable, Sendable {
    public var root: String
    public var name: String
    public var underlyingID: String
    public var exchange: Exchange
    public var schedule: MarketSchedule
    public var rule: ExpiryRule
    public var expiryHour: Int
    public var expiryMinute: Int
    public var contractsListed: Int
    public var lotSize: LotSizeRule
    public var multiplier: Decimal
    public var multiplierUnit: String?
    public var tickSize: Decimal
    public var settlement: Settlement
    public var margin: MarginSpec
    public var carryRate: Double
    public var symbolStyle: SymbolStyle

    public func contract(for expiry: ContractExpiry, underlying: UnderlyingSpec) -> Instrument {
        let symbol: String
        switch symbolStyle {
        case .india:
            symbol = "\(root)\(String(expiry.contractMonth.year % 100))\(expiry.contractMonth.abbrev.uppercased())FUT"
        case .us:
            symbol = "\(root)\(expiry.contractMonth.cmeCode)\(expiry.contractMonth.year % 10)"
        }
        return Instrument(
            symbol: symbol, name: "\(name) \(expiry.contractMonth.label)", market: exchange.market, exchange: exchange,
            kind: .future, schedule: schedule, tickSize: tickSize, lotSize: lotSize.lotSize(for: expiry.contractMonth),
            multiplier: multiplier, underlyingID: underlyingID, underlyingSymbol: underlying.name, productCode: root,
            expiry: expiry.date, contractMonth: expiry.contractMonth.label, settlement: settlement, isMonthlyExpiry: true,
            multiplierUnit: multiplierUnit, margin: margin, carryRate: carryRate
        )
    }
}

public struct OptionsSpec: Codable, Hashable, Sendable {
    public var root: String
    public var underlyingID: String
    public var exchange: Exchange
    public var schedule: MarketSchedule
    /// Weekly expiry weekday (1 = Sun … 7 = Sat), if the product has weeklies.
    public var weeklyWeekday: Int?
    /// SPY/QQQ list an expiry every trading day.
    public var dailyExpiries: Bool
    public var monthlyRule: ExpiryRule
    public var shortDatedCount: Int
    public var monthlyCount: Int
    public var expiryHour: Int
    public var expiryMinute: Int
    public var strikeInterval: Decimal
    public var lotSize: LotSizeRule
    public var multiplier: Decimal
    public var tickSize: Decimal
    public var tickSizeBelow3: Decimal?
    public var exerciseStyle: ExerciseStyle
    public var settlement: Settlement
    public var margin: MarginSpec
    public var symbolStyle: SymbolStyle

    public func expiries(after now: Date) -> [ContractExpiry] {
        let monthly = ExpiryCalendar.upcoming(rule: monthlyRule, schedule: schedule, hour: expiryHour,
                                              minute: expiryMinute, after: now, count: monthlyCount)
        var short: [ContractExpiry] = []
        if dailyExpiries {
            short = ExpiryCalendar.upcomingDaily(schedule: schedule, hour: expiryHour, minute: expiryMinute, after: now, count: shortDatedCount)
        } else if let weekday = weeklyWeekday {
            short = ExpiryCalendar.upcomingWeekly(weekday: weekday, schedule: schedule, hour: expiryHour,
                                                  minute: expiryMinute, after: now, count: shortDatedCount)
        }
        return ExpiryCalendar.merge(short, monthly: monthly)
    }

    public func option(expiry: ContractExpiry, strike: Decimal, right: OptionRight, underlying: UnderlyingSpec) -> Instrument {
        Instrument(
            symbol: symbol(expiry: expiry, strike: strike, right: right),
            name: "\(underlying.name) \(Format.strike(strike)) \(right.label)",
            market: exchange.market, exchange: exchange, kind: .option, schedule: schedule, tickSize: tickSize,
            lotSize: lotSize.lotSize(for: expiry.contractMonth), multiplier: multiplier, underlyingID: underlyingID,
            underlyingSymbol: underlying.symbol, productCode: root, expiry: expiry.date,
            contractMonth: expiry.contractMonth.label, strike: strike, right: right, exerciseStyle: exerciseStyle,
            settlement: settlement, isMonthlyExpiry: expiry.isMonthly, margin: margin, tickSizeBelow3: tickSizeBelow3
        )
    }

    /// Exchange trading symbol.
    public func symbol(expiry: ContractExpiry, strike: Decimal, right: OptionRight) -> String {
        let yy = String(format: "%02d", expiry.day.year % 100)
        switch symbolStyle {
        case .india:
            if expiry.isMonthly {
                return "\(root)\(yy)\(expiry.contractMonth.abbrev.uppercased())\(Format.strike(strike))\(right.indiaCode)"
            }
            let monthCode = expiry.day.month <= 9 ? String(expiry.day.month) : ["O", "N", "D"][expiry.day.month - 10]
            return "\(root)\(yy)\(monthCode)\(String(format: "%02d", expiry.day.day))\(Format.strike(strike))\(right.indiaCode)"
        case .us:
            let date = String(format: "%@%02d%02d", yy, expiry.day.month, expiry.day.day)
            let strikeThousandths = NSDecimalNumber(decimal: (strike * 1000).rounded(scale: 0)).intValue
            return "\(root)\(date)\(right.occCode)\(String(format: "%08d", strikeThousandths))"
        }
    }
}

public struct OptionChainRow: Codable, Hashable, Identifiable, Sendable {
    public var strike: Decimal
    public var call: Instrument
    public var put: Instrument
    public var id: String { "\(strike)" }

    public init(strike: Decimal, call: Instrument, put: Instrument) {
        self.strike = strike
        self.call = call
        self.put = put
    }
}

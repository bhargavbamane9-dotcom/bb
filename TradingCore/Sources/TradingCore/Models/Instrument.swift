import Foundation

public enum InstrumentKind: String, Codable, CaseIterable, Hashable, Sendable {
    case stock, etf, index, future, option

    public var label: String {
        switch self {
        case .stock: return "Stock"
        case .etf: return "ETF"
        case .index: return "Index"
        case .future: return "Future"
        case .option: return "Option"
        }
    }
}

public enum OptionRight: String, Codable, CaseIterable, Hashable, Sendable {
    case call, put

    public var label: String { self == .call ? "Call" : "Put" }
    /// NSE/BSE suffix.
    public var indiaCode: String { self == .call ? "CE" : "PE" }
    /// OCC letter.
    public var occCode: String { self == .call ? "C" : "P" }
}

public enum ExerciseStyle: String, Codable, Hashable, Sendable { case european, american }

/// How the paper engine estimates margin for a derivative. Brokers compute the real figure (SPAN + exposure in India,
/// exchange/house margins in the US); these are clearly labelled estimates.
public enum MarginSpec: Codable, Hashable, Sendable {
    /// Futures: % of contract notional (India SPAN + exposure approximation).
    case percentOfNotional(Decimal)
    /// Futures: fixed initial margin per contract (how CME margins are quoted).
    case fixedPerContract(Decimal)
    /// Short options (India): % of the underlying notional, approximating SPAN for a naked short option.
    case percentOfUnderlying(Decimal)
    /// Short options (US): Cboe/Reg-T naked option rule.
    case regT
}
public enum Settlement: String, Codable, Hashable, Sendable { case cash, physical }

/// Anything that can be quoted. Stocks, ETFs and derivatives are tradable; indices and commodity reference prices are not.
///
/// Sizing convention used everywhere in the app:
/// - Order quantity is in **shares** for stocks/ETFs and in **lots/contracts** for futures and options.
/// - `lotSize` is the number of units in one lot (NSE/BSE F&O, e.g. NIFTY = 65). It is 1 for US contracts.
/// - `multiplier` is the currency value of a one-point move per unit (US options = 100, ES = 50). It is 1 in India.
/// - Value of an order = price × quantity × lotSize × multiplier (`unitsPerContract`).
public struct Instrument: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var symbol: String
    public var name: String
    public var market: Market
    public var exchange: Exchange
    public var kind: InstrumentKind
    public var schedule: MarketSchedule
    public var tickSize: Decimal
    public var lotSize: Int
    public var multiplier: Decimal

    // Derivatives only
    public var underlyingID: String?
    public var underlyingSymbol: String?
    public var productCode: String?
    public var expiry: Date?
    public var contractMonth: String?
    public var strike: Decimal?
    public var right: OptionRight?
    public var exerciseStyle: ExerciseStyle?
    public var settlement: Settlement?
    public var isMonthlyExpiry: Bool?
    /// What one point of `multiplier` represents, e.g. "barrels", "troy oz", "index points".
    public var multiplierUnit: String?
    public var margin: MarginSpec?
    /// Futures cost-of-carry used by the simulator (annualised).
    public var carryRate: Double?
    /// US Penny Interval Program: options under $3.00 trade in this tick (0.01) while `tickSize` applies at $3.00+.
    public var tickSizeBelow3: Decimal?

    public init(
        id: String? = nil, symbol: String, name: String, market: Market, exchange: Exchange, kind: InstrumentKind,
        schedule: MarketSchedule, tickSize: Decimal, lotSize: Int = 1, multiplier: Decimal = 1,
        underlyingID: String? = nil, underlyingSymbol: String? = nil, productCode: String? = nil, expiry: Date? = nil,
        contractMonth: String? = nil, strike: Decimal? = nil, right: OptionRight? = nil,
        exerciseStyle: ExerciseStyle? = nil, settlement: Settlement? = nil, isMonthlyExpiry: Bool? = nil,
        multiplierUnit: String? = nil, margin: MarginSpec? = nil, carryRate: Double? = nil,
        tickSizeBelow3: Decimal? = nil
    ) {
        self.id = id ?? "\(exchange.rawValue):\(symbol)"
        self.symbol = symbol
        self.name = name
        self.market = market
        self.exchange = exchange
        self.kind = kind
        self.schedule = schedule
        self.tickSize = tickSize
        self.lotSize = lotSize
        self.multiplier = multiplier
        self.underlyingID = underlyingID
        self.underlyingSymbol = underlyingSymbol
        self.productCode = productCode
        self.expiry = expiry
        self.contractMonth = contractMonth
        self.strike = strike
        self.right = right
        self.exerciseStyle = exerciseStyle
        self.settlement = settlement
        self.isMonthlyExpiry = isMonthlyExpiry
        self.multiplierUnit = multiplierUnit
        self.margin = margin
        self.carryRate = carryRate
        self.tickSizeBelow3 = tickSizeBelow3
    }

    /// Minimum price increment at a given price.
    public func tick(at price: Decimal) -> Decimal {
        if let small = tickSizeBelow3, price < 3 { return small }
        return tickSize
    }

    public var currency: Currency { market.currency }
    public var isDerivative: Bool { kind == .future || kind == .option }
    public var isTradable: Bool { kind != .index }
    public var timeZone: TimeZone { schedule.timeZone }

    /// Units of the underlying (× point value) controlled by one order-quantity unit.
    public var unitsPerContract: Decimal { Decimal(lotSize) * multiplier }

    public func isExpired(at date: Date) -> Bool {
        guard let expiry else { return false }
        return date >= expiry
    }

    public func quantityUnit(_ count: Int) -> String {
        let singular: String
        switch (kind, market) {
        case (.stock, _), (.etf, _), (.index, _): singular = "share"
        case (_, .india): singular = "lot"
        case (_, .us): singular = "contract"
        }
        return count == 1 ? singular : singular + "s"
    }

    /// "2 lots (130 units)" / "3 contracts" / "10 shares"
    public func quantityDescription(_ quantity: Int) -> String {
        let base = "\(quantity) \(quantityUnit(quantity))"
        if isDerivative, lotSize > 1 {
            return base + " (\(quantity * lotSize) units)"
        }
        return base
    }

    /// Short label used in lists, e.g. "NIFTY 29 DEC 2026 26000 CE", "AAPL 18 Dec 2026 $250 Call", "ES Mar 2027 (ESH7)".
    public var displayName: String {
        switch kind {
        case .stock, .etf, .index:
            return symbol
        case .future:
            let month = contractMonth ?? ""
            if market == .india { return "\(productCode ?? symbol) \(month.uppercased()) FUT" }
            return "\(productCode ?? symbol) \(month) (\(symbol))"
        case .option:
            guard let expiry, let strike, let right else { return symbol }
            let day = Format.day(expiry, in: timeZone)
            if market == .india {
                return "\(productCode ?? symbol) \(day.uppercased()) \(Format.strike(strike)) \(right.indiaCode)"
            }
            return "\(productCode ?? symbol) \(day) $\(Format.strike(strike)) \(right.label)"
        }
    }

    /// Contract size in words: "Lot size 65 (1 lot = 65 units)", "Multiplier ×100 (1 contract = 100 shares)".
    public var sizeDescription: String {
        switch kind {
        case .stock, .etf: return "1 share"
        case .index: return "Not tradable"
        case .future, .option:
            if market == .india {
                return "Lot size \(lotSize) · 1 lot = \(lotSize) units"
            }
            if kind == .option {
                return "Multiplier ×\(Format.strike(multiplier)) · 1 contract = \(Format.strike(multiplier)) shares"
            }
            let unit = multiplierUnit ?? "points"
            return "Multiplier ×\(Format.strike(multiplier)) · 1 contract = \(currency.symbol)\(Format.strike(multiplier)) per 1.00 move (\(Format.strike(multiplier)) \(unit))"
        }
    }

    /// Full, unambiguous description shown on the order ticket and review screen.
    public var contractDescription: String {
        var parts: [String] = []
        switch kind {
        case .stock, .etf, .index:
            parts.append("\(name) (\(symbol))")
            parts.append(kind.label)
            parts.append(exchange.displayName)
            parts.append(currency.rawValue)
        case .future:
            parts.append("\(underlyingName) futures · \(contractMonth ?? "") contract · \(symbol)")
            if let expiry { parts.append("Last trading \(Format.weekdayDay(expiry, in: timeZone)) \(Format.time(expiry, in: timeZone))") }
            parts.append(exchange.displayName)
            parts.append(sizeDescription)
            parts.append(settlement == .physical ? "Physically settled" : "Cash-settled")
            parts.append(currency.rawValue)
        case .option:
            guard let strike, let right, let expiry else { return symbol }
            let code = market == .india ? " (\(right.indiaCode))" : ""
            parts.append("\(underlyingName) \(right.label.lowercased()) option\(code)")
            parts.append("Strike \(currency.symbol)\(Format.strike(strike))")
            let cycle = (isMonthlyExpiry ?? false) ? "monthly" : "weekly"
            parts.append("Expires \(Format.weekdayDay(expiry, in: timeZone)) \(Format.time(expiry, in: timeZone)) (\(cycle))")
            parts.append(exchange.displayName)
            parts.append(sizeDescription)
            let style = exerciseStyle == .american ? "American" : "European"
            parts.append("\(style), \(settlement == .physical ? "physically settled" : "cash-settled")")
            parts.append("Symbol \(symbol)")
            parts.append(currency.rawValue)
        }
        return parts.joined(separator: " · ")
    }

    private var underlyingName: String {
        if let underlyingSymbol { return underlyingSymbol }
        return productCode ?? symbol
    }
}

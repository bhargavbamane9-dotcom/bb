import Foundation

public enum Market: String, Codable, CaseIterable, Identifiable, Hashable, Sendable {
    case india = "IN"
    case us = "US"

    public var id: String { rawValue }
    public var currency: Currency { self == .india ? .inr : .usd }
    public var displayName: String { self == .india ? "India" : "United States" }
    public var shortName: String { self == .india ? "India" : "US" }
    public var flag: String { self == .india ? "🇮🇳" : "🇺🇸" }
    public var timeZone: TimeZone { self == .india ? .india : .newYork }
}

public enum Currency: String, Codable, CaseIterable, Identifiable, Hashable, Sendable {
    case inr = "INR"
    case usd = "USD"

    public var id: String { rawValue }
    public var symbol: String { self == .inr ? "₹" : "$" }
    public var localeIdentifier: String { self == .inr ? "en_IN" : "en_US" }
    public var market: Market { self == .inr ? .india : .us }
}

/// Exchange / segment codes. F&O segments use the codes Indian brokers use (NFO = NSE F&O, BFO = BSE F&O).
public enum Exchange: String, Codable, CaseIterable, Hashable, Sendable {
    case nse = "NSE"
    case bse = "BSE"
    case nfo = "NFO"
    case bfo = "BFO"
    case nasdaq = "NASDAQ"
    case nyse = "NYSE"
    case arca = "NYSEARCA"
    case cboe = "CBOE"
    case opra = "OPRA"
    case cme = "CME"
    case nymex = "NYMEX"
    case comex = "COMEX"

    public var displayName: String {
        switch self {
        case .nse: return "NSE"
        case .bse: return "BSE"
        case .nfo: return "NSE F&O"
        case .bfo: return "BSE F&O"
        case .nasdaq: return "Nasdaq"
        case .nyse: return "NYSE"
        case .arca: return "NYSE Arca"
        case .cboe: return "Cboe"
        case .opra: return "US Options (OPRA)"
        case .cme: return "CME Globex"
        case .nymex: return "NYMEX"
        case .comex: return "COMEX"
        }
    }

    public var market: Market {
        switch self {
        case .nse, .bse, .nfo, .bfo: return .india
        default: return .us
        }
    }
}

public enum TradingMode: String, Codable, CaseIterable, Identifiable, Hashable, Sendable {
    case paper
    case live

    public var id: String { rawValue }
    public var label: String { self == .paper ? "PAPER" : "LIVE" }
}

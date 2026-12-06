import Foundation
@testable import TradingCore

/// Fixed clock: Monday 7 Dec 2026, 10:30 IST (05:00 UTC) — NSE open, US closed.
let mondayMorningIST: Date = DayKey(2026, 12, 7).date(hour: 10, minute: 30, in: .india)
/// Monday 7 Dec 2026, 11:00 ET — US open, NSE closed.
let mondayMorningET: Date = DayKey(2026, 12, 7).date(hour: 11, minute: 0, in: .newYork)

/// Hand-set prices for deterministic engine tests.
final class FixedPrices: PriceLookup {
    var quotes: [String: Quote] = [:]
    var underlying: [String: Decimal] = [:]
    var now: Date

    init(now: Date) { self.now = now }

    func set(_ instrument: Instrument, bid: Decimal, ask: Decimal, last: Decimal? = nil) {
        quotes[instrument.id] = Quote(instrumentID: instrument.id, last: last ?? (bid + ask) / 2, bid: bid, ask: ask,
                                      previousClose: last ?? bid, timestamp: now, source: .simulated)
    }

    func quote(for instrument: Instrument) -> Quote? { quotes[instrument.id] }

    func underlyingPrice(for instrument: Instrument) -> Decimal? {
        if let id = instrument.underlyingID { return underlying[id] }
        return quotes[instrument.id]?.last
    }
}

extension Decimal {
    init(_ string: String) { self = Decimal(string: string)! }
}

func stock(_ symbol: String = "RELIANCE", market: Market = .india) -> Instrument {
    let catalog = InstrumentCatalog(now: mondayMorningIST)
    return catalog.search(symbol, market: market).first { $0.symbol == symbol }!
}

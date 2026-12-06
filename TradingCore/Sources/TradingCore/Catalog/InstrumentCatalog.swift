import Foundation

/// Instruments available for paper trading, with futures contracts and option chains generated for the current date.
public struct InstrumentCatalog: Sendable {
    public let generatedAt: Date
    public let data: SampleData
    public let underlyings: [Instrument]
    public let futures: [Instrument]
    private let underlyingSpecs: [String: UnderlyingSpec]
    private let byID: [String: Instrument]

    public init(now: Date, data: SampleData = .standard) {
        self.generatedAt = now
        self.data = data
        self.underlyingSpecs = Dictionary(uniqueKeysWithValues: data.underlyings.map { ($0.id, $0) })
        self.underlyings = data.underlyings.map { $0.instrument() }
        var futures: [Instrument] = []
        for spec in data.futures {
            guard let underlying = underlyingSpecs[spec.underlyingID] else { continue }
            let expiries = ExpiryCalendar.upcoming(rule: spec.rule, schedule: spec.schedule, hour: spec.expiryHour,
                                                   minute: spec.expiryMinute, after: now, count: spec.contractsListed)
            futures += expiries.map { spec.contract(for: $0, underlying: underlying) }
        }
        self.futures = futures
        var index: [String: Instrument] = [:]
        for instrument in underlyings + futures { index[instrument.id] = instrument }
        self.byID = index
    }

    public func instrument(id: String) -> Instrument? { byID[id] }

    public func underlyingSpec(id: String) -> UnderlyingSpec? { underlyingSpecs[id] }

    public func underlyings(in market: Market) -> [Instrument] {
        underlyings.filter { $0.market == market }
    }

    public func futures(forUnderlying id: String) -> [Instrument] {
        futures.filter { $0.underlyingID == id }.sorted {
            ($0.productCode ?? "", $0.expiry ?? .distantPast) < ($1.productCode ?? "", $1.expiry ?? .distantPast)
        }
    }

    public func futures(in market: Market) -> [Instrument] {
        futures.filter { $0.market == market }
    }

    public func optionsSpec(forUnderlying id: String) -> OptionsSpec? {
        data.options.first { $0.underlyingID == id }
    }

    public func hasFutures(_ id: String) -> Bool { data.futures.contains { $0.underlyingID == id } }
    public func hasOptions(_ id: String) -> Bool { optionsSpec(forUnderlying: id) != nil }

    public func optionExpiries(forUnderlying id: String, now: Date? = nil) -> [ContractExpiry] {
        optionsSpec(forUnderlying: id)?.expiries(after: now ?? generatedAt) ?? []
    }

    /// Calls and puts grouped by strike for one expiry, centred on `centerPrice`.
    public func optionChain(underlyingID: String, expiry: ContractExpiry, centerPrice: Decimal,
                            strikesEachSide: Int = 10) -> [OptionChainRow] {
        guard let spec = optionsSpec(forUnderlying: underlyingID), let underlying = underlyingSpecs[underlyingID] else { return [] }
        let center = centerPrice.roundedToTick(spec.strikeInterval)
        return (-strikesEachSide...strikesEachSide).compactMap { step in
            let strike = center + Decimal(step) * spec.strikeInterval
            guard strike > 0 else { return nil }
            return OptionChainRow(
                strike: strike,
                call: spec.option(expiry: expiry, strike: strike, right: .call, underlying: underlying),
                put: spec.option(expiry: expiry, strike: strike, right: .put, underlying: underlying)
            )
        }
    }

    /// Search by symbol or name. Ranks exact symbol, then prefix, then substring matches; underlyings before futures.
    public func search(_ query: String, market: Market? = nil) -> [Instrument] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !q.isEmpty else { return [] }
        let pool = (underlyings + futures).filter { market == nil || $0.market == market }
        func score(_ i: Instrument) -> Int? {
            let symbol = i.symbol.uppercased()
            let product = (i.productCode ?? "").uppercased()
            let name = i.name.uppercased()
            let display = i.displayName.uppercased()
            var s: Int?
            if symbol == q || (i.kind == .future && product == q) { s = 0 }
            else if symbol.hasPrefix(q) || product.hasPrefix(q) { s = 1 }
            else if name.hasPrefix(q) { s = 2 }
            else if name.contains(q) || display.contains(q) || symbol.contains(q) { s = 3 }
            guard let base = s else { return nil }
            return base * 10 + (i.isDerivative ? 5 : 0)
        }
        return pool.compactMap { i in score(i).map { (i, $0) } }
            .sorted { ($0.1, $0.0.expiry ?? .distantPast, $0.0.symbol) < ($1.1, $1.0.expiry ?? .distantPast, $1.0.symbol) }
            .map(\.0)
    }
}

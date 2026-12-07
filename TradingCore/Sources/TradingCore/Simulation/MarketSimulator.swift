import Foundation

public struct SimulationSettings: Codable, Hashable, Sendable {
    /// Market minutes simulated per one-second tick (1 = one simulated minute every second).
    public var marketMinutesPerTick: Double
    /// When true, simulated prices keep moving and paper orders keep filling while the real exchange is closed,
    /// so you can practise at any hour. When false, paper trading follows real exchange hours.
    public var practiceOutsideMarketHours: Bool

    public init(marketMinutesPerTick: Double = 1, practiceOutsideMarketHours: Bool = true) {
        self.marketMinutesPerTick = marketMinutesPerTick
        self.practiceOutsideMarketHours = practiceOutsideMarketHours
    }
}

public struct SimulatedUnderlying: Codable, Hashable, Sendable {
    public var id: String
    public var price: Double
    public var previousClose: Double
    public var volatility: Double
    public var tickSize: Decimal
    public var schedule: MarketSchedule
    public var market: Market
    public var sessionDay: DayKey
    public var lastUpdate: Date
}

public struct SimulatorSnapshot: Codable, Hashable, Sendable {
    public var underlyings: [SimulatedUnderlying]
    public var rng: SeededRandom
}

/// Looks up marks and underlying prices for the engine.
public protocol PriceLookup {
    func quote(for instrument: Instrument) -> Quote?
    func underlyingPrice(for instrument: Instrument) -> Decimal?
}

/// Generates simulated prices. Stocks, indices and commodity reference prices follow a geometric random walk; futures
/// are priced from their underlying with cost of carry; options with Black-Scholes. Prices are random, not forecasts.
public final class MarketSimulator {
    public private(set) var underlyings: [String: SimulatedUnderlying]
    public var rng: SeededRandom
    public var settings: SimulationSettings
    public var rates: [Market: Double] = [.india: 0.065, .us: 0.04]
    public let historyCapacity = 900
    private var history: [String: [PricePoint]] = [:]
    private var stepsSinceHistoryPoint: [String: Int] = [:]
    private let secondsPerYear = 365.25 * 24 * 3600

    public init(catalog: InstrumentCatalog, now: Date, seed: UInt64 = 42, settings: SimulationSettings = .init(),
                snapshot: SimulatorSnapshot? = nil) {
        self.settings = settings
        var rng = snapshot?.rng ?? SeededRandom(seed: seed)
        var map: [String: SimulatedUnderlying] = [:]
        let saved = Dictionary(uniqueKeysWithValues: (snapshot?.underlyings ?? []).map { ($0.id, $0) })
        for spec in catalog.data.underlyings {
            if let existing = saved[spec.id] {
                map[spec.id] = existing
            } else {
                let gap = 1 + 0.006 * rng.nextGaussian()
                map[spec.id] = SimulatedUnderlying(
                    id: spec.id, price: spec.samplePrice, previousClose: spec.samplePrice / gap, volatility: spec.volatility,
                    tickSize: spec.tickSize, schedule: spec.schedule, market: spec.market,
                    sessionDay: DayKey(now, in: spec.schedule.timeZone), lastUpdate: now)
            }
        }
        self.underlyings = map
        self.rng = rng
        for id in map.keys { backfillHistory(id: id, now: now) }
    }

    public func snapshot() -> SimulatorSnapshot {
        SimulatorSnapshot(underlyings: underlyings.values.sorted { $0.id < $1.id }, rng: rng)
    }

    public func isMoving(_ u: SimulatedUnderlying, at now: Date) -> Bool {
        settings.practiceOutsideMarketHours || u.schedule.status(at: now).isOpen
    }

    private func sessionMinutes(_ u: SimulatedUnderlying) -> Double {
        switch u.schedule {
        case .nse: return 375
        case .usEquity: return 390
        case .cmeGlobex: return 1380
        }
    }

    /// Advances every underlying by one tick.
    public func step(now: Date) {
        for id in underlyings.keys.sorted() {
            guard var u = underlyings[id] else { continue }
            let today = DayKey(now, in: u.schedule.timeZone)
            if today != u.sessionDay {
                u.previousClose = u.price
                u.sessionDay = today
            }
            if isMoving(u, at: now) {
                let dt = settings.marketMinutesPerTick / (252 * sessionMinutes(u))
                let z = rng.nextGaussian()
                u.price *= exp(-0.5 * u.volatility * u.volatility * dt + u.volatility * dt.squareRoot() * z)
                u.lastUpdate = now
                recordHistory(id: id, price: u.price, now: now)
            }
            underlyings[id] = u
        }
    }

    /// Practice control: moves an underlying by a percentage (for example to see a resting limit order fill).
    public func nudge(underlyingID: String, percent: Double, now: Date) {
        guard var u = underlyings[underlyingID] else { return }
        u.price *= 1 + percent / 100
        u.lastUpdate = now
        underlyings[underlyingID] = u
        recordHistory(id: underlyingID, price: u.price, now: now, force: true)
    }

    /// Sets an underlying's price exactly (tests and practice).
    public func setPrice(underlyingID: String, price: Double, now: Date) {
        guard var u = underlyings[underlyingID] else { return }
        u.price = price
        u.lastUpdate = now
        underlyings[underlyingID] = u
        recordHistory(id: underlyingID, price: price, now: now, force: true)
    }

    public func underlyingID(for instrument: Instrument) -> String {
        instrument.underlyingID ?? instrument.id
    }

    public func spot(for instrument: Instrument) -> Double? {
        underlyings[underlyingID(for: instrument)]?.price
    }

    /// Theoretical price of any instrument given an underlying spot.
    public func theoreticalPrice(_ instrument: Instrument, spot: Double, at time: Date) -> Double {
        let years = max(0, (instrument.expiry?.timeIntervalSince(time) ?? 0) / secondsPerYear)
        switch instrument.kind {
        case .stock, .etf, .index:
            return spot
        case .future:
            return spot * exp((instrument.carryRate ?? 0) * years)
        case .option:
            guard let strike = instrument.strike?.doubleValue, let right = instrument.right,
                  let u = underlyings[underlyingID(for: instrument)] else { return 0 }
            if years <= 0 { return BlackScholes.intrinsic(right, spot: spot, strike: strike) }
            let vol = BlackScholes.smiledVolatility(atm: u.volatility, spot: spot, strike: strike)
            return BlackScholes.price(right, spot: spot, strike: strike, years: years, rate: rates[instrument.market] ?? 0, volatility: vol)
        }
    }

    public func quote(for instrument: Instrument, now: Date) -> Quote? {
        guard let u = underlyings[underlyingID(for: instrument)] else { return nil }
        let raw = theoreticalPrice(instrument, spot: u.price, at: now)
        let prevRaw = theoreticalPrice(instrument, spot: u.previousClose, at: now)
        let rawDecimal = Decimal(fromDouble: raw)
        let tick = instrument.tick(at: rawDecimal)
        var last = rawDecimal.roundedToTick(tick)
        if instrument.kind == .option { last = max(last, tick) }
        let previous = max(Decimal(fromDouble: prevRaw).roundedToTick(tick), instrument.kind == .option ? tick : 0)

        let half: Decimal
        switch instrument.kind {
        case .index:
            half = 0
        case .stock, .etf:
            half = max(tick, (last * Decimal(string: "0.0002")!).roundedToTick(tick, mode: .up))
        case .future:
            half = tick
        case .option:
            half = max(tick, (last * Decimal(string: "0.01")!).roundedToTick(tick, mode: .up))
        }
        let bid = max(instrument.kind == .index ? last : tick, (last - half).roundedToTick(tick, mode: .down))
        let ask = (last + half).roundedToTick(tick, mode: .up)
        return Quote(instrumentID: instrument.id, last: last, bid: min(bid, last), ask: max(ask, last),
                     previousClose: previous, timestamp: u.lastUpdate, source: .simulated)
    }

    /// Chart series for any instrument, derived from its underlying's path.
    public func history(for instrument: Instrument) -> [PricePoint] {
        let points = history[underlyingID(for: instrument)] ?? []
        if instrument.kind == .stock || instrument.kind == .etf || instrument.kind == .index { return points }
        return points.map { PricePoint(time: $0.time, price: theoreticalPrice(instrument, spot: $0.price, at: $0.time)) }
    }

    private func recordHistory(id: String, price: Double, now: Date, force: Bool = false) {
        let count = (stepsSinceHistoryPoint[id] ?? 0) + 1
        guard force || count >= 5 else {
            stepsSinceHistoryPoint[id] = count
            return
        }
        stepsSinceHistoryPoint[id] = 0
        var points = history[id] ?? []
        points.append(PricePoint(time: now, price: price))
        if points.count > historyCapacity { points.removeFirst(points.count - historyCapacity) }
        history[id] = points
    }

    /// Synthetic intraday history ending at the current price (one point per simulated minute, 6 hours back).
    private func backfillHistory(id: String, now: Date) {
        guard let u = underlyings[id] else { return }
        var local = SeededRandom(seed: UInt64(truncatingIfNeeded: id.unicodeScalars.reduce(5381) { ($0 << 5) &+ $0 &+ Int($1.value) }))
        let dt = 1.0 / (252 * sessionMinutes(u))
        var price = u.price
        var points: [PricePoint] = [PricePoint(time: now, price: price)]
        for i in 1...360 {
            price /= exp(u.volatility * dt.squareRoot() * local.nextGaussian())
            points.append(PricePoint(time: now.addingTimeInterval(-60 * Double(i)), price: price))
        }
        history[id] = points.reversed()
    }
}

/// Adapter so the paper engine can read simulator prices.
public struct SimulatorPriceLookup: PriceLookup {
    public let simulator: MarketSimulator
    public let now: Date

    public init(simulator: MarketSimulator, now: Date) {
        self.simulator = simulator
        self.now = now
    }

    public func quote(for instrument: Instrument) -> Quote? { simulator.quote(for: instrument, now: now) }

    public func underlyingPrice(for instrument: Instrument) -> Decimal? {
        simulator.spot(for: instrument).map { Decimal(fromDouble: $0, scale: 4) }
    }
}

import XCTest
@testable import TradingCore

/// The end-to-end paper journey: search → limit order → fill when the price qualifies → relaunch → position is still there.
final class JourneyTests: XCTestCase {
    private var url: URL!

    override func setUp() {
        url = FileManager.default.temporaryDirectory.appendingPathComponent("tradedesk-\(UUID().uuidString)/state.json")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
    }

    /// Places a buy limit `discount` below the ask and runs the simulator until it fills.
    private func runLimitJourney(instrument: Instrument, quantity: Int, discount: Decimal, start: Date,
                                 sim: MarketSimulator, engine: PaperTradingEngine) throws -> (limit: Decimal, trade: Trade, now: Date) {
        var now = start
        let quote = try XCTUnwrap(sim.quote(for: instrument, now: now))
        XCTAssertEqual(quote.source, .simulated)
        let limit = (quote.ask * (1 - discount)).roundedToTick(instrument.tickSize, mode: .down)
        let order = try engine.submit(OrderRequest(instrument: instrument, side: .buy, type: .limit, quantity: quantity, limitPrice: limit),
                                      quote: quote, prices: SimulatorPriceLookup(simulator: sim, now: now), now: now)
        XCTAssertEqual(order.status, .pending, "Limit below the ask must rest")
        for _ in 0..<50_000 {
            now = now.addingTimeInterval(1)
            sim.step(now: now)
            let lookup = SimulatorPriceLookup(simulator: sim, now: now)
            if let trade = engine.process(prices: lookup, now: now).first {
                let fillQuote = try XCTUnwrap(lookup.quote(for: instrument))
                XCTAssertEqual(trade.price, fillQuote.ask, "Filled at the ask")
                XCTAssertLessThanOrEqual(trade.price, limit, "Never above the limit")
                return (limit, trade, now)
            }
            let ask = try XCTUnwrap(lookup.quote(for: instrument)).ask
            XCTAssertGreaterThan(ask, limit, "Must fill as soon as the ask reaches the limit")
        }
        XCTFail("Order never filled")
        throw PaperTradingError.noQuote
    }

    private func save(_ engine: PaperTradingEngine, _ sim: MarketSimulator, watchlist: [Instrument], now: Date) throws {
        let state = PersistedState(savedAt: now, paper: engine.state, watchlist: watchlist.map { WatchlistItem(instrument: $0, addedAt: now) },
                                   simulator: sim.snapshot(), settings: AppSettings(selectedMarket: watchlist.first?.market ?? .india))
        try FileStateStore(url: url).save(state)
    }

    func testStockLimitOrderJourneySurvivesRelaunch() throws {
        let start = mondayMorningIST
        let catalog = InstrumentCatalog(now: start)
        let sim = MarketSimulator(catalog: catalog, now: start, seed: 2026)
        let engine = PaperTradingEngine()

        // 1. Search
        let results = catalog.search("reliance", market: .india)
        let reliance = try XCTUnwrap(results.first)
        XCTAssertEqual(reliance.symbol, "RELIANCE")
        XCTAssertEqual(reliance.exchange, .nse)
        XCTAssertEqual(reliance.currency, .inr)

        // 2–3. Limit order rests, then fills when the simulated ask drops to the limit.
        let (limit, trade, now) = try runLimitJourney(instrument: reliance, quantity: 10, discount: 0.003, start: start, sim: sim, engine: engine)
        XCTAssertEqual(engine.position(for: reliance.id)?.quantity, 10)
        try save(engine, sim, watchlist: [reliance], now: now)

        // 4. "Relaunch": brand-new objects loaded from disk.
        let loaded = try XCTUnwrap(try FileStateStore(url: url).load())
        let engine2 = PaperTradingEngine(state: loaded.paper)
        let position = try XCTUnwrap(engine2.position(for: reliance.id))
        XCTAssertEqual(position.quantity, 10)
        XCTAssertEqual(position.averagePrice, trade.price)
        XCTAssertLessThanOrEqual(position.averagePrice, limit)
        XCTAssertEqual(engine2.state.orders.first?.status, .filled)
        XCTAssertEqual(engine2.state.trades.count, 1)
        XCTAssertEqual(engine2.state.inr.cash, 1_000_000 - trade.price * 10)
        XCTAssertEqual(loaded.watchlist.map(\.instrument.id), [reliance.id])
        let sim2 = MarketSimulator(catalog: InstrumentCatalog(now: now), now: now, snapshot: loaded.simulator)
        XCTAssertEqual(sim2.snapshot(), sim.snapshot(), "Prices resume where they left off")
    }

    func testDerivativeJourneysInBothMarkets() throws {
        struct Case { let name: String; let instrument: Instrument; let qty: Int; let discount: Decimal; let start: Date }
        let india = InstrumentCatalog(now: mondayMorningIST)
        let us = InstrumentCatalog(now: mondayMorningET)
        let indiaSim = MarketSimulator(catalog: india, now: mondayMorningIST, seed: 7)
        let usSim = MarketSimulator(catalog: us, now: mondayMorningET, seed: 7)

        let niftyFut = try XCTUnwrap(india.futures(forUnderlying: "NSE:NIFTY").first)
        let niftyMonthly = try XCTUnwrap(india.optionExpiries(forUnderlying: "NSE:NIFTY").first { $0.isMonthly })
        let niftySpot = Decimal(fromDouble: indiaSim.underlyings["NSE:NIFTY"]!.price)
        let niftyCall = india.optionChain(underlyingID: "NSE:NIFTY", expiry: niftyMonthly, centerPrice: niftySpot)[10].call
        let es = try XCTUnwrap(us.futures.first { $0.productCode == "ES" })
        let aaplMonthly = try XCTUnwrap(us.optionExpiries(forUnderlying: "NASDAQ:AAPL").first { $0.isMonthly })
        let aaplPut = us.optionChain(underlyingID: "NASDAQ:AAPL", expiry: aaplMonthly, centerPrice: Decimal(fromDouble: usSim.underlyings["NASDAQ:AAPL"]!.price))[10].put

        let cases = [
            Case(name: "NIFTY future", instrument: niftyFut, qty: 1, discount: 0.002, start: mondayMorningIST),
            Case(name: "NIFTY call", instrument: niftyCall, qty: 2, discount: 0.03, start: mondayMorningIST),
            Case(name: "ES future", instrument: es, qty: 1, discount: 0.002, start: mondayMorningET),
            Case(name: "AAPL put", instrument: aaplPut, qty: 3, discount: 0.03, start: mondayMorningET),
        ]
        let engine = PaperTradingEngine()
        var lastNow = mondayMorningET
        for c in cases {
            let sim = c.instrument.market == .india ? indiaSim : usSim
            let (_, trade, now) = try runLimitJourney(instrument: c.instrument, quantity: c.qty, discount: c.discount, start: c.start, sim: sim, engine: engine)
            lastNow = max(lastNow, now)
            let position = try XCTUnwrap(engine.position(for: c.instrument.id), c.name)
            XCTAssertEqual(position.quantity, c.qty, c.name)
            // P&L is always (mark − entry) × quantity × lot size × multiplier.
            let mark: Decimal = trade.price + 10 * c.instrument.tickSize
            XCTAssertEqual(position.unrealizedPnL(mark: mark), 10 * c.instrument.tickSize * Decimal(c.qty) * c.instrument.unitsPerContract, c.name)
        }
        // Options paid premium (×lot / ×100); futures blocked margin only.
        let indiaOptionCost = engine.state.trades.filter { $0.instrument.id == niftyCall.id }.reduce(Decimal(0)) { $0 + $1.value }
        XCTAssertEqual(engine.state.inr.cash, 1_000_000 - indiaOptionCost)
        let usOptionCost = engine.state.trades.filter { $0.instrument.id == aaplPut.id }.reduce(Decimal(0)) { $0 + $1.value }
        XCTAssertEqual(engine.state.usd.cash, 100_000 - usOptionCost)

        // Relaunch keeps all four positions with their contract sizes.
        let state = PersistedState(savedAt: lastNow, paper: engine.state, watchlist: [], simulator: nil, settings: AppSettings())
        try FileStateStore(url: url).save(state)
        let reloaded = try XCTUnwrap(try FileStateStore(url: url).load())
        XCTAssertEqual(reloaded, state)
        let engine2 = PaperTradingEngine(state: reloaded.paper)
        XCTAssertEqual(engine2.position(for: niftyFut.id)?.instrument.lotSize, 65)
        XCTAssertEqual(engine2.position(for: niftyCall.id)?.instrument.lotSize, 65)
        XCTAssertEqual(engine2.position(for: es.id)?.instrument.multiplier, 50)
        XCTAssertEqual(engine2.position(for: aaplPut.id)?.instrument.multiplier, 100)
    }

    func testPersistenceRoundTripIsExact() throws {
        var paper = PaperAccountState.fresh()
        paper.inr.cash = Decimal("987654.35")
        paper.usd.realizedPnL = Decimal("-12.05")
        let state = PersistedState(savedAt: mondayMorningIST, paper: paper, watchlist: [WatchlistItem(instrument: stock(), addedAt: mondayMorningIST)],
                                   simulator: MarketSimulator(catalog: InstrumentCatalog(now: mondayMorningIST), now: mondayMorningIST).snapshot(),
                                   settings: AppSettings(selectedMarket: .us, brokerIndia: BrokerSelection(broker: .zerodha, backendURL: "https://example.com")))
        let store = FileStateStore(url: url)
        try store.save(state)
        XCTAssertEqual(try store.load(), state)
        try store.reset()
        XCTAssertNil(try store.load())
    }
}
